"""Tests for the 11-column Multi-Site Issue & Escalation Tracker mode (`D-420`)."""

from __future__ import annotations

import io
import json
import urllib.error
import urllib.request
from datetime import date
from pathlib import Path
from typing import Any

import openpyxl  # type: ignore[import-untyped]
import pytest

from site_issues_whatsapp import __main__ as wa_cli
from site_issues_whatsapp import tracker_service
from site_issues_whatsapp.config import ConfigError
from site_issues_whatsapp.formatter import DocumentAttachment, build_meta_template_body
from site_issues_whatsapp.meta_client import MetaCloudClient, MetaCredentials
from site_issues_whatsapp.store import open_store
from site_issues_whatsapp.tracker_config import (
    load_tracker_config,
    normalize_person_key,
    resolve_tracker_config_path,
)
from site_issues_whatsapp.tracker_formatter import (
    build_tracker_digest_params,
    chunk_tracker_rows,
    group_rows_for_executives,
    render_tracker_html_board,
    render_tracker_plaintext,
)
from site_issues_whatsapp.tracker_reader import TrackerReadError, read_tracker_file
from site_issues_whatsapp.tracker_service import (
    TrackerDigestOptions,
    run_tracker_chasers,
    run_tracker_digests,
)
from site_issues_whatsapp.tracker_template import TrackerSeedRow, generate_tracker_workbook

REPO = Path(__file__).resolve().parents[2]


def test_committed_tracker_config_and_person_normalization(tmp_path: Path) -> None:
    cfg = load_tracker_config(REPO / "config" / "whatsapp_tracker_routing.yaml")
    assert "ceo west" in cfg.people_directory
    assert "gm planning" in cfg.people_directory
    assert normalize_person_key("  Mr. CEO   West ") == "ceo west"
    assert normalize_person_key("Dr. GM Planning") == "gm planning"

    # Override resolution in an isolated directory
    (tmp_path / "config").mkdir()
    (tmp_path / "local" / "config").mkdir(parents=True)
    default_f = tmp_path / "config" / "whatsapp_tracker_routing.yaml"
    local_f = tmp_path / "local" / "config" / "whatsapp_tracker_routing.yaml"
    default_f.write_text("default", encoding="utf-8")
    assert resolve_tracker_config_path(tmp_path) == default_f
    local_f.write_text("override", encoding="utf-8")
    assert resolve_tracker_config_path(tmp_path) == local_f


def test_tracker_template_generation_and_roundtrip_read(tmp_path: Path) -> None:
    out = tmp_path / "tracker.xlsx"
    seeds = (
        TrackerSeedRow(
            1, "Site Alpha", "Desilting progress slow", "2026-12-11", "Lead Alpha",
            "56 days", "High", "Milestone 2 risk", "10 units/day vs 50 req",
            "Mr. CEO West", "Mr. GM Planning",
        ),
        TrackerSeedRow(2, "Site Beta", "Utility shifting pending", "", "", "", "High", "", "", "", ""),
        TrackerSeedRow(
            3, "Jaipur Corridor", "Extra crew mobilization", "", "", "", "Medium",
            "", "", "Mr. CEO Jaipur", "",
        ),
    )
    generate_tracker_workbook(
        out, as_on_date=date(2026, 12, 4), seed_rows=seeds, overwrite=True
    )

    wb = openpyxl.load_workbook(out)
    ws = wb["Escalation_Tracker"]
    assert ws["J2"].value == "Whom to Send"
    assert [ws.cell(row=3, column=c).value for c in range(1, 12)] == [
        "#", "Site", "Issue", "Timeline", "Responsibility", "Aging",
        "Criticality", "Impact", "Current status", "CEOs", "Planning GM",
    ]

    data = read_tracker_file(out)
    assert data.as_on_date == date(2026, 12, 4)
    assert len(data.rows) == 3
    # Site Beta carried forward CEO West and GM Planning vertically!
    assert data.rows[1].ceo == "Mr. CEO West"
    assert data.rows[1].gm_planning == "Mr. GM Planning"
    assert data.rows[0].aging_days == 56
    assert "timeline" in data.rows[1].incomplete_fields


