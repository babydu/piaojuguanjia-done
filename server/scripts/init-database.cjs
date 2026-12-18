/**
 * 数据库初始化脚本
 * 创建所有必要的表结构
 * 
 * 使用方式：
 *   node scripts/init-database.cjs
 * 
 * 需要设置环境变量（必填）：
 *   POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DATABASE, POSTGRES_USER, POSTGRES_PASSWORD
 */

const { Pool } = require('pg');
const { readFileSync } = require('fs');

// 从环境变量获取数据库配置
function getDatabaseConfig() {
  const customHost = process.env.POSTGRES_HOST;
  const customPort = process.env.POSTGRES_PORT;
  const customDatabase = process.env.POSTGRES_DATABASE;
  const customUser = process.env.POSTGRES_USER;
  const customPassword = process.env.POSTGRES_PASSWORD;

  if (customHost && customDatabase && customUser && customPassword) {
    console.log('[init-database] 使用 POSTGRES_* 环境变量配置');
    const isProduction = process.env.NODE_ENV === 'production';
    const isLocalDatabase = ['127.0.0.1', 'localhost', '::1'].includes(customHost);
    const sslEnabled = process.env.POSTGRES_SSL !== undefined
      ? process.env.POSTGRES_SSL === 'true'
      : isProduction;
    if (isProduction && !sslEnabled && !isLocalDatabase) {
      throw new Error('[FATAL] 生产环境跨主机 PostgreSQL 必须启用 TLS');
    }
    const ca = sslEnabled && process.env.POSTGRES_SSL_CA_FILE
      ? readFileSync(process.env.POSTGRES_SSL_CA_FILE, 'utf8')
      : undefined;
    return {
      host: customHost,
      port: parseInt(customPort || '5432', 10),
      database: customDatabase,
      user: customUser,
      password: customPassword,
      ssl: sslEnabled
        ? {
            rejectUnauthorized: !(
              !isProduction &&
              process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED === 'false'
            ),
            ...(ca ? { ca } : {}),
          }
        : false,
    };
  }

  console.error('[init-database] 错误：请设置数据库连接环境变量');
  console.error('  POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DATABASE, POSTGRES_USER, POSTGRES_PASSWORD');
  process.exit(1);
}

const pool = new Pool(getDatabaseConfig());

