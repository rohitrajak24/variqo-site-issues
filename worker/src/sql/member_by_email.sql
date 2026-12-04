-- Look up an active registered team member by primary-key email.
SELECT email, name, role, active
FROM team_members
WHERE email = ?1
LIMIT 1
