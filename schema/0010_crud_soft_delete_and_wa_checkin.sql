-- Migration 0010: Append-only soft-delete on site_issue_updates, 1-tap daily site check-ins,
-- and compact interactive wizard payload on whatsapp_sessions (1 row per phone, no chat bloat).

ALTER TABLE site_issue_updates ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1));

CREATE TABLE IF NOT EXISTS site_daily_checkins (
  site_name    TEXT NOT NULL,
  checkin_date TEXT NOT NULL CHECK (length(checkin_date) = 10),
  checked_by   TEXT NOT NULL,
  checked_utc  TEXT NOT NULL,
  PRIMARY KEY (site_name, checkin_date)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_site_daily_checkins_date ON site_daily_checkins (checkin_date, site_name);

ALTER TABLE whatsapp_sessions ADD COLUMN pending_payload_json TEXT NOT NULL DEFAULT '';
