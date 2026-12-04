"""Orchestration service for the 11-column Multi-Site Issue & Escalation Tracker."""

from __future__ import annotations

import re
import sqlite3
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from pathlib import Path

from .formatter import DocumentAttachment, build_meta_template_body
from .meta_client import MetaApiError, MetaCloudClient
from .pdf_render import render_html_to_pdf
from .service import DispatchOutcome, DispatchSpec, execute_dispatch
from .store import SnapshotWrite, record_snapshot
from .tracker_config import TrackerRoutingConfig, normalize_person_key, site_owner_ceo_map
from .tracker_formatter import (
    TrackerRecipientView,
    build_tracker_chaser_params,
    build_tracker_digest_params,
    chunk_tracker_rows,
    group_rows_for_executives,
    render_tracker_html_board,
)
from .tracker_reader import TrackerIssueRow, TrackerSheetData, read_tracker_file
from .tracker_merge import MergeResult, merge_tracker_sources
from .tracker_web_client import (
    WebSourceError,
    fetch_web_site_issues,
    load_web_issues_json,
    resolve_web_api_url,
)

_SLUG_RE = re.compile(r"[^a-z0-9]+")


@dataclass(frozen=True, slots=True)
class TrackerDigestOptions:
    """Optional overrides for `run_tracker_digests`."""

    client: MetaCloudClient | None = None
    dry_run: bool = True
    html_out_dir: Path | None = None
    pdf_out_dir: Path | None = None
    attach_pdf: bool = False
    person_filter: str | None = None
    tracker_override: Path | None = None
    web_json_override: Path | None = None
    web_api_url_override: str | None = None
    web_rows_override: Sequence[TrackerIssueRow] | None = None
    web_as_on_override: date | None = None


def _needs_web_source(cfg: TrackerRoutingConfig, opts: TrackerDigestOptions) -> bool:
    return (
        opts.web_rows_override is not None
        or opts.web_json_override is not None
        or any(src == "web" for src in cfg.site_input_sources.values())
    )


def _load_web_rows(
    cfg: TrackerRoutingConfig, opts: TrackerDigestOptions
) -> tuple[date | None, tuple[TrackerIssueRow, ...]]:
    if opts.web_rows_override is not None:
        return opts.web_as_on_override, tuple(opts.web_rows_override)
    if opts.web_json_override is not None:
        return load_web_issues_json(opts.web_json_override)
    api_url = resolve_web_api_url(cfg.web_api_url, override_url=opts.web_api_url_override)
    if not api_url:
        raise WebSourceError(
            "One or more sites use input_source='web', but neither web_api_url, "
            "VARIQO_API_URL, nor --web-json is configured"
        )
    return fetch_web_site_issues(api_url)


def _load_merged_tracker(
    cfg: TrackerRoutingConfig, base_dir: Path, opts: TrackerDigestOptions
) -> MergeResult:
    tracker_path = resolve_tracker_file_path(cfg, base_dir, opts.tracker_override)
    has_web = _needs_web_source(cfg, opts)
    all_web = bool(cfg.site_input_sources) and all(
        src == "web" for src in cfg.site_input_sources.values()
    )
    excel_data: TrackerSheetData | None = None
    if tracker_path.is_file() or not all_web:
        excel_data = read_tracker_file(tracker_path, sheet_name=cfg.sheet_name)

    if not has_web:
        assert excel_data is not None
        return MergeResult(
            sheet_data=excel_data,
            missing_web_sites=(),
            source_by_site={r.site: "excel" for r in excel_data.rows},
        )
    web_as_on, web_rows = _load_web_rows(cfg, opts)
    return merge_tracker_sources(
        excel_data,
        web_rows,
        cfg.site_input_sources,
        web_as_on=opts.web_as_on_override or web_as_on,
    )


def resolve_tracker_file_path(
    cfg: TrackerRoutingConfig, base_dir: Path, override: Path | None = None
) -> Path:
    """Resolve tracker Excel/CSV path relative to `base_dir` unless absolute or overridden."""
    raw = override if override is not None else Path(cfg.tracker_path)
    return raw if raw.is_absolute() else base_dir / raw


def _slug(name: str) -> str:
    return _SLUG_RE.sub("_", name.strip().lower()).strip("_") or "exec"


