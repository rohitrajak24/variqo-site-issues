SELECT site_name, approval_date, status, approved_by, approved_by_name, approved_utc, last_sent_utc, last_sent_by
FROM site_issue_approvals
WHERE approval_date = ?1
ORDER BY site_name;
