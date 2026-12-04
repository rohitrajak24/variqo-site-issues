-- Insert a single site assignment for a team member.
INSERT OR IGNORE INTO member_sites (email, site_name, created_at)
VALUES (?1, ?2, ?3)
