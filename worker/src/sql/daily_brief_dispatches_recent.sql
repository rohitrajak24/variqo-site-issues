-- Indexed recent daily brief dispatches in reverse chronological order.
SELECT dispatch_id, run_id, as_on, scope_key, scope_label, recipient_name,
       channel, target, pdf_r2_key, issue_count, high_count,
       delivery_status, transport, provider_msg_id, error_detail, created_at
FROM daily_brief_dispatches
WHERE created_at > ?1
ORDER BY created_at DESC, dispatch_id DESC
LIMIT ?2
