-- PK lookup of an outbox item before recording bridge delivery ack.
SELECT outbox_id, site_name, channel_key, recipient_name, recipient_role, target
FROM whatsapp_outbox
WHERE outbox_id = ?1
