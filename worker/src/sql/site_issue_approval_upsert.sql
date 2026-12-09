INSERT INTO site_issue_approvals (site_name, approval_date, status, approved_by, approved_by_name, approved_utc, last_sent_utc, last_sent_by)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', '')
ON CONFLICT(site_name, approval_date) DO UPDATE SET
  status = excluded.status,
  approved_by = excluded.approved_by,
  approved_by_name = excluded.approved_by_name,
  approved_utc = excluded.approved_utc,
  last_sent_utc = '',
  last_sent_by = '';
