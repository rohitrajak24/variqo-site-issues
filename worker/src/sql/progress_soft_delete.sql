UPDATE site_progress_reports
SET is_current = 0, approval_status = 'deleted', reviewed_by = ?1, reviewed_at = ?2, review_feedback = ?3
WHERE report_id = ?4 AND is_current = 1;