async function createTables() {
  const client = await pool.connect();
  
  try {
    console.log('开始创建数据库表...');
    
    // 启用 UUID 扩展
    await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    console.log('✓ UUID 扩展已启用');
    
    // 用户表
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        phone VARCHAR(20) NOT NULL UNIQUE,
        member_level VARCHAR(20) DEFAULT 'free' NOT NULL,
        member_expired_at TIMESTAMP WITH TIME ZONE,
        storage_used BIGINT DEFAULT 0 NOT NULL,
        storage_limit BIGINT DEFAULT 1073741824 NOT NULL,
        ticket_count INTEGER DEFAULT 0 NOT NULL,
        ticket_limit INTEGER DEFAULT 100 NOT NULL,
        ocr_count INTEGER DEFAULT 0 NOT NULL,
        ocr_limit INTEGER DEFAULT 50 NOT NULL,
        ocr_reset_at TIMESTAMP WITH TIME ZONE,
        trial_used BOOLEAN DEFAULT false NOT NULL,
        privacy_password VARCHAR(255),
        password_hint VARCHAR(100),
        biometric_enabled BOOLEAN DEFAULT false NOT NULL,
        avatar_url VARCHAR(500),
        preferences JSONB DEFAULT '{}' NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS users_phone_idx ON users(phone)');
    await client.query('CREATE INDEX IF NOT EXISTS users_member_level_idx ON users(member_level)');
    console.log('✓ users 表已创建');
    
    // 合集表
    await client.query(`
      CREATE TABLE IF NOT EXISTS collections (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        name VARCHAR(100) NOT NULL,
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        CONSTRAINT collections_id_user_unique UNIQUE (id, user_id)
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS collections_user_id_idx ON collections(user_id)');
    console.log('✓ collections 表已创建');
    
    // 标签表
    await client.query(`
      CREATE TABLE IF NOT EXISTS tags (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        name VARCHAR(100) NOT NULL,
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        UNIQUE (user_id, name),
        CONSTRAINT tags_id_user_unique UNIQUE (id, user_id)
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS tags_user_id_idx ON tags(user_id)');
    await client.query('CREATE INDEX IF NOT EXISTS tags_name_idx ON tags(name)');
    console.log('✓ tags 表已创建');
    
    // 票据表
    await client.query(`
      CREATE TABLE IF NOT EXISTS tickets (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        title VARCHAR(200),
        summary TEXT,
        ocr_text TEXT,
        collection_id VARCHAR(36),
        location VARCHAR(200),
        ticket_date VARCHAR(20),
        expiry_date VARCHAR(20),
        notes TEXT,
        amount NUMERIC(14,2),
        currency VARCHAR(3),
        custom_fields JSONB NOT NULL DEFAULT '{}',
        expiration_reminder TIMESTAMP WITH TIME ZONE,
        is_private BOOLEAN DEFAULT false NOT NULL,
        device_id VARCHAR(100),
        is_cloud_synced BOOLEAN DEFAULT true NOT NULL,
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE,
        CONSTRAINT tickets_id_user_unique UNIQUE (id, user_id),
        CONSTRAINT tickets_collection_tenant_fk
          FOREIGN KEY (collection_id, user_id) REFERENCES collections(id, user_id) ON DELETE SET NULL
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS tickets_user_id_idx ON tickets(user_id)');
    await client.query('CREATE INDEX IF NOT EXISTS tickets_collection_id_idx ON tickets(collection_id)');
    await client.query('CREATE INDEX IF NOT EXISTS tickets_created_at_idx ON tickets(created_at)');
    await client.query('CREATE INDEX IF NOT EXISTS tickets_ticket_date_idx ON tickets(ticket_date)');
    await client.query('CREATE INDEX IF NOT EXISTS tickets_device_id_idx ON tickets(device_id)');
    console.log('✓ tickets 表已创建');
    
    // 票据标签关联表
    await client.query(`
      CREATE TABLE IF NOT EXISTS ticket_tags (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        ticket_id VARCHAR(36) NOT NULL,
        tag_id VARCHAR(36) NOT NULL,
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        CONSTRAINT ticket_tags_ticket_tenant_fk
          FOREIGN KEY (ticket_id, user_id) REFERENCES tickets(id, user_id) ON DELETE CASCADE,
        CONSTRAINT ticket_tags_tag_tenant_fk
          FOREIGN KEY (tag_id, user_id) REFERENCES tags(id, user_id) ON DELETE CASCADE
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS ticket_tags_ticket_id_idx ON ticket_tags(ticket_id)');
    await client.query('CREATE INDEX IF NOT EXISTS ticket_tags_tag_id_idx ON ticket_tags(tag_id)');
    // 添加唯一约束，防止同一票据重复打同一标签
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ticket_tags_unique') THEN
          ALTER TABLE ticket_tags ADD CONSTRAINT ticket_tags_unique UNIQUE (ticket_id, tag_id);
        END IF;
      END $$;
    `);
    console.log('✓ ticket_tags 表已创建');
    
    // 图片表
    await client.query(`
      CREATE TABLE IF NOT EXISTS images (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        ticket_id VARCHAR(36) NOT NULL,
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        thumbnail_url TEXT,
        sort_order INTEGER DEFAULT 0 NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        CONSTRAINT images_ticket_tenant_fk
          FOREIGN KEY (ticket_id, user_id) REFERENCES tickets(id, user_id) ON DELETE CASCADE
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS images_ticket_id_idx ON images(ticket_id)');
    console.log('✓ images 表已创建');

    await client.query(`
      CREATE TABLE IF NOT EXISTS storage_objects (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        object_key TEXT NOT NULL,
        byte_size BIGINT DEFAULT 0 NOT NULL CHECK (byte_size >= 0),
        content_type VARCHAR(255),
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        UNIQUE (user_id, object_key),
        CONSTRAINT storage_objects_id_user_unique UNIQUE (id, user_id)
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ticket_storage_objects (
        ticket_id VARCHAR(36) NOT NULL,
        storage_object_id VARCHAR(36) NOT NULL,
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (ticket_id, storage_object_id),
        CONSTRAINT ticket_storage_ticket_tenant_fk
          FOREIGN KEY (ticket_id, user_id) REFERENCES tickets(id, user_id) ON DELETE CASCADE,
        CONSTRAINT ticket_storage_object_tenant_fk
          FOREIGN KEY (storage_object_id, user_id) REFERENCES storage_objects(id, user_id) ON DELETE CASCADE
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS storage_delete_outbox (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        object_key TEXT NOT NULL,
        status VARCHAR(20) DEFAULT 'pending' NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
        attempts INTEGER DEFAULT 0 NOT NULL CHECK (attempts >= 0),
        next_attempt_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        lease_token VARCHAR(36),
        lease_until TIMESTAMP WITH TIME ZONE,
        claimed_at TIMESTAMP WITH TIME ZONE,
        last_error TEXT,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        completed_at TIMESTAMP WITH TIME ZONE,
        UNIQUE (user_id, object_key)
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS storage_objects_user_id_idx ON storage_objects(user_id)');
    await client.query('CREATE INDEX IF NOT EXISTS storage_delete_outbox_pending_idx ON storage_delete_outbox(status, next_attempt_at)');
    await client.query('CREATE INDEX IF NOT EXISTS storage_delete_outbox_lease_idx ON storage_delete_outbox(status, lease_until)');
    console.log('✓ 对象存储生命周期表已创建');
    
    // 回收站表
    await client.query(`
      CREATE TABLE IF NOT EXISTS recycle_bin (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        ticket_id VARCHAR(36) NOT NULL,
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        deleted_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        UNIQUE (ticket_id),
        CONSTRAINT recycle_bin_ticket_tenant_fk
          FOREIGN KEY (ticket_id, user_id) REFERENCES tickets(id, user_id) ON DELETE CASCADE
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS recycle_bin_user_id_idx ON recycle_bin(user_id)');
    await client.query('CREATE INDEX IF NOT EXISTS recycle_bin_deleted_at_idx ON recycle_bin(deleted_at)');
    console.log('✓ recycle_bin 表已创建');
    
    // 会员订阅记录表
    await client.query(`
      CREATE TABLE IF NOT EXISTS subscriptions (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type VARCHAR(20) NOT NULL,
        status VARCHAR(20) DEFAULT 'active' NOT NULL,
        price NUMERIC(10, 2) NOT NULL,
        started_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        expired_at TIMESTAMP WITH TIME ZONE,
        cancelled_at TIMESTAMP WITH TIME ZONE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS subscriptions_user_id_idx ON subscriptions(user_id)');
    await client.query('CREATE INDEX IF NOT EXISTS subscriptions_status_idx ON subscriptions(status)');
    console.log('✓ subscriptions 表已创建');
    
    // 云存储配置表
    await client.query(`
      CREATE TABLE IF NOT EXISTS cloud_storage_configs (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider VARCHAR(50) NOT NULL,
        config JSONB NOT NULL,
        is_enabled BOOLEAN DEFAULT false NOT NULL,
        last_sync_at TIMESTAMP WITH TIME ZONE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS cloud_storage_user_id_idx ON cloud_storage_configs(user_id)');
    console.log('✓ cloud_storage_configs 表已创建');
    
    // OCR服务配置表
    await client.query(`
      CREATE TABLE IF NOT EXISTS ocr_service_configs (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        name VARCHAR(50) NOT NULL,
        display_name VARCHAR(100) NOT NULL,
        api_url VARCHAR(500),
        api_key VARCHAR(255),
        api_secret VARCHAR(255),
        weight INTEGER DEFAULT 0 NOT NULL,
        is_enabled BOOLEAN DEFAULT true NOT NULL,
        is_default BOOLEAN DEFAULT false NOT NULL,
        config JSONB DEFAULT '{}' NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS ocr_service_name_idx ON ocr_service_configs(name)');
    console.log('✓ ocr_service_configs 表已创建');
    
    // 主题皮肤表
    await client.query(`
      CREATE TABLE IF NOT EXISTS themes (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        name VARCHAR(50) NOT NULL,
        display_name VARCHAR(100) NOT NULL,
        preview TEXT,
        config JSONB NOT NULL,
        is_pro BOOLEAN DEFAULT false NOT NULL,
        is_default BOOLEAN DEFAULT false NOT NULL,
        download_count INTEGER DEFAULT 0 NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS themes_name_idx ON themes(name)');
    console.log('✓ themes 表已创建');
    
    // 使用统计表
    await client.query(`
      CREATE TABLE IF NOT EXISTS usage_stats (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        month VARCHAR(7) NOT NULL,
        ocr_count INTEGER DEFAULT 0 NOT NULL,
        ticket_count INTEGER DEFAULT 0 NOT NULL,
        storage_bytes BIGINT DEFAULT 0 NOT NULL,
        export_count INTEGER DEFAULT 0 NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE,
        UNIQUE (user_id, month)
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS usage_stats_user_id_idx ON usage_stats(user_id)');
    await client.query('CREATE INDEX IF NOT EXISTS usage_stats_month_idx ON usage_stats(month)');
    console.log('✓ usage_stats 表已创建');
    
    // 用户反馈表
    await client.query(`
      CREATE TABLE IF NOT EXISTS feedbacks (
        id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
        type VARCHAR(50) DEFAULT 'general',
        content TEXT NOT NULL,
        contact VARCHAR(200),
        status VARCHAR(20) DEFAULT 'pending' NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS feedbacks_user_id_idx ON feedbacks(user_id)');
    console.log('✓ feedbacks 表已创建');
    
    console.log('\n✅ 所有数据库表创建完成！');
    
  } catch (error) {
    console.error('❌ 创建表失败:', error);
    throw error;
  } finally {
    client.release();
  }
}

async function main() {
  try {
    await createTables();
    process.exit(0);
  } catch (error) {
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();
