"""Locked, site-team-friendly daily Excel workbook generator."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date
from pathlib import Path
from typing import Any

from .config import ColumnSpec, SiteConfig, WhatsAppRoutingConfig, effective_columns_for_site

_DATA_ROWS = 366
_HEADER_ROW = 2
_FIRST_DATA_ROW = 3
_STATUS_OPTIONS = '"On Track,Watch,Critical"'
_INSTRUCTIONS: tuple[tuple[str, str], ...] = (
    ("Step 1", "Open the Daily_Update sheet and scroll to the next blank row."),
    ("Step 2", "Enter today's Report Date in YYYY-MM-DD format (Column A)."),
    ("Step 3", "Pick Site Status from the dropdown (On Track, Watch, or Critical)."),
    ("Step 4", "Fill Today Key Work Summary and any yellow required cells before 18:00 IST."),
    ("Step 5", "Do NOT rename or delete header cells in Row 2. Save/close when done."),
)


def column_header_label(col: ColumnSpec) -> str:
    """Canonical Excel column header matching `excel_reader` header anchoring."""
    return f"{col.header} ({col.unit})" if col.unit else col.header


def _sample_value(col: ColumnSpec, site: SiteConfig) -> Any:
    if col.kind == "status":
        return "On Track"
    if col.kind == "number":
        return 120
    if col.key == "work_summary":
        return f"Routine site progress logged for {site.city}"
    if col.key in ("key_blocker", "decision_needed"):
        return "None"
    return f"Sample {col.header}"


def _write_instructions_sheet(wb: Any, site: SiteConfig) -> None:
    ws = wb.create_sheet(title="Instructions")
    ws["A1"] = f"{site.display_name} ({site.city}) — Site Team Guide"
    for row_idx, (step, text) in enumerate(_INSTRUCTIONS, start=3):
        ws.cell(row=row_idx, column=1, value=step)
        ws.cell(row=row_idx, column=2, value=text)
    ws.column_dimensions["A"].width = 12
    ws.column_dimensions["B"].width = 88
    ws.protection.sheet = True


def _apply_data_cells(
    ws: Any,
    columns: Sequence[ColumnSpec],
    site: SiteConfig,
    sample_date: date | None,
    styles: dict[str, Any],
) -> None:
    from openpyxl.utils import get_column_letter  # type: ignore[import-untyped]
    from openpyxl.worksheet.datavalidation import DataValidation  # type: ignore[import-untyped]

    for row_idx in range(_FIRST_DATA_ROW, _FIRST_DATA_ROW + _DATA_ROWS):
        date_cell = ws.cell(row=row_idx, column=1)
        date_cell.number_format = "yyyy-mm-dd"
        date_cell.fill = styles["req_fill"]
        date_cell.border = styles["border"]
        date_cell.protection = styles["unlocked"]
        if sample_date is not None and row_idx == _FIRST_DATA_ROW:
            date_cell.value = sample_date

        for col_offset, col in enumerate(columns, start=2):
            cell = ws.cell(row=row_idx, column=col_offset)
            cell.border = styles["border"]
            cell.protection = styles["unlocked"]
            if col.required:
                cell.fill = styles["req_fill"]
            if col.kind == "number":
                cell.number_format = "#,##0"
            if sample_date is not None and row_idx == _FIRST_DATA_ROW:
                cell.value = _sample_value(col, site)

    for col_offset, col in enumerate(columns, start=2):
        if col.kind != "status":
            continue
        col_letter = get_column_letter(col_offset)
        dv = DataValidation(type="list", formula1=_STATUS_OPTIONS, allow_blank=False)
        dv.error = "Choose On Track, Watch, or Critical."
        dv.errorTitle = "Invalid Site Status"
        ws.add_data_validation(dv)
        dv.add(f"{col_letter}{_FIRST_DATA_ROW}:{col_letter}{_FIRST_DATA_ROW + _DATA_ROWS - 1}")


def generate_site_workbook(
    site: SiteConfig,
    columns: Sequence[ColumnSpec],
    out_path: Path,
    *,
    sample_date: date | None = None,
    overwrite: bool = False,
) -> Path:
    """Create a locked site-team Excel workbook with unlocked daily entry rows."""
    if out_path.exists() and not overwrite:
        return out_path

    import openpyxl  # type: ignore[import-untyped]
    from openpyxl.styles import (  # type: ignore[import-untyped]
        Alignment,
        Border,
        Font,
        PatternFill,
        Protection,
        Side,
    )
    from openpyxl.utils import get_column_letter

    wb = openpyxl.Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = site.sheet_name

    thin = Side(style="thin", color="D1D5DB")
    styles: dict[str, Any] = {
        "border": Border(left=thin, right=thin, top=thin, bottom=thin),
        "unlocked": Protection(locked=False),
        "req_fill": PatternFill(start_color="FEF9C3", end_color="FEF9C3", fill_type="solid"),
    }

    total_cols = 1 + len(columns)
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=total_cols)
    banner = ws.cell(row=1, column=1, value=f"{site.display_name} ({site.city}) — Daily Site Update")
    banner.font = Font(bold=True, size=13, color="0F172A")
    banner.fill = PatternFill(start_color="E2E8F0", end_color="E2E8F0", fill_type="solid")
    banner.alignment = Alignment(horizontal="left", vertical="center")
    ws.row_dimensions[1].height = 26

    header_fill = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
    header_font = Font(bold=True, color="FFFFFF")
    headers = ["Report Date", *(column_header_label(c) for c in columns)]
    for col_idx, text in enumerate(headers, start=1):
        hcell = ws.cell(row=_HEADER_ROW, column=col_idx, value=text)
        hcell.fill = header_fill
        hcell.font = header_font
        hcell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        ws.column_dimensions[get_column_letter(col_idx)].width = 16 if col_idx == 1 else 26
    ws.row_dimensions[_HEADER_ROW].height = 28

    _apply_data_cells(ws, columns, site, sample_date, styles)
    ws.freeze_panes = "B3"
    ws.protection.sheet = True
    _write_instructions_sheet(wb, site)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(out_path)
    return out_path


def generate_all_templates(
    cfg: WhatsAppRoutingConfig,
    base_dir: Path,
    *,
    site_id: str | None = None,
    sample_date: date | None = None,
    overwrite: bool = False,
) -> list[Path]:
    """Generate templates for one site or all configured sites."""
    target_ids = [site_id] if site_id else list(cfg.sites)
    written: list[Path] = []
    for sid in target_ids:
        site = cfg.sites[sid]
        target = Path(site.excel_path)
        out_path = target if target.is_absolute() else base_dir / target
        cols = effective_columns_for_site(cfg, sid)
        written.append(
            generate_site_workbook(
                site,
                cols,
                out_path,
                sample_date=sample_date,
                overwrite=overwrite,
            )
        )
    return written
