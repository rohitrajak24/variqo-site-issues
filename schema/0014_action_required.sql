-- Migration 0014: optional Action Required field filled by the site team on site issues.
ALTER TABLE site_issue_updates ADD COLUMN action_required TEXT NOT NULL DEFAULT '';
