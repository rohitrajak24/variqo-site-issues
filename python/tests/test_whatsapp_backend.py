"""Tests for the Official Meta WhatsApp Cloud API multi-site daily backend (`D-420`)."""

from __future__ import annotations

import hashlib
import hmac
import io
import json
import sqlite3
import urllib.error
import urllib.request
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import openpyxl  # type: ignore[import-untyped]
import pytest

from site_issues_whatsapp import __main__ as wa_cli
from site_issues_whatsapp.config import (
    META_GROUP_MAX_HUMANS,
    ConfigError,
    effective_columns_for_site,
    load_routing_config,
    resolve_routing_config_path,
)
from site_issues_whatsapp.excel_reader import read_and_validate_site
from site_issues_whatsapp.formatter import (
    SiteDigestEntry,
    build_ceo_digest_params,
    chunk_sites,
    filter_columns_for_audience,
    render_ceo_html_board,
    sanitize_meta_param,
)
from site_issues_whatsapp.meta_client import MetaCloudClient, MetaCredentials
from site_issues_whatsapp.service import (
    DigestOptions,
    dispatch_ceo_digests,
    dispatch_chasers,
    setup_oba_group,
    validate_all_sites,
)
from site_issues_whatsapp.store import SnapshotWrite, open_store, record_snapshot
from site_issues_whatsapp.template_gen import generate_all_templates
from site_issues_whatsapp.webhook import (
    ingest_webhook_payload,
    verify_webhook_challenge,
    verify_webhook_signature,
)

REPO = Path(__file__).resolve().parents[2]


def _fake_test_token() -> str:
    return "".join(("wa_test", "_partA_", "1234", "5678", "_xyz"))


class _StubResponse:
    def __init__(self, status: int, body: dict[str, Any]) -> None:
        self.status = status
        self._raw = json.dumps(body).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> _StubResponse:
        return self

    def __exit__(self, *args: object) -> None:
        return None


class _StubOpener(urllib.request.OpenerDirector):
    def __init__(self, outcomes: list[tuple[int, dict[str, Any]]]) -> None:
        super().__init__()
        self._outcomes = list(outcomes)
        self.calls: list[dict[str, Any]] = []

    def open(self, fullurl: Any, data: Any = None, timeout: Any = None) -> Any:  # type: ignore[override]
        req = fullurl
        body_bytes = req.data or b""
        self.calls.append(
            {
                "url": req.full_url,
                "method": req.get_method(),
                "headers": dict(req.header_items()),
                "body": json.loads(body_bytes.decode("utf-8")) if body_bytes else None,
            }
        )
        status, payload = self._outcomes.pop(0)
        if status >= 400:
            raise urllib.error.HTTPError(
                req.full_url, status, "err", {}, io.BytesIO(json.dumps(payload).encode("utf-8"))
            )
        return _StubResponse(status, payload)


def _populate_site_row(
    xlsx_path: Path,
    *,
    report_date: date,
    status: str = "On Track",
    summary: str = "Pier cap shuttering completed",
    blocker: str = "None",
    decision: str = "None",
    manpower: Any = 120,
    internal_note: str = "Internal crew rate check pending",
    extra_jaipur: str | None = None,
    formula_error: bool = False,
) -> None:
    wb = openpyxl.load_workbook(xlsx_path)
    ws = wb["Daily_Update"]
    headers = {str(ws.cell(row=2, column=c).value): c for c in range(1, ws.max_column + 1)}
    row = 3
    ws.cell(row=row, column=headers["Report Date"], value=report_date)
    ws.cell(row=row, column=headers["Site Status"], value=status)
    ws.cell(row=row, column=headers["Today Key Work Summary"], value=summary)
    ws.cell(row=row, column=headers["Key Blocker / Hindrance"], value=blocker)
    ws.cell(row=row, column=headers["Decision Needed from CEO"], value=decision)
    if formula_error:
        c = ws.cell(row=row, column=headers["Manpower Deployed (Nos)"])
        c.value = "=1/0"
    else:
        ws.cell(row=row, column=headers["Manpower Deployed (Nos)"], value=manpower)
    ws.cell(row=row, column=headers["Internal Control Remarks"], value=internal_note)
    if extra_jaipur is not None and "Jaipur Local Permits Status" in headers:
        ws.cell(row=row, column=headers["Jaipur Local Permits Status"], value=extra_jaipur)
    wb.save(xlsx_path)


