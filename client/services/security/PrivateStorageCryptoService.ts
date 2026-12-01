import * as Crypto from 'expo-crypto';
import { gcm } from '@noble/ciphers/aes.js';
import { Base64 } from 'js-base64';
import * as FileSystem from 'expo-file-system/legacy';
import { getCredential, saveCredential } from './SecureCredentialStore';

const EncodingType = FileSystem.EncodingType;

const KEY_NAME = 'private-storage-key.v1';
const AAD = 'ticketkeeper-private-storage:v1';
const NONCE_LENGTH = 12;

interface EncryptedFileEnvelope {
  version: 1;
  nonce: string;
  ciphertext: string;
}

// 会话内密钥缓存：避免每次加解密都读一遍 Keychain（多图/批量场景放大为 N 次 IPC）。
// 密钥本身常驻 Keychain，缓存不改变安全边界；进程结束自然失效。
let cachedKey: Uint8Array | null = null;
let keyGeneration = 0;

export function clearPrivateStorageKeyCache(): void {
  keyGeneration += 1;
  cachedKey = null;
}

/** 仅供测试重置会话缓存。 */
export function resetKeyCacheForTest(): void {
  clearPrivateStorageKeyCache();
}

async function getExistingKey(): Promise<Uint8Array> {
  if (cachedKey) return cachedKey;
  const generation = keyGeneration;
  const existing = await getCredential(KEY_NAME);
  if (generation !== keyGeneration) throw new Error('隐私会话已锁定');
  if (!existing) throw new Error('私密票据密钥不可用');
  const key = Base64.toUint8Array(existing);
  if (key.length !== 32) throw new Error('私密票据密钥无效');
  cachedKey = key;
  return key;
}

let keyCreationPromise: Promise<Uint8Array> | null = null;

async function getOrCreateKey(): Promise<Uint8Array> {
  try {
    return await getExistingKey();
  } catch (error) {
    if ((error as Error).message !== '私密票据密钥不可用') throw error;
  }
  if (!keyCreationPromise) {
    const generation = keyGeneration;
    keyCreationPromise = (async () => {
      const key = await Crypto.getRandomBytesAsync(32);
      if (generation !== keyGeneration) throw new Error('隐私会话已锁定');
      await saveCredential(KEY_NAME, Base64.fromUint8Array(key));
      if (generation !== keyGeneration) throw new Error('隐私会话已锁定');
      cachedKey = key;
      return key;
    })().finally(() => {
      keyCreationPromise = null;
    });
  }
  return keyCreationPromise;
}

export async function encryptFile(sourcePath: string, targetPath: string): Promise<void> {
  const source = await FileSystem.readAsStringAsync(sourcePath, { encoding: EncodingType.Base64 });
  const generation = keyGeneration;
  const nonce = await Crypto.getRandomBytesAsync(NONCE_LENGTH);
  if (generation !== keyGeneration) throw new Error('隐私会话已锁定');
  const ciphertext = gcm(await getOrCreateKey(), nonce, new TextEncoder().encode(AAD)).encrypt(Base64.toUint8Array(source));
  const envelope: EncryptedFileEnvelope = {
    version: 1,
    nonce: Base64.fromUint8Array(nonce),
    ciphertext: Base64.fromUint8Array(ciphertext),
  };
  // 密文也采用临时文件 + 原文件备份 + 原子替换，避免写一半导致私密数据不可恢复。
  const temporaryPath = `${targetPath}.tmp`;
  const backupPath = `${targetPath}.bak`;
  const payload = JSON.stringify(envelope);
  try {
    await FileSystem.writeAsStringAsync(temporaryPath, payload, { encoding: EncodingType.UTF8 });
    const existing = await FileSystem.getInfoAsync(targetPath);
    await FileSystem.deleteAsync(backupPath, { idempotent: true });
    if (existing.exists) {
      await FileSystem.moveAsync({ from: targetPath, to: backupPath });
    }
    try {
      await FileSystem.moveAsync({ from: temporaryPath, to: targetPath });
    } catch (error) {
      if (existing.exists) {
        await FileSystem.moveAsync({ from: backupPath, to: targetPath }).catch(() => undefined);
      }
      throw error;
    }
    await FileSystem.deleteAsync(backupPath, { idempotent: true });
  } catch (error) {
    await FileSystem.deleteAsync(temporaryPath, { idempotent: true }).catch(() => undefined);
    throw error;
  }
}

/** 解密失败时需要原样透传的诊断信息，其余异常统一归为文件损坏。 */
const DECRYPT_PRESERVED_ERRORS = new Set(['隐私会话已锁定', '私密票据密钥不可用', '私密票据密钥无效']);

export async function decryptFile(sourcePath: string, targetPath: string): Promise<void> {
  const generation = keyGeneration;
  const raw = await FileSystem.readAsStringAsync(sourcePath, { encoding: EncodingType.UTF8 });
  // 同目录 rename 才是原子替换；先写唯一临时文件，避免中断后复用半份明文。
  const temporaryPath = `${targetPath}.${Crypto.randomUUID()}.tmp`;
  try {
    const envelope = JSON.parse(raw) as EncryptedFileEnvelope;
    if (envelope.version !== 1) throw new Error('unsupported version');
    if (typeof envelope.nonce !== 'string' || typeof envelope.ciphertext !== 'string') {
      throw new Error('invalid envelope');
    }
    const nonce = Base64.toUint8Array(envelope.nonce);
    const ciphertext = Base64.toUint8Array(envelope.ciphertext);
    if (nonce.length !== NONCE_LENGTH || ciphertext.length === 0) {
      throw new Error('invalid envelope');
    }
    const plaintext = gcm(
      await getExistingKey(),
      nonce,
      new TextEncoder().encode(AAD),
    ).decrypt(ciphertext);
    if (generation !== keyGeneration) throw new Error('隐私会话已锁定');
    await FileSystem.writeAsStringAsync(temporaryPath, Base64.fromUint8Array(plaintext), { encoding: EncodingType.Base64 });
    if (generation !== keyGeneration) throw new Error('隐私会话已锁定');
    await FileSystem.moveAsync({ from: temporaryPath, to: targetPath });
    if (generation !== keyGeneration) {
      await FileSystem.deleteAsync(targetPath, { idempotent: true }).catch(() => undefined);
      throw new Error('隐私会话已锁定');
    }
  } catch (error) {
    // 会话锁定与密钥缺失/无效的处置方式与“文件损坏”不同（重解锁或重设隐私箱），保留原始诊断。
    if (error instanceof Error && DECRYPT_PRESERVED_ERRORS.has(error.message)) throw error;
    throw new Error('私密票据文件已损坏');
  } finally {
    await FileSystem.deleteAsync(temporaryPath, { idempotent: true }).catch(() => undefined);
  }
}

/** 递归清理进程死亡留下的明文/写入中间文件；由存储启动链在恢复密文后调用。 */
export async function cleanupLegacyPrivateTemporaryFiles(rootDirectory: string): Promise<void> {
  const walk = async (directory: string): Promise<void> => {
    const info = await FileSystem.getInfoAsync(directory);
    if (!info.exists || !info.isDirectory) return;
    const entries = await FileSystem.readDirectoryAsync(directory);
    for (const entry of entries) {
      const path = `${directory}/${entry}`;
      if (/\.plain$/.test(entry) || entry.endsWith('.tmp')) {
        await FileSystem.deleteAsync(path, { idempotent: true });
        continue;
      }
      const childInfo = await FileSystem.getInfoAsync(path);
      if (childInfo.exists && childInfo.isDirectory) await walk(path);
    }
  };
  await walk(rootDirectory);
}
