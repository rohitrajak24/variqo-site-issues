-- Append-only insert into client_whatsapp_messages (ignores duplicate Meta webhook retries via wa_message_id).
INSERT OR IGNORE INTO client_whatsapp_messages (
  msg_id, wa_message_id, sender_phone, sender_name, sender_role, channel_key, sites_csv,
  message_type, message_text, media_key, media_name, media_mime,
  forwarded_wa_status, forwarded_email_status, received_at
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
