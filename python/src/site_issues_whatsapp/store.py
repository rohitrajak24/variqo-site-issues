"""Append-only SQLite operational store (`whatsapp_ops.sqlite`) for site snapshots & dispatches."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from .db_tx import db_tx

_SCHEMA_SQL = (
    """
    CREATE TABLE IF NOT EXISTS site_daily_snapshots (
        id INTEGER PRIMARY KEY,
        site_id TEXT NOT NULL,
        report_date TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_sha256 TEXT NOT NULL,
        validation_status TEXT NOT NULL CHECK (
            validation_status IN ('ok', 'missing_file', 'missing_today', 'error')
        ),
        issues_json TEXT NOT NULL,
        metrics_json TEXT NOT NULL,
        loaded_utc TEXT NOT NULL,
        UNIQUE(site_id, report_date, file_sha256)
    ) STRICT
    """,
    """
    CREATE TRIGGER IF NOT EXISTS trg_site_daily_snapshots_no_update
    BEFORE UPDATE ON site_daily_snapshots
    BEGIN
        SELECT RAISE(ABORT, 'site_daily_snapshots is append-only');
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS trg_site_daily_snapshots_no_delete
    BEFORE DELETE ON site_daily_snapshots
    BEGIN
        SELECT RAISE(ABORT, 'site_daily_snapshots is append-only');
    END
    """,
    """
    CREATE TABLE IF NOT EXISTS whatsapp_dispatches (
        id INTEGER PRIMARY KEY,
        dispatch_date TEXT NOT NULL,
        dispatch_kind TEXT NOT NULL CHECK (
            dispatch_kind IN ('digest', 'chaser', 'error_alert', 'group_invite')
        ),
        group_id TEXT NOT NULL,
        recipient_key TEXT NOT NULL,
        delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('direct', 'group')),
        template_name TEXT NOT NULL,
        payload_sha256 TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        dry_run INTEGER NOT NULL CHECK (dry_run IN (0, 1)),
        http_status INTEGER,
        meta_message_id TEXT,
        error_detail TEXT,
        dispatched_utc TEXT NOT NULL,
        UNIQUE(dispatch_date, dispatch_kind, group_id, recipient_key, payload_sha256, dry_run)
    ) STRICT
    """,
    """
    CREATE TRIGGER IF NOT EXISTS trg_whatsapp_dispatches_no_update
    BEFORE UPDATE ON whatsapp_dispatches
    BEGIN
        SELECT RAISE(ABORT, 'whatsapp_dispatches is append-only');
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS trg_whatsapp_dispatches_no_delete
    BEFORE DELETE ON whatsapp_dispatches
    BEGIN
        SELECT RAISE(ABORT, 'whatsapp_dispatches is append-only');
    END
    """,
    """
    CREATE TABLE IF NOT EXISTS whatsapp_delivery_receipts (
        id INTEGER PRIMARY KEY,
        meta_message_id TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('sent', 'delivered', 'read', 'failed')),
        event_ts TEXT NOT NULL,
        error_code TEXT,
        raw_json TEXT NOT NULL,
        recorded_utc TEXT NOT NULL,
        UNIQUE(meta_message_id, status, event_ts)
    ) STRICT
    """,
    """
    CREATE TRIGGER IF NOT EXISTS trg_whatsapp_delivery_receipts_no_update
    BEFORE UPDATE ON whatsapp_delivery_receipts
    BEGIN
        SELECT RAISE(ABORT, 'whatsapp_delivery_receipts is append-only');
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS trg_whatsapp_delivery_receipts_no_delete
    BEFORE DELETE ON whatsapp_delivery_receipts
    BEGIN
        SELECT RAISE(ABORT, 'whatsapp_delivery_receipts is append-only');
    END
    """,
)


@dataclass(frozen=True, slots=True)
class SnapshotRow:
    """One stored site daily snapshot."""

    id: int
    site_id: str
    report_date: str
    file_path: str
    file_sha256: str
    validation_status: str
    issues: tuple[dict[str, Any], ...]
    metrics: dict[str, str]
    loaded_utc: str


@dataclass(frozen=True, slots=True)
class SnapshotWrite:
    """Payload for appending a site daily snapshot."""

    site_id: str
    report_date: date
    file_path: str
    file_sha256: str
    validation_status: str
    issues: Sequence[Mapping[str, Any]]
    metrics: Mapping[str, str]
    loaded_utc: str | None = None


@dataclass(frozen=True, slots=True)
class DispatchWrite:
    """Payload for appending a WhatsApp dispatch record."""

    dispatch_date: date
    dispatch_kind: str
    group_id: str
    recipient_key: str
    delivery_mode: str
    template_name: str
    payload_sha256: str
    payload: Mapping[str, Any]
    dry_run: bool
    http_status: int | None = None
    meta_message_id: str | None = None
    error_detail: str | None = None
    dispatched_utc: str | None = None


def utc_now_iso() -> str:
    """Current UTC timestamp in ISO-8601 Z format."""
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def open_store(db_path: Path | str) -> sqlite3.Connection:
    """Open `whatsapp_ops.sqlite` with WAL, recursive triggers, and append-only schema."""
    is_memory = str(db_path) == ":memory:"
    if not is_memory:
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA recursive_triggers = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    if not is_memory:
        conn.execute("PRAGMA journal_mode = WAL")
    with db_tx(conn):
        for stmt in _SCHEMA_SQL:
            conn.execute(stmt)
    return conn


def _row_to_snapshot(row: sqlite3.Row) -> SnapshotRow:
    return SnapshotRow(
        id=int(row["id"]),
        site_id=str(row["site_id"]),
        report_date=str(row["report_date"]),
        file_path=str(row["file_path"]),
        file_sha256=str(row["file_sha256"]),
        validation_status=str(row["validation_status"]),
        issues=tuple(json.loads(str(row["issues_json"]))),
        metrics=dict(json.loads(str(row["metrics_json"]))),
        loaded_utc=str(row["loaded_utc"]),
    )


def record_snapshot(conn: sqlite3.Connection, entry: SnapshotWrite) -> bool:
    """Insert an append-only snapshot; returns True if inserted, False if duplicate."""
    stamp = entry.loaded_utc or utc_now_iso()
    with db_tx(conn):
        cur = conn.execute(
            """
            INSERT INTO site_daily_snapshots (
                site_id, report_date, file_path, file_sha256,
                validation_status, issues_json, metrics_json, loaded_utc
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(site_id, report_date, file_sha256) DO NOTHING
            """,
            (
                entry.site_id,
                entry.report_date.isoformat(),
                entry.file_path,
                entry.file_sha256,
                entry.validation_status,
                json.dumps(list(entry.issues), ensure_ascii=False, sort_keys=True),
                json.dumps(dict(entry.metrics), ensure_ascii=False, sort_keys=True),
                stamp,
            ),
        )
    return cur.rowcount == 1


def latest_snapshot(
    conn: sqlite3.Connection, site_id: str, on_or_before: date
) -> SnapshotRow | None:
    """Return latest snapshot for `site_id` on or before `on_or_before`."""
    row = conn.execute(
        """
        SELECT * FROM site_daily_snapshots
        WHERE site_id = ? AND report_date <= ?
        ORDER BY report_date DESC, id DESC
        LIMIT 1
        """,
        (site_id, on_or_before.isoformat()),
    ).fetchone()
    return None if row is None else _row_to_snapshot(row)


def latest_ok_snapshot(
    conn: sqlite3.Connection, site_id: str, before_date: date
) -> SnapshotRow | None:
    """Return latest `ok` snapshot strictly before `before_date`."""
    row = conn.execute(
        """
        SELECT * FROM site_daily_snapshots
        WHERE site_id = ? AND validation_status = 'ok' AND report_date < ?
        ORDER BY report_date DESC, id DESC
        LIMIT 1
        """,
        (site_id, before_date.isoformat()),
    ).fetchone()
    return None if row is None else _row_to_snapshot(row)


def recent_numeric_values(
    conn: sqlite3.Connection,
    site_id: str,
    metric_key: str,
    before_date: date,
    *,
    days: int = 7,
) -> list[Decimal]:
    """Return recent non-zero `ok` numeric values for anomaly spike detection."""
    since = (before_date - timedelta(days=days)).isoformat()
    rows = conn.execute(
        """
        SELECT metrics_json FROM site_daily_snapshots
        WHERE site_id = ? AND validation_status = 'ok'
          AND report_date >= ? AND report_date < ?
        ORDER BY report_date DESC, id DESC
        """,
        (site_id, since, before_date.isoformat()),
    ).fetchall()
    values: list[Decimal] = []
    for row in rows:
        metrics = json.loads(str(row["metrics_json"]))
        raw_val = metrics.get(metric_key)
        if not raw_val:
            continue
        try:
            dec = Decimal(str(raw_val).replace(",", ""))
        except InvalidOperation:
            continue
        if dec > 0:
            values.append(dec)
    return values


def has_dispatched(
    conn: sqlite3.Connection,
    *,
    dispatch_date: date,
    dispatch_kind: str,
    group_id: str,
    recipient_key: str,
    payload_sha256: str,
    dry_run: bool,
) -> bool:
    """True when an identical successful or recorded dispatch already exists."""
    row = conn.execute(
        """
        SELECT 1 FROM whatsapp_dispatches
        WHERE dispatch_date = ? AND dispatch_kind = ? AND group_id = ?
          AND recipient_key = ? AND payload_sha256 = ? AND dry_run = ?
          AND error_detail IS NULL
        LIMIT 1
        """,
        (
            dispatch_date.isoformat(),
            dispatch_kind,
            group_id,
            recipient_key,
            payload_sha256,
            1 if dry_run else 0,
        ),
    ).fetchone()
    return row is not None


def record_dispatch(conn: sqlite3.Connection, entry: DispatchWrite) -> bool:
    """Append one dispatch attempt; returns True if inserted."""
    stamp = entry.dispatched_utc or utc_now_iso()
    with db_tx(conn):
        cur = conn.execute(
            """
            INSERT INTO whatsapp_dispatches (
                dispatch_date, dispatch_kind, group_id, recipient_key,
                delivery_mode, template_name, payload_sha256, payload_json,
                dry_run, http_status, meta_message_id, error_detail, dispatched_utc
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(dispatch_date, dispatch_kind, group_id, recipient_key, payload_sha256, dry_run)
            DO NOTHING
            """,
            (
                entry.dispatch_date.isoformat(),
                entry.dispatch_kind,
                entry.group_id,
                entry.recipient_key,
                entry.delivery_mode,
                entry.template_name,
                entry.payload_sha256,
                json.dumps(dict(entry.payload), ensure_ascii=False, sort_keys=True),
                1 if entry.dry_run else 0,
                entry.http_status,
                entry.meta_message_id,
                entry.error_detail,
                stamp,
            ),
        )
    return cur.rowcount == 1


def record_receipt(
    conn: sqlite3.Connection,
    *,
    meta_message_id: str,
    recipient_id: str,
    status: str,
    event_ts: str,
    error_code: str | None,
    raw_payload: Mapping[str, Any],
    recorded_utc: str | None = None,
) -> bool:
    """Append one Meta delivery/read receipt webhook event."""
    stamp = recorded_utc or utc_now_iso()
    with db_tx(conn):
        cur = conn.execute(
            """
            INSERT INTO whatsapp_delivery_receipts (
                meta_message_id, recipient_id, status, event_ts,
                error_code, raw_json, recorded_utc
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(meta_message_id, status, event_ts) DO NOTHING
            """,
            (
                meta_message_id,
                recipient_id,
                status,
                event_ts,
                error_code,
                json.dumps(dict(raw_payload), ensure_ascii=False, sort_keys=True),
                stamp,
            ),
        )
    return cur.rowcount == 1


def day_status_report(conn: sqlite3.Connection, report_date: date) -> dict[str, Any]:
    """Summarize snapshots, dispatches, and receipts for a single date."""
    iso = report_date.isoformat()
    snaps = conn.execute(
        """
        SELECT site_id, validation_status, loaded_utc
        FROM site_daily_snapshots
        WHERE report_date = ?
        ORDER BY id DESC
        """,
        (iso,),
    ).fetchall()
    dispatches = conn.execute(
        """
        SELECT dispatch_kind, group_id, recipient_key, dry_run, http_status,
               meta_message_id, error_detail, dispatched_utc
        FROM whatsapp_dispatches
        WHERE dispatch_date = ?
        ORDER BY id ASC
        """,
        (iso,),
    ).fetchall()
    receipt_counts = conn.execute(
        """
        SELECT status, COUNT(*) AS cnt
        FROM whatsapp_delivery_receipts
        GROUP BY status
        """
    ).fetchall()
    return {
        "report_date": iso,
        "snapshots": [dict(r) for r in snaps],
        "dispatches": [dict(r) for r in dispatches],
        "receipt_counts": {str(r["status"]): int(r["cnt"]) for r in receipt_counts},
    }
