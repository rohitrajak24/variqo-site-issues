-- Replace all assigned sites for a team member inside a batch update.
DELETE FROM member_sites
WHERE email = ?1
