BEGIN;

CREATE TABLE IF NOT EXISTS legacy_storage_cleanup (
  image_id VARCHAR(36) PRIMARY KEY REFERENCES images(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  last_error TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE
);

INSERT INTO legacy_storage_cleanup (image_id, source_url)
SELECT id, CASE
  WHEN url ~ '^https?://' THEN url
  ELSE thumbnail_url
END
FROM images
WHERE url ~ '^https?://' OR thumbnail_url ~ '^https?://'
ON CONFLICT (image_id) DO NOTHING;

INSERT INTO schema_migrations (version)
VALUES ('003_record_legacy_storage_cleanup')
ON CONFLICT (version) DO NOTHING;

COMMIT;
