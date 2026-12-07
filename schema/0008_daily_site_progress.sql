-- Additive Daily Site Progress reports table (append-only via is_current + supersedes).
CREATE TABLE IF NOT EXISTS site_progress_reports (
  report_id TEXT PRIMARY KEY,
  site_name TEXT NOT NULL,
  report_date TEXT NOT NULL,
  greeting TEXT NOT NULL DEFAULT 'Jai Suraksha, Jai Gunvatta',
  plan_month_cr REAL NOT NULL DEFAULT 0,
  plan_till_date_cr REAL NOT NULL DEFAULT 0,
  achieved_till_date_cr REAL NOT NULL DEFAULT 0,
  achieved_day_cr REAL NOT NULL DEFAULT 0,
  activities_json TEXT NOT NULL DEFAULT '[]',
  remarks TEXT NOT NULL DEFAULT '',
  card_r2_key TEXT NOT NULL DEFAULT '',
  entered_by TEXT NOT NULL,
  entered_utc TEXT NOT NULL,
  is_current INTEGER NOT NULL DEFAULT 1,
  supersedes TEXT
);

CREATE INDEX IF NOT EXISTS idx_progress_current ON site_progress_reports (is_current, report_date DESC, entered_utc DESC);
CREATE INDEX IF NOT EXISTS idx_progress_site_lower_date ON site_progress_reports (LOWER(site_name), report_date, is_current);
