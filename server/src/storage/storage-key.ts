import { getS3Config } from "../config/env.js";

const s3Config = getS3Config();
const configuredStorageHost = new URL(s3Config.endpointUrl).host;

export function isConfiguredStorageUrl(value: string): boolean {
  try {
    const host = new URL(value).host;
    return host === configuredStorageHost || host === `${s3Config.bucketName}.${configuredStorageHost}`;
  } catch {
    return false;
  }
}

export function getConfiguredStorageKey(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;

  const normalizedValue = value.trim();
  if (!normalizedValue.startsWith("http://") && !normalizedValue.startsWith("https://")) {
    return normalizedValue;
  }

  if (!isConfiguredStorageUrl(normalizedValue)) return null;

  const url = new URL(normalizedValue);
  const path = url.pathname.replace(/^\//, "");
  const bucketPrefix = `${s3Config.bucketName}/`;
  return path.startsWith(bucketPrefix) ? path.slice(bucketPrefix.length) : path || null;
}
