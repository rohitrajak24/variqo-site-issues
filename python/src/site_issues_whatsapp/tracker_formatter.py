"""CEO & Planning GM grouping, Meta Cloud API formatter, and HTML visibility board."""

from __future__ import annotations

import html
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from typing import Literal

from .formatter import sanitize_meta_param
from .tracker_config import ExecutiveRole, normalize_person_key
from .tracker_reader import TrackerIssueRow

_CRIT_ORDER: dict[str, int] = {"High": 0, "Medium": 1, "Low": 2}
_HIGH_AGING_DAYS = 30


@dataclass(frozen=True, slots=True)
class TrackerRecipientView:
    """One executive's filtered, prioritized slice of the escalation tracker."""

    recipient_name: str
    normalized_key: str
    role: ExecutiveRole
    rows: tuple[TrackerIssueRow, ...]


def _sort_key(row: TrackerIssueRow) -> tuple[int, int, int]:
    crit_rank = _CRIT_ORDER.get(row.criticality, 3)
    age_rank = -(row.aging_days if row.aging_days is not None else -1)
    return (crit_rank, age_rank, row.row_number)


def group_rows_for_executives(rows: Sequence[TrackerIssueRow]) -> list[TrackerRecipientView]:
    """Build prioritized per-CEO and per-Planning-GM views from normalized rows."""
    by_ceo: dict[str, list[TrackerIssueRow]] = {}
    ceo_display: dict[str, str] = {}
    by_gm: dict[str, list[TrackerIssueRow]] = {}
    gm_display: dict[str, str] = {}

    for row in rows:
        if row.ceo.strip():
            key = normalize_person_key(row.ceo)
            ceo_display.setdefault(key, row.ceo.strip())
            by_ceo.setdefault(key, []).append(row)
        if row.gm_planning.strip():
            gkey = normalize_person_key(row.gm_planning)
            gm_display.setdefault(gkey, row.gm_planning.strip())
            by_gm.setdefault(gkey, []).append(row)

    views: list[TrackerRecipientView] = []
    for key, items in by_ceo.items():
        views.append(
            TrackerRecipientView(
                recipient_name=ceo_display[key],
                normalized_key=key,
                role="ceo",
                rows=tuple(sorted(items, key=_sort_key)),
            )
        )
    for gkey, items in by_gm.items():
        views.append(
            TrackerRecipientView(
                recipient_name=gm_display[gkey],
                normalized_key=gkey,
                role="gm_planning",
                rows=tuple(sorted(items, key=_sort_key)),
            )
        )
    return views


def chunk_tracker_rows(
    rows: Sequence[TrackerIssueRow], max_per_message: int
) -> list[tuple[TrackerIssueRow, ...]]:
    """Split an executive's issues into fixed-size WhatsApp message batches."""
    size = max(1, max_per_message)
    return [tuple(rows[i : i + size]) for i in range(0, len(rows), size)]


def _summary_counts(rows: Sequence[TrackerIssueRow]) -> dict[str, int]:
    sites = {r.site for r in rows}
    high = sum(1 for r in rows if r.criticality == "High")
    med = sum(1 for r in rows if r.criticality == "Medium")
    inc = sum(1 for r in rows if r.incomplete_fields)
    return {
        "sites": len(sites),
        "issues": len(rows),
        "high": high,
        "medium": med,
        "incomplete": inc,
    }


def _format_issue_line(row: TrackerIssueRow) -> str:
    crit = f"[{row.criticality.upper()}] " if row.criticality else "[OPEN] "
    issue_txt = row.issue if row.issue else "Issue pending entry"
    parts: list[str] = []
    if row.timeline:
        parts.append(f"Timeline: {row.timeline}")
    if row.responsibility:
        parts.append(f"Resp: {row.responsibility}")
    if row.aging_text:
        parts.append(f"Aging: {row.aging_text}")
    if row.impact:
        parts.append(f"Impact: {row.impact}")
    if row.current_status:
        parts.append(f"Status: {row.current_status}")
    else:
        parts.append("Status: Pending update from site team")
    return f"{crit}{row.site}: {issue_txt} ({' | '.join(parts)})"


