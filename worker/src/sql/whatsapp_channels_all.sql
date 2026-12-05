-- Indexed list of all configured CEO WhatsApp channels.
SELECT channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by
FROM whatsapp_channels
WHERE active >= ?1
ORDER BY active DESC, channel_key ASC
LIMIT ?2
