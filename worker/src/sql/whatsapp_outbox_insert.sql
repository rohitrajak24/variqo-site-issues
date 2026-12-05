-- Append-only outbox enqueue for instant CEO/CC WhatsApp dispatch.
INSERT INTO whatsapp_outbox (
  outbox_id, entry_id, site_name, channel_key, recipient_name, recipient_role,
  target, action_type, message_text, template_params_json, created_at
)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
