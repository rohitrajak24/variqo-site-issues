-- Indexed recent incoming client WhatsApp messages in reverse chronological order.
SELECT msg_id, wa_message_id, sender_phone, sender_name, sender_role, channel_key, sites_csv,
       message_type, message_text, media_key, media_name, media_mime,
       forwarded_wa_status, forwarded_email_status, received_at
FROM client_whatsapp_messages
WHERE received_at > ?1
ORDER BY received_at DESC, msg_id ASC
LIMIT ?2
