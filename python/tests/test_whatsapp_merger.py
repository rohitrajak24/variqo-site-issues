"""Tests for per-site `excel | web` merger and Worker runner client (`D-421`)."""

from __future__ import annotations

import io
import json
import urllib.error
import urllib.request
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from site_issues_whatsapp import __main__ as wa_cli
from site_issues_whatsapp.config import ConfigError
from site_issues_whatsapp.store import open_store
from site_issues_whatsapp.tracker_config import load_tracker_config
from site_issues_whatsapp.tracker_merge import merge_tracker_sources
from site_issues_whatsapp.tracker_reader import TrackerIssueRow
from site_issues_whatsapp.tracker_service import (
    TrackerDigestOptions,
    run_tracker_chasers,
    run_tracker_digests,
)
from site_issues_whatsapp.tracker_template import TrackerSeedRow, generate_tracker_workbook
from site_issues_whatsapp.tracker_web_client import (
    WebSourceError,
    fetch_web_site_issues,
    load_web_issues_json,
)

REPO = Path(__file__).resolve().parents[2]


class _StubResp:
    def __init__(self, status: int, body: dict[str, Any]) -> None:
        self.status = status
        self._raw = json.dumps(body).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> _StubResp:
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
        self.calls.append({"url": req.full_url, "headers": dict(req.header_items())})
        status, payload = self._outcomes.pop(0)
        if status >= 400:
            raise urllib.error.HTTPError(
                req.full_url, status, "err", {}, io.BytesIO(json.dumps(payload).encode("utf-8"))
            )
        return _StubResp(status, payload)


def _write_dual_cfg(path: Path) -> None:
    path.write_text(
        """
version: 1
tracker_path: "tracker.xlsx"
sheet_name: "Escalation_Tracker"
max_issues_per_message: 4
site_input_sources:
  "Site Alpha": "web"
  "Site Beta": "excel"
  "Jaipur Corridor": "web"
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
    allowed_sites: ["Site Alpha", "Site Beta"]
    recipients:
      - name: "CEO West"
        phone: "+919900000501"
  "CEO Jaipur":
    role: "ceo"
    delivery_mode: "direct"
    allowed_sites: ["Jaipur Corridor"]
    recipients:
      - name: "CEO Jaipur"
        phone: "+919900000502"
  "GM Planning":
    role: "gm_planning"
    delivery_mode: "direct"
    recipients:
      - name: "GM Planning"
        phone: "+919900000503"
site_coordinators:
  "Site Alpha":
    - name: "Alpha Coord"
      phone: "+919900000511"
  "Site Beta":
    - name: "Beta Coord"
      phone: "+919900000512"
  "Jaipur Corridor":
    - name: "Jaipur Coord"
      phone: "+919900000513"
""",
        encoding="utf-8",
    )


def test_config_rejects_invalid_site_input_source(tmp_path: Path) -> None:
    bad = tmp_path / "bad.yaml"
    bad.write_text(
        """
version: 1
tracker_path: "t.xlsx"
site_input_sources:
  "Site Alpha": "email"
meta:
  api_version: "v21.0"
  default_language: "en"
  templates:
    ceo_tracker_digest: "t1"
    gm_tracker_digest: "t2"
    site_tracker_chaser: "t3"
people_directory:
  "GM Planning":
    role: "gm_planning"
    delivery_mode: "direct"
    recipients:
      - name: "GM"
        phone: "+919900000503"
""",
        encoding="utf-8",
    )
    with pytest.raises(ConfigError, match="excel.*web"):
        load_tracker_config(bad)


def test_web_client_retries_5xx_and_parses_rows(tmp_path: Path) -> None:
    sample_payload = {
        "as_on": "2026-12-04",
        "rows": [
            {
                "entry_id": "SI_1",
                "site_name": "Site Alpha",
                "issue": "Rig breakdown",
                "timeline": "2026-12-10",
                "responsibility": "Lead A",
                "aging_days": 14,
                "criticality": "High",
                "impact": "M2 delay",
                "current_status": "Repair in progress",
                "ceo_name": "CEO West",
                "gm_planning": "GM Planning",
            }
        ],
    }
    opener = _StubOpener([(502, {"error": "bad_gateway"}), (200, sample_payload)])
    tok = "".join(("run_", "tok_", "1234"))
    as_on, rows = fetch_web_site_issues(
        "https://api.example.test",
        environ={"VARIQO_RUNNER_TOKEN": tok},
        opener=opener,
        sleep=lambda _s: None,
    )
    assert as_on == date(2026, 12, 4)
    assert len(rows) == 1
    assert rows[0].aging_text == "14 days"
    assert rows[0].incomplete_fields == ()
    assert opener.calls[0]["url"] == "https://api.example.test/api/v2/runner/site_issues"

    subpath_opener = _StubOpener([(200, sample_payload)])
    _, subpath_rows = fetch_web_site_issues(
        "https://tools.variqo.in/api/issues/",
        environ={"VARIQO_RUNNER_TOKEN": tok},
        opener=subpath_opener,
        sleep=lambda _s: None,
    )
    assert len(subpath_rows) == 1
    assert subpath_opener.calls[0]["url"] == "https://tools.variqo.in/api/issues/runner/site_issues"

    # 4xx refuses without retry
    err_opener = _StubOpener([(401, {"error": "unauthenticated"})])
    with pytest.raises(WebSourceError, match="401"):
        fetch_web_site_issues(
            "https://api.example.test",
            environ={"VARIQO_RUNNER_TOKEN": tok},
            opener=err_opener,
            sleep=lambda _s: None,
        )

    json_file = tmp_path / "web_issues.json"
    json_file.write_text(json.dumps(sample_payload), encoding="utf-8")
    j_date, j_rows = load_web_issues_json(json_file)
    assert j_date == date(2026, 12, 4)
    assert j_rows[0].site == "Site Alpha"


