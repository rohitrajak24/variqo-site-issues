SELECT phone, last_inbound_utc, pending_action, pending_ref_id, pending_site, updated_at
FROM whatsapp_sessions
WHERE phone = ?1
LIMIT 1;
