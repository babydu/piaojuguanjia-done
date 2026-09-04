const { readdir, readFile } = require("fs/promises");
const { join } = require("path");
const { Pool } = require("pg");

function getConfig() {
  const required = ["POSTGRES_HOST", "POSTGRES_DATABASE", "POSTGRES_USER", "POSTGRES_PASSWORD"];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`数据库迁移缺少配置: ${missing.join(", ")}`);
  }

  return {
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT || 5432),
    database: process.env.POSTGRES_DATABASE,
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    ssl: process.env.POSTGRES_SSL === "true" ? { rejectUnauthorized: false } : false,
  };
}

async function main() {
  const pool = new Pool(getConfig());
  const client = await pool.connect();

  try {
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
    const migrations = [
      {
        version: "000_initial_schema",
        path: join(__dirname, "../../init-db/01-init.sql"),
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

      const sql = await readFile(migration.path, "utf8");
      await client.query(sql);
      await client.query(
        "INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING",
        [version],
      );
      console.log(`[migrations] 已应用 ${version}`);
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error("[migrations] 执行失败:", error.message);
  process.exit(1);
});
