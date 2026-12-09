SELECT site_name, checked_by, checked_utc
FROM site_daily_checkins
WHERE checkin_date = ?1;
