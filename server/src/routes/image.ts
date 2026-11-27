import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { authMiddleware, getAuthenticatedUserId } from '../middleware/auth.js';
import { globalStorage } from '../storage/global-storage.js';
import { getConfiguredStorageKey } from '../storage/storage-key.js';
import { uploadLimiter } from '../middleware/rate-limit.js';
import { getPool } from '../storage/database/postgres-client.js';
import { recordUploadedObject, refreshUserStorageUsage, StorageQuotaExceededError } from '../storage/object-lifecycle.js';
import {
  IMAGE_TEMP_ROOT,
  MAX_PROCESSED_IMAGE_BYTES,
  ImageValidationError,
  buildProcessedObjectKey,
  calculateTransformOutputSize,
  cleanupImageTempDirectory,
  createImageTempDirectory,
  inspectImageBuffer,
  validateCornerPoints,
  validateImageDimensions,
  validateOutputDimensions,
} from '../utils/image-security.js';

const router = express.Router();

const ALLOWED_MODES = ['auto', 'enhance', 'binarize', 'original', 'document', 'skip'] as const;
type ProcessMode = typeof ALLOWED_MODES[number];
const ALLOWED_COMMANDS = ['process', 'transform', 'detect_edges', 'get_size'] as const;
type CommandType = typeof ALLOWED_COMMANDS[number];
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const MAX_BASE64_IMAGE_BYTES = 20 * 1024 * 1024;
const PROCESS_TIMEOUT_MS = 30_000;
const MAX_PROCESS_STDOUT_BYTES = 22 * 1024 * 1024;
const MAX_PROCESS_STDERR_BYTES = 64 * 1024;

const storage = globalStorage;

type ImageRequest = Request & { imageTempDir?: string };

interface ProcessResult {
  success: boolean;
  image?: string;
  error?: string;
  edges_detected?: boolean;
  edges?: number[][];
  original_size?: { width: number; height: number };
  processed_size?: { width: number; height: number };
  size?: { width: number; height: number };
  info?: {
    best_strategy?: string;
    confidence?: number;
    all_strategies?: Array<{ strategy: string; score: number; success: boolean }>;
  };
}

class PythonProcessError extends Error {
  readonly kind: 'timeout' | 'output' | 'spawn' | 'exit';

  constructor(kind: 'timeout' | 'output' | 'spawn' | 'exit', message: string) {
    super(message);
    this.name = 'PythonProcessError';
    this.kind = kind;
  }
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, callback) => {
      const directory = (req as ImageRequest).imageTempDir;
      if (!directory) return callback(new Error('Missing request image directory'), '');
      callback(null, directory);
    },
    filename: (_req, file, callback) => {
      const extension = file.mimetype === 'image/png' ? '.png'
        : file.mimetype === 'image/webp' ? '.webp'
          : file.mimetype === 'image/heic' ? '.heic'
            : file.mimetype === 'image/heif' ? '.heif' : '.jpg';
      callback(null, `${randomUUID()}${extension}`);
    },
  }),
  limits: { fileSize: MAX_BASE64_IMAGE_BYTES, files: 1 },
  fileFilter: (_req, file, callback) => {
    callback(null, ALLOWED_IMAGE_TYPES.has(file.mimetype));
  },
});

function validateMode(mode: unknown): ProcessMode {
  return typeof mode === 'string' && ALLOWED_MODES.includes(mode as ProcessMode)
    ? mode as ProcessMode
    : 'auto';
}

function validateCommand(command: string): CommandType | null {
  return ALLOWED_COMMANDS.includes(command as CommandType) ? command as CommandType : null;
}

function cleanupRequestDirectory(req: ImageRequest): void {
  const directory = req.imageTempDir;
  cleanupImageTempDirectory(directory);
  if (req.imageTempDir === directory) delete req.imageTempDir;
}

