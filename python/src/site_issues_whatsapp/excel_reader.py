"""Calamine-backed dynamic-header Excel reader & deterministic validation gate."""

from __future__ import annotations

import hashlib
import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Literal

from .workbook_io import ErrorValue
from .workbook_io import SheetGrid, Unreadable, load_workbook_grid

from .config import ColumnSpec, SiteConfig

ValidationStatus = Literal["ok", "missing_file", "missing_today", "error"]
IssueSeverity = Literal["error", "warn"]

_HEADER_SCAN_ROWS = 10
_EXCEL_EPOCH = date(1899, 12, 30)
_ALLOWED_STATUSES: dict[str, str] = {
    "on track": "On Track",
    "ontrack": "On Track",
    "green": "On Track",
    "watch": "Watch",
    "amber": "Watch",
    "yellow": "Watch",
    "critical": "Critical",
    "red": "Critical",
}
_SPACE_RE = re.compile(r"\s+")
_DATE_FORMATS = ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%Y/%m/%d", "%d %b %Y", "%d-%b-%Y")


@dataclass(frozen=True, slots=True)
class ValidationIssue:
    """One deterministic validation or freshness issue found in a site workbook."""

    code: str
    severity: IssueSeverity
    column: str | None
    message: str

    def to_dict(self) -> dict[str, str | None]:
        return {
            "code": self.code,
            "severity": self.severity,
            "column": self.column,
            "message": self.message,
        }


@dataclass(frozen=True, slots=True)
class SiteReadResult:
    """Outcome of reading and validating one site's daily Excel sheet."""

    site_id: str
    report_date: date
    file_path: str
    file_sha256: str
    validation_status: ValidationStatus
    row_number: int | None
    last_seen_date: date | None
    metrics: dict[str, str]
    numeric_values: dict[str, Decimal]
    issues: tuple[ValidationIssue, ...]


def _norm_header(value: Any) -> str:
    if value is None or isinstance(value, ErrorValue):
        return ""
    return _SPACE_RE.sub(" ", str(value).strip().lower())


def _parse_excel_date(value: Any) -> date | None:
    if value is None or isinstance(value, (bool, ErrorValue)):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, (int, float)):
        days = int(value)
        if 20_000 <= days <= 100_000:
            return _EXCEL_EPOCH + timedelta(days=days)
        return None
    text = str(value).strip()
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


def _find_header_and_cols(
    sheet: SheetGrid, columns: Sequence[ColumnSpec]
) -> tuple[int | None, int | None, dict[str, int]]:
    limit = min(len(sheet.rows), _HEADER_SCAN_ROWS)
    for row_idx in range(1, limit + 1):
        row = sheet.rows[row_idx - 1]
        norm_cells = [_norm_header(cell) for cell in row]
        date_col = next((i + 1 for i, h in enumerate(norm_cells) if h == "report date"), None)
        if date_col is None:
            continue
        col_map: dict[str, int] = {}
        for col in columns:
            candidates = {
                _norm_header(col.header),
                _norm_header(col.key),
                _norm_header(f"{col.header} ({col.unit})") if col.unit else "",
            }
            candidates.discard("")
            for idx, h in enumerate(norm_cells, start=1):
                if h in candidates:
                    col_map[col.key] = idx
                    break
        return row_idx, date_col, col_map
    return None, None, {}


def _cell_at(sheet: SheetGrid, row_idx: int, col_idx: int) -> Any:
    if row_idx < 1 or row_idx > len(sheet.rows):
        return None
    row = sheet.rows[row_idx - 1]
    if col_idx < 1 or col_idx > len(row):
        return None
    return row[col_idx - 1]


def _format_cell_text(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, Decimal):
        return str(val.normalize()) if val == val.to_integral() else str(val)
    return str(val).strip()


def _parse_number(val: Any) -> Decimal | None:
    if isinstance(val, bool) or val is None:
        return None
    if isinstance(val, Decimal):
        return val
    if isinstance(val, (int, float)):
        return Decimal(str(val))
    cleaned = str(val).strip().replace(",", "")
    if not cleaned:
        return None
    try:
        return Decimal(cleaned)
    except InvalidOperation:
        return None


def _validate_target_row(
    sheet: SheetGrid,
    target_row: int,
    columns: Sequence[ColumnSpec],
    col_map: dict[str, int],
    history_by_key: dict[str, Sequence[Decimal]],
) -> tuple[dict[str, str], dict[str, Decimal], list[ValidationIssue]]:
    metrics: dict[str, str] = {}
    numeric_values: dict[str, Decimal] = {}
    issues: list[ValidationIssue] = []
    row_errs = sheet.error_cells.get(target_row, {})
    col_to_key = {idx: key for key, idx in col_map.items()}
    for col_idx, err_code in row_errs.items():
        issues.append(
            ValidationIssue(
                "formula_error",
                "error",
                col_to_key.get(col_idx),
                f"Row {target_row} col {col_idx} has Excel error {err_code}",
            )
        )

    for col in columns:
        c_idx = col_map.get(col.key)
        if c_idx is None:
            continue
        raw_val = _cell_at(sheet, target_row, c_idx)
        if isinstance(raw_val, ErrorValue):
            issues.append(
                ValidationIssue(
                    "formula_error", "error", col.key, f"{col.header}: Excel error {raw_val.code}"
                )
            )
            continue
        text = _format_cell_text(raw_val)
        if not text:
            if col.required:
                issues.append(
                    ValidationIssue(
                        "missing_required",
                        "error",
                        col.key,
                        f"Required column '{col.header}' is blank on row {target_row}",
                    )
                )
            continue

        if col.kind == "status":
            canonical = _ALLOWED_STATUSES.get(text.lower())
            if canonical is None:
                issues.append(
                    ValidationIssue(
                        "invalid_status",
                        "error",
                        col.key,
                        f"{col.header}: '{text}' must be On Track, Watch, or Critical",
                    )
                )
                metrics[col.key] = text
            else:
                metrics[col.key] = canonical
            continue

        if col.kind == "number":
            num = _parse_number(raw_val)
            if num is None or num < 0:
                issues.append(
                    ValidationIssue(
                        "invalid_number",
                        "error",
                        col.key,
                        f"{col.header}: '{text}' is not a valid non-negative number",
                    )
                )
                continue
            metrics[col.key] = str(int(num)) if num == num.to_integral() else str(num)
            numeric_values[col.key] = num
            hist = history_by_key.get(col.key, ())
            if col.max_spike_factor is not None and len(hist) >= 2:
                avg = sum(hist, start=Decimal(0)) / Decimal(len(hist))
                limit = avg * Decimal(str(col.max_spike_factor))
                if avg > 0 and num > limit:
                    issues.append(
                        ValidationIssue(
                            "anomaly_spike",
                            "error",
                            col.key,
                            f"{col.header}: {num} exceeds {col.max_spike_factor}x 7-day avg ({avg:.1f})",
                        )
                    )
            continue

        metrics[col.key] = text

    return metrics, numeric_values, issues


