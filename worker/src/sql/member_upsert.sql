-- Add or update a team member role, WhatsApp phone, and active status.
INSERT INTO team_members (email, name, role, active, whatsapp_phone, created_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT(email) DO UPDATE SET
  name = excluded.name,
  role = excluded.role,
  active = excluded.active,
  whatsapp_phone = excluded.whatsapp_phone