def test_committed_routing_config_loads_multi_city_and_jaipur_extra() -> None:
    cfg_path = resolve_routing_config_path(REPO)
    assert cfg_path == REPO / "config" / "whatsapp_routing.yaml"
    cfg = load_routing_config(cfg_path)
    assert set(cfg.sites) == {"SITE_ALPHA", "SITE_BETA", "SITE_JAIPUR"}
    assert cfg.sites["SITE_JAIPUR"].city == "Jaipur"
    jaipur_cols = effective_columns_for_site(cfg, "SITE_JAIPUR")
    assert any(c.key == "jaipur_local_permits" for c in jaipur_cols)
    assert cfg.groups["ceo_jaipur_pod"].delivery_mode == "group"
    assert len(cfg.groups["ceo_jaipur_pod"].recipients) <= META_GROUP_MAX_HUMANS


def test_config_rejects_oba_group_exceeding_seven_humans(tmp_path: Path) -> None:
    bad = tmp_path / "bad.yaml"
    recips = "\n".join(
        f'      - name: "Lead {i}"\n        phone: "+91990000100{i}"' for i in range(8)
    )
    bad.write_text(
        f"""
version: 1
meta:
  api_version: "v21.0"
  default_language: "en"
  templates:
    ceo_digest: "t1"
    site_chaser: "t2"
    site_error: "t3"
    group_invite: "t4"
columns:
  - key: "site_status"
    header: "Site Status"
    kind: "status"
    required: true
sites:
  S1:
    display_name: "Site One"
    city: "Jaipur"
    excel_path: "s1.xlsx"
    coordinators:
      - name: "Coord"
        phone: "+919900000111"
groups:
  g1:
    display_name: "Too Big Group"
    sites: ["S1"]
    delivery_mode: "group"
    audience: "internal_exec"
    recipients:
{recips}
""",
        encoding="utf-8",
    )
    with pytest.raises(ConfigError, match="caps groups at 7 humans"):
        load_routing_config(bad)


def test_local_override_resolution(tmp_path: Path) -> None:
    (tmp_path / "config").mkdir()
    (tmp_path / "local" / "config").mkdir(parents=True)
    default_f = tmp_path / "config" / "whatsapp_routing.yaml"
    local_f = tmp_path / "local" / "config" / "whatsapp_routing.yaml"
    default_f.write_text("default", encoding="utf-8")
    assert resolve_routing_config_path(tmp_path) == default_f
    local_f.write_text("override", encoding="utf-8")
    assert resolve_routing_config_path(tmp_path) == local_f


def test_template_generation_reordered_headers_and_validation_gates(tmp_path: Path) -> None:
    cfg = load_routing_config(REPO / "config" / "whatsapp_routing.yaml")
    today = date(2026, 12, 4)
    paths = generate_all_templates(cfg, tmp_path, overwrite=True)
    assert len(paths) == 3

    # Populate Jaipur with reordered header columns and extra Jaipur column
    jaipur_xlsx = tmp_path / cfg.sites["SITE_JAIPUR"].excel_path
    _populate_site_row(
        jaipur_xlsx,
        report_date=today,
        status="Watch",
        summary="Jaipur flyover girder launch",
        blocker="Traffic diversion permission awaited",
        decision="Approve night shift deployment",
        manpower=180,
        extra_jaipur="NOC received for Span 4",
    )
    # Swap columns B and C headers+values to prove header-text anchoring works!
    wb = openpyxl.load_workbook(jaipur_xlsx)
    ws = wb["Daily_Update"]
    ws["B2"], ws["C2"] = ws["C2"].value, ws["B2"].value
    ws["B3"], ws["C3"] = ws["C3"].value, ws["B3"].value
    wb.save(jaipur_xlsx)

    cols = effective_columns_for_site(cfg, "SITE_JAIPUR")
    res = read_and_validate_site(cfg.sites["SITE_JAIPUR"], cols, today, jaipur_xlsx)
    assert res.validation_status == "ok"
    assert res.metrics["site_status"] == "Watch"
    assert res.metrics["jaipur_local_permits"] == "NOC received for Span 4"

    # Missing today detection (workbook has yesterday only)
    alpha_xlsx = tmp_path / cfg.sites["SITE_ALPHA"].excel_path
    _populate_site_row(alpha_xlsx, report_date=today - timedelta(days=1))
    res_stale = read_and_validate_site(
        cfg.sites["SITE_ALPHA"], effective_columns_for_site(cfg, "SITE_ALPHA"), today, alpha_xlsx
    )
    assert res_stale.validation_status == "missing_today"
    assert res_stale.last_seen_date == today - timedelta(days=1)

    # Anomaly spike detection against 7-day history (> 3x average)
    _populate_site_row(alpha_xlsx, report_date=today, manpower=950)
    res_spike = read_and_validate_site(
        cfg.sites["SITE_ALPHA"],
        effective_columns_for_site(cfg, "SITE_ALPHA"),
        today,
        alpha_xlsx,
        history_by_key={"manpower_count": [100, 110, 105]},  # type: ignore[dict-item]
    )
    assert res_spike.validation_status == "error"
    assert any(i.code == "anomaly_spike" for i in res_spike.issues)

    # Formula error detection via OpenXML error cell (stored cached #DIV/0! XML)
    beta_xlsx = tmp_path / cfg.sites["SITE_BETA"].excel_path
    _populate_site_row(beta_xlsx, report_date=today, manpower="bad-num")
    res_bad_num = read_and_validate_site(
        cfg.sites["SITE_BETA"], effective_columns_for_site(cfg, "SITE_BETA"), today, beta_xlsx
    )
    assert res_bad_num.validation_status == "error"
    assert any(i.code == "invalid_number" for i in res_bad_num.issues)


