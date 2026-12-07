INSERT INTO site_progress_reports (
  report_id, site_name, report_date, greeting, plan_month_cr, plan_till_date_cr, achieved_till_date_cr, achieved_day_cr,
  activities_json, remarks, card_r2_key, entered_by, entered_utc, is_current, supersedes
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 1, ?14);
