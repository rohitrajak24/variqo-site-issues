-- Migration 0009: Partner/ED WhatsApp approval workflow for Daily Site Progress,
-- feedback routing to site teams, batched 11:11 AM CEO/GM dispatch, and 24h free session reuse.

ALTER TABLE site_progress_reports ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE site_progress_reports ADD COLUMN reviewed_by TEXT NOT NULL DEFAULT '';
ALTER TABLE site_progress_reports ADD COLUMN reviewed_at TEXT NOT NULL DEFAULT '';
ALTER TABLE site_progress_reports ADD COLUMN review_feedback TEXT NOT NULL DEFAULT '';
ALTER TABLE site_progress_reports ADD COLUMN dispatched_to_ceo_at TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_progress_approval
  ON site_progress_reports (is_current, approval_status, report_date DESC);

CREATE TABLE IF NOT EXISTS whatsapp_sessions (
  phone TEXT PRIMARY KEY,
  last_inbound_utc TEXT NOT NULL,
  pending_action TEXT NOT NULL DEFAULT '',
  pending_ref_id TEXT NOT NULL DEFAULT '',
  pending_site TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS progress_review_messages (
  wamid TEXT PRIMARY KEY,
  report_id TEXT NOT NULL,
  site_name TEXT NOT NULL,
  reviewer_phone TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