def build_tracker_digest_params(
    view: TrackerRecipientView,
    report_date: date,
    chunk: Sequence[TrackerIssueRow],
    part_index: int,
    total_parts: int,
) -> list[str]:
    """Build 4 sanitized single-line Meta template parameters for CEO/Planning GM."""
    role_label = "CEO Issue Brief" if view.role == "ceo" else "GM Planning Roll-Up"
    part_txt = f" (Part {part_index}/{total_parts})" if total_parts > 1 else ""
    p1 = sanitize_meta_param(
        f"{role_label} - {view.recipient_name} | {report_date.isoformat()}{part_txt}",
        max_len=120,
    )
    counts = _summary_counts(view.rows)
    p2 = sanitize_meta_param(
        f"{counts['sites']} Sites | {counts['issues']} Issues | "
        f"High: {counts['high']} | Medium: {counts['medium']} | Incomplete: {counts['incomplete']}",
        max_len=120,
    )
    p3 = sanitize_meta_param(
        " || ".join(_format_issue_line(r) for r in chunk),
        max_len=950,
    )
    pending_sites = [r.site for r in chunk if r.incomplete_fields]
    p4_raw = (
        f"Incomplete status from: {', '.join(dict.fromkeys(pending_sites))}"
        if pending_sites
        else "All issues in this batch have active updates"
    )
    p4 = sanitize_meta_param(p4_raw, max_len=240)
    return [p1, p2, p3, p4]


def build_tracker_chaser_params(
    site_name: str, report_date: date, missing_fields: Sequence[str]
) -> list[str]:
    """Build 3 single-line parameters to nudge a site team with blank tracker fields."""
    return [
        sanitize_meta_param(site_name, max_len=80),
        sanitize_meta_param(report_date.isoformat(), max_len=30),
        sanitize_meta_param(", ".join(missing_fields) or "Current status / Timeline", max_len=160),
    ]


def render_tracker_plaintext(view: TrackerRecipientView, report_date: date) -> str:
    """Render mobile-readable WhatsApp preview for one CEO or Planning GM."""
    role_title = "CEO Briefing" if view.role == "ceo" else "Planning GM Roll-Up"
    counts = _summary_counts(view.rows)
    lines = [
        f"=== {role_title}: {view.recipient_name} ({report_date.isoformat()}) ===",
        f"Sites: {counts['sites']} | Issues: {counts['issues']} | "
        f"High: {counts['high']} | Medium: {counts['medium']} | Incomplete: {counts['incomplete']}",
        "",
    ]
    for row in view.rows:
        lines.append(f"* {_format_issue_line(row)}")
        if view.role == "gm_planning" and row.ceo:
            lines.append(f"  - Assigned CEO: {row.ceo}")
    return "\n".join(lines)


def _crit_pill(crit: str) -> tuple[str, str]:
    if crit == "High":
        return "pill-high", "HIGH"
    if crit == "Medium":
        return "pill-med", "MEDIUM"
    if crit == "Low":
        return "pill-low", "LOW"
    return "pill-open", "OPEN"


