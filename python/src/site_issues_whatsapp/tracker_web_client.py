"""Runner client & JSON loader for Web-entered daily site escalation issues (`D-421`)."""

from __future__ import annotations

import http.client
import json
import os
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from datetime import date
from http import HTTPStatus
from pathlib import Path
from typing import Any

from .http_auth import PublishError
from .http_auth import credentials_from_env, default_opener

from .tracker_reader import TrackerIssueRow

RUNNER_SITE_ISSUES_PATH = "/api/v2/runner/site_issues"


class WebSourceError(RuntimeError):
    """Raised when Web Form site issues cannot be fetched or parsed."""


def _opt_str(row: Mapping[str, Any], key: str) -> str:
    val = row.get(key)
    return str(val).strip() if val is not None else ""


def _incomplete_fields(timeline: str, responsibility: str, current_status: str) -> tuple[str, ...]:
    missing: list[str] = []
    if not timeline:
        missing.append("timeline")
    if not responsibility:
        missing.append("responsibility")
    if not current_status:
        missing.append("current_status")
    return tuple(missing)


def parse_web_issues_payload(payload: Mapping[str, Any]) -> tuple[date | None, tuple[TrackerIssueRow, ...]]:
    """Convert Worker `/api/v2/runner/site_issues` JSON into normalized `TrackerIssueRow`s."""
    raw_as_on = payload.get("as_on")
    as_on: date | None = None
    if isinstance(raw_as_on, str) and raw_as_on.strip():
        try:
            as_on = date.fromisoformat(raw_as_on.strip()[:10])
        except ValueError as exc:
            raise WebSourceError(f"Invalid as_on date in web payload: {raw_as_on}") from exc

    raw_rows = payload.get("rows")
    if not isinstance(raw_rows, list):
        raise WebSourceError("Web site_issues payload missing 'rows' list")

    parsed: list[TrackerIssueRow] = []
    for idx, item in enumerate(raw_rows, start=1):
        if not isinstance(item, Mapping):
            raise WebSourceError(f"Web site_issues row[{idx}] must be an object")
        site = _opt_str(item, "site_name")
        issue = _opt_str(item, "issue")
        if not site or not issue:
            continue
        timeline = _opt_str(item, "timeline")
        responsibility = _opt_str(item, "responsibility")
        status = _opt_str(item, "current_status")
        aging_raw = item.get("aging_days")
        aging_days = int(aging_raw) if isinstance(aging_raw, int) and not isinstance(aging_raw, bool) else 0
        aging_text = f"{max(0, aging_days)} days"
        crit = _opt_str(item, "criticality")
        parsed.append(
            TrackerIssueRow(
                row_number=idx,
                serial_no=str(idx),
                site=site,
                issue=issue,
                timeline=timeline,
                responsibility=responsibility,
                aging_text=aging_text,
                aging_days=max(0, aging_days),
                criticality=crit,
                impact=_opt_str(item, "impact"),
                current_status=status,
                ceo=_opt_str(item, "ceo_name"),
                gm_planning=_opt_str(item, "gm_planning"),
                extra_fields={"web_entry_id": _opt_str(item, "entry_id")},
                incomplete_fields=_incomplete_fields(timeline, responsibility, status),
            )
        )
    return as_on, tuple(parsed)


def load_web_issues_json(path: Path) -> tuple[date | None, tuple[TrackerIssueRow, ...]]:
    """Read Web site issues from a local JSON snapshot (offline dry-run & testing)."""
    if not path.is_file():
        raise WebSourceError(f"Web issues JSON file not found: {path}")
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as exc:
        raise WebSourceError(f"Invalid JSON in {path}: {exc}") from exc
    if not isinstance(parsed, Mapping):
        raise WebSourceError(f"Expected JSON object in {path}")
    return parse_web_issues_payload(parsed)


def fetch_web_site_issues(
    api_url: str,
    *,
    environ: Mapping[str, str] | None = None,
    opener: urllib.request.OpenerDirector | None = None,
    sleep: Callable[[float], None] = time.sleep,
    timeout_s: float = 20.0,
    max_retries: int = 3,
) -> tuple[date | None, tuple[TrackerIssueRow, ...]]:
    """Fetch open Web Form site issues from Worker `GET /api/v2/runner/site_issues`."""
    try:
        creds = credentials_from_env(os.environ if environ is None else environ)
    except PublishError as exc:
        raise WebSourceError(str(exc)) from exc

    base = api_url.rstrip("/")
    url = f"{base}/runner/site_issues" if base.endswith("/api/issues") else f"{base}{RUNNER_SITE_ISSUES_PATH}"
    headers = {**creds.headers(), "User-Agent": "variqo-whatsapp-ops/1.0"}
    http_opener = opener or default_opener()
    last_err: Exception | None = None

    for attempt in range(max(1, max_retries)):
        req = urllib.request.Request(url, headers=headers, method="GET")
        try:
            with http_opener.open(req, timeout=timeout_s) as resp:
                raw_bytes = resp.read()
                parsed = json.loads(raw_bytes.decode("utf-8", errors="replace"))
                if not isinstance(parsed, Mapping):
                    raise WebSourceError("Worker site_issues response is not a JSON object")
                return parse_web_issues_payload(parsed)
        except urllib.error.HTTPError as exc:
            if exc.code < HTTPStatus.INTERNAL_SERVER_ERROR:
                raise WebSourceError(f"Worker site_issues returned HTTP {exc.code}") from exc
            last_err = exc
        except (urllib.error.URLError, TimeoutError, http.client.HTTPException, OSError, ValueError) as exc:
            last_err = exc

        if attempt + 1 < max(1, max_retries):
            sleep(float(2**attempt))

    raise WebSourceError(f"Worker site_issues fetch failed after retries: {last_err}")


def resolve_web_api_url(
    configured_url: str | None,
    *,
    override_url: str | None = None,
    environ: Mapping[str, str] | None = None,
) -> str | None:
    """Resolve Worker API URL from explicit override, YAML config, or `VARIQO_API_URL`."""
    if override_url and override_url.strip():
        return override_url.strip().rstrip("/")
    if configured_url and configured_url.strip():
        return configured_url.strip().rstrip("/")
    env_url = (os.environ if environ is None else environ).get("VARIQO_API_URL", "").strip()
    return env_url.rstrip("/") if env_url else None


def serialize_rows_digest(rows: Sequence[TrackerIssueRow]) -> str:
    """Stable digest string for merged web rows."""
    data = [
        {
            "site": r.site,
            "issue": r.issue,
            "timeline": r.timeline,
            "resp": r.responsibility,
            "aging": r.aging_text,
            "crit": r.criticality,
            "impact": r.impact,
            "status": r.current_status,
            "ceo": r.ceo,
            "gm": r.gm_planning,
        }
        for r in rows
    ]
    return json.dumps(data, ensure_ascii=False, sort_keys=True)
