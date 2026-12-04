"""11-column Multi-Site Escalation Tracker reader (`.xlsx`/`.csv`) via `load_workbook_grid`."""

from __future__ import annotations

import csv
import hashlib
import io
import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from .workbook_io import ErrorValue
from .workbook_io import Unreadable, load_workbook_grid

_HEADER_SCAN_ROWS = 15
_EXCEL_EPOCH = date(1899, 12, 30)
_SPACE_RE = re.compile(r"\s+")
_AGE_NUM_RE = re.compile(r"(\d+)")
_DATE_FORMATS = ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%Y/%m/%d", "%d %b %Y", "%d-%b-%Y")

_FIELD_ALIASES: dict[str, tuple[str, ...]] = {
    "serial_no": ("#", "sr", "sr no", "sr. no", "s.no", "s no", "sl no", "sl. no", "no"),
    "site": ("site", "project", "project site", "site name"),
    "issue": ("issue", "issues", "blocker", "issue / blocker", "key issue"),
    "timeline": ("timeline", "target date", "due date", "expected date"),
    "responsibility": ("responsibility", "responsible", "owner", "action by"),
    "aging": ("aging", "ageing", "age", "aging (days)", "ageing (days)"),
    "criticality": ("criticality", "priority", "severity"),
    "impact": ("impact", "milestone impact", "business impact"),
    "current_status": ("current status", "status", "latest update", "remarks"),
    "ceo": ("ceos", "ceo", "ceo name", "ceo sir"),
    "gm_planning": ("planning gm", "gm planning", "gm - planning", "planning head"),
}

_CRIT_MAP: dict[str, str] = {
    "high": "High",
    "h": "High",
    "critical": "High",
    "medium": "Medium",
    "med": "Medium",
    "m": "Medium",
    "low": "Low",
    "l": "Low",
}


class TrackerReadError(ValueError):
    """Raised when a tracker file cannot be read or lacks required Site/Issue headers."""


@dataclass(frozen=True, slots=True)
class TrackerIssueRow:
    """One normalized row from the 11-column escalation tracker."""

    row_number: int
    serial_no: str
    site: str
    issue: str
    timeline: str
    responsibility: str
    aging_text: str
    aging_days: int | None
    criticality: str
    impact: str
    current_status: str
    ceo: str
    gm_planning: str
    extra_fields: dict[str, str]
    incomplete_fields: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class TrackerSheetData:
    """Parsed contents of the site-team multi-site escalation tracker."""

    file_path: str
    file_sha256: str
    sheet_name: str
    as_on_date: date | None
    rows: tuple[TrackerIssueRow, ...]
    extra_headers: tuple[str, ...]


def _norm_header(val: Any) -> str:
    if val is None or isinstance(val, ErrorValue):
        return ""
    return _SPACE_RE.sub(" ", str(val).strip().lower())


def _parse_date(val: Any) -> date | None:
    if val is None or isinstance(val, (bool, ErrorValue)):
        return None
    if isinstance(val, datetime):
        return val.date()
    if isinstance(val, date):
        return val
    if isinstance(val, (int, float)):
        days = int(val)
        return _EXCEL_EPOCH + timedelta(days=days) if 20_000 <= days <= 100_000 else None
    text = str(val).strip()
    if not text:
        return None
    if len(text) >= 10 and text[4] == "-" and text[7] == "-":
        try:
            return date.fromisoformat(text[:10])
        except ValueError:
            pass
    for fmt in _DATE_FORMATS:
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    return None


def _cell_text(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, ErrorValue):
        return val.code
    if isinstance(val, datetime):
        return val.date().isoformat()
    if isinstance(val, date):
        return val.isoformat()
    return _SPACE_RE.sub(" ", str(val).strip())


def _parse_aging_days(text: str) -> int | None:
    match = _AGE_NUM_RE.search(text)
    return int(match.group(1)) if match else None


def _load_raw_grid(path: Path, raw_bytes: bytes, sheet_name: str) -> tuple[str, list[tuple[Any, ...]]]:
    suffix = path.suffix.lower() or ".xlsx"
    if suffix == ".csv":
        decoded = raw_bytes.decode("utf-8-sig", errors="replace")
        rows = [tuple(cell for cell in row) for row in csv.reader(io.StringIO(decoded))]
        return "csv", rows
    try:
        wb = load_workbook_grid(suffix, raw_bytes, prefer_calamine=True)
    except Unreadable as exc:
        raise TrackerReadError(f"Cannot read tracker workbook '{path}': {exc}") from exc
    for candidate in (sheet_name,):
        if candidate in wb.sheet_names:
            sh = wb.sheet_by_name(candidate)
            return sh.name, list(sh.rows)
    if not wb.sheets:
        raise TrackerReadError(f"Workbook '{path}' has no sheets")
    first = wb.sheets[0]
    return first.name, list(first.rows)


