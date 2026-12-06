-- Append-only insert into site_issue_photos.
INSERT INTO site_issue_photos (photo_key, site_name, content_type, byte_size, uploaded_by, uploaded_at, original_name)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
