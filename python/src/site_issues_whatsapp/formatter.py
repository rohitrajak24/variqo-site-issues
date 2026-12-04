"""Meta WhatsApp Cloud API message formatter, #132018 sanitizer, and CEO HTML board."""

from __future__ import annotations

import hashlib
import html
import json
import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any

from .config import ColumnSpec, GroupConfig, SiteConfig
from .excel_reader import SiteReadResult, ValidationIssue

_SPACE_RUN_RE = re.compile(r"[ \t\r\n]+")
_DEFAULT_MAX_PARAM_LEN = 240


@dataclass(frozen=True, slots=True)
class DocumentAttachment:
    """Optional PDF/document header for Meta Utility templates (`id` or public `url`)."""

    media_id: str | None = None
    url: str | None = None
    filename: str | None = None


@dataclass(frozen=True, slots=True)
class SiteDigestEntry:
    """One site's resolved status and CEO-visible columns for a single executive digest."""

    site: SiteConfig
    columns: tuple[ColumnSpec, ...]
    read_result: SiteReadResult
    last_ok_date: date | None = None
    last_ok_metrics: dict[str, str] | None = None


def sanitize_meta_param(value: str, max_len: int = _DEFAULT_MAX_PARAM_LEN) -> str:
    """Strip newlines/tabs/multi-spaces so Meta Cloud API never rejects with Error #132018."""
    replaced = value.replace("\r\n", " | ").replace("\n", " | ").replace("\r", " | ").replace("\t", " ")
    collapsed = _SPACE_RUN_RE.sub(" ", replaced).strip()
    if not collapsed:
        return "-"
    if len(collapsed) <= max_len:
        return collapsed
    return collapsed[: max(1, max_len - 3)].rstrip() + "..."


def filter_columns_for_audience(
    columns: Sequence[ColumnSpec], audience: str
) -> tuple[ColumnSpec, ...]:
    """Keep only CEO-visible columns and strip internal-only columns for client audiences."""
    out: list[ColumnSpec] = []
    for col in columns:
        if not col.show_to_ceo:
            continue
        if audience == "client_exec" and col.internal_only:
            continue
        out.append(col)
    return tuple(out)


def chunk_sites(
    entries: Sequence[SiteDigestEntry], max_per_message: int
) -> list[tuple[SiteDigestEntry, ...]]:
    """Partition multi-site groups into fixed-size chunks (`Part 1/N`, `Part 2/N`)."""
    size = max(1, max_per_message)
    return [tuple(entries[i : i + size]) for i in range(0, len(entries), size)]


def _status_badge(entry: SiteDigestEntry) -> str:
    res = entry.read_result
    if res.validation_status == "ok":
        raw = res.metrics.get("site_status", "On Track").upper()
        return f"[{raw}]"
    if res.validation_status in ("missing_today", "missing_file"):
        return "[PENDING]"
    return "[VALIDATION HOLD]"


def _format_site_line(entry: SiteDigestEntry, audience: str) -> str:
    cols = filter_columns_for_audience(entry.columns, audience)
    badge = _status_badge(entry)
    res = entry.read_result
    header = f"{entry.site.display_name} ({entry.site.city}) {badge}"
    if res.validation_status != "ok":
        last_dt = entry.last_ok_date or res.last_seen_date
        last_note = f"Last valid: {last_dt.isoformat()}" if last_dt else "No prior update"
        return f"{header}: Update pending ({last_note})"

    parts: list[str] = []
    for col in cols:
        if col.key in ("site_status", "key_blocker", "decision_needed"):
            continue
        val = res.metrics.get(col.key)
        if not val:
            continue
        label = col.header
        if col.unit:
            parts.append(f"{label}: {val} {col.unit}")
        else:
            parts.append(f"{label}: {val}")
    detail = "; ".join(parts) if parts else "Updated"
    return f"{header} - {detail}"


def _overall_banner(entries: Sequence[SiteDigestEntry]) -> str:
    statuses = [entry.read_result.metrics.get("site_status", "") for entry in entries if entry.read_result.validation_status == "ok"]
    pending = sum(1 for entry in entries if entry.read_result.validation_status != "ok")
    if any(s == "Critical" for s in statuses):
        lead = "CRITICAL ATTENTION"
    elif any(s == "Watch" for s in statuses) or pending > 0:
        lead = "WATCH / PENDING"
    else:
        lead = "ALL ON TRACK"
    return f"{lead} ({len(entries) - pending}/{len(entries)} sites updated)"


