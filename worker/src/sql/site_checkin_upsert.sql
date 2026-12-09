INSERT INTO site_daily_checkins (site_name, checkin_date, checked_by, checked_utc)
VALUES (?1, ?2, ?3, ?4)
ON CONFLICT(site_name, checkin_date) DO UPDATE SET
  checked_by = excluded.checked_by,
  checked_utc = excluded.checked_utc;
