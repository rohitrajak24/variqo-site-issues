-- Indexed count of prior failed delivery attempts for dead-letter escalation.
SELECT COUNT(*) AS fail_count
FROM whatsapp_delivery_events
WHERE outbox_id = ?1
  AND status = 'failed'
