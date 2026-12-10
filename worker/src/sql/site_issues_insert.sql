-- Append-only insert into site_issue_updates.
INSERT INTO site_issue_updates (
  entry_id, issue_key, site_name, issue, timeline, responsibility,
  opened_on, criticality, impact, current_status, ceo_name, gm_planning,
  resolved, supersedes, entered_by, entered_utc, photo_key,
  client_hold, attachment_name, attachment_mime, start_date_unset, action_required
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)
