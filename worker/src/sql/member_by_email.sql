-- Look up a registered team member by primary-key email.
SELECT email, name, role, active, whatsapp_phone
FROM team_members
WHERE email = ?1
LIMIT 1
