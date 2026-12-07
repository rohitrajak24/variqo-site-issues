SELECT report_id, approval_status, reviewed_by
FROM site_progress_reports
WHERE LOWER(site_name) = LOWER(?1) AND report_date = ?2 AND is_current = 1
LIMIT 1;
