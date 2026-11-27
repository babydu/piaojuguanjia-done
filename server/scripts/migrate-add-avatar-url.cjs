/**
 * 迁移脚本：为 users 表添加 avatar_url 列
 */

const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

// 读取 .env 文件
const envPath = path.join(__dirname, '..', '.env');
let envVars = {};

if (fs.existsSync(envPath)) {
  const envContent = fs.readFileSync(envPath, 'utf-8');
  envContent.split('\n').forEach(line => {
    const [key, ...valueParts] = line.split('=');
    if (key && valueParts.length > 0) {
      envVars[key.trim()] = valueParts.join('=').trim();
    }
  });
}

const sslEnabled = envVars.POSTGRES_SSL === 'true' || process.env.POSTGRES_SSL === 'true';
const rejectUnauthorized = !(
  process.env.NODE_ENV !== 'production' &&
  (envVars.POSTGRES_SSL_REJECT_UNAUTHORIZED || process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED) === 'false'
);

const pool = new Pool({
  host: envVars.POSTGRES_HOST || process.env.POSTGRES_HOST,
  port: parseInt(envVars.POSTGRES_PORT || process.env.POSTGRES_PORT || '5432'),
  database: envVars.POSTGRES_DATABASE || process.env.POSTGRES_DATABASE,
  user: envVars.POSTGRES_USER || process.env.POSTGRES_USER,
  password: envVars.POSTGRES_PASSWORD || process.env.POSTGRES_PASSWORD,
  ssl: sslEnabled ? { rejectUnauthorized } : false,
});

async function migrate() {
  const client = await pool.connect();
  
  try {
    // 先设置 search_path，并确保结构变更与验证处于同一事务
    await client.query('SET search_path TO public');
    await client.query('BEGIN');
    
    // 检查列是否存在
    const checkResult = await client.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_schema = 'public' 
        AND table_name = 'users' 
        AND column_name = 'avatar_url'
    `);
    
    if (checkResult.rows.length === 0) {
      console.log('添加 avatar_url 列到 users 表...');
      await client.query(`
        ALTER TABLE users 
        ADD COLUMN avatar_url TEXT
      `);
      console.log('✅ avatar_url 列添加成功');
    } else {
      console.log('✅ avatar_url 列已存在，跳过');
    }
    
    // 验证列
    const verifyResult = await client.query(`
      SELECT column_name, data_type 
      FROM information_schema.columns 
      WHERE table_schema = 'public' 
        AND table_name = 'users' 
        AND column_name = 'avatar_url'
    `);
    
    console.log('验证结果:', verifyResult.rows);
    await client.query('COMMIT');
    console.log('✅ 迁移完成！');
    
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    console.error('迁移失败:', error.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

migrate();
