"""Read-only cached-value Excel grid loader using python-calamine with openpyxl fallback."""

from __future__ import annotations

import io
from dataclasses import dataclass
from typing import Any

from python_calamine import CalamineWorkbook, SheetTypeEnum


@dataclass(frozen=True, slots=True)
class ErrorValue:
    """Formula error code (`#REF!`, `#DIV/0!`, etc.) encountered in a cell."""

    code: str

    def __str__(self) -> str:
        return self.code


class Unreadable(Exception):
    """Raised when an Excel workbook cannot be read."""

    def __init__(self, code: str, text: str) -> None:
        super().__init__(text)
        self.code = code
        self.text = text


@dataclass(frozen=True, slots=True)
class SheetGrid:
    """Dense 0-indexed grid of cached cell values for one worksheet."""

    name: str
    index: int
    kind: str
    state: str
    rows: tuple[tuple[Any, ...], ...]
    hidden_rows: frozenset[int]
    error_cells: dict[int, dict[int, str]]


@dataclass(frozen=True, slots=True)
class LoadedWorkbook:
    """Collection of worksheets loaded from one Excel file."""

    reader: str
    sheets: tuple[SheetGrid, ...]

    @property
    def sheet_names(self) -> tuple[str, ...]:
        return tuple(s.name for s in self.sheets)

    def sheet_by_name(self, name: str) -> SheetGrid:
        for sheet in self.sheets:
            if sheet.name == name:
                return sheet
        raise KeyError(name)


def _normalize_cell(val: Any) -> Any:
    if isinstance(val, str) and val.startswith("#") and val.endswith("!"):
        return ErrorValue(val)
    return val


def _load_with_calamine(data: bytes) -> LoadedWorkbook:
    wb = CalamineWorkbook.from_filelike(io.BytesIO(data))
    sheets: list[SheetGrid] = []
    for idx, meta in enumerate(wb.sheets_metadata, start=1):
        raw_rows = wb.get_sheet_by_index(idx - 1).to_python(skip_empty_area=False)
        rows = tuple(tuple(_normalize_cell(c) for c in row) for row in raw_rows)
        kind = "worksheet" if meta.typ == SheetTypeEnum.WorkSheet else "other"
        state = str(meta.visible or "Visible").lower()
        if state == "veryhidden":
            state = "veryHidden"
        sheets.append(
            SheetGrid(
                name=meta.name,
                index=idx,
                kind=kind,
                state=state,
                rows=rows,
                hidden_rows=frozenset(),
                error_cells={},
            )
        )
    return LoadedWorkbook(reader="calamine", sheets=tuple(sheets))


def _load_with_openpyxl(data: bytes) -> LoadedWorkbook:
    import openpyxl  # type: ignore[import-untyped]

    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    try:
        sheets: list[SheetGrid] = []
        for idx, name in enumerate(wb.sheetnames, start=1):
            ws = wb[name]
            rows = tuple(
                tuple(_normalize_cell(c) for c in row)
                for row in ws.iter_rows(values_only=True)
            )
            sheets.append(
                SheetGrid(
                    name=name,
                    index=idx,
                    kind="worksheet",
                    state=str(getattr(ws, "sheet_state", "visible")),
                    rows=rows,
                    hidden_rows=frozenset(),
                    error_cells={},
                )
            )
        return LoadedWorkbook(reader="openpyxl", sheets=tuple(sheets))
    finally:
        wb.close()


def load_workbook_grid(
    filename: str, data: bytes, *, prefer_calamine: bool = True
) -> LoadedWorkbook:
    """Load all worksheets from workbook bytes without modifying the source file."""
    if not data:
        raise Unreadable("empty_file", f"{filename} is empty")
    if not prefer_calamine and filename.lower().endswith((".xlsx", ".xlsm")):
        return _load_with_openpyxl(data)
    try:
        return _load_with_calamine(data)
    except Exception as cal_exc:  # noqa: BLE001
        if filename.lower().endswith((".xlsx", ".xlsm")):
            try:
                return _load_with_openpyxl(data)
            except Exception as opx_exc:  # noqa: BLE001
                raise Unreadable(
                    "unreadable_workbook",
                    f"Cannot read {filename}: {opx_exc}",
                ) from opx_exc
        raise Unreadable("unreadable_workbook", f"Cannot read {filename}: {cal_exc}") from cal_exc
