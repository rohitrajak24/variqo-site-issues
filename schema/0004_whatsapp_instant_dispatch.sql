-- Migration 0004: Instant Web-Save -> Respective CEO WhatsApp routing, outbox & delivery audit.
-- Append-only outbox & delivery events; strict PRIMARY KEY(site_name) prevents cross-CEO site overlap.

CREATE TABLE whatsapp_channels (
  channel_key     TEXT PRIMARY KEY,
  ceo_name        TEXT NOT NULL CHECK (length(trim(ceo_name)) > 0),
  ceo_target      TEXT NOT NULL DEFAULT '',
  cc_targets_json TEXT NOT NULL DEFAULT '[]',
  active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_at      TEXT NOT NULL,
  updated_by      TEXT NOT NULL
) STRICT;

CREATE INDEX idx_whatsapp_channels_active ON whatsapp_channels (active, channel_key);

CREATE TABLE whatsapp_site_routes (
  site_name   TEXT PRIMARY KEY,
  channel_key TEXT NOT NULL REFERENCES whatsapp_channels(channel_key),
  updated_at  TEXT NOT NULL
) STRICT;

CREATE INDEX idx_whatsapp_site_routes_channel ON whatsapp_site_routes (channel_key, site_name);

CREATE TABLE whatsapp_outbox (
  outbox_id            TEXT PRIMARY KEY,
  entry_id             TEXT NOT NULL,
  site_name            TEXT NOT NULL CHECK (length(trim(site_name)) > 0),
  channel_key          TEXT NOT NULL,
  recipient_name       TEXT NOT NULL,
  recipient_role       TEXT NOT NULL CHECK (recipient_role IN ('ceo', 'cc')),
  target               TEXT NOT NULL,
  action_type          TEXT NOT NULL CHECK (action_type IN ('issue_created', 'issue_updated', 'issue_resolved', 'test_ping')),
  message_text         TEXT NOT NULL,
  template_params_json TEXT NOT NULL DEFAULT '[]',
  created_at           TEXT NOT NULL
) STRICT;

CREATE INDEX idx_whatsapp_outbox_created ON whatsapp_outbox (created_at, outbox_id);

CREATE TRIGGER whatsapp_outbox_no_update
BEFORE UPDATE ON whatsapp_outbox
BEGIN
  SELECT RAISE(ABORT, 'append_only: whatsapp_outbox');
END;

CREATE TRIGGER whatsapp_outbox_no_delete
BEFORE DELETE ON whatsapp_outbox
BEGIN
  SELECT RAISE(ABORT, 'append_only: whatsapp_outbox');
END;

CREATE TABLE whatsapp_delivery_events (
  event_id        INTEGER PRIMARY KEY AUTOINCREMENT,
  outbox_id       TEXT NOT NULL REFERENCES whatsapp_outbox(outbox_id),
  status          TEXT NOT NULL CHECK (status IN ('queued', 'sent', 'failed', 'blocked_leak', 'skipped_unconfigured', 'dead_letter')),
  transport       TEXT NOT NULL,
  provider_msg_id TEXT NOT NULL DEFAULT '',
  error_detail    TEXT NOT NULL DEFAULT '',
  occurred_at     TEXT NOT NULL
) STRICT;

CREATE INDEX idx_wa_events_outbox_status ON whatsapp_delivery_events (outbox_id, status, event_id DESC);

CREATE TRIGGER whatsapp_delivery_events_no_update
BEFORE UPDATE ON whatsapp_delivery_events
BEGIN
  SELECT RAISE(ABORT, 'append_only: whatsapp_delivery_events');
END;

CREATE TRIGGER whatsapp_delivery_events_no_delete
BEFORE DELETE ON whatsapp_delivery_events
BEGIN
  SELECT RAISE(ABORT, 'append_only: whatsapp_delivery_events');
END;
