BEGIN;

-- 增量迁移只添加可空列和带默认值的 JSONB 列，不扫描或重写历史票据。
-- 旧行的 amount/currency 保持 NULL，custom_fields 由读取侧视为空对象。
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS amount NUMERIC(14,2);
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS currency VARCHAR(3);
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS custom_fields JSONB NOT NULL DEFAULT '{}';

-- 不在此处添加 CHECK：NOT VALID 虽不扫描旧行，但更新历史脏行时仍可能阻断
-- 无关字段更新。严格的新写入校验由服务端完成，旧行由读取 mapper 安全降级。

INSERT INTO schema_migrations (version)
VALUES ('008_add_ticket_structured_fields')
ON CONFLICT (version) DO NOTHING;

COMMIT;
