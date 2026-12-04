-- Assigned site names for a single team member (uses PK index on email, site_name).
SELECT site_name
FROM member_sites
WHERE email = ?1
ORDER BY site_name ASC
