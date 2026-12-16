UPDATE whatsapp_sessions
SET last_inbound_utc = '', updated_at = ?2
WHERE phone = ?1;