def _match_header_row(
    rows: Sequence[tuple[Any, ...]]
) -> tuple[int, dict[str, int], list[tuple[int, str]]]:
    alias_lookup = {
        alias: field_name
        for field_name, aliases in _FIELD_ALIASES.items()
        for alias in aliases
    }
    limit = min(len(rows), _HEADER_SCAN_ROWS)
    for row_idx in range(1, limit + 1):
        row = rows[row_idx - 1]
        col_map: dict[str, int] = {}
        extras: list[tuple[int, str]] = []
        for col_idx, cell in enumerate(row):
            raw_hdr = _cell_text(cell)
            norm = _norm_header(raw_hdr)
            if not norm:
                continue
            field_name = alias_lookup.get(norm)
            if field_name and field_name not in col_map:
                col_map[field_name] = col_idx
            elif field_name is None:
                extras.append((col_idx, raw_hdr))
        if "site" in col_map and "issue" in col_map:
            return row_idx, col_map, extras
    raise TrackerReadError(
        "Could not locate tracker header row containing both 'Site' and 'Issue' columns"
    )


def _extract_as_on_date(rows: Sequence[tuple[Any, ...]], header_row: int) -> date | None:
    for row_idx in range(1, header_row):
        for cell in rows[row_idx - 1]:
            parsed = _parse_date(cell)
            if parsed is not None:
                return parsed
    return None


def _get_col(row: Sequence[Any], col_map: dict[str, int], key: str) -> str:
    idx = col_map.get(key)
    if idx is None or idx >= len(row):
        return ""
    return _cell_text(row[idx])


def _normalize_criticality(raw: str) -> str:
    if not raw:
        return ""
    return _CRIT_MAP.get(raw.strip().lower(), raw.strip())


def _incomplete_for(timeline: str, responsibility: str, current_status: str) -> tuple[str, ...]:
    missing: list[str] = []
    if not timeline:
        missing.append("timeline")
    if not responsibility:
        missing.append("responsibility")
    if not current_status:
        missing.append("current_status")
    return tuple(missing)


def read_tracker_file(path: Path, *, sheet_name: str = "Escalation_Tracker") -> TrackerSheetData:
    """Read & normalize the 11-column Multi-Site Escalation Tracker (`.xlsx` or `.csv`)."""
    if not path.is_file():
        raise TrackerReadError(f"Tracker file not found: {path}")
    raw_bytes = path.read_bytes()
    file_sha = hashlib.sha256(raw_bytes).hexdigest()
    resolved_sheet, grid_rows = _load_raw_grid(path, raw_bytes, sheet_name)
    header_row, col_map, extras = _match_header_row(grid_rows)
    as_on = _extract_as_on_date(grid_rows, header_row)

    parsed_rows: list[TrackerIssueRow] = []
    last_site = ""
    last_ceo = ""
    last_gm = ""

    for row_num in range(header_row + 1, len(grid_rows) + 1):
        row = grid_rows[row_num - 1]
        if not any(_cell_text(c) for c in row):
            continue
        site = _get_col(row, col_map, "site")
        issue = _get_col(row, col_map, "issue")
        serial = _get_col(row, col_map, "serial_no")
        if not site and not issue:
            continue
        if not site:
            site = last_site
        else:
            last_site = site

        raw_ceo = _get_col(row, col_map, "ceo")
        raw_gm = _get_col(row, col_map, "gm_planning")
        if raw_ceo:
            last_ceo = raw_ceo
        if raw_gm:
            last_gm = raw_gm

        timeline = _get_col(row, col_map, "timeline")
        responsibility = _get_col(row, col_map, "responsibility")
        aging_text = _get_col(row, col_map, "aging")
        crit = _normalize_criticality(_get_col(row, col_map, "criticality"))
        impact = _get_col(row, col_map, "impact")
        status = _get_col(row, col_map, "current_status")

        extra_fields = {
            hdr: _cell_text(row[idx])
            for idx, hdr in extras
            if idx < len(row) and _cell_text(row[idx])
        }
        parsed_rows.append(
            TrackerIssueRow(
                row_number=row_num,
                serial_no=serial or str(len(parsed_rows) + 1),
                site=site,
                issue=issue,
                timeline=timeline,
                responsibility=responsibility,
                aging_text=aging_text,
                aging_days=_parse_aging_days(aging_text),
                criticality=crit,
                impact=impact,
                current_status=status,
                ceo=last_ceo,
                gm_planning=last_gm,
                extra_fields=extra_fields,
                incomplete_fields=_incomplete_for(timeline, responsibility, status),
            )
        )

    return TrackerSheetData(
        file_path=str(path),
        file_sha256=file_sha,
        sheet_name=resolved_sheet,
        as_on_date=as_on,
        rows=tuple(parsed_rows),
        extra_headers=tuple(hdr for _, hdr in extras),
    )
