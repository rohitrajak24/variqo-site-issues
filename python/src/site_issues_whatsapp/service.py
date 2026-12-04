"""End-to-end daily orchestration for multi-site validation, chasers & CEO digests."""

from __future__ import annotations

import sqlite3
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

from .config import (
    GroupConfig,
    SiteConfig,
    WhatsAppRoutingConfig,
    effective_columns_for_site,
)
from .excel_reader import SiteReadResult, read_and_validate_site
from .formatter import (
    SiteDigestEntry,
    build_ceo_digest_params,
    build_chaser_params,
    build_error_alert_params,
    build_meta_template_body,
    chunk_sites,
    payload_sha256,
    render_ceo_html_board,
    sanitize_meta_param,
)
from .meta_client import MetaApiError, MetaCloudClient
from .store import (
    DispatchWrite,
    SnapshotWrite,
    has_dispatched,
    latest_ok_snapshot,
    recent_numeric_values,
    record_dispatch,
    record_snapshot,
)


@dataclass(frozen=True, slots=True)
class DispatchSpec:
    """Parameters describing a single WhatsApp dispatch attempt."""

    dispatch_date: date
    dispatch_kind: str
    group_id: str
    recipient_key: str
    delivery_mode: str
    template_name: str
    payload: dict[str, Any]


@dataclass(frozen=True, slots=True)
class DigestOptions:
    """Optional overrides for `dispatch_ceo_digests`."""

    client: MetaCloudClient | None = None
    dry_run: bool = True
    html_out_dir: Path | None = None
    group_filter: str | None = None
    site_results: dict[str, SiteReadResult] | None = None


@dataclass(frozen=True, slots=True)
class DispatchOutcome:
    """Result of one planned or executed WhatsApp message dispatch."""

    dispatch_kind: str
    group_id: str
    recipient_key: str
    delivery_mode: str
    template_name: str
    status: str  # "dry_run" | "sent" | "skipped_duplicate" | "failed"
    meta_message_id: str | None = None
    error_detail: str | None = None


def resolve_site_excel_path(site: SiteConfig, base_dir: Path) -> Path:
    """Resolve relative `excel_path` under `base_dir` while honoring absolute paths."""
    raw = Path(site.excel_path)
    return raw if raw.is_absolute() else base_dir / raw


def validate_all_sites(
    cfg: WhatsAppRoutingConfig,
    conn: sqlite3.Connection,
    report_date: date,
    *,
    base_dir: Path,
) -> dict[str, SiteReadResult]:
    """Read, validate, and append-only snapshot all configured sites (quarantined per site)."""
    results: dict[str, SiteReadResult] = {}
    for site_id, site in cfg.sites.items():
        cols = effective_columns_for_site(cfg, site_id)
        history: dict[str, Sequence[Decimal]] = {
            col.key: recent_numeric_values(conn, site_id, col.key, report_date, days=7)
            for col in cols
            if col.kind == "number" and col.max_spike_factor is not None
        }
        wb_path = resolve_site_excel_path(site, base_dir)
        res = read_and_validate_site(
            site, cols, report_date, wb_path, history_by_key=history
        )
        record_snapshot(
            conn,
            SnapshotWrite(
                site_id=site_id,
                report_date=report_date,
                file_path=res.file_path,
                file_sha256=res.file_sha256,
                validation_status=res.validation_status,
                issues=[i.to_dict() for i in res.issues],
                metrics=res.metrics,
            ),
        )
        results[site_id] = res
    return results


