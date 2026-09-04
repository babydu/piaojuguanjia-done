BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(100) PRIMARY KEY,
  applied_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

ALTER TABLE usage_stats
  ALTER COLUMN storage_bytes TYPE BIGINT USING storage_bytes::BIGINT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'tags'::regclass
      AND contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (user_id, name)'
  ) THEN
    ALTER TABLE tags ADD CONSTRAINT tags_user_name_unique UNIQUE (user_id, name);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'ticket_tags'::regclass
      AND contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (ticket_id, tag_id)'
  ) THEN
    ALTER TABLE ticket_tags ADD CONSTRAINT ticket_tags_ticket_tag_unique UNIQUE (ticket_id, tag_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'usage_stats'::regclass
      AND contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (user_id, month)'
  ) THEN
    ALTER TABLE usage_stats ADD CONSTRAINT usage_stats_user_month_unique UNIQUE (user_id, month);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recycle_bin_ticket_unique') THEN
    ALTER TABLE recycle_bin ADD CONSTRAINT recycle_bin_ticket_unique UNIQUE (ticket_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS tickets_user_created_at_idx ON tickets(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS usage_stats_user_month_idx ON usage_stats(user_id, month);

UPDATE users u
SET ticket_count = COALESCE(t.ticket_count, 0)
FROM (
  SELECT u2.id, COUNT(t.id)::INTEGER AS ticket_count
  FROM users u2
  LEFT JOIN tickets t ON t.user_id = u2.id
  GROUP BY u2.id
) t
WHERE u.id = t.id AND u.ticket_count IS DISTINCT FROM t.ticket_count;

UPDATE images
SET
  url = regexp_replace(url, '^https://s3\.api\.upyun\.com/your-bucket-name/', ''),
  thumbnail_url = CASE
    WHEN thumbnail_url LIKE 'https://s3.api.upyun.com/your-bucket-name/%'
      THEN regexp_replace(thumbnail_url, '^https://s3\.api\.upyun\.com/your-bucket-name/', '')
    ELSE thumbnail_url
  END
WHERE url LIKE 'https://s3.api.upyun.com/your-bucket-name/%';

DELETE FROM tickets t
USING recycle_bin rb
WHERE rb.ticket_id = t.id
  AND rb.deleted_at < NOW() - INTERVAL '30 days';

INSERT INTO schema_migrations (version)
VALUES ('001_harden_ticket_storage')
ON CONFLICT (version) DO NOTHING;

COMMIT;
