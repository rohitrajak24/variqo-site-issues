"""Meta WhatsApp Cloud API webhook verification & delivery receipt parser."""

from __future__ import annotations

import hashlib
import hmac
import sqlite3
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from .store import record_receipt

_ALLOWED_RECEIPT_STATUSES = frozenset({"sent", "delivered", "read", "failed"})


@dataclass(frozen=True, slots=True)
class DeliveryReceipt:
    """One parsed WhatsApp status update event."""

    meta_message_id: str
    recipient_id: str
    status: str
    event_ts: str
    error_code: str | None
    raw: dict[str, Any]


def verify_webhook_challenge(
    mode: str | None,
    verify_token: str | None,
    challenge: str | None,
    *,
    expected_token: str,
) -> str | None:
    """Validate Meta's GET webhook verification handshake; return challenge or None."""
    if mode != "subscribe" or not verify_token or not challenge:
        return None
    if not hmac.compare_digest(verify_token, expected_token):
        return None
    return challenge


def verify_webhook_signature(
    raw_body: bytes, signature_header: str | None, *, app_secret: str
) -> bool:
    """Verify `X-Hub-Signature-256: sha256=<hex>` using constant-time comparison."""
    if not signature_header or not signature_header.startswith("sha256="):
        return False
    expected = "sha256=" + hmac.new(
        app_secret.encode("utf-8"), raw_body, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(signature_header.strip(), expected)


def _extract_error_code(st_obj: Mapping[str, Any]) -> str | None:
    errs = st_obj.get("errors")
    if isinstance(errs, list) and errs and isinstance(errs[0], Mapping):
        code = errs[0].get("code")
        return str(code) if code is not None else None
    return None


def parse_delivery_receipts(payload: Mapping[str, Any]) -> list[DeliveryReceipt]:
    """Extract `sent` / `delivered` / `read` / `failed` statuses from a Meta webhook body."""
    receipts: list[DeliveryReceipt] = []
    entries = payload.get("entry")
    if not isinstance(entries, list):
        return receipts

    for entry in entries:
        if not isinstance(entry, Mapping):
            continue
        changes = entry.get("changes")
        if not isinstance(changes, list):
            continue
        for change in changes:
            if not isinstance(change, Mapping):
                continue
            value = change.get("value")
            if not isinstance(value, Mapping):
                continue
            statuses = value.get("statuses")
            if not isinstance(statuses, list):
                continue
            for st_obj in statuses:
                if not isinstance(st_obj, Mapping):
                    continue
                status = str(st_obj.get("status", "")).strip().lower()
                msg_id = str(st_obj.get("id", "")).strip()
                recip = str(st_obj.get("recipient_id", "")).strip()
                ts = str(st_obj.get("timestamp", "")).strip()
                if status not in _ALLOWED_RECEIPT_STATUSES or not msg_id or not recip or not ts:
                    continue
                receipts.append(
                    DeliveryReceipt(
                        meta_message_id=msg_id,
                        recipient_id=recip,
                        status=status,
                        event_ts=ts,
                        error_code=_extract_error_code(st_obj),
                        raw=dict(st_obj),
                    )
                )
    return receipts


def ingest_webhook_payload(
    conn: sqlite3.Connection,
    payload: Mapping[str, Any],
    *,
    now_utc: str | None = None,
) -> int:
    """Persist all valid delivery receipts from a Meta webhook payload; returns inserted count."""
    inserted = 0
    for receipt in parse_delivery_receipts(payload):
        if record_receipt(
            conn,
            meta_message_id=receipt.meta_message_id,
            recipient_id=receipt.recipient_id,
            status=receipt.status,
            event_ts=receipt.event_ts,
            error_code=receipt.error_code,
            raw_payload=receipt.raw,
            recorded_utc=now_utc,
        ):
            inserted += 1
    return inserted