def _blockers_and_decisions_line(entries: Sequence[SiteDigestEntry]) -> str:
    items: list[str] = []
    for entry in entries:
        res = entry.read_result
        if res.validation_status != "ok":
            continue
        blocker = res.metrics.get("key_blocker", "").strip()
        decision = res.metrics.get("decision_needed", "").strip()
        if blocker and blocker.lower() != "none":
            items.append(f"{entry.site.display_name} Blocker: {blocker}")
        if decision and decision.lower() != "none":
            items.append(f"{entry.site.display_name} Decision: {decision}")
    return " | ".join(items) if items else "None reported"


def build_ceo_digest_params(
    group: GroupConfig,
    report_date: date,
    chunk: Sequence[SiteDigestEntry],
    part_index: int,
    total_parts: int,
) -> list[str]:
    """Build 4 single-line Meta Utility template parameters for the CEO briefing."""
    part_suffix = f" (Part {part_index}/{total_parts})" if total_parts > 1 else ""
    p1_title = sanitize_meta_param(
        f"{group.display_name} | {report_date.isoformat()}{part_suffix}", max_len=120
    )
    p2_banner = sanitize_meta_param(_overall_banner(chunk), max_len=120)
    p3_sites = sanitize_meta_param(
        " || ".join(_format_site_line(e, group.audience) for e in chunk), max_len=900
    )
    p4_actions = sanitize_meta_param(_blockers_and_decisions_line(chunk), max_len=500)
    return [p1_title, p2_banner, p3_sites, p4_actions]


def build_chaser_params(
    site: SiteConfig, report_date: date, last_seen_date: date | None
) -> list[str]:
    """Build 3 single-line parameters for `site_update_chaser_v1`."""
    last_txt = last_seen_date.isoformat() if last_seen_date else "No prior entry"
    return [
        sanitize_meta_param(f"{site.display_name} ({site.city})", max_len=100),
        sanitize_meta_param(report_date.isoformat(), max_len=30),
        sanitize_meta_param(last_txt, max_len=60),
    ]


def build_error_alert_params(
    site: SiteConfig, report_date: date, issues: Sequence[ValidationIssue]
) -> list[str]:
    """Build 3 single-line parameters for `site_validation_alert_v1`."""
    summary = " | ".join(i.message for i in issues[:3]) or "Validation error"
    return [
        sanitize_meta_param(f"{site.display_name} ({site.city})", max_len=100),
        sanitize_meta_param(report_date.isoformat(), max_len=30),
        sanitize_meta_param(summary, max_len=400),
    ]


def build_meta_template_body(
    *,
    delivery_mode: str,
    target_id: str,
    template_name: str,
    language_code: str,
    body_params: Sequence[str],
    document: DocumentAttachment | None = None,
) -> dict[str, Any]:
    """Construct an exact Meta WhatsApp Cloud API `/messages` JSON payload."""
    components: list[dict[str, Any]] = []
    if document is not None and (document.media_id or document.url):
        doc_obj: dict[str, str] = (
            {"id": document.media_id}
            if document.media_id
            else {"link": str(document.url)}
        )
        if document.filename:
            doc_obj["filename"] = document.filename
        components.append(
            {"type": "header", "parameters": [{"type": "document", "document": doc_obj}]}
        )
    components.append(
        {
            "type": "body",
            "parameters": [{"type": "text", "text": p} for p in body_params],
        }
    )
    payload: dict[str, Any] = {
        "messaging_product": "whatsapp",
        "to": target_id,
        "type": "template",
        "template": {
            "name": template_name,
            "language": {"code": language_code},
            "components": components,
        },
    }
    if delivery_mode == "group":
        payload["recipient_type"] = "group"
    return payload


def payload_sha256(payload: dict[str, Any]) -> str:
    """Deterministic SHA-256 over a serialized Meta API payload."""
    encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def render_ceo_plaintext(
    group: GroupConfig, report_date: date, entries: Sequence[SiteDigestEntry]
) -> str:
    """Render a crisp mobile-readable executive digest preview."""
    lines = [
        f"=== {group.display_name} ({report_date.isoformat()}) ===",
        f"Mode: {group.delivery_mode} | Audience: {group.audience} | {_overall_banner(entries)}",
        "",
    ]
    for entry in entries:
        lines.append(f"* {_format_site_line(entry, group.audience)}")
        if entry.read_result.validation_status == "ok":
            blocker = entry.read_result.metrics.get("key_blocker", "").strip()
            decision = entry.read_result.metrics.get("decision_needed", "").strip()
            if blocker and blocker.lower() != "none":
                lines.append(f"  - Blocker: {blocker}")
            if decision and decision.lower() != "none":
                lines.append(f"  - Decision Needed: {decision}")
    return "\n".join(lines)


