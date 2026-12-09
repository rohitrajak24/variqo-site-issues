-- Migration 0011: Site-level daily approval state (Prasoon Sir / Vinay Sir only) and manual PDF dispatch tracking.
CREATE TABLE IF NOT EXISTS site_issue_approvals (
  site_name        TEXT NOT NULL,
  approval_date    TEXT NOT NULL CHECK (length(approval_date) = 10),
  status           TEXT NOT NULL CHECK (status IN ('approved', 'revoked')),
  approved_by      TEXT NOT NULL,
  approved_by_name TEXT NOT NULL,
  approved_utc     TEXT NOT NULL,
  last_sent_utc    TEXT NOT NULL DEFAULT '',
  last_sent_by     TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (site_name, approval_date)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_site_issue_approvals_date
  ON site_issue_approvals (approval_date, status, site_name);
