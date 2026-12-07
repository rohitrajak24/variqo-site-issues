SELECT dispatch_id, scope_key, scope_label
FROM daily_brief_dispatches
WHERE provider_msg_id = ?1
LIMIT 1;