def _pill_class(entry: SiteDigestEntry) -> tuple[str, str]:
    if entry.read_result.validation_status != "ok":
        return "pill-pending", "PENDING"
    status = entry.read_result.metrics.get("site_status", "On Track")
    if status == "Critical":
        return "pill-critical", "CRITICAL"
    if status == "Watch":
        return "pill-watch", "WATCH"
    return "pill-ok", "ON TRACK"


def render_ceo_html_board(
    group: GroupConfig, report_date: date, entries: Sequence[SiteDigestEntry]
) -> str:
    """Render a self-contained HTML CEO daily visibility board with zero external assets."""
    esc = html.escape
    cards: list[str] = []
    decisions: list[str] = []
    for entry in entries:
        pill_cls, pill_txt = _pill_class(entry)
        res = entry.read_result
        cols = filter_columns_for_audience(entry.columns, group.audience)
        rows_html: list[str] = []
        if res.validation_status == "ok":
            for col in cols:
                if col.key == "site_status":
                    continue
                val = res.metrics.get(col.key, "")
                if not val:
                    continue
                disp = f"{val} {col.unit}" if col.unit else val
                rows_html.append(
                    f"<tr><th>{esc(col.header)}</th><td>{esc(disp)}</td></tr>"
                )
            dec = res.metrics.get("decision_needed", "").strip()
            if dec and dec.lower() != "none":
                decisions.append(f"<li><strong>{esc(entry.site.display_name)}:</strong> {esc(dec)}</li>")
        else:
            last_dt = entry.last_ok_date or res.last_seen_date
            note = f"Last valid update: {last_dt.isoformat()}" if last_dt else "No prior valid update"
            rows_html.append(f"<tr><th>Status</th><td>Update pending ({esc(note)})</td></tr>")
        cards.append(
            f"""
            <section class="card">
              <div class="card-head">
                <div>
                  <h2>{esc(entry.site.display_name)}</h2>
                  <span class="city">{esc(entry.site.city)} &middot; {esc(entry.site.site_id)}</span>
                </div>
                <span class="pill {pill_cls}">{pill_txt}</span>
              </div>
              <table>{''.join(rows_html)}</table>
            </section>
            """
        )

    decisions_block = (
        f'<div class="decisions"><h3>Decisions Needed from CEO</h3><ul>{"".join(decisions)}</ul></div>'
        if decisions
        else ""
    )
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(group.display_name)} - {esc(report_date.isoformat())}</title>
<style>
  body{{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:24px}}
  .wrap{{max-width:920px;margin:0 auto}}
  .hdr{{background:#0f172a;color:#fff;padding:20px 24px;border-radius:12px;margin-bottom:18px}}
  .hdr h1{{margin:0 0 6px;font-size:20px}}
  .sub{{color:#cbd5e1;font-size:13px}}
  .decisions{{background:#fef3c7;border:1px solid #f59e0b;border-radius:10px;padding:14px 18px;margin-bottom:18px}}
  .decisions h3{{margin:0 0 8px;font-size:15px;color:#92400e}}
  .decisions ul{{margin:0;padding-left:18px}}
  .grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px}}
  .card{{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:16px}}
  .card-head{{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:12px}}
  .card-head h2{{margin:0;font-size:16px}}
  .city{{font-size:12px;color:#64748b}}
  .pill{{padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700}}
  .pill-ok{{background:#dcfce7;color:#166534}}
  .pill-watch{{background:#fef9c3;color:#854d0e}}
  .pill-critical{{background:#fee2e2;color:#991b1b}}
  .pill-pending{{background:#e2e8f0;color:#334155}}
  table{{width:100%;border-collapse:collapse;font-size:13px}}
  th,td{{text-align:left;padding:6px 4px;border-top:1px solid #f1f5f9;vertical-align:top}}
  th{{color:#475569;width:44%;font-weight:600}}
</style>
</head>
<body>
  <div class="wrap">
    <header class="hdr">
      <h1>{esc(group.display_name)}</h1>
      <div class="sub">Report Date: {esc(report_date.isoformat())} &middot; {_overall_banner(entries)}</div>
    </header>
    {decisions_block}
    <main class="grid">{''.join(cards)}</main>
  </div>
</body>
</html>
"""
