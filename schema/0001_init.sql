-- Standalone Cloudflare D1 schema for Variqo Daily Site Escalation Issues (variqo-site-issues).
-- Append-only: updates and resolutions insert a new row naming `supersedes` (`entry_id`).

CREATE TABLE team_members (
  email      TEXT PRIMARY KEY,
  name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
  role       TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE site_issue_updates (
  entry_id       TEXT PRIMARY KEY,
  issue_key      TEXT NOT NULL CHECK (length(trim(issue_key)) > 0),
  site_name      TEXT NOT NULL CHECK (length(trim(site_name)) > 0),
  issue          TEXT NOT NULL CHECK (length(trim(issue)) > 0),
  timeline       TEXT CHECK (timeline IS NULL OR length(timeline) = 10),
  responsibility TEXT NOT NULL DEFAULT '',
  opened_on      TEXT NOT NULL CHECK (length(opened_on) = 10),
  criticality    TEXT NOT NULL DEFAULT '' CHECK (criticality IN ('', 'High', 'Medium', 'Low')),
  impact         TEXT NOT NULL DEFAULT '',
  current_status TEXT NOT NULL DEFAULT '',
  ceo_name       TEXT NOT NULL DEFAULT '',
  gm_planning    TEXT NOT NULL DEFAULT '',
  resolved       INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1)),
  supersedes     TEXT UNIQUE REFERENCES site_issue_updates(entry_id),
  entered_by     TEXT NOT NULL,
  entered_utc    TEXT NOT NULL
) STRICT;

CREATE INDEX idx_site_issue_updates_current ON site_issue_updates (resolved, entry_id);
CREATE INDEX idx_site_issue_updates_site ON site_issue_updates (resolved, site_name, entry_id);
CREATE INDEX idx_site_issue_updates_supersedes ON site_issue_updates (supersedes);

CREATE TRIGGER site_issue_updates_no_update
BEFORE UPDATE ON site_issue_updates
BEGIN
  SELECT RAISE(ABORT, 'append_only: site_issue_updates');
END;

CREATE TRIGGER site_issue_updates_no_delete
BEFORE DELETE ON site_issue_updates
BEGIN
  SELECT RAISE(ABORT, 'append_only: site_issue_updates');
END;

CREATE TABLE audit_log (
  audit_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  occurred_at TEXT NOT NULL,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  entry_id    TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE TRIGGER audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'append_only: audit_log');
END;

CREATE TRIGGER audit_log_no_delete
BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'append_only: audit_log');
END;
