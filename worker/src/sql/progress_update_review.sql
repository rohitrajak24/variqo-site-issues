UPDATE site_progress_reports
SET approval_status = ?1, reviewed_by = ?2, reviewed_at = ?3, review_feedback = ?4
WHERE report_id = ?5 AND is_current = 1;
