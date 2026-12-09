-- Migration 0012: explicit flag when start/aging date is intentionally left blank.
ALTER TABLE site_issue_updates ADD COLUMN start_date_unset INTEGER NOT NULL DEFAULT 0 CHECK (start_date_unset IN (0, 1));
