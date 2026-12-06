-- Migration 0006: 09:30 / 10:00 / 11:11 IST workflow, member WhatsApp phones, leadership holdback,
-- universal file attachments, editor actor index, and append-only incoming client WhatsApp messages.

ALTER TABLE team_members ADD COLUMN whatsapp_phone TEXT NOT NULL DEFAULT '';

ALTER TABLE site_issue_updates ADD COLUMN client_hold INTEGER NOT NULL DEFAULT 0 CHECK (client_hold IN (0, 1));
ALTER TABLE site_issue_updates ADD COLUMN attachment_name TEXT NOT NULL DEFAULT '';
ALTER TABLE site_issue_updates ADD COLUMN attachment_mime TEXT NOT NULL DEFAULT '';

ALTER TABLE site_issue_photos ADD COLUMN original_name TEXT NOT NULL DEFAULT '';

CREATE INDEX idx_site_issue_updates_actor ON site_issue_updates (entered_by, resolved, entry_id);

CREATE TABLE client_whatsapp_messages (
  msg_id                 TEXT PRIMARY KEY,
  wa_message_id          TEXT UNIQUE,
  sender_phone           TEXT NOT NULL,
  sender_name            TEXT NOT NULL DEFAULT '',
  sender_role            TEXT NOT NULL CHECK (sender_role IN ('ceo', 'gm', 'unknown')),
  channel_key            TEXT NOT NULL DEFAULT '',
  sites_csv              TEXT NOT NULL DEFAULT '',
  message_type           TEXT NOT NULL DEFAULT 'text',
  message_text           TEXT NOT NULL DEFAULT '',
  media_key              TEXT NOT NULL DEFAULT '',
  media_name             TEXT NOT NULL DEFAULT '',
  media_mime             TEXT NOT NULL DEFAULT '',
  forwarded_wa_status    TEXT NOT NULL DEFAULT '',
  forwarded_email_status TEXT NOT NULL DEFAULT '',
  received_at            TEXT NOT NULL
) STRICT;

CREATE INDEX idx_client_wa_msgs_recent ON client_whatsapp_messages (received_at DESC, msg_id);

CREATE TRIGGER client_whatsapp_messages_no_update
BEFORE UPDATE ON client_whatsapp_messages
BEGIN
  SELECT RAISE(ABORT, 'append_only: client_whatsapp_messages');
END;

CREATE TRIGGER client_whatsapp_messages_no_delete
BEFORE DELETE ON client_whatsapp_messages
BEGIN
  SELECT RAISE(ABORT, 'append_only: client_whatsapp_messages');
END;
