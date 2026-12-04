"""CLI entry point: `python -m site_issues_whatsapp <command>`."""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Sequence
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from .config import (
    ConfigError,
    effective_columns_for_site,
    load_routing_config,
    resolve_routing_config_path,
)
from .formatter import SiteDigestEntry, render_ceo_plaintext
from .meta_client import MetaApiError, MetaCloudClient, credentials_from_env
from .service import (
    DigestOptions,
    DispatchOutcome,
    dispatch_ceo_digests,
    dispatch_chasers,
    setup_oba_group,
    validate_all_sites,
)
from .store import day_status_report, open_store
from .template_gen import generate_all_templates
from .tracker_config import load_tracker_config, resolve_tracker_config_path
from .tracker_formatter import render_tracker_plaintext
from .tracker_reader import TrackerReadError
from .tracker_service import (
    TrackerDigestOptions,
    resolve_tracker_file_path,
    run_tracker_chasers,
    run_tracker_digests,
)
from .tracker_template import TrackerSeedRow, generate_tracker_workbook

_IST = timezone(timedelta(hours=5, minutes=30))
_TRACKER_COMMANDS = frozenset({"tracker-init", "tracker-preview", "tracker-send", "tracker-chaser"})
_SAMPLE_TRACKER_ROWS: tuple[TrackerSeedRow, ...] = (
    TrackerSeedRow(
        1, "Site Alpha", "Foundation piling progress slow", "2026-12-11", "Site Lead A",
        "42 days", "High", "Impacts Milestone 2 completion", "10 piles/day vs 25 req/day",
        "CEO West", "GM Planning",
    ),
    TrackerSeedRow(
        2, "Site Beta", "Utility shifting approval pending", "", "Site Lead B",
        "18 days", "Medium", "Delays service road work", "Follow-up meeting scheduled",
        "CEO West", "",
    ),
    TrackerSeedRow(
        3, "Jaipur Corridor", "Extra crew mobilization required", "2026-12-15", "Site Lead C",
        "12 days", "High", "Night shift girder launch", "Mobilization 60% complete",
        "CEO Jaipur", "",
    ),
)


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[3]


def _default_db_path() -> Path:
    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app:
        return Path(local_app) / "variqo-site-issues" / "data" / "whatsapp_ops.sqlite"
    return _repo_root() / "output" / "whatsapp" / "whatsapp_ops.sqlite"


def _ist_today() -> date:
    return datetime.now(_IST).date()


def _say(text: str) -> None:
    enc = sys.stdout.encoding or "utf-8"
    print(text.encode(enc, errors="backslashreplace").decode(enc))


def _add_common_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--config", type=Path, default=None, help="Path to whatsapp_routing.yaml")
    parser.add_argument("--base-dir", type=Path, default=None, help="Base dir for relative excel_path")
    parser.add_argument("--db", type=Path, default=None, help="Path to whatsapp_ops.sqlite")
    parser.add_argument("--date", type=date.fromisoformat, default=None, help="Report date YYYY-MM-DD")


def _add_tracker_flags(parser: argparse.ArgumentParser) -> None:
    _add_common_flags(parser)
    parser.add_argument("--tracker-config", type=Path, default=None, help="Path to tracker routing YAML")
    parser.add_argument("--tracker-file", type=Path, default=None, help="Override tracker .xlsx/.csv path")
    parser.add_argument("--web-json", type=Path, default=None, help="Local JSON snapshot of web site issues")
    parser.add_argument("--api-url", default=None, help="Override Worker API base URL for web site issues")


