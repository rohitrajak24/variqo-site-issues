INSERT INTO whatsapp_sessions (phone, last_inbound_utc, pending_action, pending_ref_id, pending_site, pending_payload_json, updated_at)
VALUES (?1, ?2, '', '', '', '', ?2)
ON CONFLICT(phone) DO UPDATE SET
  last_inbound_utc = excluded.last_inbound_utc,
  updated_at = excluded.updated_at;
