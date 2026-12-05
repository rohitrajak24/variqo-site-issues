-- PK lookup of owning CEO WhatsApp channel for a specific site.
SELECT r.site_name, r.channel_key, c.ceo_name, c.ceo_target, c.cc_targets_json, c.active
FROM whatsapp_site_routes r
JOIN whatsapp_channels c ON c.channel_key = r.channel_key
WHERE r.site_name = ?1