def _filter_view_for_ceo_isolation(
    cfg: TrackerRoutingConfig, view: TrackerRecipientView
) -> tuple[TrackerRecipientView, list[str]]:
    """Strip any row belonging to another CEO so cross-CEO site data never leaks."""
    if view.role != "ceo":
        return view, []
    entry = cfg.people_directory.get(view.normalized_key)
    owner_map = site_owner_ceo_map(cfg)
    kept: list[TrackerIssueRow] = []
    violations: list[str] = []

    for row in view.rows:
        skey = normalize_person_key(row.site)
        if entry is not None and entry.allowed_sites and skey not in entry.allowed_sites:
            violations.append(
                f"CEO isolation blocked site '{row.site}' (not in allowed_sites for '{view.recipient_name}')"
            )
            continue
        owner = owner_map.get(skey)
        if owner is not None and owner != view.normalized_key:
            violations.append(
                f"CEO isolation blocked site '{row.site}' (owned by another CEO)"
            )
            continue
        kept.append(row)

    filtered = TrackerRecipientView(
        recipient_name=view.recipient_name,
        normalized_key=view.normalized_key,
        role=view.role,
        rows=tuple(kept),
    )
    return filtered, violations


def _check_ceo_payload_leaks(
    cfg: TrackerRoutingConfig, view: TrackerRecipientView, params: Sequence[str]
) -> str | None:
    """Fail-closed check scanning outgoing CEO params for any other CEO's exclusive site name."""
    if view.role != "ceo":
        return None
    other_sites: set[str] = set()
    for entry in cfg.people_directory.values():
        if entry.role == "ceo" and entry.normalized_key != view.normalized_key:
            other_sites.update(entry.allowed_sites)
    if not other_sites:
        return None
    joined = " ".join(params)
    for site_key in sorted(other_sites):
        if re.search(rf"(?i)(?<!\w){re.escape(site_key)}(?!\w)", joined):
            return f"CEO payload leak guard blocked cross-CEO mention of '{site_key}'"
    return None


def _view_targets(
    cfg: TrackerRoutingConfig, view: TrackerRecipientView, part_idx: int
) -> tuple[str | None, list[tuple[str, str]], str | None]:
    entry = cfg.people_directory.get(view.normalized_key)
    if entry is None:
        return None, [], f"Unmapped executive '{view.recipient_name}' in people_directory"
    if entry.delivery_mode == "group":
        if not entry.meta_group_id:
            return (
                "group",
                [],
                f"Executive '{view.recipient_name}' uses delivery_mode='group' with null meta_group_id",
            )
        return "group", [(f"{entry.meta_group_id}#p{part_idx}", entry.meta_group_id)], None

    ordered_phones: list[str] = []
    seen: set[str] = set()
    for contact in (*entry.recipients, *entry.cc_recipients):
        if contact.phone not in seen:
            seen.add(contact.phone)
            ordered_phones.append(contact.phone)
    if entry.include_head_office:
        for contact in cfg.head_office_recipients:
            if contact.phone not in seen:
                seen.add(contact.phone)
                ordered_phones.append(contact.phone)
    if entry.include_site_coordinators:
        for row in view.rows:
            for coord in cfg.site_coordinators.get(normalize_person_key(row.site), ()):
                if coord.phone not in seen:
                    seen.add(coord.phone)
                    ordered_phones.append(coord.phone)

    if view.role == "ceo":
        other_ceo_phones = {
            r.phone
            for other in cfg.people_directory.values()
            if other.role == "ceo" and other.normalized_key != view.normalized_key
            for r in other.recipients
        }
        leak = sorted(seen & other_ceo_phones)
        if leak:
            return (
                "direct",
                [],
                f"Cross-CEO isolation guard blocked outgoing targets {leak} on '{view.recipient_name}'",
            )
    return "direct", [(f"{phone}#p{part_idx}", phone) for phone in ordered_phones], None


def _write_isolated_board(
    html_out_dir: Path, view: TrackerRecipientView, effective_date: date
) -> Path:
    audience_dir = html_out_dir / ("ceo" if view.role == "ceo" else "internal")
    audience_dir.mkdir(parents=True, exist_ok=True)
    board = audience_dir / f"{_slug(view.recipient_name)}_{effective_date.isoformat()}.html"
    board.write_text(render_tracker_html_board(view, effective_date), encoding="utf-8")
    return board


