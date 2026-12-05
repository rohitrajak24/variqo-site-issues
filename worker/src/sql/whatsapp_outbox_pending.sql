-- Indexed pending WhatsApp outbox items within cutoff window (not yet terminal).
SELECT o.outbox_id, o.entry_id, o.site_name, o.channel_key, o.recipient_name, o.recipient_role,
       o.target, o.action_type, o.message_text, o.template_params_json, o.created_at
FROM whatsapp_outbox o
WHERE o.created_at >= ?1
  AND NOT EXISTS (
    SELECT 1
    FROM whatsapp_delivery_events e
    WHERE e.outbox_id = o.outbox_id
      AND e.status IN ('sent', 'blocked_leak', 'skipped_unconfigured', 'dead_letter')
  )
ORDER BY o.created_at ASC, o.outbox_id ASC
LIMIT ?2