def test_csv_with_aliases_extra_column_and_merged_blanks(tmp_path: Path) -> None:
    csv_file = tmp_path / "tracker.csv"
    csv_file.write_text(
        "\n".join(
            [
                ",,,,,,,2026-12-04,,,,Whom to sent ,",
                ",,#,Site ,Issue,Timeline,Responsibility ,Ageing ,Criticality ,Impact ,Current status ,CEOs,GM Planning,Zone Note",
                ",,1,Site Alpha,Pier cap delay,2026-12-11,Lead Alpha,40 days,High,M2 impact,Crew added,CEO West,GM Planning,Zone A",
                ",,2,Site Beta,COS approval,,,,High,,,,,Zone B",
                ",,3,Jaipur Corridor,Night permit,,,,Medium,,,CEO Jaipur,,Zone J",
            ]
        ),
        encoding="utf-8",
    )
    data = read_tracker_file(csv_file)
    assert data.as_on_date == date(2026, 12, 4)
    assert data.extra_headers == ("Zone Note",)
    assert len(data.rows) == 3
    assert data.rows[1].ceo == "CEO West"
    assert data.rows[2].ceo == "CEO Jaipur"
    assert data.rows[2].gm_planning == "GM Planning"
    assert data.rows[2].extra_fields["Zone Note"] == "Zone J"

    views = group_rows_for_executives(data.rows)
    by_key = {(v.role, v.normalized_key): v for v in views}
    assert len(by_key[("ceo", "ceo west")].rows) == 2
    assert len(by_key[("ceo", "ceo jaipur")].rows) == 1
    gm_rows = by_key[("gm_planning", "gm planning")].rows
    assert len(gm_rows) == 3
    # Sorted High before Medium, and higher aging first within High
    assert [r.site for r in gm_rows] == ["Site Alpha", "Site Beta", "Jaipur Corridor"]

    chunks = chunk_tracker_rows(gm_rows, 2)
    assert len(chunks) == 2
    params = build_tracker_digest_params(
        by_key[("gm_planning", "gm planning")], date(2026, 12, 4), chunks[0], 1, 2
    )
    assert "(Part 1/2)" in params[0]
    assert all("\n" not in p and "\t" not in p for p in params)

    plain = render_tracker_plaintext(by_key[("ceo", "ceo west")], date(2026, 12, 4))
    assert "Site Alpha" in plain and "Site Beta" in plain
    gm_html = render_tracker_html_board(by_key[("gm_planning", "gm planning")], date(2026, 12, 4))
    assert "<th>CEO</th>" in gm_html and "Jaipur Corridor" in gm_html


def test_missing_headers_raises_tracker_read_error(tmp_path: Path) -> None:
    bad_csv = tmp_path / "bad.csv"
    bad_csv.write_text("ColA,ColB\n1,2\n", encoding="utf-8")
    with pytest.raises(TrackerReadError, match="Site"):
        read_tracker_file(bad_csv)


