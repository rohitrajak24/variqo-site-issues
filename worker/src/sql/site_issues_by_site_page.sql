-- Current (non-superseded) site issue rows for a single site_name and resolved flag (0 or 1).
SELECT entry_id, issue_key, site_name, issue, timeline, responsibility, opened_on, criticality, impact, current_status, action_required, ceo_name, gm_planning, resolved, supersedes, entered_by, entered_utc, photo_key, client_hold, attachment_name, attachment_mime, start_date_unset
FROM site_issue_updates
WHERE resolved = ?1
  AND deleted = 0
  AND LOWER(TRIM(site_name)) = LOWER(TRIM(?2))
  AND entry_id > ?3
  AND NOT EXISTS (SELECT 1 FROM site_issue_updates AS newer WHERE newer.supersedes = site_issue_updates.entry_id)
ORDER BY entry_id ASC
LIMIT ?4
