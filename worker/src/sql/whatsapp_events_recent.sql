-- Recent WhatsApp delivery events joined to outbox context in reverse chronological order.
SELECT e.event_id, e.outbox_id, e.status, e.transport, e.provider_msg_id, e.error_detail, e.occurred_at,
       o.site_name, o.channel_key, o.recipient_name, o.recipient_role, o.target, o.action_type, o.message_text
FROM whatsapp_delivery_events e
JOIN whatsapp_outbox o ON o.outbox_id = e.outbox_id
WHERE e.event_id > ?1
ORDER BY e.event_id DESC
LIMIT ?2