def test_tracker_orchestration_idempotency_and_cli(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    cfg = load_tracker_config(REPO / "config" / "whatsapp_tracker_routing.yaml")
    tracker_xlsx = tmp_path / cfg.tracker_path
    seeds = (
        TrackerSeedRow(
            1, "Site Alpha", "Slow piling", "2026-12-11", "Lead Alpha",
            "56 days", "High", "M2 delay", "10/day vs 50/day", "CEO West", "GM Planning",
        ),
        TrackerSeedRow(
            2, "Site Beta", "COS issue", "", "", "", "High", "", "", "CEO West", ""
        ),
        TrackerSeedRow(
            3, "Site Unmapped", "Crew mobilization", "", "", "", "Medium",
            "", "", "CEO Unmapped", "",
        ),
    )
    generate_tracker_workbook(tracker_xlsx, as_on_date=date(2026, 12, 4), seed_rows=seeds, overwrite=True)

    conn = open_store(":memory:")
    try:
        html_dir = tmp_path / "boards"
        _, views, out1 = run_tracker_digests(
            cfg,
            conn,
            date(2026, 12, 4),
            base_dir=tmp_path,
            options=TrackerDigestOptions(dry_run=True, html_out_dir=html_dir),
        )
        assert len(views) == 3  # CEO West, CEO Unmapped, GM Planning
        assert any(o.status == "dry_run" and o.group_id == "ceo:ceo west" for o in out1)
        assert any(o.status == "failed" and "Unmapped executive" in (o.error_detail or "") for o in out1)
        assert (html_dir / "ceo" / "ceo_west_2026-12-04.html").is_file()
        assert (html_dir / "internal" / "gm_planning_2026-12-04.html").is_file()

        # Re-run is idempotent for dry_run records
        _, _, out2 = run_tracker_digests(
            cfg, conn, date(2026, 12, 4), base_dir=tmp_path, options=TrackerDigestOptions(dry_run=True)
        )
        assert any(o.status == "skipped_duplicate" and o.group_id == "ceo:ceo west" for o in out2)

        chasers = run_tracker_chasers(cfg, conn, date(2026, 12, 4), base_dir=tmp_path, dry_run=True)
        assert len(chasers) == 2
        assert any(c.group_id == "tracker_site:site beta" and c.status == "dry_run" for c in chasers)
        assert any(c.group_id == "tracker_site:site unmapped" and c.status == "failed" for c in chasers)
    finally:
        conn.close()

    # CLI end-to-end with sample rows (pin committed config so local/ overrides don't interfere)
    committed_cfg = str(REPO / "config" / "whatsapp_tracker_routing.yaml")
    db_file = tmp_path / "cli_tracker.sqlite"
    cli_xlsx = tmp_path / "cli_tracker.xlsx"
    assert wa_cli.main(
        [
            "tracker-init", "--tracker-config", committed_cfg, "--base-dir", str(tmp_path),
            "--db", str(db_file), "--tracker-file", str(cli_xlsx),
            "--date", "2026-12-04", "--with-sample-rows", "--overwrite",
        ]
    ) == 0
    # Note: CEO Jaipur uses delivery_mode='group' with null meta_group_id in committed config,
    # so filter to CEO West for exit 0 preview check.
    assert wa_cli.main(
        [
            "tracker-preview", "--tracker-config", committed_cfg, "--base-dir", str(tmp_path),
            "--db", str(db_file), "--tracker-file", str(cli_xlsx),
            "--person", "CEO West", "--date", "2026-12-04",
        ]
    ) == 0
    assert wa_cli.main(
        [
            "tracker-chaser", "--tracker-config", committed_cfg, "--base-dir", str(tmp_path),
            "--db", str(db_file), "--tracker-file", str(cli_xlsx), "--date", "2026-12-04",
        ]
    ) == 0
    stdout = capsys.readouterr().out
    assert "CEO Briefing: CEO West" in stdout


def _write_two_ceo_cfg(
    path: Path,
    *,
    phone2: str = "+919900000402",
    gid1: str = "null",
    gid2: str = "null",
    mode1: str = "direct",
    mode2: str = "direct",
    sites1: str = '["Site Alpha"]',
    sites2: str = '["Jaipur Corridor"]',
) -> None:
    path.write_text(
        f"""
version: 1
tracker_path: "t.xlsx"
sheet_name: "Escalation_Tracker"
max_issues_per_message: 4
meta:
  api_version: "v21.0"
  default_language: "en"
  templates:
    ceo_tracker_digest: "t_ceo"
    gm_tracker_digest: "t_gm"
    site_tracker_chaser: "t_chase"
people_directory:
  "CEO West":
    role: "ceo"
    delivery_mode: "{mode1}"
    meta_group_id: {gid1}
    allowed_sites: {sites1}
    recipients:
      - name: "CEO West"
        phone: "+919900000401"
  "CEO Jaipur":
    role: "ceo"
    delivery_mode: "{mode2}"
    meta_group_id: {gid2}
    allowed_sites: {sites2}
    recipients:
      - name: "CEO Jaipur"
        phone: "{phone2}"
  "GM Planning":
    role: "gm_planning"
    delivery_mode: "direct"
    recipients:
      - name: "GM Planning"
        phone: "+919900000405"
""",
        encoding="utf-8",
    )


def test_config_rejects_shared_phone_group_id_or_site_across_ceos(tmp_path: Path) -> None:
    p1 = tmp_path / "dup_phone.yaml"
    _write_two_ceo_cfg(p1, phone2="+919900000401")
    with pytest.raises(ConfigError, match="phone"):
        load_tracker_config(p1)

    p2 = tmp_path / "dup_gid.yaml"
    _write_two_ceo_cfg(
        p2, mode1="group", mode2="group", gid1='"grp_1"', gid2='"grp_1"'
    )
    with pytest.raises(ConfigError, match="meta_group_id"):
        load_tracker_config(p2)

    p3 = tmp_path / "dup_site.yaml"
    _write_two_ceo_cfg(p3, sites2='["Site Alpha", "Jaipur Corridor"]')
    with pytest.raises(ConfigError, match="allowed_sites"):
        load_tracker_config(p3)


def test_runtime_cross_ceo_isolation_blocks_shifted_row_and_free_text_leak(
    tmp_path: Path,
) -> None:
    cfg = load_tracker_config(REPO / "config" / "whatsapp_tracker_routing.yaml")
    tracker_xlsx = tmp_path / cfg.tracker_path
    # Row 2 puts Jaipur Corridor (owned by CEO Jaipur) under CEO West with blank CEO cell
    seeds = (
        TrackerSeedRow(
            1, "Site Alpha", "Foundation delay", "2026-12-11", "Lead A",
            "20 days", "High", "M1 delay", "Crew added", "CEO West", "GM Planning",
        ),
        TrackerSeedRow(
            2, "Jaipur Corridor", "Permits awaited", "", "Lead J",
            "15 days", "High", "Launch delay", "Follow-up", "", "",
        ),
    )
    generate_tracker_workbook(
        tracker_xlsx, as_on_date=date(2026, 12, 4), seed_rows=seeds, overwrite=True
    )

    conn = open_store(":memory:")
    try:
        html_dir = tmp_path / "boards"
        _, safe_views, outcomes = run_tracker_digests(
            cfg,
            conn,
            date(2026, 12, 4),
            base_dir=tmp_path,
            options=TrackerDigestOptions(dry_run=True, html_out_dir=html_dir),
        )
        ceo_west_view = next(v for v in safe_views if v.normalized_key == "ceo west")
        assert [r.site for r in ceo_west_view.rows] == ["Site Alpha"]
        assert any(
            o.recipient_key == "ceo_isolation_guard" and "Jaipur Corridor" in (o.error_detail or "")
            for o in outcomes
        )
        ceo_html = (html_dir / "ceo" / "ceo_west_2026-12-04.html").read_text(encoding="utf-8")
        assert "Site Alpha" in ceo_html
        assert "Jaipur Corridor" not in ceo_html

        # Internal GM Planning still sees ALL sites cleanly
        gm_html = (html_dir / "internal" / "gm_planning_2026-12-04.html").read_text(encoding="utf-8")
        assert "Site Alpha" in gm_html and "Jaipur Corridor" in gm_html

        # Free-text mention of another CEO's site inside Site Alpha's impact hard-blocks CEO send
        leak_seeds = (
            TrackerSeedRow(
                1, "Site Alpha", "Resource crunch", "2026-12-11", "Lead A",
                "10 days", "High", "Shifted crew from Jaipur Corridor", "Reviewing",
                "CEO West", "GM Planning",
            ),
        )
        generate_tracker_workbook(
            tracker_xlsx, as_on_date=date(2026, 12, 4), seed_rows=leak_seeds, overwrite=True
        )
        _, _, leak_outcomes = run_tracker_digests(
            cfg,
            conn,
            date(2026, 12, 4),
            base_dir=tmp_path,
            options=TrackerDigestOptions(dry_run=True),
        )
        west_out = [o for o in leak_outcomes if o.group_id == "ceo:ceo west"]
        assert len(west_out) == 1
        assert west_out[0].status == "failed"
        assert "payload leak guard" in (west_out[0].error_detail or "")
    finally:
        conn.close()


class _MediaStubResponse:
    def __init__(self, status: int, body: dict[str, Any]) -> None:
        self.status = status
        self._raw = json.dumps(body).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> _MediaStubResponse:
        return self

    def __exit__(self, *args: object) -> None:
        return None


class _MediaStubOpener(urllib.request.OpenerDirector):
    def __init__(self, outcomes: list[tuple[int, dict[str, Any]]]) -> None:
        super().__init__()
        self._outcomes = list(outcomes)
        self.calls: list[dict[str, Any]] = []

    def open(self, fullurl: Any, data: Any = None, timeout: Any = None) -> Any:  # type: ignore[override]
        req = fullurl
        self.calls.append(
            {
                "url": req.full_url,
                "headers": dict(req.header_items()),
                "data": req.data or b"",
            }
        )
        status, payload = self._outcomes.pop(0)
        if status >= 400:
            raise urllib.error.HTTPError(
                req.full_url, status, "err", {}, io.BytesIO(json.dumps(payload).encode("utf-8"))
            )
        return _MediaStubResponse(status, payload)


def test_meta_client_upload_media_and_document_id_header() -> None:
    opener = _MediaStubOpener(
        [
            (503, {"error": {"message": "retry"}}),
            (200, {"id": "media_pdf_987"}),
            (200, {"messages": [{"id": "wamid.pdf.1"}]}),
        ]
    )
    tok = "".join(("wa_tok", "_part1_", "9988"))
    client = MetaCloudClient(
        MetaCredentials(access_token=tok, phone_number_id="100200300"),
        opener=opener,
        sleep=lambda _s: None,
    )
    media_id = client.upload_media(
        b"%PDF-1.4\n%%EOF", mime_type="application/pdf", filename="ceo_brief.pdf"
    )
    assert media_id == "media_pdf_987"
    assert opener.calls[0]["url"].endswith("/100200300/media")
    assert b'filename="ceo_brief.pdf"' in opener.calls[1]["data"]
    assert b"application/pdf" in opener.calls[1]["data"]

    body = build_meta_template_body(
        delivery_mode="direct",
        target_id="+919900000301",
        template_name="ceo_issue_tracker_v1",
        language_code="en",
        body_params=["Header", "Summary", "Issues", "Note"],
        document=DocumentAttachment(media_id=media_id, filename="ceo_brief.pdf"),
    )
    header = body["template"]["components"][0]
    assert header["type"] == "header"
    assert header["parameters"][0]["document"] == {
        "id": "media_pdf_987",
        "filename": "ceo_brief.pdf",
    }


def test_tracker_pdf_attachment_isolation_and_leak_precheck(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = load_tracker_config(REPO / "config" / "whatsapp_tracker_routing.yaml")
    tracker_xlsx = tmp_path / cfg.tracker_path
    seeds = (
        TrackerSeedRow(
            1, "Site Alpha", "Slow piling", "2026-12-11", "Lead A",
            "25 days", "High", "M1 delay", "Crew mobilized", "CEO West", "GM Planning",
        ),
    )
    generate_tracker_workbook(
        tracker_xlsx, as_on_date=date(2026, 12, 4), seed_rows=seeds, overwrite=True
    )

    def _fake_pdf(html_path: Path, pdf_path: Path, **kwargs: Any) -> Path:
        pdf_path.parent.mkdir(parents=True, exist_ok=True)
        pdf_path.write_bytes(b"%PDF-1.4\n%fake\n")
        return pdf_path

    monkeypatch.setattr(tracker_service, "render_html_to_pdf", _fake_pdf)

    conn = open_store(":memory:")
    try:
        pdf_dir = tmp_path / "pdfs"
        _, _, outcomes = run_tracker_digests(
            cfg,
            conn,
            date(2026, 12, 4),
            base_dir=tmp_path,
            options=TrackerDigestOptions(
                dry_run=True, pdf_out_dir=pdf_dir, attach_pdf=True
            ),
        )
        assert (pdf_dir / "ceo" / "ceo_west_2026-12-04.pdf").is_file()
        assert (pdf_dir / "internal" / "gm_planning_2026-12-04.pdf").is_file()
        assert all(o.status == "dry_run" for o in outcomes)

        row = conn.execute(
            "SELECT payload_json FROM whatsapp_dispatches WHERE group_id = 'ceo:ceo west' LIMIT 1"
        ).fetchone()
        assert row is not None
        payload = json.loads(str(row["payload_json"]))
        assert payload["template"]["components"][0]["parameters"][0]["document"]["id"] == "dryrun_media_ceo_west"

        # If a CEO payload fails the leak guard, live upload_media must NEVER be called!
        leak_seeds = (
            TrackerSeedRow(
                1, "Site Alpha", "Crunch", "2026-12-11", "Lead A",
                "10 days", "High", "Borrowed from Jaipur Corridor", "Pending",
                "CEO West", "GM Planning",
            ),
        )
        generate_tracker_workbook(
            tracker_xlsx, as_on_date=date(2026, 12, 4), seed_rows=leak_seeds, overwrite=True
        )
        upload_calls: list[str] = []

        class _FailIfUploadedClient:
            def upload_media(self, *args: Any, **kwargs: Any) -> str:
                upload_calls.append("called")
                return "should_not_happen"

            def send_payload(self, *args: Any, **kwargs: Any) -> Any:
                raise AssertionError("send_payload must not run on leaked CEO payload")

        _, _, leak_out = run_tracker_digests(
            cfg,
            conn,
            date(2026, 12, 4),
            base_dir=tmp_path,
            options=TrackerDigestOptions(
                client=_FailIfUploadedClient(),  # type: ignore[arg-type]
                dry_run=False,
                pdf_out_dir=pdf_dir,
                attach_pdf=True,
                person_filter="CEO West",
            ),
        )
        assert upload_calls == []
        assert leak_out[0].status == "failed"
        assert "payload leak guard" in (leak_out[0].error_detail or "")
    finally:
        conn.close()


def test_ceo_cc_head_office_and_site_coordinators_isolation(tmp_path: Path) -> None:
    cfg_path = tmp_path / "cc_routing.yaml"
    cfg_path.write_text(
        """
version: 1
tracker_path: "tracker.xlsx"
sheet_name: "Escalation_Tracker"
max_issues_per_message: 4
head_office_recipients:
  - name: "Head Office Desk"
    phone: "+919900000990"
meta:
  api_version: "v21.0"
  default_language: "en"
  templates:
    ceo_tracker_digest: "t_ceo"
    gm_tracker_digest: "t_gm"
    site_tracker_chaser: "t_chase"
people_directory:
  "CEO West":
    role: "ceo"
    delivery_mode: "direct"
    include_head_office: true
    include_site_coordinators: true
    allowed_sites: ["Site Alpha"]
    recipients:
      - name: "CEO West"
        phone: "+919900000801"
    cc_recipients:
      - name: "GM Planning"
        phone: "+919900000805"
  "CEO Jaipur":
    role: "ceo"
    delivery_mode: "direct"
    include_head_office: true
    include_site_coordinators: false
    allowed_sites: ["Jaipur Corridor"]
    recipients:
      - name: "CEO Jaipur"
        phone: "+919900000802"
    cc_recipients:
      - name: "GM Planning"
        phone: "+919900000805"
  "GM Planning":
    role: "gm_planning"
    delivery_mode: "direct"
    include_head_office: true
    recipients:
      - name: "GM Planning"
        phone: "+919900000805"
site_coordinators:
  "Site Alpha":
    - name: "Alpha Lead"
      phone: "+919900000811"
  "Jaipur Corridor":
    - name: "Jaipur Lead"
      phone: "+919900000812"
""",
        encoding="utf-8",
    )
    cfg = load_tracker_config(cfg_path)
    seeds = (
        TrackerSeedRow(
            1, "Site Alpha", "Slow piling", "2026-12-11", "Alpha Lead",
            "10 days", "High", "M2 delay", " crew added", "CEO West", "GM Planning",
        ),
        TrackerSeedRow(
            2, "Jaipur Corridor", "Night permit", "2026-12-12", "Jaipur Lead",
            "5 days", "Medium", "Girder shift", "pending NOC", "CEO Jaipur", "",
        ),
    )
    generate_tracker_workbook(
        tmp_path / "tracker.xlsx", as_on_date=date(2026, 12, 4), seed_rows=seeds, overwrite=True
    )
    conn = open_store(":memory:")
    try:
        _, _, outcomes = run_tracker_digests(
            cfg, conn, date(2026, 12, 4), base_dir=tmp_path, options=TrackerDigestOptions(dry_run=True)
        )
        west_recips = {o.recipient_key for o in outcomes if o.group_id == "ceo:ceo west"}
        jaipur_recips = {o.recipient_key for o in outcomes if o.group_id == "ceo:ceo jaipur"}
        # CEO West -> CEO + GM + Head Office + Site Alpha coordinator (NOT CEO Jaipur or Jaipur Lead)
        assert west_recips == {
            "+919900000801#p1",
            "+919900000805#p1",
            "+919900000990#p1",
            "+919900000811#p1",
        }
        # CEO Jaipur -> CEO + GM + Head Office (include_site_coordinators=False, NOT CEO West)
        assert jaipur_recips == {
            "+919900000802#p1",
            "+919900000805#p1",
            "+919900000990#p1",
        }
    finally:
        conn.close()

    # Cross-CEO leak in cc_recipients or head_office_recipients is refused at load time
    bad_cc = tmp_path / "bad_cc.yaml"
    bad_cc.write_text(
        cfg_path.read_text(encoding="utf-8").replace(
            '        phone: "+919900000805"', '        phone: "+919900000802"', 1
        ),
        encoding="utf-8",
    )
    with pytest.raises(ConfigError, match="Cross-CEO isolation error"):
        load_tracker_config(bad_cc)

    bad_ho = tmp_path / "bad_ho.yaml"
    bad_ho.write_text(
        cfg_path.read_text(encoding="utf-8").replace(
            '    phone: "+919900000990"', '    phone: "+919900000801"'
        ),
        encoding="utf-8",
    )
    with pytest.raises(ConfigError, match="Cross-CEO isolation error"):
        load_tracker_config(bad_ho)

    # OBA group mode enforces <= 7 total unique humans across recipients + cc + head_office
    bad_group = tmp_path / "bad_group.yaml"
    ho_entries = "\n".join(f'  - name: "HO {i}"\n    phone: "+919900009{i:03d}"' for i in range(6))
    bad_group.write_text(
        f"""
version: 1
tracker_path: "tracker.xlsx"
sheet_name: "Escalation_Tracker"
max_issues_per_message: 4
head_office_recipients:
{ho_entries}
meta:
  api_version: "v21.0"
  default_language: "en"
  templates:
    ceo_tracker_digest: "t_ceo"
    gm_tracker_digest: "t_gm"
    site_tracker_chaser: "t_chase"
people_directory:
  "CEO Group":
    role: "ceo"
    delivery_mode: "group"
    meta_group_id: "g_1"
    include_head_office: true
    allowed_sites: ["Site Alpha"]
    recipients:
      - name: "CEO Group"
        phone: "+919900008001"
    cc_recipients:
      - name: "GM Planning"
        phone: "+919900008002"
""",
        encoding="utf-8",
    )
    with pytest.raises(ConfigError, match="caps groups at 7"):
        load_tracker_config(bad_group)