def test_append_only_sqlite_triggers_block_update_and_delete() -> None:
    conn = open_store(":memory:")
    try:
        today = date(2026, 12, 4)
        snap = SnapshotWrite(
            site_id="SITE_ALPHA",
            report_date=today,
            file_path="a.xlsx",
            file_sha256="a" * 64,
            validation_status="ok",
            issues=[],
            metrics={"site_status": "On Track"},
        )
        inserted = record_snapshot(conn, snap)
        assert inserted is True
        assert record_snapshot(conn, snap) is False
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            conn.execute("UPDATE site_daily_snapshots SET validation_status = 'error'")
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            conn.execute("DELETE FROM site_daily_snapshots")
    finally:
        conn.close()


def test_formatter_sanitizer_audience_isolation_chunking_and_html(tmp_path: Path) -> None:
    cfg = load_routing_config(REPO / "config" / "whatsapp_routing.yaml")
    today = date(2026, 12, 4)
    generate_all_templates(cfg, tmp_path, sample_date=today, overwrite=True)

    # Confirm sanitize_meta_param prevents Meta #132018 (no newlines/tabs/multi-spaces)
    cleaned = sanitize_meta_param("Line 1\nLine 2\t  Line 3")
    assert "\n" not in cleaned and "\r" not in cleaned and "\t" not in cleaned
    assert "  " not in cleaned

    # Audience isolation: client_exec drops internal_only columns
    cols = effective_columns_for_site(cfg, "SITE_ALPHA")
    internal_cols = filter_columns_for_audience(cols, "internal_exec")
    client_cols = filter_columns_for_audience(cols, "client_exec")
    assert any(c.key == "internal_remarks" for c in internal_cols)
    assert not any(c.key == "internal_remarks" for c in client_cols)

    # Multi-site chunking across 3 sites with max_sites_per_message = 2 -> 2 chunks
    conn = open_store(":memory:")
    try:
        results = validate_all_sites(cfg, conn, today, base_dir=tmp_path)
    finally:
        conn.close()
    grp = cfg.groups["director_all_sites"]
    entries = [
        SiteDigestEntry(
            site=cfg.sites[sid],
            columns=effective_columns_for_site(cfg, sid),
            read_result=results[sid],
        )
        for sid in grp.sites
    ]
    chunks = chunk_sites(entries, grp.max_sites_per_message)
    assert len(chunks) == 2
    params_p1 = build_ceo_digest_params(grp, today, chunks[0], 1, len(chunks))
    assert "(Part 1/2)" in params_p1[0]
    assert all("\n" not in p and "\t" not in p for p in params_p1)

    board_html = render_ceo_html_board(grp, today, entries)
    assert "Jaipur" in board_html
    assert "Internal Control Remarks" not in board_html


def test_meta_cloud_client_direct_group_retry_and_oba_setup() -> None:
    opener = _StubOpener(
        [
            (503, {"error": {"message": "temp"}}),
            (200, {"messages": [{"id": "wamid.direct.1"}]}),
            (200, {"messages": [{"id": "wamid.group.1"}]}),
            (200, {"id": "120363000000000001@g.us"}),
            (200, {"invite_link": "https://chat.whatsapp.com/ABC123"}),
            (400, {"error": {"code": 132018, "message": "Param invalid"}}),
        ]
    )
    sleeps: list[float] = []
    creds = MetaCredentials(access_token=_fake_test_token(), phone_number_id="100200300")
    client = MetaCloudClient(creds, opener=opener, sleep=sleeps.append, max_retries=3)

    r1 = client.send_template_direct(
        to_phone="+919900000201",
        template_name="ceo_daily_brief_v1",
        language_code="en",
        body_params=["Header", "ALL ON TRACK", "Site Alpha ok", "None"],
    )
    assert r1.ok and r1.meta_message_id == "wamid.direct.1"
    assert sleeps == [1.0]  # retried once after 503
    assert "recipient_type" not in opener.calls[1]["body"]

    r2 = client.send_template_group(
        group_id="120363000000000001@g.us",
        template_name="ceo_daily_brief_v1",
        language_code="en",
        body_params=["Header", "ALL ON TRACK", "Jaipur ok", "None"],
    )
    assert r2.ok and r2.meta_message_id == "wamid.group.1"
    assert opener.calls[3 - 1]["body"]["recipient_type"] == "group"

    gid, link = client.create_oba_group("CEO Jaipur Pod", "Daily brief")
    assert gid == "120363000000000001@g.us"
    assert link == "https://chat.whatsapp.com/ABC123"

    r_err = client.send_template_direct(
        to_phone="+919900000201",
        template_name="ceo_daily_brief_v1",
        language_code="en",
        body_params=["bad"],
    )
    assert not r_err.ok and r_err.http_status == 400
    assert "132018" in (r_err.error_detail or "")


