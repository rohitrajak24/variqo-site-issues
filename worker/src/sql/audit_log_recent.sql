-- Recent append-only audit trail entries in reverse chronological order (indexed via INTEGER PRIMARY KEY).
SELECT audit_id, occurred_at, actor, action, entry_id, detail
FROM audit_log
WHERE audit_id > ?1
ORDER BY audit_id DESC
LIMIT ?2
