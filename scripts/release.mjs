#!/usr/bin/env node
/**
 * 票夹管家发版脚本：把版本号一次性写入所有需要同步的位置，并重生成 site/version.json 与 site/changelog.json。
 *
 * 用法：
 *   node scripts/release.mjs <version> [--code <n>] [--apk <path>] [--notes <text>] [--size <bytes>] [--dry-run]
 *   node scripts/release.mjs --check
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FILE = {
  packageJson: 'client/package.json',
  appConfig: 'client/app.config.ts',
  buildGradle: 'client/android/app/build.gradle',
  readme: 'README.md',
  readmeEn: 'README.en.md',
  indexHtml: 'site/index.html',
  versionJson: 'site/version.json',
  changelogJson: 'site/changelog.json',
};

const ANDROID_PACKAGE = 'site.foxzzz.piaoju';
const DOWNLOAD_PAGE = 'https://piaoju.foxzzz.site/';
const RELEASE_BASE = 'https://github.com/babydu/piaojuguanjia-done/releases/download';

class ReleaseError extends Error {}

const assetName = version => `piaojuguanjia-v${version}-release.apk`;
const apkUrl = version => `${RELEASE_BASE}/v${version}/${assetName(version)}`;

const abs = relative => path.join(ROOT, relative);
const read = relative => fs.readFileSync(abs(relative), 'utf8');
const exists = relative => fs.existsSync(abs(relative));

/** 只取第一处匹配，缺失时以明确原因失败，避免静默写入错位置。 */
function firstMatch(source, regex, label, file) {
  const match = source.match(regex);
  if (!match) throw new ReleaseError(`${file} 中未找到${label}`);
  return match;
}

function replaceFirst(source, regex, replacement, label, file) {
  if (!regex.test(source)) throw new ReleaseError(`${file} 中未找到${label}`);
  return source.replace(regex, replacement);
}

function localDate(now = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// ---------------------------------------------------------------- 读取当前值

function currentState() {
  const packageJson = JSON.parse(read(FILE.packageJson));
  const appConfig = read(FILE.appConfig);
  const gradle = read(FILE.buildGradle);
  const readme = read(FILE.readme);
  const readmeEn = read(FILE.readmeEn);
  const indexHtml = read(FILE.indexHtml);
  return {
    packageVersion: packageJson.version,
    appConfigVersion: firstMatch(appConfig, /"version":\s*"([^"]+)"/, ' version', FILE.appConfig)[1],
    appConfigVersionCode: Number(firstMatch(appConfig, /"versionCode":\s*(\d+)/, ' versionCode', FILE.appConfig)[1]),
    gradleVersionCode: Number(firstMatch(gradle, /versionCode\s+(\d+)/, ' versionCode', FILE.buildGradle)[1]),
    gradleVersionName: firstMatch(gradle, /versionName\s+"([^"]+)"/, ' versionName', FILE.buildGradle)[1],
    readmeVersion: firstMatch(readme, /^> 版本：(\S+?)（/m, '版本行', FILE.readme)[1],
    readmeVersionCode: Number(firstMatch(readme, /^> 版本：\S+?（`versionCode (\d+)`）/m, '版本行 versionCode', FILE.readme)[1]),
    readmeEnVersion: firstMatch(readmeEn, /^> Version:\s*(\S+?)\s*\(/m, 'Version line', FILE.readmeEn)[1],
    readmeEnVersionCode: Number(firstMatch(readmeEn, /^> Version:\s*\S+?\s*\(`versionCode (\d+)`\)/m, 'Version line versionCode', FILE.readmeEn)[1]),
    softwareVersion: firstMatch(indexHtml, /"softwareVersion":\s*"([^"]+)"/, 'softwareVersion', FILE.indexHtml)[1],
  };
}

function readVersionJson() {
  if (!exists(FILE.versionJson)) throw new ReleaseError(`${FILE.versionJson} 不存在`);
  try {
    return JSON.parse(read(FILE.versionJson));
  } catch (error) {
    throw new ReleaseError(`${FILE.versionJson} 不是合法 JSON：${error.message}`);
  }
}

/** 缺文件时按空清单处理；文件存在但内容不合法时失败，避免把坏数据覆盖成新清单。 */
function readChangelog() {
  if (!exists(FILE.changelogJson)) return [];
  let list;
  try {
    list = JSON.parse(read(FILE.changelogJson));
  } catch (error) {
    throw new ReleaseError(`${FILE.changelogJson} 不是合法 JSON：${error.message}`);
  }
  if (!Array.isArray(list)) throw new ReleaseError(`${FILE.changelogJson} 顶层应为数组`);
  return list;
}

