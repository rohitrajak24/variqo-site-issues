-- Migration 0003: per-member assigned site list for strict per-site team isolation.
CREATE TABLE member_sites (
  email      TEXT NOT NULL REFERENCES team_members(email),
  site_name  TEXT NOT NULL CHECK (length(trim(site_name)) > 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (email, site_name)
) STRICT;

CREATE INDEX idx_member_sites_site ON member_sites (site_name, email);
