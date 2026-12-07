SELECT wamid, report_id, site_name, reviewer_phone, created_at
FROM progress_review_messages
WHERE wamid = ?1
LIMIT 1;
