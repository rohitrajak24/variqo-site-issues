-- Upsert a CEO WhatsApp channel configuration.
INSERT INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
ON CONFLICT(channel_key) DO UPDATE SET
  ceo_name = excluded.ceo_name,
  ceo_target = excluded.ceo_target,
  ceo_email = excluded.ceo_email,
  cc_targets_json = excluded.cc_targets_json,
  active = excluded.active,
  updated_at = excluded.updated_at,
  updated_by = excluded.updated_by
