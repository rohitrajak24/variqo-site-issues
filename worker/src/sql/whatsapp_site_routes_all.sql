-- Indexed list of all site -> CEO channel mappings.
SELECT site_name, channel_key, updated_at
FROM whatsapp_site_routes
WHERE channel_key >= ?1
ORDER BY channel_key ASC, site_name ASC
LIMIT ?2
