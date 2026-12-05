-- Append-only insert into automation_runs.
INSERT INTO automation_runs (run_id, run_type, as_on, trigger_source, status, summary_json, created_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
