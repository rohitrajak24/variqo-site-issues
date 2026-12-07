UPDATE site_progress_reports
SET dispatched_to_ceo_at = ?1
WHERE report_id = ?2 AND is_current = 1;
