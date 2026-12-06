-- List active or inactive team members using idx_team_members_active.
SELECT email, name, role, active, whatsapp_phone
FROM team_members
WHERE active = ?1
ORDER BY email ASC
LIMIT ?2
