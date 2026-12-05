-- Indexed recent automation runs in reverse chronological order.
SELECT run_id, run_type, as_on, trigger_source, status, summary_json, created_at
FROM automation_runs
WHERE created_at > ?1
ORDER BY created_at DESC, run_id DESC
LIMIT ?2
