-- Check whether an inbound Meta wa_message_id has already been persisted.
SELECT msg_id FROM client_whatsapp_messages WHERE wa_message_id = ?1 LIMIT 1;
