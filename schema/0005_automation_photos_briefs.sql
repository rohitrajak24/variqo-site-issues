-- Migration 0005: 1-tap site photos, CEO email routing, automation run log, and 10:30 AM brief dispatches.

ALTER TABLE site_issue_updates ADD COLUMN photo_key TEXT NOT NULL DEFAULT '';
ALTER TABLE whatsapp_channels ADD COLUMN ceo_email TEXT NOT NULL DEFAULT '';

CREATE TABLE site_issue_photos (
  photo_key    TEXT PRIMARY KEY,
  site_name    TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL CHECK (length(trim(content_type)) > 0),
  byte_size    INTEGER NOT NULL CHECK (byte_size > 0),
  uploaded_by  TEXT NOT NULL,
  uploaded_at  TEXT NOT NULL
) STRICT;

CREATE TRIGGER site_issue_photos_no_update
BEFORE UPDATE ON site_issue_photos
BEGIN
  SELECT RAISE(ABORT, 'append_only: site_issue_photos');
END;

CREATE TRIGGER site_issue_photos_no_delete
BEFORE DELETE ON site_issue_photos
BEGIN
  SELECT RAISE(ABORT, 'append_only: site_issue_photos');
END;

CREATE TABLE automation_runs (
  run_id         TEXT PRIMARY KEY,
  run_type       TEXT NOT NULL CHECK (run_type IN ('site_nudge', 'leadership_digest', 'daily_client_brief')),
  as_on          TEXT NOT NULL CHECK (length(as_on) = 10),
  trigger_source TEXT NOT NULL CHECK (trigger_source IN ('cron', 'manual')),
  status         TEXT NOT NULL CHECK (status IN ('completed', 'partial', 'failed')),
  summary_json   TEXT NOT NULL DEFAULT '{}',
  created_at     TEXT NOT NULL
) STRICT;

CREATE INDEX idx_automation_runs_recent ON automation_runs (created_at DESC, run_id);

CREATE TRIGGER automation_runs_no_update
BEFORE UPDATE ON automation_runs
BEGIN
  SELECT RAISE(ABORT, 'append_only: automation_runs');
END;

CREATE TRIGGER automation_runs_no_delete
BEFORE DELETE ON automation_runs
BEGIN
  SELECT RAISE(ABORT, 'append_only: automation_runs');
END;

CREATE TABLE daily_brief_dispatches (
  dispatch_id     TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES automation_runs(run_id),
  as_on           TEXT NOT NULL CHECK (length(as_on) = 10),
  scope_key       TEXT NOT NULL,
  scope_label     TEXT NOT NULL,
  recipient_name  TEXT NOT NULL,
  channel         TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email')),
  target          TEXT NOT NULL,
  pdf_r2_key      TEXT NOT NULL DEFAULT '',
  issue_count     INTEGER NOT NULL DEFAULT 0,
  high_count      INTEGER NOT NULL DEFAULT 0,
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('queued', 'sent', 'failed', 'skipped_unconfigured', 'blocked_leak')),
  transport       TEXT NOT NULL,
  provider_msg_id TEXT NOT NULL DEFAULT '',
  error_detail    TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL
) STRICT;

CREATE INDEX idx_daily_brief_dispatches_recent ON daily_brief_dispatches (created_at DESC, dispatch_id);

CREATE TRIGGER daily_brief_dispatches_no_update
BEFORE UPDATE ON daily_brief_dispatches
BEGIN
  SELECT RAISE(ABORT, 'append_only: daily_brief_dispatches');
END;

CREATE TRIGGER daily_brief_dispatches_no_delete
BEFORE DELETE ON daily_brief_dispatches
BEGIN
  SELECT RAISE(ABORT, 'append_only: daily_brief_dispatches');
END;
