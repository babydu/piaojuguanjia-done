BEGIN;

CREATE TABLE IF NOT EXISTS storage_objects (
  id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL,
  byte_size BIGINT NOT NULL DEFAULT 0 CHECK (byte_size >= 0),
  content_type VARCHAR(255),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, object_key)
);

CREATE TABLE IF NOT EXISTS ticket_storage_objects (
  ticket_id VARCHAR(36) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  storage_object_id VARCHAR(36) NOT NULL REFERENCES storage_objects(id) ON DELETE CASCADE,
  PRIMARY KEY (ticket_id, storage_object_id)
);

CREATE TABLE IF NOT EXISTS storage_delete_outbox (
  id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  last_error TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMP WITH TIME ZONE,
  UNIQUE (user_id, object_key)
);

CREATE INDEX IF NOT EXISTS storage_objects_user_id_idx ON storage_objects(user_id);
CREATE INDEX IF NOT EXISTS storage_delete_outbox_pending_idx ON storage_delete_outbox(status, next_attempt_at);

INSERT INTO storage_objects (user_id, object_key)
SELECT DISTINCT t.user_id, keys.object_key
FROM images i
JOIN tickets t ON t.id = i.ticket_id
CROSS JOIN LATERAL unnest(ARRAY[i.url, i.thumbnail_url]) AS keys(object_key)
WHERE keys.object_key IS NOT NULL
  AND keys.object_key <> ''
  AND keys.object_key !~ '^https?://'
ON CONFLICT (user_id, object_key) DO NOTHING;

INSERT INTO ticket_storage_objects (ticket_id, storage_object_id)
SELECT DISTINCT i.ticket_id, so.id
FROM images i
JOIN tickets t ON t.id = i.ticket_id
JOIN storage_objects so ON so.user_id = t.user_id
  AND so.object_key IN (i.url, i.thumbnail_url)
ON CONFLICT DO NOTHING;

INSERT INTO schema_migrations (version)
VALUES ('004_add_storage_object_lifecycle')
ON CONFLICT (version) DO NOTHING;

COMMIT;
