-- Indexed delete of existing site assignments before rewriting a channel's site routes.
DELETE FROM whatsapp_site_routes
WHERE channel_key = ?1
