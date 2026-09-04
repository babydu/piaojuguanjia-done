BEGIN;

UPDATE users u
SET storage_used = COALESCE((
  SELECT SUM(so.byte_size)
  FROM storage_objects so
  WHERE so.user_id = u.id
    AND EXISTS (
      SELECT 1
      FROM ticket_storage_objects tso
      WHERE tso.storage_object_id = so.id
    )
), 0);

INSERT INTO schema_migrations (version)
VALUES ('005_recalculate_linked_storage_usage')
ON CONFLICT (version) DO NOTHING;

COMMIT;