def render_tracker_html_board(view: TrackerRecipientView, report_date: date) -> str:
    """Render a print-ready CEO / Planning GM HTML visibility board for the 11 columns."""
    esc = html.escape
    counts = _summary_counts(view.rows)
    role_label: Literal["CEO Executive View", "Planning GM Cross-Site View"] = (
        "CEO Executive View" if view.role == "ceo" else "Planning GM Cross-Site View"
    )
    show_ceo_col = view.role == "gm_planning"
    ceo_th = "<th>CEO</th>" if show_ceo_col else ""

    rows_html: list[str] = []
    for r in view.rows:
        pill_cls, pill_txt = _crit_pill(r.criticality)
        aging_cls = " class=\"aging-hot\"" if (r.aging_days or 0) >= _HIGH_AGING_DAYS else ""
        status_cell = (
            esc(r.current_status)
            if r.current_status
            else '<span class="pending">Pending site update</span>'
        )
        ceo_td = f"<td>{esc(r.ceo or '-')}</td>" if show_ceo_col else ""
        rows_html.append(
            "<tr>"
            f"<td>{esc(r.serial_no)}</td>"
            f"<td><strong>{esc(r.site)}</strong></td>"
            f"<td>{esc(r.issue)}</td>"
            f"<td>{esc(r.timeline or '-')}</td>"
            f"<td>{esc(r.responsibility or '-')}</td>"
            f"<td{aging_cls}>{esc(r.aging_text or '-')}</td>"
            f'<td><span class="pill {pill_cls}">{pill_txt}</span></td>'
            f"<td>{esc(r.impact or '-')}</td>"
            f"<td>{status_cell}</td>"
            f"{ceo_td}"
            "</tr>"
        )

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(view.recipient_name)} - {esc(report_date.isoformat())}</title>
<style>
  @page{{size:A4 landscape;margin:10mm}}
  body{{font-family:system-ui,-apple-system,sans-serif;background:#fff7f2;color:#000000;margin:0;padding:20px;-webkit-print-color-adjust:exact;print-color-adjust:exact}}
  .wrap{{max-width:1180px;margin:0 auto}}
  .hdr{{background:#ff5f04;color:#fff;padding:16px 20px;border-radius:12px;border-top:4px solid #c2410c;margin-bottom:14px}}
  .hdr h1{{margin:0 0 4px;font-size:19px}}
  .sub{{color:#fff0e6;font-size:12px}}
  .kpis{{display:grid;grid-template-columns:repeat(5,minmax(110px,1fr));gap:10px;margin-bottom:14px}}
  .kpi{{background:#fff;border:1px solid #d9d9d9;border-top:3px solid #ff5f04;border-radius:10px;padding:10px 12px}}
  .kpi .lbl{{font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:.04em}}
  .kpi .val{{font-size:20px;font-weight:700;margin-top:3px;color:#c2410c}}
  .table-wrap{{background:#fff;border:1px solid #d9d9d9;border-radius:10px;overflow-x:auto}}
  table{{width:100%;border-collapse:collapse;font-size:12px}}
  th,td{{padding:7px 8px;border-top:1px solid #d9d9d9;text-align:left;vertical-align:top}}
  thead th{{background:#ff5f04;color:#fff;border-top:none;font-size:11px;white-space:nowrap}}
  .pill{{display:inline-block;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:700}}
  .pill-high{{background:#fee2e2;color:#991b1b}}
  .pill-med{{background:#fef3c7;color:#92400e}}
  .pill-low{{background:#dcfce7;color:#166534}}
  .pill-open{{background:#e2e8f0;color:#334155}}
  .aging-hot{{color:#b91c1c;font-weight:700}}
  .pending{{color:#b45309;font-style:italic}}
  @media print{{body{{background:#fff;padding:0}}.hdr{{padding:12px 16px;margin-bottom:10px}}.kpis{{margin-bottom:10px}}th,td{{padding:5px 7px;font-size:11px}}}}
</style>
</head>
<body>
  <div class="wrap">
    <header class="hdr">
      <h1>{esc(view.recipient_name)} &mdash; {esc(role_label)}</h1>
      <div class="sub">As-On Date: {esc(report_date.isoformat())}</div>
    </header>
    <section class="kpis">
      <div class="kpi"><div class="lbl">Sites</div><div class="val">{counts['sites']}</div></div>
      <div class="kpi"><div class="lbl">Total Issues</div><div class="val">{counts['issues']}</div></div>
      <div class="kpi"><div class="lbl">High Criticality</div><div class="val">{counts['high']}</div></div>
      <div class="kpi"><div class="lbl">Medium</div><div class="val">{counts['medium']}</div></div>
      <div class="kpi"><div class="lbl">Incomplete Updates</div><div class="val">{counts['incomplete']}</div></div>
    </section>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>#</th><th>Site</th><th>Issue</th><th>Timeline</th><th>Responsibility</th>
            <th>Aging</th><th>Criticality</th><th>Impact</th><th>Current Status</th>{ceo_th}
          </tr>
        </thead>
        <tbody>{''.join(rows_html)}</tbody>
      </table>
    </div>
    <div style="margin-top:10px;display:flex;justify-content:space-between;font-size:10px;color:#64748b">
      <span>Variqo Consulting LLP &middot; Daily Site Escalation Brief (Auto-aged)</span>
      <span>As on {esc(report_date.isoformat())}</span>
    </div>
  </div>
</body>
</html>
"""
