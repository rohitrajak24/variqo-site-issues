-- Target row for append-only supersedes validation (PK lookup + supersedes index lookup).
SELECT cur.entry_id AS entry_id, cur.issue_key AS issue_key, cur.site_name AS site_name, cur.issue AS issue,
       cur.timeline AS timeline, cur.responsibility AS responsibility, cur.opened_on AS opened_on,
       cur.criticality AS criticality, cur.impact AS impact, cur.current_status AS current_status,
       cur.action_required AS action_required,
       cur.ceo_name AS ceo_name, cur.gm_planning AS gm_planning, cur.resolved AS resolved,
       cur.photo_key AS photo_key, cur.client_hold AS client_hold,
       cur.attachment_name AS attachment_name, cur.attachment_mime AS attachment_mime,
       cur.start_date_unset AS start_date_unset,
       cur.deleted AS deleted,
       rep.entry_id AS replaced_by
FROM site_issue_updates AS cur
LEFT JOIN site_issue_updates AS rep ON rep.supersedes = cur.entry_id
WHERE cur.entry_id = ?1
