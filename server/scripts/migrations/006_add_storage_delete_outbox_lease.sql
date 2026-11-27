BEGIN;

ALTER TABLE storage_delete_outbox
  ADD COLUMN IF NOT EXISTS lease_token VARCHAR(36),
  ADD COLUMN IF NOT EXISTS lease_until TIMESTAMP WITH TIME ZONE,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMP WITH TIME ZONE;

-- 旧版本没有租约字段。迁移期间为正在处理的记录保留宽限期，避免误判为崩溃任务。
UPDATE storage_delete_outbox
SET lease_until = NOW() + INTERVAL '5 minutes'
WHERE status = 'processing' AND lease_until IS NULL;

CREATE INDEX IF NOT EXISTS storage_delete_outbox_lease_idx
  ON storage_delete_outbox(status, lease_until);

INSERT INTO schema_migrations (version)
VALUES ('006_add_storage_delete_outbox_lease')
ON CONFLICT (version) DO NOTHING;

COMMIT;
