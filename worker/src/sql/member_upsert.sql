-- Add or update a team member role/status.
INSERT INTO team_members (email, name, role, active, created_at)
VALUES (?1, ?2, ?3, ?4, ?5)
ON CONFLICT(email) DO UPDATE SET
  name = excluded.name,
  role = excluded.role,
  active = excluded.active