def execute_dispatch(
    conn: sqlite3.Connection,
    spec: DispatchSpec,
    *,
    client: MetaCloudClient | None,
    dry_run: bool,
) -> DispatchOutcome:
    digest = payload_sha256(spec.payload)
    if has_dispatched(
        conn,
        dispatch_date=spec.dispatch_date,
        dispatch_kind=spec.dispatch_kind,
        group_id=spec.group_id,
        recipient_key=spec.recipient_key,
        payload_sha256=digest,
        dry_run=dry_run,
    ):
        return DispatchOutcome(
            spec.dispatch_kind,
            spec.group_id,
            spec.recipient_key,
            spec.delivery_mode,
            spec.template_name,
            "skipped_duplicate",
        )

    if dry_run:
        record_dispatch(
            conn,
            DispatchWrite(
                dispatch_date=spec.dispatch_date,
                dispatch_kind=spec.dispatch_kind,
                group_id=spec.group_id,
                recipient_key=spec.recipient_key,
                delivery_mode=spec.delivery_mode,
                template_name=spec.template_name,
                payload_sha256=digest,
                payload=spec.payload,
                dry_run=True,
            ),
        )
        return DispatchOutcome(
            spec.dispatch_kind,
            spec.group_id,
            spec.recipient_key,
            spec.delivery_mode,
            spec.template_name,
            "dry_run",
        )

    if client is None:
        raise MetaApiError("Live dispatch requested without a configured MetaCloudClient")

    try:
        res = client.send_payload(spec.payload)
        http_status: int | None = res.http_status
        msg_id = res.meta_message_id
        err = res.error_detail
        ok = res.ok
    except MetaApiError as exc:
        http_status = exc.status_code
        msg_id = None
        err = str(exc)
        ok = False

    record_dispatch(
        conn,
        DispatchWrite(
            dispatch_date=spec.dispatch_date,
            dispatch_kind=spec.dispatch_kind,
            group_id=spec.group_id,
            recipient_key=spec.recipient_key,
            delivery_mode=spec.delivery_mode,
            template_name=spec.template_name,
            payload_sha256=digest,
            payload=spec.payload,
            dry_run=False,
            http_status=http_status,
            meta_message_id=msg_id,
            error_detail=err,
        ),
    )
    return DispatchOutcome(
        spec.dispatch_kind,
        spec.group_id,
        spec.recipient_key,
        spec.delivery_mode,
        spec.template_name,
        "sent" if ok else "failed",
        meta_message_id=msg_id,
        error_detail=err,
    )


def dispatch_chasers(
    cfg: WhatsAppRoutingConfig,
    conn: sqlite3.Connection,
    report_date: date,
    *,
    base_dir: Path,
    client: MetaCloudClient | None = None,
    dry_run: bool = True,
    site_results: dict[str, SiteReadResult] | None = None,
) -> list[DispatchOutcome]:
    """Ping only site coordinators whose workbook is missing, stale, or failed validation."""
    results = site_results or validate_all_sites(cfg, conn, report_date, base_dir=base_dir)
    outcomes: list[DispatchOutcome] = []
    for site_id, res in results.items():
        if res.validation_status == "ok":
            continue
        site = cfg.sites[site_id]
        if res.validation_status in ("missing_file", "missing_today"):
            kind = "chaser"
            tpl = cfg.meta.site_chaser
            last_ok = latest_ok_snapshot(conn, site_id, report_date)
            last_dt = res.last_seen_date or (
                date.fromisoformat(last_ok.report_date) if last_ok else None
            )
            params = build_chaser_params(site, report_date, last_dt)
        else:
            kind = "error_alert"
            tpl = cfg.meta.site_error
            params = build_error_alert_params(site, report_date, res.issues)

        for coord in site.coordinators:
            payload = build_meta_template_body(
                delivery_mode="direct",
                target_id=coord.phone,
                template_name=tpl,
                language_code=cfg.meta.default_language,
                body_params=params,
            )
            outcomes.append(
                execute_dispatch(
                    conn,
                    DispatchSpec(
                        dispatch_date=report_date,
                        dispatch_kind=kind,
                        group_id=f"site:{site_id}",
                        recipient_key=coord.phone,
                        delivery_mode="direct",
                        template_name=tpl,
                        payload=payload,
                    ),
                    client=client,
                    dry_run=dry_run,
                )
            )
    return outcomes


def _group_entries(
    cfg: WhatsAppRoutingConfig,
    conn: sqlite3.Connection,
    group: GroupConfig,
    report_date: date,
    results: dict[str, SiteReadResult],
) -> list[SiteDigestEntry]:
    entries: list[SiteDigestEntry] = []
    for site_id in group.sites:
        prev = latest_ok_snapshot(conn, site_id, report_date)
        entries.append(
            SiteDigestEntry(
                site=cfg.sites[site_id],
                columns=effective_columns_for_site(cfg, site_id),
                read_result=results[site_id],
                last_ok_date=date.fromisoformat(prev.report_date) if prev else None,
                last_ok_metrics=prev.metrics if prev else None,
            )
        )
    return entries


