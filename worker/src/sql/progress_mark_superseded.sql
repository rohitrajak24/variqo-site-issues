UPDATE site_progress_reports
SET is_current = 0
WHERE report_id = ?1 AND is_current = 1;