const uploadSingleImage = (req: Request, res: Response, next: NextFunction): void => {
  const imageReq = req as ImageRequest;
  try {
    imageReq.imageTempDir = createImageTempDirectory(getAuthenticatedUserId(req));
  } catch (error) {
    next(error);
    return;
  }

  const cleanup = () => cleanupRequestDirectory(imageReq);
  res.once('finish', cleanup);
  res.once('close', cleanup);
  upload.single('image')(req, res, (error) => {
    if (error) {
      cleanup();
      const tooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
      res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? 'Image file is too large' : 'Invalid image upload' });
      return;
    }
    next();
  });
};

function validateFilePath(filePath: string): boolean {
  if (!filePath || filePath.includes('..') || filePath.includes('~')) return false;
  const resolved = path.resolve(filePath);
  return path.dirname(path.dirname(resolved)) === path.resolve(IMAGE_TEMP_ROOT);
}

async function readImageMetadata(buffer: Buffer, limitInputPixels: number) {
  try {
    return await sharp(buffer, { limitInputPixels }).metadata();
  } catch {
    throw new ImageValidationError('Invalid or oversized image');
  }
}

async function decodeBase64Image(value: unknown): Promise<{ buffer: Buffer; dimensions: { width: number; height: number }; mimetype: string }> {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ImageValidationError('Invalid image data');
  }
  const commaIndex = value.indexOf(',');
  if (commaIndex >= 0 && !/^data:image\//i.test(value)) {
    throw new ImageValidationError('Invalid image data URI');
  }
  const base64Data = commaIndex >= 0 ? value.slice(commaIndex + 1) : value;
  if (base64Data.length > Math.ceil(MAX_BASE64_IMAGE_BYTES * 4 / 3) + 4096 || !/^[A-Za-z0-9+/\s]+=*$/.test(base64Data)) {
    throw new ImageValidationError('Image data exceeds the allowed limit');
  }
  const buffer = Buffer.from(base64Data, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_BASE64_IMAGE_BYTES) {
    throw new ImageValidationError('Image data exceeds the allowed limit');
  }
  const metadata = await readImageMetadata(buffer, 20_000_000);
  if (!metadata.format) throw new ImageValidationError('Unsupported image format');
  const mimetype = `image/${metadata.format}`;
  const dimensions = await inspectImageBuffer(buffer, mimetype);
  return { buffer, dimensions, mimetype };
}

function killProcessTree(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return;
  try {
    if (process.platform !== 'win32') {
      process.kill(-child.pid, 'SIGKILL');
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    try { child.kill('SIGKILL'); } catch { /* already exited */ }
  }
}

function runPythonScript(scriptPath: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [scriptPath, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killProcessTree(child);
      reject(new PythonProcessError('timeout', 'Image processor timed out'));
    }, PROCESS_TIMEOUT_MS);

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killProcessTree(child);
      reject(error);
    };

    child.stdout?.on('data', (data: Buffer) => {
      if (settled) return;
      stdoutBytes += data.length;
      if (stdoutBytes > MAX_PROCESS_STDOUT_BYTES) {
        fail(new PythonProcessError('output', 'Image processor stdout limit exceeded'));
        return;
      }
      stdout += data.toString();
    });
    child.stderr?.on('data', (data: Buffer) => {
      if (settled) return;
      stderrBytes += data.length;
      if (stderrBytes > MAX_PROCESS_STDERR_BYTES) {
        fail(new PythonProcessError('output', 'Image processor stderr limit exceeded'));
        return;
      }
      stderr += data.toString();
    });
    child.on('error', () => fail(new PythonProcessError('spawn', 'Failed to start image processor')));
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function decodeProcessedImage(value: string): Buffer {
  if (value.length > Math.ceil(MAX_PROCESSED_IMAGE_BYTES * 4 / 3) + 4096 || !/^[A-Za-z0-9+/\s]+=*$/.test(value)) {
    throw new ImageValidationError('Processed image exceeds the allowed limit');
  }
  const buffer = Buffer.from(value, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_PROCESSED_IMAGE_BYTES) {
    throw new ImageValidationError('Processed image exceeds the allowed limit');
  }
  return buffer;
}