function splitNotes(notes) {
  if (typeof notes !== 'string' || notes.trim() === '') return ['常规更新'];
  const items = notes.split(/[；\n\r]+/).map(item => item.trim()).filter(Boolean);
  return items.length > 0 ? items : ['常规更新'];
}

// ---------------------------------------------------------------- 只改版本相关片段

const ASSET_URL_PATTERN = /releases\/download\/v[\w.]+?\/piaojuguanjia-v[\w.]+?-release\.apk/g;
const SOFTWARE_VERSION_PATTERN = /("softwareVersion":\s*")[^"]+(")/;
const HERO_META_PATTERN = /(<p class="hero-meta">(?:<span data-download-version>)?)v[0-9][0-9A-Za-z.-]*/;
const DOWNLOAD_BUTTON_PATTERN = /(加速下载 APK · (?:<span data-download-version>)?)v[0-9][0-9A-Za-z.-]*/;

function rewriteTextFiles(version, versionCode) {
  const edits = [];

  const packageJsonBefore = read(FILE.packageJson);
  edits.push({
    file: FILE.packageJson,
    before: packageJsonBefore,
    after: replaceFirst(packageJsonBefore, /("version":\s*")[^"]+(")/, `$1${version}$2`, ' version', FILE.packageJson),
  });

  const appConfigBefore = read(FILE.appConfig);
  edits.push({
    file: FILE.appConfig,
    before: appConfigBefore,
    after: replaceFirst(
      replaceFirst(appConfigBefore, /("version":\s*")[^"]+(")/, `$1${version}$2`, ' version', FILE.appConfig),
      /("versionCode":\s*)\d+/,
      `$1${versionCode}`,
      ' versionCode',
      FILE.appConfig,
    ),
  });

  const gradleBefore = read(FILE.buildGradle);
  edits.push({
    file: FILE.buildGradle,
    before: gradleBefore,
    after: replaceFirst(
      replaceFirst(gradleBefore, /versionCode\s+\d+/, `versionCode ${versionCode}`, ' versionCode', FILE.buildGradle),
      /versionName\s+"[^"]+"/,
      `versionName "${version}"`,
      ' versionName',
      FILE.buildGradle,
    ),
  });

  const readmeBefore = read(FILE.readme);
  edits.push({
    file: FILE.readme,
    before: readmeBefore,
    after: replaceFirst(
      readmeBefore,
      /^> 版本：\S+?（`versionCode \d+`）/m,
      `> 版本：${version}（\`versionCode ${versionCode}\`）`,
      '版本行',
      FILE.readme,
    ),
  });

  const readmeEnBefore = read(FILE.readmeEn);
  edits.push({
    file: FILE.readmeEn,
    before: readmeEnBefore,
    after: replaceFirst(
      readmeEnBefore,
      /^> Version:\s*\S+?\s*\(`versionCode \d+`\)/m,
      `> Version: ${version} (\`versionCode ${versionCode}\`)`,
      'Version line',
      FILE.readmeEn,
    ),
  });

  const indexHtmlBefore = read(FILE.indexHtml);
  const assetMatches = indexHtmlBefore.match(ASSET_URL_PATTERN) ?? [];
  if (assetMatches.length === 0) throw new ReleaseError(`${FILE.indexHtml} 中未找到 APK 下载地址`);
  const heroMeta = HERO_META_PATTERN.test(indexHtmlBefore);
  const downloadButton = DOWNLOAD_BUTTON_PATTERN.test(indexHtmlBefore);
  if (!heroMeta || !downloadButton) throw new ReleaseError(`${FILE.indexHtml} 中未找到版本文案`);
  edits.push({
    file: FILE.indexHtml,
    before: indexHtmlBefore,
    after: indexHtmlBefore
      .replace(SOFTWARE_VERSION_PATTERN, `$1${version}$2`)
      .replace(ASSET_URL_PATTERN, `releases/download/v${version}/${assetName(version)}`)
      .replace(HERO_META_PATTERN, `$1v${version}`)
      .replace(DOWNLOAD_BUTTON_PATTERN, `$1v${version}`),
  });

  return edits;
}

function buildVersionJson({ version, versionCode, apkPath, size, notes }) {
  let sizeBytes = size;
  let sha256 = '';
  if (apkPath) {
    const apkAbsolute = path.resolve(apkPath);
    if (!fs.existsSync(apkAbsolute)) throw new ReleaseError(`APK 不存在：${apkAbsolute}`);
    if (sizeBytes == null) sizeBytes = fs.statSync(apkAbsolute).size;
    sha256 = crypto.createHash('sha256').update(fs.readFileSync(apkAbsolute)).digest('hex');
  }
  if (sizeBytes == null) {
    const previous = exists(FILE.versionJson) ? readVersionJson().sizeBytes : null;
    sizeBytes = typeof previous === 'number' ? previous : 0;
  }
  return {
    version,
    versionCode,
    package: ANDROID_PACKAGE,
    apkUrl: apkUrl(version),
    downloadPage: DOWNLOAD_PAGE,
    sizeBytes,
    sha256,
    releasedAt: localDate(),
    notes: notes ?? '',
  };
}

/** 新版本条目置顶；同版本重跑时替换旧条目，避免重复。 */
function buildChangelogEdit({ version, versionCode, notes }) {
  const before = exists(FILE.changelogJson) ? read(FILE.changelogJson) : '';
  const entries = readChangelog().filter(entry => !(entry && entry.version === version));
  const entry = { version, versionCode, date: localDate(), notes: splitNotes(notes) };
  const after = `${JSON.stringify([entry, ...entries], null, 2)}\n`;
  return { file: FILE.changelogJson, before, after };
}

// ---------------------------------------------------------------- 校验

function check() {
  const problems = [];
  const state = currentState();
  const versionJson = readVersionJson();

  const versions = [
    [FILE.packageJson, state.packageVersion],
    [FILE.appConfig, state.appConfigVersion],
    [FILE.buildGradle, state.gradleVersionName],
    [FILE.readme, state.readmeVersion],
    [FILE.readmeEn, state.readmeEnVersion],
    [FILE.indexHtml, state.softwareVersion],
    [FILE.versionJson, versionJson.version],
  ];
  const expected = state.packageVersion;
  for (const [file, value] of versions) {
    if (value !== expected) problems.push(`${file} 版本为 ${value}，应以 ${expected} 为准`);
  }

  const codes = [
    [FILE.appConfig, state.appConfigVersionCode],
    [FILE.buildGradle, state.gradleVersionCode],
    [FILE.versionJson, versionJson.versionCode],
  ];
  for (const [file, value] of codes) {
    if (value !== state.appConfigVersionCode) problems.push(`${file} versionCode 为 ${value}，app.config.ts 为 ${state.appConfigVersionCode}`);
  }
  if (state.readmeVersionCode !== state.appConfigVersionCode) {
    problems.push(`${FILE.readme} versionCode 为 ${state.readmeVersionCode}，app.config.ts 为 ${state.appConfigVersionCode}`);
  }
  if (state.readmeEnVersionCode !== state.appConfigVersionCode) {
    problems.push(`${FILE.readmeEn} versionCode 为 ${state.readmeEnVersionCode}，app.config.ts 为 ${state.appConfigVersionCode}`);
  }

  const expectedSuffix = `/v${expected}/${assetName(expected)}`;
  if (typeof versionJson.apkUrl !== 'string' || !versionJson.apkUrl.endsWith(expectedSuffix)) {
    problems.push(`${FILE.versionJson} apkUrl 应为以 ${expectedSuffix} 结尾的地址`);
  }
  for (const field of ['version', 'versionCode', 'package', 'apkUrl', 'downloadPage', 'sizeBytes', 'sha256', 'releasedAt', 'notes']) {
    if (!(field in versionJson)) problems.push(`${FILE.versionJson} 缺少字段 ${field}`);
  }
  if ('sha256' in versionJson && typeof versionJson.sha256 !== 'string') problems.push(`${FILE.versionJson} sha256 必须是字符串`);

  if (!exists(FILE.changelogJson)) {
    problems.push(`${FILE.changelogJson} 不存在`);
  } else {
    let changelog = null;
    try {
      changelog = readChangelog();
    } catch (error) {
      problems.push(error.message);
    }
    if (changelog && !changelog.some(entry => entry && entry.version === versionJson.version)) {
      problems.push(`${FILE.changelogJson} 缺少当前版本 ${versionJson.version} 的条目`);
    }
  }

  const indexHtml = read(FILE.indexHtml);
  const hrefs = [...indexHtml.matchAll(/href="([^"]+)"/g)].map(match => match[1])
    .filter(href => /\.apk(?:$|[?#])/i.test(href) || href.includes('piaojuguanjia-done/releases/download'));
  if (hrefs.length === 0) problems.push(`${FILE.indexHtml} 中未找到 APK 下载链接`);
  for (const href of hrefs) {
    if (!href.includes(`/v${expected}/`)) problems.push(`${FILE.indexHtml} 下载链接未指向 v${expected}：${href}`);
  }

  if (problems.length > 0) {
    console.error('版本号一致性校验失败：');
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exitCode = 1;
    return;
  }
  console.log(`版本号一致性校验通过：${expected}（versionCode ${state.appConfigVersionCode}）`);
}

// ---------------------------------------------------------------- 写入 / dry-run

function changedLines(before, after) {
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  const differences = [];
  for (let index = 0; index < Math.max(beforeLines.length, afterLines.length); index += 1) {
    if (beforeLines[index] !== afterLines[index]) {
      differences.push({ line: index + 1, before: beforeLines[index], after: afterLines[index] });
    }
  }
  return differences;
}

function report(file, before, after, dryRun) {
  const differences = changedLines(before, after);
  console.log(`  ${file}（${differences.length} 行变更）`);
  for (const difference of differences.slice(0, 5)) {
    if (difference.before !== undefined) console.log(`    - ${difference.before.trim()}`);
    if (difference.after !== undefined) console.log(`    + ${difference.after.trim()}`);
  }
  if (differences.length > 5) console.log(`    … 其余 ${differences.length - 5} 行省略`);
  if (!dryRun && differences.length > 0) fs.writeFileSync(abs(file), after);
}

function parseArgs(argv) {
  const options = { check: false, dryRun: false, version: null, code: null, apk: null, notes: null, size: null };
  const valueOf = (index, flag) => {
    const value = argv[index];
    if (value === undefined || value.startsWith('--')) throw new ReleaseError(`${flag} 缺少取值`);
    return value;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--check') options.check = true;
    else if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--code') options.code = Number(valueOf((index += 1), '--code'));
    else if (argument === '--apk') options.apk = valueOf((index += 1), '--apk');
    else if (argument === '--notes') options.notes = valueOf((index += 1), '--notes');
    else if (argument === '--size') options.size = Number(valueOf((index += 1), '--size'));
    else if (argument.startsWith('--')) throw new ReleaseError(`未知参数：${argument}`);
    else if (options.version) throw new ReleaseError(`多余的参数：${argument}`);
    else options.version = argument;
  }
  return options;
}

function release(options) {
  const version = options.version;
  if (!version || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new ReleaseError(`版本号格式应为 x.y.z，收到：${version ?? '（空）'}`);
  }
  if (options.code != null && (!Number.isInteger(options.code) || options.code <= 0)) {
    throw new ReleaseError(`--code 必须是正整数，收到：${options.code}`);
  }
  if (options.size != null && (!Number.isInteger(options.size) || options.size < 0)) {
    throw new ReleaseError(`--size 必须是非负整数，收到：${options.size}`);
  }

  const state = currentState();
  const versionCode = options.code ?? state.appConfigVersionCode + 1;
  const edits = rewriteTextFiles(version, versionCode);

  const versionJsonBefore = exists(FILE.versionJson) ? read(FILE.versionJson) : '';
  const versionJsonAfter = `${JSON.stringify(buildVersionJson({
    version,
    versionCode,
    apkPath: options.apk,
    size: options.size,
    notes: options.notes,
  }), null, 2)}\n`;
  edits.push({ file: FILE.versionJson, before: versionJsonBefore, after: versionJsonAfter });
  edits.push(buildChangelogEdit({ version, versionCode, notes: options.notes }));

  console.log(options.dryRun ? `即将发布 ${version}（versionCode ${versionCode}），dry-run 模式不落盘：` : `写入版本 ${version}（versionCode ${versionCode}）：`);
  let changedFiles = 0;
  for (const edit of edits) {
    if (edit.before === edit.after) {
      console.log(`  ${edit.file}（无变更）`);
      continue;
    }
    changedFiles += 1;
    report(edit.file, edit.before, edit.after, options.dryRun);
  }
  if (changedFiles === 0) {
    console.log('所有文件已是目标版本，无需改动。');
    return;
  }
  console.log(options.dryRun
    ? `dry-run 完成：${changedFiles} 个文件将被修改，未写入磁盘。`
    : `完成：已更新 ${changedFiles} 个文件。`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.check) {
    if (options.version || options.dryRun) throw new ReleaseError('--check 不能与版本号或 --dry-run 同时使用');
    check();
    return;
  }
  release(options);
}

try {
  main();
} catch (error) {
  if (error instanceof ReleaseError) {
    console.error(`错误：${error.message}`);
    process.exit(1);
  }
  console.error(error);
  process.exit(1);
}
