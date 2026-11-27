BEGIN;

-- 历史脏数据可能在路由层被修复前形成跨租户关联。先补列并回填，再清除无法满足
-- 租户约束的关系，保留票据本身；随后用复合外键阻止再次出现。
ALTER TABLE images ADD COLUMN IF NOT EXISTS user_id VARCHAR(36);
UPDATE images i SET user_id = t.user_id FROM tickets t WHERE i.ticket_id = t.id AND i.user_id IS NULL;
DELETE FROM images i WHERE i.user_id IS NULL;
ALTER TABLE images ALTER COLUMN user_id SET NOT NULL;

ALTER TABLE ticket_tags ADD COLUMN IF NOT EXISTS user_id VARCHAR(36);
UPDATE ticket_tags tt SET user_id = t.user_id FROM tickets t WHERE tt.ticket_id = t.id AND tt.user_id IS NULL;
DELETE FROM ticket_tags tt WHERE tt.user_id IS NULL;
ALTER TABLE ticket_tags ALTER COLUMN user_id SET NOT NULL;

ALTER TABLE ticket_storage_objects ADD COLUMN IF NOT EXISTS user_id VARCHAR(36);
UPDATE ticket_storage_objects tso SET user_id = t.user_id FROM tickets t WHERE tso.ticket_id = t.id AND tso.user_id IS NULL;
DELETE FROM ticket_storage_objects tso WHERE tso.user_id IS NULL;
ALTER TABLE ticket_storage_objects ALTER COLUMN user_id SET NOT NULL;

-- 图片与标签关系可按票据所有者修复；存储对象关联不能简单删除，否则历史图片可能
-- 被对象生命周期任务视为无引用并删除，因此无法安全修复时必须中止迁移。
UPDATE images i SET user_id = t.user_id FROM tickets t
WHERE i.ticket_id = t.id AND i.user_id <> t.user_id;
UPDATE ticket_tags tt SET user_id = t.user_id FROM tickets t, tags g
WHERE tt.ticket_id = t.id AND tt.tag_id = g.id
  AND tt.user_id <> t.user_id AND t.user_id = g.user_id;
UPDATE ticket_storage_objects tso SET user_id = t.user_id
FROM tickets t, storage_objects so
WHERE tso.ticket_id = t.id AND tso.storage_object_id = so.id
  AND tso.user_id <> t.user_id AND t.user_id = so.user_id;

DO $$
DECLARE
  conflicting_links integer;
BEGIN
  SELECT count(*) INTO conflicting_links
  FROM ticket_storage_objects tso
  JOIN tickets t ON t.id = tso.ticket_id
  JOIN storage_objects so ON so.id = tso.storage_object_id
  WHERE tso.user_id <> t.user_id OR tso.user_id <> so.user_id;
  IF conflicting_links > 0 THEN
    RAISE EXCEPTION '检测到 % 条无法安全修复的跨租户存储引用；已中止迁移，请先备份并人工核对，避免误删票据原图', conflicting_links;
  END IF;
END $$;

DELETE FROM ticket_tags tt USING tickets t, tags g
WHERE tt.ticket_id = t.id AND tt.tag_id = g.id
  AND (tt.user_id <> t.user_id OR tt.user_id <> g.user_id);
DELETE FROM recycle_bin rb USING tickets t
WHERE rb.ticket_id = t.id AND rb.user_id <> t.user_id;
UPDATE tickets t SET collection_id = NULL
FROM collections c WHERE t.collection_id = c.id AND t.user_id <> c.user_id;

ALTER TABLE tags ALTER COLUMN name TYPE VARCHAR(100);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'collections_id_user_unique') THEN
    ALTER TABLE collections ADD CONSTRAINT collections_id_user_unique UNIQUE (id, user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tags_id_user_unique') THEN
    ALTER TABLE tags ADD CONSTRAINT tags_id_user_unique UNIQUE (id, user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tickets_id_user_unique') THEN
    ALTER TABLE tickets ADD CONSTRAINT tickets_id_user_unique UNIQUE (id, user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'storage_objects_id_user_unique') THEN
    ALTER TABLE storage_objects ADD CONSTRAINT storage_objects_id_user_unique UNIQUE (id, user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tickets_collection_tenant_fk') THEN
    ALTER TABLE tickets ADD CONSTRAINT tickets_collection_tenant_fk
      FOREIGN KEY (collection_id, user_id) REFERENCES collections(id, user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'images_ticket_tenant_fk') THEN
    ALTER TABLE images ADD CONSTRAINT images_ticket_tenant_fk
      FOREIGN KEY (ticket_id, user_id) REFERENCES tickets(id, user_id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ticket_tags_ticket_tenant_fk') THEN
    ALTER TABLE ticket_tags ADD CONSTRAINT ticket_tags_ticket_tenant_fk
      FOREIGN KEY (ticket_id, user_id) REFERENCES tickets(id, user_id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ticket_tags_tag_tenant_fk') THEN
    ALTER TABLE ticket_tags ADD CONSTRAINT ticket_tags_tag_tenant_fk
      FOREIGN KEY (tag_id, user_id) REFERENCES tags(id, user_id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ticket_storage_ticket_tenant_fk') THEN
    ALTER TABLE ticket_storage_objects ADD CONSTRAINT ticket_storage_ticket_tenant_fk
      FOREIGN KEY (ticket_id, user_id) REFERENCES tickets(id, user_id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ticket_storage_object_tenant_fk') THEN
    ALTER TABLE ticket_storage_objects ADD CONSTRAINT ticket_storage_object_tenant_fk
      FOREIGN KEY (storage_object_id, user_id) REFERENCES storage_objects(id, user_id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recycle_bin_ticket_tenant_fk') THEN
    ALTER TABLE recycle_bin ADD CONSTRAINT recycle_bin_ticket_tenant_fk
      FOREIGN KEY (ticket_id, user_id) REFERENCES tickets(id, user_id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS images_tenant_ticket_idx ON images(user_id, ticket_id);
CREATE INDEX IF NOT EXISTS ticket_tags_tenant_tag_idx ON ticket_tags(user_id, tag_id);
CREATE INDEX IF NOT EXISTS ticket_storage_tenant_object_idx ON ticket_storage_objects(user_id, storage_object_id);

INSERT INTO schema_migrations (version)
VALUES ('007_enforce_tenant_consistency')
ON CONFLICT (version) DO NOTHING;

COMMIT;