def _render_isolated_artifacts(
    view: TrackerRecipientView, effective_date: date, opts: TrackerDigestOptions
) -> Path | None:
    html_dir = opts.html_out_dir or opts.pdf_out_dir
    if html_dir is None:
        return None
    html_path = _write_isolated_board(html_dir, view, effective_date)
    if opts.pdf_out_dir is None:
        return None
    sub = "ceo" if view.role == "ceo" else "internal"
    pdf_path = opts.pdf_out_dir / sub / f"{_slug(view.recipient_name)}_{effective_date.isoformat()}.pdf"
    return render_html_to_pdf(html_path, pdf_path)


def _resolve_doc_attachment(
    view: TrackerRecipientView,
    pdf_path: Path | None,
    opts: TrackerDigestOptions,
    part_idx: int,
    uploaded_id: str | None,
) -> tuple[DocumentAttachment | None, str | None]:
    if not opts.attach_pdf or pdf_path is None or part_idx != 1:
        return None, uploaded_id
    if opts.dry_run:
        media_id = f"dryrun_media_{_slug(view.recipient_name)}"
        return DocumentAttachment(media_id=media_id, filename=pdf_path.name), media_id
    if uploaded_id is None:
        if opts.client is None:
            raise MetaApiError("Live PDF attachment requires MetaCloudClient")
        uploaded_id = opts.client.upload_media(
            pdf_path.read_bytes(), mime_type="application/pdf", filename=pdf_path.name
        )
    return DocumentAttachment(media_id=uploaded_id, filename=pdf_path.name), uploaded_id


def _dispatch_view(
    cfg: TrackerRoutingConfig,
    conn: sqlite3.Connection,
    view: TrackerRecipientView,
    effective_date: date,
    opts: TrackerDigestOptions,
    *,
    pdf_path: Path | None = None,
) -> list[DispatchOutcome]:
    tpl = (
        cfg.meta.ceo_tracker_digest
        if view.role == "ceo"
        else cfg.meta.gm_tracker_digest
    )
    group_key = f"{view.role}:{view.normalized_key}"
    outcomes: list[DispatchOutcome] = []
    chunks = chunk_tracker_rows(view.rows, cfg.max_issues_per_message)
    uploaded_media_id: str | None = None
    for part_idx, chunk in enumerate(chunks, start=1):
        mode, targets, err = _view_targets(cfg, view, part_idx)
        if err is not None or mode is None:
            outcomes.append(
                DispatchOutcome(
                    "digest",
                    group_key,
                    "unmapped_executive",
                    mode or "direct",
                    tpl,
                    "failed",
                    error_detail=err,
                )
            )
            continue

        params = build_tracker_digest_params(view, effective_date, chunk, part_idx, len(chunks))
        leak_err = _check_ceo_payload_leaks(cfg, view, params)
        if leak_err is not None:
            outcomes.append(
                DispatchOutcome(
                    "digest",
                    group_key,
                    "ceo_isolation_guard",
                    mode,
                    tpl,
                    "failed",
                    error_detail=leak_err,
                )
            )
            continue

        doc, uploaded_media_id = _resolve_doc_attachment(
            view, pdf_path, opts, part_idx, uploaded_media_id
        )
        for recip_key, target_id in targets:
            payload = build_meta_template_body(
                delivery_mode=mode,
                target_id=target_id,
                template_name=tpl,
                language_code=cfg.meta.default_language,
                body_params=params,
                document=doc,
            )
            outcomes.append(
                execute_dispatch(
                    conn,
                    DispatchSpec(
                        dispatch_date=effective_date,
                        dispatch_kind="digest",
                        group_id=group_key,
                        recipient_key=recip_key,
                        delivery_mode=mode,
                        template_name=tpl,
                        payload=payload,
                    ),
                    client=opts.client,
                    dry_run=opts.dry_run,
                )
            )
    return outcomes


