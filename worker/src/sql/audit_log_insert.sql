-- Append-only audit trail entry.
INSERT INTO audit_log (occurred_at, actor, action, entry_id, detail)
VALUES (?1, ?2, ?3, ?4, ?5)