async function parseProcessorResult(stdout: string): Promise<ProcessResult> {
  let result: ProcessResult;
  try {
    result = JSON.parse(stdout) as ProcessResult;
  } catch {
    throw new ImageValidationError('Invalid JSON output');
  }
  if (!result || typeof result.success !== 'boolean') {
    throw new ImageValidationError('Invalid processor result');
  }
  if (result.success && result.image) {
    const buffer = decodeProcessedImage(result.image);
    const metadata = await readImageMetadata(buffer, 12_000_000);
    if (metadata.format !== 'jpeg' || !metadata.width || !metadata.height) {
      throw new ImageValidationError('Invalid processed image');
    }
    const dimensions = validateOutputDimensions(metadata);
    if (result.processed_size) {
      const declared = validateOutputDimensions(result.processed_size);
      if (declared.width !== dimensions.width || declared.height !== dimensions.height) {
        throw new ImageValidationError('Processed image dimensions do not match its metadata');
      }
    }
  }
  return result;
}

async function runDocumentScanner(args: string[], dimensions: { width: number; height: number }): Promise<ProcessResult> {
  const command = validateCommand(args[0] || '');
  if (!command) return { success: false, error: 'Invalid command' };
  if (!args[1] || !validateFilePath(args[1])) return { success: false, error: 'Invalid file path' };

  let primaryArgs: string[];
  let fallbackArgs: string[];
  if (command === 'transform') {
    if (!args[3]) return { success: false, error: 'Transform requires points parameter' };
    let points: unknown;
    try { points = JSON.parse(args[3]); } catch { return { success: false, error: 'Invalid points format' }; }
    try {
      const validated = validateCornerPoints(points, dimensions);
      calculateTransformOutputSize(validated);
      const serialized = JSON.stringify(validated);
      primaryArgs = ['transform', args[1], serialized];
      fallbackArgs = ['transform', args[1], serialized];
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Invalid points' };
    }
  } else if (command === 'process') {
    const mode = validateMode(args[2] || 'auto');
    primaryArgs = ['process', args[1], mode];
    fallbackArgs = ['process', args[1], mode];
  } else if (command === 'detect_edges') {
    primaryArgs = ['detect', args[1]];
    fallbackArgs = ['detect-edges', args[1]];
  } else {
    primaryArgs = ['get_size', args[1]];
    fallbackArgs = ['get_size', args[1]];
  }

  const scriptPath = path.join(process.cwd(), 'scripts/document_scanner.py');
  const primary = await runPythonScript(scriptPath, primaryArgs);
  if (primary.code === 0 && primary.stdout) {
    if (primary.stderr) console.error('Document scanner stderr:', primary.stderr.slice(0, 4096));
    return parseProcessorResult(primary.stdout);
  }

  const fallbackPath = path.join(process.cwd(), 'scripts/image_processor.py');
  const fallback = await runPythonScript(fallbackPath, fallbackArgs);
  if (fallback.code === 0 && fallback.stdout) {
    if (fallback.stderr) console.error('Image processor stderr:', fallback.stderr.slice(0, 4096));
    return parseProcessorResult(fallback.stdout);
  }
  console.error('Document scanner failed:', (primary.stderr || fallback.stderr).slice(0, 4096));
  return { success: false, error: 'Document scanning failed' };
}

async function uploadProcessedImage(
  buffer: Buffer,
  userId: string,
  category: 'processed' | 'transformed',
): Promise<{ url: string; key: string }> {
  const key = buildProcessedObjectKey(userId, category);
  const uploadedFileKey = await storage.uploadFile({ fileContent: buffer, fileName: key, contentType: 'image/jpeg' });
  const fileKey = getConfiguredStorageKey(uploadedFileKey);
  if (!fileKey || fileKey !== key) throw new Error('对象存储返回了无效的文件 key');
  const pool = getPool();
  try {
    await recordUploadedObject(pool, userId, fileKey, buffer.length, 'image/jpeg');
  } catch (error) {
    await storage.deleteFile({ fileKey: fileKey }).catch(() => undefined);
    throw error;
  }
  await refreshUserStorageUsage(pool, userId);
  const url = await storage.generatePresignedUrl({ key: fileKey, expireTime: 2_592_000 });
  return { url, key: fileKey };
}