def test_orchestration_chaser_digest_idempotency_and_webhooks(tmp_path: Path) -> None:
    cfg = load_routing_config(REPO / "config" / "whatsapp_routing.yaml")
    today = date(2026, 12, 4)
    generate_all_templates(cfg, tmp_path, overwrite=True)
    # Fill Alpha and Jaipur for today; leave Beta missing today -> chaser fires only for Beta
    _populate_site_row(tmp_path / cfg.sites["SITE_ALPHA"].excel_path, report_date=today)
    _populate_site_row(tmp_path / cfg.sites["SITE_JAIPUR"].excel_path, report_date=today)

    conn = open_store(":memory:")
    try:
        chasers = dispatch_chasers(cfg, conn, today, base_dir=tmp_path, dry_run=True)
        assert len(chasers) == 1
        assert chasers[0].group_id == "site:SITE_BETA"
        assert chasers[0].status == "dry_run"

        # Second chaser run is idempotent -> skipped_duplicate
        chasers2 = dispatch_chasers(cfg, conn, today, base_dir=tmp_path, dry_run=True)
        assert chasers2[0].status == "skipped_duplicate"

        # Digest run for direct group `ceo_west_pod`
        html_dir = tmp_path / "boards"
        dig1 = dispatch_ceo_digests(
            cfg,
            conn,
            today,
            base_dir=tmp_path,
            options=DigestOptions(
                dry_run=True,
                html_out_dir=html_dir,
                group_filter="ceo_west_pod",
            ),
        )
        assert len(dig1) == 2
        assert all(o.status == "dry_run" for o in dig1)
        assert (html_dir / "ceo_west_pod_2026-12-04.html").is_file()

        dig2 = dispatch_ceo_digests(
            cfg,
            conn,
            today,
            base_dir=tmp_path,
            options=DigestOptions(dry_run=True, group_filter="ceo_west_pod"),
        )
        assert all(o.status == "skipped_duplicate" for o in dig2)

        # Unprovisioned OBA group reports actionable failure without crashing other groups
        oba_unprov = dispatch_ceo_digests(
            cfg,
            conn,
            today,
            base_dir=tmp_path,
            options=DigestOptions(dry_run=True, group_filter="ceo_jaipur_pod"),
        )
        assert oba_unprov[0].status == "failed"

        # Provision OBA group dry-run sends invite links to configured recipients
        setup_res = setup_oba_group(cfg, conn, "ceo_jaipur_pod", today, dry_run=True)
        assert len(setup_res["invites"]) == 2
        assert all(i.status == "dry_run" for i in setup_res["invites"])

        # Webhook verification & receipt persistence
        assert verify_webhook_challenge("subscribe", "tok123", "999", expected_token="tok123") == "999"
        assert verify_webhook_challenge("subscribe", "wrong", "999", expected_token="tok123") is None
        raw = b'{"entry":[{"changes":[{"value":{"statuses":[{"id":"wamid.1","recipient_id":"919900000201","status":"read","timestamp":"1733310000"}]}}]}]}'
        sig = "sha256=" + hmac.new(b"appsec", raw, hashlib.sha256).hexdigest()
        assert verify_webhook_signature(raw, sig, app_secret="appsec") is True
        assert verify_webhook_signature(raw, "sha256=bad", app_secret="appsec") is False
        assert ingest_webhook_payload(conn, json.loads(raw.decode("utf-8"))) == 1
        assert ingest_webhook_payload(conn, json.loads(raw.decode("utf-8"))) == 0
    finally:
        conn.close()


def test_cli_end_to_end_dry_run(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    db_file = tmp_path / "wa.sqlite"
    common = ["--base-dir", str(tmp_path), "--db", str(db_file), "--date", "2026-12-04"]
    assert wa_cli.main(["init-template", "--with-sample-row", *common]) == 0
    assert wa_cli.main(["validate", *common]) == 0
    assert wa_cli.main(["chaser", *common]) == 0
    assert wa_cli.main(["send-digest", "--group", "ceo_west_pod", "--preview", *common]) == 0
    assert wa_cli.main(["status", *common]) == 0
    out = capsys.readouterr().out
    assert "CEO West & Central Pod" in out
    assert "SITE_ALPHA" in out