def run_tracker_digests(
    cfg: TrackerRoutingConfig,
    conn: sqlite3.Connection,
    report_date: date,
    *,
    base_dir: Path,
    options: TrackerDigestOptions | None = None,
) -> tuple[TrackerSheetData, list[TrackerRecipientView], list[DispatchOutcome]]:
    """Read tracker, isolate CEO slices, render audience-split boards, and dispatch."""
    opts = options or TrackerDigestOptions()
    merged = _load_merged_tracker(cfg, base_dir, opts)
    sheet_data = merged.sheet_data
    effective_date = sheet_data.as_on_date or report_date

    record_snapshot(
        conn,
        SnapshotWrite(
            site_id="TRACKER",
            report_date=effective_date,
            file_path=sheet_data.file_path,
            file_sha256=sheet_data.file_sha256,
            validation_status="ok" if sheet_data.rows else "error",
            issues=[],
            metrics={
                "rows": str(len(sheet_data.rows)),
                "sites": str(len({r.site for r in sheet_data.rows})),
            },
        ),
    )

    all_views = group_rows_for_executives(sheet_data.rows)
    if opts.person_filter:
        wanted = normalize_person_key(opts.person_filter)
        views = [v for v in all_views if v.normalized_key == wanted]
        if not views:
            raise ValueError(f"No tracker rows routed to executive '{opts.person_filter}'")
    else:
        views = all_views

    safe_views: list[TrackerRecipientView] = []
    outcomes: list[DispatchOutcome] = []
    for raw_view in views:
        view, violations = _filter_view_for_ceo_isolation(cfg, raw_view)
        tpl = (
            cfg.meta.ceo_tracker_digest
            if view.role == "ceo"
            else cfg.meta.gm_tracker_digest
        )
        group_key = f"{view.role}:{view.normalized_key}"
        for msg in violations:
            outcomes.append(
                DispatchOutcome(
                    "digest", group_key, "ceo_isolation_guard", "direct", tpl, "failed", error_detail=msg
                )
            )
        if not view.rows:
            continue
        safe_views.append(view)
        pdf_path = _render_isolated_artifacts(view, effective_date, opts)
        outcomes.extend(_dispatch_view(cfg, conn, view, effective_date, opts, pdf_path=pdf_path))

    return sheet_data, safe_views, outcomes


def run_tracker_chasers(
    cfg: TrackerRoutingConfig,
    conn: sqlite3.Connection,
    report_date: date,
    *,
    base_dir: Path,
    client: MetaCloudClient | None = None,
    dry_run: bool = True,
    tracker_override: Path | None = None,
    options: TrackerDigestOptions | None = None,
) -> list[DispatchOutcome]:
    """Ping mapped site coordinators for incomplete tracker rows or missing web submissions."""
    opts = options or TrackerDigestOptions(
        client=client, dry_run=dry_run, tracker_override=tracker_override
    )
    merged = _load_merged_tracker(cfg, base_dir, opts)
    sheet_data = merged.sheet_data
    effective_date = sheet_data.as_on_date or report_date

    missing_by_site: dict[str, list[str]] = {}
    display_by_key: dict[str, str] = {}
    for row in sheet_data.rows:
        if not row.incomplete_fields:
            continue
        skey = normalize_person_key(row.site)
        display_by_key.setdefault(skey, row.site)
        missing_by_site.setdefault(skey, []).extend(row.incomplete_fields)
    for missing_site in merged.missing_web_sites:
        display_by_key.setdefault(missing_site, missing_site)
        missing_by_site.setdefault(missing_site, []).append("No Web Form submission received today")

    outcomes: list[DispatchOutcome] = []
    for skey, fields in missing_by_site.items():
        site_name = display_by_key[skey]
        coords = cfg.site_coordinators.get(skey, ())
        if not coords:
            outcomes.append(
                DispatchOutcome(
                    "chaser",
                    f"tracker_site:{skey}",
                    "unmapped_coordinator",
                    "direct",
                    cfg.meta.site_tracker_chaser,
                    "failed",
                    error_detail=f"No site_coordinators configured for '{site_name}'",
                )
            )
            continue

        unique_fields = list(dict.fromkeys(fields))
        params = build_tracker_chaser_params(site_name, effective_date, unique_fields)
        for coord in coords:
            payload = build_meta_template_body(
                delivery_mode="direct",
                target_id=coord.phone,
                template_name=cfg.meta.site_tracker_chaser,
                language_code=cfg.meta.default_language,
                body_params=params,
            )
            outcomes.append(
                execute_dispatch(
                    conn,
                    DispatchSpec(
                        dispatch_date=effective_date,
                        dispatch_kind="chaser",
                        group_id=f"tracker_site:{skey}",
                        recipient_key=coord.phone,
                        delivery_mode="direct",
                        template_name=cfg.meta.site_tracker_chaser,
                        payload=payload,
                    ),
                    client=opts.client,
                    dry_run=opts.dry_run,
                )
            )
    return outcomes