function sendImageError(res: Response, error: unknown, fallback: string): void {
  if (error instanceof ImageValidationError) {
    res.status(400).json({ error: error.message });
    return;
  }
  if (error instanceof StorageQuotaExceededError) {
    res.status(413).json({ error: 'Storage quota exceeded' });
    return;
  }
  if (error instanceof PythonProcessError) {
    res.status(error.kind === 'timeout' ? 504 : error.kind === 'output' ? 413 : 500)
      .json({ error: error.kind === 'timeout' ? 'Image processing timed out' : fallback });
    return;
  }
  console.error(fallback, error);
  res.status(500).json({ error: fallback });
}

router.post('/process', authMiddleware, uploadLimiter, uploadSingleImage, async (req: Request, res: Response) => {
  const imageReq = req as ImageRequest;
  try {
    if (!req.file) return res.status(400).json({ error: 'No image file provided' });
    const userId = getAuthenticatedUserId(req);
    const dimensions = await inspectImageBuffer(await fs.promises.readFile(req.file.path), req.file.mimetype);
    const result = await runDocumentScanner(['process', req.file.path, validateMode(req.body.mode)], dimensions);
    if (!result.success) return res.status(422).json({ error: 'Image processing failed' });
    if (!result.image) return res.status(500).json({ error: 'No processed image returned' });
    const { url, key } = await uploadProcessedImage(decodeProcessedImage(result.image), userId, 'processed');
    return res.json({
      success: true, url, key,
      edgesDetected: result.edges_detected || false,
      edges: result.edges,
      originalSize: result.original_size,
      processedSize: result.processed_size,
    });
  } catch (error) {
    sendImageError(res, error, 'Image processing failed');
  } finally {
    cleanupRequestDirectory(imageReq);
  }
});

router.post('/transform', authMiddleware, uploadLimiter, uploadSingleImage, async (req: Request, res: Response) => {
  const imageReq = req as ImageRequest;
  try {
    if (!req.file) return res.status(400).json({ error: 'No image file provided' });
    if (typeof req.body.points !== 'string') return res.status(400).json({ error: 'No points provided' });
    const userId = getAuthenticatedUserId(req);
    const dimensions = await inspectImageBuffer(await fs.promises.readFile(req.file.path), req.file.mimetype);
    let points: unknown;
    try { points = JSON.parse(req.body.points); } catch { throw new ImageValidationError('Invalid points format'); }
    const validatedPoints = validateCornerPoints(points, dimensions);
    calculateTransformOutputSize(validatedPoints);
    const result = await runDocumentScanner(['transform', req.file.path, '', JSON.stringify(validatedPoints)], dimensions);
    if (!result.success) return res.status(422).json({ error: 'Image transformation failed' });
    if (!result.image) return res.status(500).json({ error: 'No transformed image returned' });
    const { url, key } = await uploadProcessedImage(decodeProcessedImage(result.image), userId, 'transformed');
    return res.json({ success: true, url, key, originalSize: result.original_size, processedSize: result.processed_size });
  } catch (error) {
    sendImageError(res, error, 'Image transformation failed');
  } finally {
    cleanupRequestDirectory(imageReq);
  }
});

