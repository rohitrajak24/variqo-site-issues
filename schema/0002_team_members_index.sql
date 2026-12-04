-- Migration 0002: covering index on active team members for indexed admin listing.
CREATE INDEX idx_team_members_active ON team_members (active, email);
