INSERT INTO whatsapp_sessions (phone, last_inbound_utc, pending_action, pending_ref_id, pending_site, pending_payload_json, updated_at)
VALUES (?1, '', ?2, ?3, ?4, ?5, ?6)
ON CONFLICT(phone) DO UPDATE SET
  pending_action = excluded.pending_action,
  pending_ref_id = excluded.pending_ref_id,
  pending_site = excluded.pending_site,
  pending_payload_json = excluded.pending_payload_json,
  updated_at = excluded.updated_at;
