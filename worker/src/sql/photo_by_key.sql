-- Primary-key lookup for a site issue attachment metadata record.
SELECT photo_key, site_name, content_type, byte_size, uploaded_by, uploaded_at, original_name
FROM site_issue_photos
WHERE photo_key = ?1
