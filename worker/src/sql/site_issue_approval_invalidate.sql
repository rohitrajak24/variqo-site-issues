UPDATE site_issue_approvals
SET status = 'revoked'
WHERE lower(site_name) = lower(?1) AND approval_date = ?2 AND status = 'approved';