def test_per_site_merger_isolation_and_missing_web_chaser(tmp_path: Path) -> None:
    cfg_path = tmp_path / "routing.yaml"
    _write_dual_cfg(cfg_path)
    cfg = load_tracker_config(cfg_path)

    # Excel has stale Site Alpha (must be IGNORED because Site Alpha is `web`)
    # and authoritative Site Beta (must be KEPT because Site Beta is `excel`).
    excel_path = tmp_path / "tracker.xlsx"
    generate_tracker_workbook(
        excel_path,
        as_on_date=date(2026, 12, 4),
        seed_rows=(
            TrackerSeedRow(
                1, "Site Alpha", "STALE EXCEL ISSUE", "2026-12-09", "Old Lead",
                "99 days", "Low", "Old impact", "Old status", "CEO West", "GM Planning",
            ),
            TrackerSeedRow(
                2, "Site Beta", "Excel COS issue", "2026-12-12", "Lead B",
                "20 days", "High", "Utility delay", "Approval pending", "CEO West", "GM Planning",
            ),
        ),
        overwrite=True,
    )

    # Web rows include Site Alpha (`web`), stray Site Beta (`excel` -> MUST BE IGNORED),
    # and omit Jaipur Corridor (`web` -> MUST trigger missing_web_sites chaser).
    web_json = tmp_path / "web.json"
    web_json.write_text(
        json.dumps(
            {
                "as_on": "2026-12-04",
                "rows": [
                    {
                        "entry_id": "SI_ALPHA",
                        "site_name": "Site Alpha",
                        "issue": "LIVE WEB ISSUE",
                        "timeline": "2026-12-15",
                        "responsibility": "Lead Web A",
                        "aging_days": 7,
                        "criticality": "High",
                        "impact": "Critical path",
                        "current_status": "2nd rig mobilized",
                        "ceo_name": "CEO West",
                        "gm_planning": "GM Planning",
                    },
                    {
                        "entry_id": "SI_BETA_STRAY",
                        "site_name": "Site Beta",
                        "issue": "STRAY WEB ISSUE",
                        "criticality": "Low",
                        "ceo_name": "CEO West",
                        "gm_planning": "GM Planning",
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    conn = open_store(":memory:")
    try:
        merged_sheet, safe_views, outcomes = run_tracker_digests(
            cfg,
            conn,
            date(2026, 12, 4),
            base_dir=tmp_path,
            options=TrackerDigestOptions(dry_run=True, web_json_override=web_json),
        )
        issues_by_site = {r.site: r.issue for r in merged_sheet.rows}
        assert issues_by_site == {"Site Alpha": "LIVE WEB ISSUE", "Site Beta": "Excel COS issue"}
        assert any(v.normalized_key == "ceo west" and len(v.rows) == 2 for v in safe_views)
        assert any(o.status == "dry_run" and o.group_id == "ceo:ceo west" for o in outcomes)

        # Missing Jaipur Web Form submission triggers coordinator chaser
        chasers = run_tracker_chasers(
            cfg,
            conn,
            date(2026, 12, 4),
            base_dir=tmp_path,
            options=TrackerDigestOptions(dry_run=True, web_json_override=web_json),
        )
        assert len(chasers) == 1
        assert chasers[0].group_id == "tracker_site:jaipur corridor"
        assert chasers[0].status == "dry_run"

        # Cross-CEO Isolation Guard applies equally to Web-entered rows!
        bad_web_rows = (
            TrackerIssueRow(
                row_number=1,
                serial_no="1",
                site="Jaipur Corridor",
                issue="Injected into wrong CEO",
                timeline="2026-12-12",
                responsibility="Lead J",
                aging_text="5 days",
                aging_days=5,
                criticality="High",
                impact="Delay",
                current_status="Open",
                ceo="CEO West",
                gm_planning="GM Planning",
                extra_fields={},
                incomplete_fields=(),
            ),
        )
        _, safe_bad, bad_out = run_tracker_digests(
            cfg,
            conn,
            date(2026, 12, 4),
            base_dir=tmp_path,
            options=TrackerDigestOptions(
                dry_run=True,
                web_rows_override=bad_web_rows,
                web_as_on_override=date(2026, 12, 4),
            ),
        )
        west_after = next(v for v in safe_bad if v.normalized_key == "ceo west")
        assert all(r.site != "Jaipur Corridor" for r in west_after.rows)
        assert any(o.recipient_key == "ceo_isolation_guard" for o in bad_out)
    finally:
        conn.close()

    # Pure unit check of merge_tracker_sources with no Excel file (fully retired Excel)
    res_only_web = merge_tracker_sources(
        None,
        [],
        {"Site Alpha": "web"},
        web_as_on=date(2026, 12, 4),
    )
    assert res_only_web.missing_web_sites == ("site alpha",)

    # CLI tracker-preview --web-json end-to-end
    db_file = tmp_path / "cli.sqlite"
    assert (
        wa_cli.main(
            [
                "tracker-preview",
                "--tracker-config",
                str(cfg_path),
                "--base-dir",
                str(tmp_path),
                "--db",
                str(db_file),
                "--web-json",
                str(web_json),
                "--date",
                "2026-12-04",
            ]
        )
        == 0
    )
