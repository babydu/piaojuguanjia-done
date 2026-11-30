const { existsSync, readFileSync } = require("fs");
const { readdir, readFile } = require("fs/promises");
const { join } = require("path");
const { Pool } = require("pg");

function getConfig() {
  const required = ["POSTGRES_HOST", "POSTGRES_DATABASE", "POSTGRES_USER", "POSTGRES_PASSWORD"];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`数据库迁移缺少配置: ${missing.join(", ")}`);
  }

  const isProduction = process.env.NODE_ENV === "production";
  const isLocalDatabase = ["127.0.0.1", "localhost", "::1"].includes(process.env.POSTGRES_HOST);
  const sslEnabled = process.env.POSTGRES_SSL !== undefined
    ? process.env.POSTGRES_SSL === "true"
    : isProduction;
  if (isProduction && !sslEnabled && !isLocalDatabase) {
    throw new Error("[FATAL] 生产环境跨主机 PostgreSQL 必须启用 TLS");
  }
  let ca;
  if (sslEnabled && process.env.POSTGRES_SSL_CA_FILE) {
    ca = readFileSync(process.env.POSTGRES_SSL_CA_FILE, "utf8");
  }

  return {
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT || 5432),
    database: process.env.POSTGRES_DATABASE,
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    ssl: sslEnabled
      ? {
          rejectUnauthorized: !(
            !isProduction &&
            process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED === "false"
          ),
          ...(ca ? { ca } : {}),
        }
      : false,
  };
}

const MIGRATION_LOCK_KEY = "ticketkeeper_run_migrations_v1";

function withoutOuterTransaction(sql) {
  // 迁移文件自身带有 BEGIN/COMMIT；运行器负责事务，仅移除文件首尾的事务语句，
  // 不能全局替换，否则会破坏 DO $$ ... BEGIN ... END $$ 块。
  return sql
    .replace(/^\s*BEGIN\s*;\s*/i, "")
    .replace(/\s*COMMIT\s*;\s*$/i, "");
}

async function main() {
  if (process.env.SYNC_MODE !== 'cloud') {
    console.log('[migrations] 本地模式跳过数据库迁移');
    return;
  }

  const pool = new Pool(getConfig());
  const client = await pool.connect();
  let lockAcquired = false;

  try {
    const lockResult = await client.query(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS acquired",
      [MIGRATION_LOCK_KEY],
    );
    lockAcquired = lockResult.rows[0]?.acquired === true;
    if (!lockAcquired) {
      throw new Error("已有其他迁移进程正在运行");
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(100) PRIMARY KEY,
        applied_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
      )
    `);

    const directory = join(__dirname, "migrations");
    const files = (await readdir(directory))
      .filter((file) => /^\d+_.+\.sql$/.test(file))
      .sort();
    // 源码仓库布局为 server/scripts，容器运行时布局为 scripts。
    const initialSchemaCandidates = [
      join(__dirname, "../../init-db/01-init.sql"),
      join(__dirname, "../init-db/01-init.sql"),
    ];
    const initialSchemaPath = initialSchemaCandidates.find((candidate) => existsSync(candidate));
    if (!initialSchemaPath) {
      throw new Error(`找不到初始数据库结构: ${initialSchemaCandidates.join(" 或 ")}`);
    }
    const migrations = [
      {
        version: "000_initial_schema",
        path: initialSchemaPath,
      },
      ...files.map((file) => ({
        version: file.replace(/\.sql$/, ""),
        path: join(directory, file),
      })),
    ];

    const { rows } = await client.query("SELECT version FROM schema_migrations");
    const applied = new Set(rows.map((row) => row.version));

    for (const migration of migrations) {
      const { version } = migration;
      if (applied.has(version)) {
        continue;
      }

      const sql = withoutOuterTransaction(await readFile(migration.path, "utf8"));
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING",
          [version],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
      console.log(`[migrations] 已应用 ${version}`);
    }
  } finally {
    if (lockAcquired) {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [MIGRATION_LOCK_KEY])
        .catch((error) => console.error("[migrations] 释放 advisory lock 失败:", error.message));
    }
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error("[migrations] 执行失败:", error.message);
  process.exit(1);
});