def build_parser() -> argparse.ArgumentParser:
    """Create CLI parser for WhatsApp daily executive update backend."""
    parser = argparse.ArgumentParser(
        prog="python -m site_issues_whatsapp",
        description="Multi-site Excel -> Official Meta WhatsApp Cloud API backend.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_init = sub.add_parser("init-template", help="Generate locked site-team Excel templates")
    _add_common_flags(p_init)
    p_init.add_argument("--site", default=None, help="Optional single site_id")
    p_init.add_argument("--with-sample-row", action="store_true", help="Seed sample row for today")
    p_init.add_argument("--overwrite", action="store_true", help="Overwrite existing templates")

    _add_common_flags(sub.add_parser("validate", help="Read & validate all site Excels into SQLite"))

    p_chase = sub.add_parser("chaser", help="Send chasers/alerts for missing or invalid sites")
    _add_common_flags(p_chase)
    p_chase.add_argument("--live", action="store_true", help="Actually call Meta Graph API")

    p_dig = sub.add_parser("send-digest", help="Send consolidated CEO briefings for all groups")
    _add_common_flags(p_dig)
    p_dig.add_argument("--group", default=None, help="Optional single group_id")
    p_dig.add_argument("--html-dir", type=Path, default=None, help="Write CEO HTML board previews")
    p_dig.add_argument("--preview", action="store_true", help="Print plaintext CEO digest preview")
    p_dig.add_argument("--live", action="store_true", help="Actually call Meta Graph API")

    p_grp = sub.add_parser("setup-group", help="Create an OBA group and send invite links")
    _add_common_flags(p_grp)
    p_grp.add_argument("--group", required=True, help="Configured group_id in delivery_mode=group")
    p_grp.add_argument("--live", action="store_true", help="Actually call Meta Graph API")

    _add_common_flags(sub.add_parser("status", help="Inspect snapshots & dispatch audit trail"))

    p_tinit = sub.add_parser("tracker-init", help="Generate 11-column Multi-Site Escalation Tracker")
    _add_tracker_flags(p_tinit)
    p_tinit.add_argument("--out", type=Path, default=None, help="Output .xlsx path")
    p_tinit.add_argument("--with-sample-rows", action="store_true", help="Include synthetic sample rows")
    p_tinit.add_argument("--overwrite", action="store_true", help="Overwrite existing workbook")

    p_tprev = sub.add_parser("tracker-preview", help="Preview per-CEO/GM tracker digests & HTML/PDF boards")
    _add_tracker_flags(p_tprev)
    p_tprev.add_argument("--person", default=None, help="Filter to one CEO or Planning GM")
    p_tprev.add_argument("--html-dir", type=Path, default=None, help="Write CEO/GM HTML boards")
    p_tprev.add_argument("--pdf-dir", type=Path, default=None, help="Render 1-page CEO/GM PDFs")
    p_tprev.add_argument("--attach-pdf", action="store_true", help="Include PDF header in digest payload")

    p_tsend = sub.add_parser("tracker-send", help="Send per-CEO/GM tracker digests (dry-run by default)")
    _add_tracker_flags(p_tsend)
    p_tsend.add_argument("--person", default=None, help="Filter to one CEO or Planning GM")
    p_tsend.add_argument("--html-dir", type=Path, default=None, help="Write CEO/GM HTML boards")
    p_tsend.add_argument("--pdf-dir", type=Path, default=None, help="Render 1-page CEO/GM PDFs")
    p_tsend.add_argument("--attach-pdf", action="store_true", help="Upload & attach 1-page PDF to Meta")
    p_tsend.add_argument("--live", action="store_true", help="Actually call Meta Graph API")

    p_tchase = sub.add_parser("tracker-chaser", help="Nudge site teams with incomplete tracker rows")
    _add_tracker_flags(p_tchase)
    p_tchase.add_argument("--live", action="store_true", help="Actually call Meta Graph API")
    return parser


def _print_outcomes(outcomes: Sequence[DispatchOutcome]) -> int:
    failed = 0
    for item in outcomes:
        suffix = f" ({item.error_detail})" if item.error_detail else ""
        msg = f" [{item.meta_message_id}]" if item.meta_message_id else ""
        _say(
            f"{item.dispatch_kind:<11} {item.group_id:<22} -> {item.recipient_key:<16} "
            f"[{item.delivery_mode}] {item.status}{msg}{suffix}"
        )
        if item.status == "failed":
            failed += 1
    return 1 if failed else 0


def _live_client(live: bool, default_api_version: str) -> MetaCloudClient | None:
    if not live:
        return None
    creds = credentials_from_env(os.environ, default_api_version=default_api_version)
    return MetaCloudClient(creds)


def _run_tracker_cli(args: argparse.Namespace, repo: Path, base_dir: Path, db_path: Path, report_date: date) -> int:
    tcfg = load_tracker_config(resolve_tracker_config_path(repo, args.tracker_config))
    if args.command == "tracker-init":
        out = args.out or resolve_tracker_file_path(tcfg, base_dir, args.tracker_file)
        seeds = _SAMPLE_TRACKER_ROWS if args.with_sample_rows else ()
        written = generate_tracker_workbook(
            out,
            sheet_name=tcfg.sheet_name,
            as_on_date=report_date,
            seed_rows=seeds,
            overwrite=args.overwrite,
        )
        _say(f"Tracker workbook ready: {written}")
        return 0

    conn = open_store(db_path)
    try:
        if args.command == "tracker-chaser":
            client = _live_client(bool(args.live), tcfg.meta.api_version)
            outcomes = run_tracker_chasers(
                tcfg,
                conn,
                report_date,
                base_dir=base_dir,
                options=TrackerDigestOptions(
                    client=client,
                    dry_run=not bool(args.live),
                    tracker_override=args.tracker_file,
                    web_json_override=args.web_json,
                    web_api_url_override=args.api_url,
                ),
            )
            return _print_outcomes(outcomes)

        is_live = bool(getattr(args, "live", False))
        client = _live_client(is_live, tcfg.meta.api_version)
        sheet_data, views, outcomes = run_tracker_digests(
            tcfg,
            conn,
            report_date,
            base_dir=base_dir,
            options=TrackerDigestOptions(
                client=client,
                dry_run=not is_live,
                html_out_dir=args.html_dir,
                pdf_out_dir=args.pdf_dir,
                attach_pdf=bool(args.attach_pdf),
                person_filter=args.person,
                tracker_override=args.tracker_file,
                web_json_override=args.web_json,
                web_api_url_override=args.api_url,
            ),
        )
        eff_dt = sheet_data.as_on_date or report_date
        if args.command == "tracker-preview":
            for view in views:
                _say(render_tracker_plaintext(view, eff_dt))
                _say("")
        return _print_outcomes(outcomes)
    finally:
        conn.close()


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint."""
    args = build_parser().parse_args(argv)
    repo = _repo_root()
    base_dir = args.base_dir or repo
    db_path = args.db or _default_db_path()
    report_date: date = args.date or _ist_today()

    try:
        if args.command in _TRACKER_COMMANDS:
            return _run_tracker_cli(args, repo, base_dir, db_path, report_date)

        cfg = load_routing_config(resolve_routing_config_path(repo, args.config))
    except (ConfigError, TrackerReadError, ValueError, MetaApiError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    if args.command == "init-template":
        sample_dt = report_date if args.with_sample_row else None
        for p in generate_all_templates(
            cfg, base_dir, site_id=args.site, sample_date=sample_dt, overwrite=args.overwrite
        ):
            _say(f"Template ready: {p}")
        return 0

    conn = open_store(db_path)
    try:
        if args.command == "validate":
            results = validate_all_sites(cfg, conn, report_date, base_dir=base_dir)
            has_err = False
            for sid, res in results.items():
                _say(f"{sid} ({cfg.sites[sid].city}): {res.validation_status}")
                for iss in res.issues:
                    _say(f"  - [{iss.code}] {iss.message}")
                has_err = has_err or res.validation_status != "ok"
            return 1 if has_err else 0

        if args.command == "status":
            _say(json.dumps(day_status_report(conn, report_date), indent=2))
            return 0

        try:
            client = _live_client(bool(getattr(args, "live", False)), cfg.meta.api_version)
        except MetaApiError as exc:
            print(f"Meta credentials error: {exc}", file=sys.stderr)
            return 2

        dry_run = not bool(getattr(args, "live", False))
        if args.command == "chaser":
            return _print_outcomes(
                dispatch_chasers(cfg, conn, report_date, base_dir=base_dir, client=client, dry_run=dry_run)
            )
        if args.command == "send-digest":
            results = validate_all_sites(cfg, conn, report_date, base_dir=base_dir)
            if args.preview:
                groups = [cfg.groups[args.group]] if args.group else list(cfg.groups.values())
                for grp in groups:
                    entries = [
                        SiteDigestEntry(
                            site=cfg.sites[sid],
                            columns=effective_columns_for_site(cfg, sid),
                            read_result=results[sid],
                        )
                        for sid in grp.sites
                    ]
                    _say(render_ceo_plaintext(grp, report_date, entries))
                    _say("")
            return _print_outcomes(
                dispatch_ceo_digests(
                    cfg,
                    conn,
                    report_date,
                    base_dir=base_dir,
                    options=DigestOptions(
                        client=client,
                        dry_run=dry_run,
                        html_out_dir=args.html_dir,
                        group_filter=args.group,
                        site_results=results,
                    ),
                )
            )
        if args.command == "setup-group":
            info = setup_oba_group(cfg, conn, args.group, report_date, client=client, dry_run=dry_run)
            _say(f"Group {info['group_id']} -> meta_group_id={info['meta_group_id']}")
            _say(f"Invite link: {info['invite_link']}")
            return _print_outcomes(info["invites"])
        return 2
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
