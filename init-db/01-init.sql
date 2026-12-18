-- Ticketkeeper runtime schema. Keep this aligned with server/scripts/init-database.cjs.
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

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
);

CREATE TABLE IF NOT EXISTS collections (
    id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(100) NOT NULL,
    user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
);

CREATE TABLE IF NOT EXISTS tags (
    id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(50) NOT NULL,
    user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
    UNIQUE (user_id, name)
);

CREATE TABLE IF NOT EXISTS tickets (
    id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
    title VARCHAR(200),
    summary TEXT,
    ocr_text TEXT,
    collection_id VARCHAR(36) REFERENCES collections(id) ON DELETE SET NULL,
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
    updated_at TIMESTAMP WITH TIME ZONE
);

CREATE TABLE IF NOT EXISTS images (
    id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
    ticket_id VARCHAR(36) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    thumbnail_url TEXT,
    sort_order INTEGER DEFAULT 0 NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
);

CREATE TABLE IF NOT EXISTS storage_objects (
    id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    object_key TEXT NOT NULL,
    byte_size BIGINT DEFAULT 0 NOT NULL CHECK (byte_size >= 0),
    content_type VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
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
    status VARCHAR(20) DEFAULT 'pending' NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
    attempts INTEGER DEFAULT 0 NOT NULL CHECK (attempts >= 0),
    next_attempt_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
    last_error TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
    completed_at TIMESTAMP WITH TIME ZONE,
    UNIQUE (user_id, object_key)
);

CREATE TABLE IF NOT EXISTS ticket_tags (
    id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
    ticket_id VARCHAR(36) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    tag_id VARCHAR(36) NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
    UNIQUE (ticket_id, tag_id)
);

CREATE TABLE IF NOT EXISTS recycle_bin (
    id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
    ticket_id VARCHAR(36) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    deleted_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
    UNIQUE (ticket_id)
);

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
);

CREATE TABLE IF NOT EXISTS cloud_storage_configs (
    id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider VARCHAR(50) NOT NULL,
    config JSONB NOT NULL,
    is_enabled BOOLEAN DEFAULT false NOT NULL,
    last_sync_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE
);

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
);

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
);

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
);

CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(100) PRIMARY KEY,
    applied_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS feedbacks (
    id VARCHAR(36) PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
    type VARCHAR(50) DEFAULT 'general',
    content TEXT NOT NULL,
    contact VARCHAR(200),
    status VARCHAR(20) DEFAULT 'pending' NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
);

CREATE INDEX IF NOT EXISTS users_phone_idx ON users(phone);
CREATE INDEX IF NOT EXISTS collections_user_id_idx ON collections(user_id);
CREATE INDEX IF NOT EXISTS tags_user_id_idx ON tags(user_id);
CREATE INDEX IF NOT EXISTS tickets_user_created_at_idx ON tickets(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tickets_collection_id_idx ON tickets(collection_id);
CREATE INDEX IF NOT EXISTS tickets_ticket_date_idx ON tickets(ticket_date);
CREATE INDEX IF NOT EXISTS ticket_tags_ticket_id_idx ON ticket_tags(ticket_id);
CREATE INDEX IF NOT EXISTS ticket_tags_tag_id_idx ON ticket_tags(tag_id);
CREATE INDEX IF NOT EXISTS images_ticket_id_idx ON images(ticket_id);
CREATE INDEX IF NOT EXISTS storage_objects_user_id_idx ON storage_objects(user_id);
CREATE INDEX IF NOT EXISTS storage_delete_outbox_pending_idx ON storage_delete_outbox(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS recycle_bin_user_id_idx ON recycle_bin(user_id);
CREATE INDEX IF NOT EXISTS recycle_bin_deleted_at_idx ON recycle_bin(deleted_at);
CREATE INDEX IF NOT EXISTS subscriptions_user_id_idx ON subscriptions(user_id);
CREATE INDEX IF NOT EXISTS cloud_storage_user_id_idx ON cloud_storage_configs(user_id);
CREATE INDEX IF NOT EXISTS usage_stats_user_month_idx ON usage_stats(user_id, month);
