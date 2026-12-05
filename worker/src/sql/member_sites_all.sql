-- Indexed scan of assigned site memberships via idx_member_sites_site.
SELECT email, site_name
FROM member_sites
WHERE site_name > ?1
ORDER BY site_name ASC, email ASC
LIMIT ?2