def dispatch_ceo_digests(
    cfg: WhatsAppRoutingConfig,
    conn: sqlite3.Connection,
    report_date: date,
    *,
    base_dir: Path,
    options: DigestOptions | None = None,
) -> list[DispatchOutcome]:
    """Build & dispatch consolidated CEO briefings for all (or one) configured groups."""
    opts = options or DigestOptions()
    results = opts.site_results or validate_all_sites(cfg, conn, report_date, base_dir=base_dir)
    if opts.group_filter and opts.group_filter not in cfg.groups:
        raise ValueError(f"Unknown group '{opts.group_filter}'")
    target_groups = (
        [cfg.groups[opts.group_filter]] if opts.group_filter else list(cfg.groups.values())
    )
    outcomes: list[DispatchOutcome] = []

    for group in target_groups:
        entries = _group_entries(cfg, conn, group, report_date, results)
        if opts.html_out_dir is not None:
            opts.html_out_dir.mkdir(parents=True, exist_ok=True)
            board_path = opts.html_out_dir / f"{group.group_id}_{report_date.isoformat()}.html"
            board_path.write_text(render_ceo_html_board(group, report_date, entries), encoding="utf-8")

        chunks = chunk_sites(entries, group.max_sites_per_message)
        total_parts = len(chunks)
        for part_idx, chunk in enumerate(chunks, start=1):
            params = build_ceo_digest_params(group, report_date, chunk, part_idx, total_parts)
            if group.delivery_mode == "group":
                if not group.meta_group_id:
                    outcomes.append(
                        DispatchOutcome(
                            "digest",
                            group.group_id,
                            "unprovisioned_group",
                            "group",
                            cfg.meta.ceo_digest,
                            "failed",
                            error_detail=(
                                f"Group '{group.group_id}' has delivery_mode='group' but "
                                "meta_group_id is null; run setup-group first"
                            ),
                        )
                    )
                    continue
                targets = [(f"{group.meta_group_id}#p{part_idx}", group.meta_group_id)]
            else:
                targets = [(f"{r.phone}#p{part_idx}", r.phone) for r in group.recipients]

            for recip_key, target_id in targets:
                payload = build_meta_template_body(
                    delivery_mode=group.delivery_mode,
                    target_id=target_id,
                    template_name=cfg.meta.ceo_digest,
                    language_code=cfg.meta.default_language,
                    body_params=params,
                )
                outcomes.append(
                    execute_dispatch(
                        conn,
                        DispatchSpec(
                            dispatch_date=report_date,
                            dispatch_kind="digest",
                            group_id=group.group_id,
                            recipient_key=recip_key,
                            delivery_mode=group.delivery_mode,
                            template_name=cfg.meta.ceo_digest,
                            payload=payload,
                        ),
                        client=opts.client,
                        dry_run=opts.dry_run,
                    )
                )
    return outcomes


def setup_oba_group(
    cfg: WhatsAppRoutingConfig,
    conn: sqlite3.Connection,
    group_id: str,
    report_date: date,
    *,
    client: MetaCloudClient | None = None,
    dry_run: bool = True,
) -> dict[str, Any]:
    """Provision an invite-only Meta OBA group and dispatch join links to <= 7 humans."""
    if group_id not in cfg.groups:
        raise ValueError(f"Unknown group '{group_id}'")
    group = cfg.groups[group_id]
    if group.delivery_mode != "group":
        raise ValueError(f"Group '{group_id}' is in '{group.delivery_mode}' mode, not 'group'")

    if dry_run:
        meta_group_id = group.meta_group_id or f"dryrun_{group.group_id}"
        invite_link = f"https://chat.whatsapp.com/DRYRUN_{group.group_id.upper()}"
    else:
        if client is None:
            raise MetaApiError("Live setup-group requires MetaCloudClient")
        meta_group_id, invite_link = client.create_oba_group(
            sanitize_meta_param(group.display_name, max_len=100),
            sanitize_meta_param(f"Daily executive site updates ({', '.join(group.sites)})", max_len=200),
        )

    invite_outcomes: list[DispatchOutcome] = []
    params = [
        sanitize_meta_param(group.display_name, max_len=100),
        sanitize_meta_param(invite_link, max_len=180),
    ]
    for recip in group.recipients:
        payload = build_meta_template_body(
            delivery_mode="direct",
            target_id=recip.phone,
            template_name=cfg.meta.group_invite,
            language_code=cfg.meta.default_language,
            body_params=params,
        )
        invite_outcomes.append(
            execute_dispatch(
                conn,
                DispatchSpec(
                    dispatch_date=report_date,
                    dispatch_kind="group_invite",
                    group_id=group.group_id,
                    recipient_key=recip.phone,
                    delivery_mode="direct",
                    template_name=cfg.meta.group_invite,
                    payload=payload,
                ),
                client=client,
                dry_run=dry_run,
            )
        )

    return {
        "group_id": group.group_id,
        "meta_group_id": meta_group_id,
        "invite_link": invite_link,
        "invites": invite_outcomes,
    }
