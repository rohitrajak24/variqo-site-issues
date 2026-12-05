-- Append-only insert into daily_brief_dispatches.
INSERT INTO daily_brief_dispatches (
  dispatch_id, run_id, as_on, scope_key, scope_label, recipient_name,
  channel, target, pdf_r2_key, issue_count, high_count,
  delivery_status, transport, provider_msg_id, error_detail, created_at
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
