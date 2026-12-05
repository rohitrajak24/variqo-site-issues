-- Append-only delivery status event for an outbox item.
INSERT INTO whatsapp_delivery_events (outbox_id, status, transport, provider_msg_id, error_detail, occurred_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
