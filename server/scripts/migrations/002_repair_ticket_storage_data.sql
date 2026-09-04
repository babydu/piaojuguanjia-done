BEGIN;

UPDATE images
SET
  url = regexp_replace(url, '^https://s3\.api\.upyun\.com/your-bucket-name/', ''),
  thumbnail_url = CASE
    WHEN thumbnail_url LIKE 'https://s3.api.upyun.com/your-bucket-name/%'
      THEN regexp_replace(thumbnail_url, '^https://s3\.api\.upyun\.com/your-bucket-name/', '')
    ELSE thumbnail_url
  END
WHERE url LIKE 'https://s3.api.upyun.com/your-bucket-name/%';

UPDATE users u
SET ticket_count = COALESCE(t.ticket_count, 0)
FROM (
  SELECT u2.id, COUNT(t.id)::INTEGER AS ticket_count
  FROM users u2
  LEFT JOIN tickets t ON t.user_id = u2.id
  GROUP BY u2.id
) t
WHERE u.id = t.id AND u.ticket_count IS DISTINCT FROM t.ticket_count;

INSERT INTO schema_migrations (version)
VALUES ('002_repair_ticket_storage_data')
ON CONFLICT (version) DO NOTHING;

COMMIT;