router.post('/base64-process', authMiddleware, uploadLimiter, async (req: Request, res: Response) => {
  let directory: string | undefined;
  try {
    const userId = getAuthenticatedUserId(req);
    const { buffer, dimensions } = await decodeBase64Image(req.body.image);
    directory = createImageTempDirectory(userId);
    const inputPath = path.join(directory, 'input.jpg');
    fs.writeFileSync(inputPath, buffer, { mode: 0o600 });
    const result = await runDocumentScanner(['process', inputPath, validateMode(req.body.mode)], dimensions);
    if (!result.success) return res.status(422).json({ error: 'Image processing failed' });
    if (!result.image) return res.status(500).json({ error: 'No processed image returned' });
    const { url, key } = await uploadProcessedImage(decodeProcessedImage(result.image), userId, 'processed');
    return res.json({
      success: true, url, key,
      edgesDetected: result.edges_detected || false,
      edges: result.edges,
      originalSize: result.original_size,
      processedSize: result.processed_size,
    });
  } catch (error) {
    sendImageError(res, error, 'Image processing failed');
  } finally {
    cleanupImageTempDirectory(directory);
  }
});

router.post('/detect-edges', authMiddleware, uploadLimiter, uploadSingleImage, async (req: Request, res: Response) => {
  const imageReq = req as ImageRequest;
  try {
    if (!req.file) return res.status(400).json({ error: 'No image file provided' });
    const dimensions = await inspectImageBuffer(await fs.promises.readFile(req.file.path), req.file.mimetype);
    const result = await runDocumentScanner(['detect_edges', req.file.path], dimensions);
    if (!result.success) return res.status(422).json({ error: 'Edge detection failed' });
    return res.json({
      success: true,
      edgesDetected: result.edges_detected || false,
      edges: result.edges,
      originalSize: result.original_size,
    });
  } catch (error) {
    sendImageError(res, error, 'Edge detection failed');
  } finally {
    cleanupRequestDirectory(imageReq);
  }
});

router.post('/base64-detect-edges', authMiddleware, uploadLimiter, async (req: Request, res: Response) => {
  let directory: string | undefined;
  try {
    const { buffer, dimensions } = await decodeBase64Image(req.body.image);
    directory = createImageTempDirectory(getAuthenticatedUserId(req));
    const inputPath = path.join(directory, 'input.jpg');
    fs.writeFileSync(inputPath, buffer, { mode: 0o600 });
    const result = await runDocumentScanner(['detect_edges', inputPath], dimensions);
    if (!result.success) return res.status(422).json({ error: 'Edge detection failed' });
    return res.json({
      success: true,
      edgesDetected: result.edges_detected || false,
      edges: result.edges,
      originalSize: result.original_size,
      info: result.info,
    });
  } catch (error) {
    sendImageError(res, error, 'Edge detection failed');
  } finally {
    cleanupImageTempDirectory(directory);
  }
});

router.post('/base64-transform', authMiddleware, uploadLimiter, async (req: Request, res: Response) => {
  let directory: string | undefined;
  try {
    const userId = getAuthenticatedUserId(req);
    const { buffer, dimensions } = await decodeBase64Image(req.body.image);
    const relativePoints = req.body.useRelativeCoords === true
      ? validateCornerPoints(req.body.points, dimensions, true)
      : undefined;
    const pixelPoints = relativePoints
      ? relativePoints.map(([x, y]) => [Math.round(x * dimensions.width), Math.round(y * dimensions.height)] as [number, number])
      : validateCornerPoints(req.body.points, dimensions);
    calculateTransformOutputSize(pixelPoints);

    directory = createImageTempDirectory(userId);
    const inputPath = path.join(directory, 'input.jpg');
    fs.writeFileSync(inputPath, buffer, { mode: 0o600 });
    const result = await runDocumentScanner(['transform', inputPath, '', JSON.stringify(pixelPoints)], dimensions);
    if (!result.success) return res.status(422).json({ error: 'Image transformation failed' });
    if (!result.image) return res.status(500).json({ error: 'No transformed image returned' });
    const { url, key } = await uploadProcessedImage(decodeProcessedImage(result.image), userId, 'transformed');
    return res.json({ success: true, url, key, originalSize: result.original_size, processedSize: result.processed_size });
  } catch (error) {
    sendImageError(res, error, 'Image transformation failed');
  } finally {
    cleanupImageTempDirectory(directory);
  }
});

export default router;