def read_and_validate_site(
    site: SiteConfig,
    columns: Sequence[ColumnSpec],
    report_date: date,
    workbook_path: Path,
    *,
    history_by_key: dict[str, Sequence[Decimal]] | None = None,
) -> SiteReadResult:
    """Read a site's daily Excel workbook via `load_workbook_grid` and validate today's row."""
    path_str = str(workbook_path)
    if not workbook_path.is_file():
        return SiteReadResult(
            site_id=site.site_id,
            report_date=report_date,
            file_path=path_str,
            file_sha256="0" * 64,
            validation_status="missing_file",
            row_number=None,
            last_seen_date=None,
            metrics={},
            numeric_values={},
            issues=(
                ValidationIssue(
                    "missing_file", "error", None, f"Workbook not found: {workbook_path}"
                ),
            ),
        )

    raw_bytes = workbook_path.read_bytes()
    file_sha = hashlib.sha256(raw_bytes).hexdigest()
    suffix = workbook_path.suffix.lower() or ".xlsx"
    try:
        wb = load_workbook_grid(suffix, raw_bytes, prefer_calamine=True)
        sheet = wb.sheet_by_name(site.sheet_name)
    except (Unreadable, KeyError, OSError, ValueError) as exc:
        return SiteReadResult(
            site_id=site.site_id,
            report_date=report_date,
            file_path=path_str,
            file_sha256=file_sha,
            validation_status="error",
            row_number=None,
            last_seen_date=None,
            metrics={},
            numeric_values={},
            issues=(
                ValidationIssue("unreadable_workbook", "error", None, f"Cannot read sheet: {exc}"),
            ),
        )

    header_row, date_col, col_map = _find_header_and_cols(sheet, columns)
    if header_row is None or date_col is None:
        return SiteReadResult(
            site_id=site.site_id,
            report_date=report_date,
            file_path=path_str,
            file_sha256=file_sha,
            validation_status="error",
            row_number=None,
            last_seen_date=None,
            metrics={},
            numeric_values={},
            issues=(
                ValidationIssue(
                    "missing_header",
                    "error",
                    None,
                    f"Could not find 'Report Date' header row in '{site.sheet_name}'",
                ),
            ),
        )

    missing_req_cols = [c.header for c in columns if c.required and c.key not in col_map]
    if missing_req_cols:
        return SiteReadResult(
            site_id=site.site_id,
            report_date=report_date,
            file_path=path_str,
            file_sha256=file_sha,
            validation_status="error",
            row_number=None,
            last_seen_date=None,
            metrics={},
            numeric_values={},
            issues=(
                ValidationIssue(
                    "missing_columns",
                    "error",
                    None,
                    f"Missing required column header(s): {', '.join(missing_req_cols)}",
                ),
            ),
        )

    target_row: int | None = None
    last_seen: date | None = None
    for row_idx in range(header_row + 1, len(sheet.rows) + 1):
        parsed = _parse_excel_date(_cell_at(sheet, row_idx, date_col))
        if parsed is None:
            continue
        if last_seen is None or parsed > last_seen:
            last_seen = parsed
        if parsed == report_date:
            target_row = row_idx

    if target_row is None:
        msg = f"No entry for {report_date.isoformat()} in '{site.sheet_name}'"
        if last_seen is not None:
            msg += f" (last updated: {last_seen.isoformat()})"
        return SiteReadResult(
            site_id=site.site_id,
            report_date=report_date,
            file_path=path_str,
            file_sha256=file_sha,
            validation_status="missing_today",
            row_number=None,
            last_seen_date=last_seen,
            metrics={},
            numeric_values={},
            issues=(ValidationIssue("missing_today", "error", None, msg),),
        )

    metrics, numeric_values, issues = _validate_target_row(
        sheet, target_row, columns, col_map, history_by_key or {}
    )
    status: ValidationStatus = "error" if any(i.severity == "error" for i in issues) else "ok"
    return SiteReadResult(
        site_id=site.site_id,
        report_date=report_date,
        file_path=path_str,
        file_sha256=file_sha,
        validation_status=status,
        row_number=target_row,
        last_seen_date=last_seen,
        metrics=metrics,
        numeric_values=numeric_values,
        issues=tuple(issues),
    )
