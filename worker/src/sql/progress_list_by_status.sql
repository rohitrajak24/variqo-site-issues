SELECT report_id, site_name, report_date, greeting, plan_month_cr, plan_till_date_cr, achieved_till_date_cr, achieved_day_cr, activities_json, remarks, card_r2_key, entered_by, entered_utc, is_current, supersedes, approval_status, reviewed_by, reviewed_at, review_feedback, dispatched_to_ceo_at
FROM site_progress_reports
WHERE is_current = 1 AND approval_status = ?1
ORDER BY report_date DESC, entered_utc DESC
LIMIT 100;
