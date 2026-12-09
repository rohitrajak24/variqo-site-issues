UPDATE site_issue_approvals
SET last_sent_utc = ?1, last_sent_by = ?2
WHERE lower(site_name) = lower(?3) AND approval_date = ?4;
