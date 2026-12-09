SELECT site_name, approval_date, status, approved_by, approved_by_name, approved_utc, last_sent_utc, last_sent_by
FROM site_issue_approvals
WHERE lower(site_name) = lower(?1) AND approval_date = ?2
LIMIT 1;
