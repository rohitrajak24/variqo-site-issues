SELECT wamid, report_id, site_name, reviewer_phone, created_at
FROM progress_review_messages
WHERE reviewer_phone = ?1
ORDER BY created_at DESC
LIMIT 1;
