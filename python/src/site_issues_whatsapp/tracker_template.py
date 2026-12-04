"""Locked 11-column Multi-Site Escalation Tracker Excel template generator."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any

_FIRST_DATA_ROW = 4
_DATA_ROWS = 200
_HEADERS: tuple[tuple[str, int], ...] = (
    ("#", 6),
    ("Site", 18),
    ("Issue", 30),
    ("Timeline", 14),
    ("Responsibility", 22),
    ("Aging", 12),
    ("Criticality", 14),
    ("Impact", 34),
    ("Current status", 36),
    ("CEOs", 22),
    ("Planning GM", 22),
)
_INSTRUCTIONS: tuple[tuple[str, str], ...] = (
    ("Step 1", "Update the As-On Date cell in Row 2 (Cell H2) to today's date (YYYY-MM-DD)."),
    ("Step 2", "Fill Site, Issue, Timeline, Responsibility, Aging, Criticality, Impact, Current status."),
    ("Step 3", "Pick Criticality from dropdown: High, Medium, or Low."),
    ("Step 4", "In Columns J & K (CEOs / Planning GM), assign the executive for each site block."),
    ("Step 5", "Do NOT rename Row 3 headers. Save before 18:00 IST for automated WhatsApp dispatch."),
)


@dataclass(frozen=True, slots=True)
class TrackerSeedRow:
    """One optional seed row when initializing a multi-site escalation workbook."""

    serial_no: int | str
    site: str
    issue: str
    timeline: str = ""
    responsibility: str = ""
    aging: str = ""
    criticality: str = ""
    impact: str = ""
    current_status: str = ""
    ceo: str = ""
    gm_planning: str = ""


def _write_seed_rows(ws: Any, seed_rows: Sequence[TrackerSeedRow]) -> None:
    for idx, row in enumerate(seed_rows, start=_FIRST_DATA_ROW):
        values = (
            row.serial_no,
            row.site,
            row.issue,
            row.timeline,
            row.responsibility,
            row.aging,
            row.criticality,
            row.impact,
            row.current_status,
            row.ceo,
            row.gm_planning,
        )
        for col_idx, val in enumerate(values, start=1):
            ws.cell(row=idx, column=col_idx, value=val or None)


def _apply_tracker_validation_and_rules(ws: Any) -> None:
    from openpyxl.formatting.rule import CellIsRule  # type: ignore[import-untyped]
    from openpyxl.styles import Font, PatternFill  # type: ignore[import-untyped]
    from openpyxl.worksheet.datavalidation import DataValidation  # type: ignore[import-untyped]

    end_row = _FIRST_DATA_ROW + _DATA_ROWS - 1
    crit_range = f"G{_FIRST_DATA_ROW}:G{end_row}"
    dv = DataValidation(type="list", formula1='"High,Medium,Low"', allow_blank=True)
    dv.error = "Choose High, Medium, or Low."
    dv.errorTitle = "Invalid Criticality"
    ws.add_data_validation(dv)
    dv.add(crit_range)

    rules = (
        ("High", "FEE2E2", "991B1B"),
        ("Medium", "FEF3C7", "92400E"),
        ("Low", "DCFCE7", "166534"),
    )
    for label, bg_hex, fg_hex in rules:
        ws.conditional_formatting.add(
            crit_range,
            CellIsRule(
                operator="equal",
                formula=[f'"{label}"'],
                fill=PatternFill(start_color=bg_hex, end_color=bg_hex, fill_type="solid"),
                font=Font(bold=True, color=fg_hex),
            ),
        )


def generate_tracker_workbook(
    out_path: Path,
    *,
    sheet_name: str = "Escalation_Tracker",
    as_on_date: date | None = None,
    seed_rows: Sequence[TrackerSeedRow] = (),
    overwrite: bool = False,
) -> Path:
    """Create the exact 11-column Multi-Site Issue & Escalation Tracker workbook."""
    if out_path.exists() and not overwrite:
        return out_path

    import openpyxl  # type: ignore[import-untyped]
    from openpyxl.styles import (
        Alignment,
        Border,
        Font,
        PatternFill,
        Protection,
        Side,
    )
    from openpyxl.utils import get_column_letter  # type: ignore[import-untyped]

    wb = openpyxl.Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = sheet_name

    thin = Side(style="thin", color="CBD5E1")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    unlocked = Protection(locked=False)
    req_fill = PatternFill(start_color="FEF9C3", end_color="FEF9C3", fill_type="solid")
    send_fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
    hdr_fill = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
    banner_fill = PatternFill(start_color="E2E8F0", end_color="E2E8F0", fill_type="solid")

    # Row 1: Title banner
    ws.merge_cells("A1:K1")
    r1 = ws.cell(row=1, column=1, value="Daily Multi-Site Issue & Escalation Tracker")
    r1.font = Font(bold=True, size=13, color="0F172A")
    r1.fill = banner_fill
    r1.alignment = Alignment(horizontal="left", vertical="center")
    ws.row_dimensions[1].height = 24

    # Row 2: As-On Date + "Whom to Send" merged header above CEOs & Planning GM
    lbl = ws.cell(row=2, column=7, value="As-On Date:")
    lbl.font = Font(bold=True, size=10, color="334155")
    lbl.alignment = Alignment(horizontal="right", vertical="center")
    dt_cell = ws.cell(row=2, column=8, value=as_on_date)
    dt_cell.number_format = "yyyy-mm-dd"
    dt_cell.fill = req_fill
    dt_cell.border = border
    dt_cell.protection = unlocked

    ws.merge_cells("J2:K2")
    whom = ws.cell(row=2, column=10, value="Whom to Send")
    whom.font = Font(bold=True, color="FFFFFF")
    whom.fill = send_fill
    whom.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[2].height = 22

    # Row 3: Exact 11 headers
    for col_idx, (title, width) in enumerate(_HEADERS, start=1):
        cell = ws.cell(row=3, column=col_idx, value=title)
        cell.fill = hdr_fill
        cell.font = Font(bold=True, color="FFFFFF")
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        ws.column_dimensions[get_column_letter(col_idx)].width = width
    ws.row_dimensions[3].height = 26

    req_cols = {2, 3, 5, 7, 9}
    for row_idx in range(_FIRST_DATA_ROW, _FIRST_DATA_ROW + _DATA_ROWS):
        for col_idx in range(1, len(_HEADERS) + 1):
            c = ws.cell(row=row_idx, column=col_idx)
            c.border = border
            c.protection = unlocked
            c.alignment = Alignment(vertical="top", wrap_text=True)
            if col_idx in req_cols:
                c.fill = req_fill
            if col_idx == 4:
                c.number_format = "yyyy-mm-dd"

    if seed_rows:
        _write_seed_rows(ws, seed_rows)

    _apply_tracker_validation_and_rules(ws)
    ws.freeze_panes = "D4"
    ws.protection.sheet = True

    inst = wb.create_sheet(title="Instructions")
    inst["A1"] = "Multi-Site Issue & Escalation Tracker — Site Team Instructions"
    for idx, (step, text) in enumerate(_INSTRUCTIONS, start=3):
        inst.cell(row=idx, column=1, value=step)
        inst.cell(row=idx, column=2, value=text)
    inst.column_dimensions["A"].width = 12
    inst.column_dimensions["B"].width = 88
    inst.protection.sheet = True

    out_path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(out_path)
    return out_path
