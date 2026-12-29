const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync, readFileSync } = require("node:fs");
const { join, relative, resolve } = require("node:path");
const test = require("node:test");

const serverRoot = resolve(__dirname, "..");
const repositoryRoot = resolve(serverRoot, "..");

test("server build and runtime assets are present", () => {
  for (const relativePath of [
    "dist/index.js",
    "scripts/run-migrations.cjs",
    "scripts/document_scanner.py",
    "scripts/image_processor.py",
    "scripts/local_ocr.py",
    "scripts/migrations",
    "../init-db/01-init.sql",
  ]) {
    assert.ok(existsSync(join(serverRoot, relativePath)), `缺少 ${relativePath}`);
  }
});

test("Docker packages patches and uses the runtime script path", () => {
  const dockerfile = readFileSync(join(repositoryRoot, "server/Dockerfile"), "utf8");
  assert.match(dockerfile, /ENV NODE_ENV=production/);
  assert.match(dockerfile, /COPY patches \.\/patches/);
  assert.match(dockerfile, /pnpm --filter ticketkeeper-server deploy --prod \/tmp\/server-deploy/);
  assert.match(dockerfile, /COPY --from=builder \/tmp\/server-deploy\/node_modules \.\/node_modules/);
  assert.match(dockerfile, /python3 -m venv --system-site-packages \/opt\/venv/);
  assert.match(dockerfile, /pip install --no-cache-dir --no-deps rapidocr-onnxruntime/);
  assert.match(dockerfile, /import cv2, numpy, onnxruntime, rapidocr_onnxruntime/);
  assert.match(dockerfile, /ENV PATH="\/opt\/venv\/bin:\$PATH"/);
  assert.doesNotMatch(dockerfile, /COPY --from=builder \/app\/server\/node_modules/);
  assert.match(dockerfile, /COPY --from=builder \/app\/server\/scripts \.\/scripts/);
  assert.match(dockerfile, /COPY --from=builder \/app\/init-db \.\/init-db/);
  assert.match(dockerfile, /node scripts\/run-migrations\.cjs && node dist\/index\.js/);
  assert.doesNotMatch(dockerfile, /node server\/scripts\/run-migrations\.cjs/);
});

test("migration script supports checkout and container initial-schema layouts", () => {
  const source = readFileSync(join(__dirname, "run-migrations.cjs"), "utf8");
  assert.match(source, /join\(__dirname, "\.\.\/\.\.\/init-db\/01-init\.sql"\)/);
  assert.match(source, /join\(__dirname, "\.\.\/init-db\/01-init\.sql"\)/);
});

