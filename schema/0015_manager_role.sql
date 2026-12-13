-- Migration 0015: add 'manager' role (all-sites read-only admin across Web & WhatsApp).
-- Rebuild member_sites around team_members cleanly so strict D1 foreign_keys=ON succeeds with zero PRAGMA overrides.

CREATE TABLE member_sites_bak (
  email      TEXT NOT NULL,
  site_name  TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

INSERT INTO member_sites_bak (email, site_name, created_at)
SELECT email, site_name, created_at FROM member_sites;

DROP TABLE member_sites;

CREATE TABLE team_members_next (
  email          TEXT PRIMARY KEY,
  name           TEXT NOT NULL CHECK (length(trim(name)) > 0),
  role           TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'editor', 'viewer')),
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at     TEXT NOT NULL,
  whatsapp_phone TEXT NOT NULL DEFAULT ''
) STRICT;

INSERT INTO team_members_next (email, name, role, active, created_at, whatsapp_phone)
SELECT email, name, role, active, created_at, whatsapp_phone FROM team_members;

DROP TABLE team_members;
ALTER TABLE team_members_next RENAME TO team_members;

CREATE INDEX idx_team_members_active ON team_members (active, email);

CREATE TABLE member_sites (
  email      TEXT NOT NULL REFERENCES team_members(email),
  site_name  TEXT NOT NULL CHECK (length(trim(site_name)) > 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (email, site_name)
) STRICT;

CREATE INDEX idx_member_sites_site ON member_sites (site_name, email);

INSERT INTO member_sites (email, site_name, created_at)
SELECT email, site_name, created_at FROM member_sites_bak;

DROP TABLE member_sites_bak;
