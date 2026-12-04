"""Per-site `excel | web` source merger (`D-421`).

Each site has exactly one authoritative input source configured under `site_input_sources`:
- `"web"`   -> keeps ONLY rows fetched from the mobile Web Form (discards any Excel row for that site).
- `"excel"` -> keeps ONLY rows read from the OneDrive Excel tracker (discards any stray Web row).
"""

from __future__ import annotations

import hashlib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date
from typing import Literal

from .tracker_config import SiteInputSource, normalize_person_key
from .tracker_reader import TrackerIssueRow, TrackerSheetData
from .tracker_web_client import serialize_rows_digest


@dataclass(frozen=True, slots=True)
class MergeResult:
    """Unified multi-site escalation data plus source audit & missing-web-site list."""

    sheet_data: TrackerSheetData
    missing_web_sites: tuple[str, ...]
    source_by_site: dict[str, Literal["excel", "web"]]


def merge_tracker_sources(
    excel_data: TrackerSheetData | None,
    web_rows: Sequence[TrackerIssueRow],
    site_input_sources: Mapping[str, SiteInputSource],
    *,
    web_as_on: date | None = None,
) -> MergeResult:
    """Merge Excel and Web Form rows strictly by per-site `excel | web` configuration."""
    source_map: dict[str, SiteInputSource] = {
        normalize_person_key(k): v for k, v in site_input_sources.items()
    }
    web_sites = {k for k, v in source_map.items() if v == "web"}

    kept: list[TrackerIssueRow] = []
    seen_web_sites: set[str] = set()
    used_sources: dict[str, SiteInputSource] = {}

    if excel_data is not None:
        for row in excel_data.rows:
            skey = normalize_person_key(row.site)
            if source_map.get(skey, "excel") != "excel":
                continue
            used_sources[row.site] = "excel"
            kept.append(row)

    for row in web_rows:
        skey = normalize_person_key(row.site)
        if skey not in web_sites:
            continue
        seen_web_sites.add(skey)
        used_sources[row.site] = "web"
        kept.append(row)

    missing_web = tuple(
        sorted(site_key for site_key in web_sites if site_key not in seen_web_sites)
    )
    renumbered = tuple(
        replace(row, serial_no=str(idx)) for idx, row in enumerate(kept, start=1)
    )

    hasher = hashlib.sha256()
    if excel_data is not None:
        hasher.update(excel_data.file_sha256.encode("utf-8"))
    hasher.update(b"|")
    hasher.update(serialize_rows_digest(renumbered).encode("utf-8"))

    effective_date = web_as_on or (excel_data.as_on_date if excel_data else None)
    sheet_data = TrackerSheetData(
        file_path=excel_data.file_path if excel_data is not None else "web://site_issue_updates",
        file_sha256=hasher.hexdigest(),
        sheet_name=excel_data.sheet_name if excel_data is not None else "Web_Form",
        as_on_date=effective_date,
        rows=renumbered,
        extra_headers=excel_data.extra_headers if excel_data is not None else (),
    )
    return MergeResult(
        sheet_data=sheet_data,
        missing_web_sites=missing_web,
        source_by_site=used_sources,
    )