test("migration startup fails clearly when cloud database configuration is missing", () => {
  const env = { ...process.env, SYNC_MODE: "cloud" };
  for (const key of [
    "POSTGRES_HOST",
    "POSTGRES_DATABASE",
    "POSTGRES_USER",
    "POSTGRES_PASSWORD",
  ]) {
    delete env[key];
  }

  const result = spawnSync(process.execPath, [join(__dirname, "run-migrations.cjs")], {
    cwd: repositoryRoot,
    env,
    encoding: "utf8",
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /数据库迁移缺少配置/);
});

test("local mode skips migrations without database configuration", () => {
  const env = { ...process.env, SYNC_MODE: "local" };
  for (const key of [
    "POSTGRES_HOST",
    "POSTGRES_DATABASE",
    "POSTGRES_USER",
    "POSTGRES_PASSWORD",
  ]) {
    delete env[key];
  }

  const result = spawnSync(process.execPath, [join(__dirname, "run-migrations.cjs")], {
    cwd: repositoryRoot,
    env,
    encoding: "utf8",
  });

  assert.equal(result.status, 0);
  assert.match(result.stdout, /本地模式跳过数据库迁移/);
  assert.doesNotMatch(result.stderr, /数据库迁移缺少配置/);
});

test("tenant migration refuses to orphan irreconcilable storage references", () => {
  const migration = readFileSync(
    join(serverRoot, "scripts/migrations/007_enforce_tenant_consistency.sql"),
    "utf8",
  );
  assert.match(migration, /UPDATE ticket_storage_objects tso SET user_id = t\.user_id/);
  assert.match(migration, /RAISE EXCEPTION '检测到 % 条无法安全修复的跨租户存储引用/);
  assert.doesNotMatch(migration, /DELETE FROM ticket_storage_objects tso USING/);
});

test("Android Release requires an explicit signing key and consistent version metadata", () => {
  const gradle = readFileSync(join(repositoryRoot, "client/android/app/build.gradle"), "utf8");
  const appConfig = readFileSync(join(repositoryRoot, "client/app.config.ts"), "utf8");
  const clientPackage = JSON.parse(readFileSync(join(repositoryRoot, "client/package.json"), "utf8"));
  const namespace = gradle.match(/^\s*namespace\s+["']([^"']+)["']/m)?.[1];
  assert.ok(namespace, "build.gradle 缺少 namespace");
  const mainActivityPath = join(
    repositoryRoot,
    "client/android/app/src/main/java",
    ...namespace.split("."),
    "MainActivity.kt",
  );
  const mainActivity = readFileSync(mainActivityPath, "utf8");
  const versionCode = gradle.match(/versionCode\s+(\d+)/)?.[1];
  const versionName = gradle.match(/versionName\s+["']([^"']+)["']/)?.[1];
  assert.ok(versionCode && Number.isInteger(Number(versionCode)) && Number(versionCode) > 0);
  assert.ok(versionName);
  assert.equal(clientPackage.version, versionName);
  assert.match(appConfig, new RegExp(`"version"\\s*:\\s*"${versionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
  assert.match(gradle, /hasReleaseSigningConfig/);
  assert.match(gradle, /rootProject\.file\(releaseKeystoreFile\)/);
  assert.match(gradle, /throw new GradleException\('Release 构建缺少正式签名配置/);
  assert.match(mainActivity, /window\.addFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\)/);
  const ciWorkflow = readFileSync(join(repositoryRoot, ".github/workflows/ci.yml"), "utf8");
  assert.ok(
    ciWorkflow.includes(relative(repositoryRoot, mainActivityPath)),
    "CI 的 FLAG_SECURE 检查路径与 Android namespace 不一致",
  );
  assert.match(
    gradle,
    /tasks\.matching \{ it\.name in \[[^\]]*'assembleRelease'[^\]]*'bundleRelease'[^\]]*\] \}\.configureEach/
  );
});

test("Android bundling preserves Expo pnpm workspace detection", () => {
  const gradle = readFileSync(join(repositoryRoot, "client/android/app/build.gradle"), "utf8");
  const plugin = readFileSync(
    join(repositoryRoot, "client/plugins/withAndroidMlKitOcr.js"),
    "utf8",
  );
  const metro = readFileSync(join(repositoryRoot, "client/metro.config.js"), "utf8");

  assert.doesNotMatch(gradle, /EXPO_NO_METRO_WORKSPACE_ROOT/);
  assert.doesNotMatch(plugin, /EXPO_NO_METRO_WORKSPACE_ROOT/);
  assert.match(gradle, /entryFile = layout\.projectDirectory\.file\("\.\.\/\.\.\/index\.js"\)/);
  assert.match(plugin, /entryFile = layout\.projectDirectory\.file\("\.\.\/\.\.\/index\.js"\)/);
  assert.doesNotMatch(metro, /resolver\.nodeModulesPaths\s*=|watchFolders\s*=/);
});

test("CI checks frozen installs, Android signing, and the server image", () => {
  const workflow = readFileSync(join(repositoryRoot, ".github/workflows/ci.yml"), "utf8");
  assert.match(workflow, /pnpm install --frozen-lockfile/);
  assert.match(workflow, /pnpm --dir client test -- --runInBand/);
  assert.match(workflow, /:app:validateReleaseSigning/);
  assert.match(workflow, /:app:assembleRelease/);
  assert.match(workflow, /apksigner"? verify/);
  assert.match(workflow, /file: server\/Dockerfile/);
  assert.match(workflow, /load: true/);
  assert.match(workflow, /Smoke test local mode without database configuration/);
  assert.match(workflow, /SYNC_MODE=local/);
  assert.match(workflow, /\/api\/v1\/health/);

  for (const manifestPath of ["package.json", "client/package.json", "server/package.json"]) {
    const manifest = JSON.parse(readFileSync(join(repositoryRoot, manifestPath), "utf8"));
    assert.equal(manifest.scripts?.postinstall, undefined, `${manifestPath} 不应在安装后自动修改依赖`);
    assert.equal(manifest.scripts?.["install-missing"], undefined, `${manifestPath} 不应自动补装依赖`);
    assert.equal(manifest.scripts?.preinstall, undefined, `${manifestPath} 不应在安装时联网执行 npx`);
  }
});
