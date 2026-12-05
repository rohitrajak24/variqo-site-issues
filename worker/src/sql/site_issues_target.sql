-- Target row for append-only supersedes validation (PK lookup + supersedes index lookup).
SELECT cur.entry_id AS entry_id, cur.issue_key AS issue_key, cur.site_name AS site_name, cur.opened_on AS opened_on, cur.photo_key AS photo_key, rep.entry_id AS replaced_by
FROM site_issue_updates AS cur
LEFT JOIN site_issue_updates AS rep ON rep.supersedes = cur.entry_id
WHERE cur.entry_id = ?1
