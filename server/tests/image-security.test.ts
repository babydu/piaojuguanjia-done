import assert from 'node:assert/strict';
import fs from 'node:fs';
import sharp from 'sharp';
import path from 'node:path';
import test from 'node:test';
import {
  IMAGE_TEMP_ROOT,
  ImageValidationError,
  buildProcessedObjectKey,
  calculateTransformOutputSize,
  cleanupImageTempDirectory,
  createImageTempDirectory,
  inspectImageBuffer,
  validateCornerPoints,
  validateImageDimensions,
  validateOutputDimensions,
} from '../src/utils/image-security.js';

test('image validation checks real content instead of declared MIME', async () => {
  const png = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#fff' } }).png().toBuffer();
  assert.deepEqual(await inspectImageBuffer(png, 'image/png'), { width: 32, height: 24 });
  await assert.rejects(inspectImageBuffer(png, 'image/jpeg'), /does not match/);
  await assert.rejects(inspectImageBuffer(Buffer.from('not an image'), 'image/png'), /Invalid/);
  await assert.rejects(inspectImageBuffer(png, 'application/octet-stream'), /Unsupported/);
});

test('processed object keys are unique and tenant-scoped', () => {
  const first = buildProcessedObjectKey('tenant-a', 'processed');
  const second = buildProcessedObjectKey('tenant-a', 'processed');
  const otherTenant = buildProcessedObjectKey('tenant-b', 'processed');

  assert.match(first, /^processed\/tenant-a\/[0-9a-f-]{36}\.jpg$/);
  assert.notEqual(first, second);
  assert.match(otherTenant, /^processed\/tenant-b\//);
  assert.notEqual(path.dirname(first), path.dirname(otherTenant));
  assert.throws(() => buildProcessedObjectKey('../tenant-a', 'processed'), ImageValidationError);
});

test('temporary directories are isolated by tenant and independently cleaned', () => {
  const tenantA = createImageTempDirectory('tenant-a');
  const tenantB = createImageTempDirectory('tenant-b');
  try {
    assert.equal(path.dirname(tenantA), IMAGE_TEMP_ROOT);
    assert.equal(path.dirname(tenantB), IMAGE_TEMP_ROOT);
    assert.ok(path.basename(tenantA).startsWith('tenant-a-'));
    assert.ok(path.basename(tenantB).startsWith('tenant-b-'));
    assert.notEqual(tenantA, tenantB);

    const fileA = path.join(tenantA, 'input.jpg');
    fs.writeFileSync(fileA, 'a');
    cleanupImageTempDirectory(tenantA);
    assert.equal(fs.existsSync(tenantA), false);
    assert.equal(fs.existsSync(tenantB), true);
    cleanupImageTempDirectory('/tmp');
    assert.equal(fs.existsSync('/tmp'), true);
  } finally {
    cleanupImageTempDirectory(tenantA);
    cleanupImageTempDirectory(tenantB);
  }
});

test('corner points reject non-finite, malformed, and out-of-bounds coordinates', () => {
  const bounds = { width: 1000, height: 500 };
  const valid = validateCornerPoints([[0, 0], [1000, 0], [1000, 500], [0, 500]], bounds);
  assert.deepEqual(calculateTransformOutputSize(valid), { width: 1000, height: 500 });

  const invalidValues: unknown[] = [
    [[0, 0], [1, 0], [1, 1]],
    [[0, 0], [1, 0], [1, 1], [0]],
    [[0, 0], [Number.NaN, 0], [1, 1], [0, 1]],
    [[0, 0], [Number.POSITIVE_INFINITY, 0], [1, 1], [0, 1]],
    [[0, 0], ['1', 0], [1, 1], [0, 1]],
    [[-1, 0], [1, 0], [1, 1], [0, 1]],
    [[0, 0], [1001, 0], [1, 1], [0, 1]],
    [[0, 0], [1, 0], [1, 501], [0, 1]],
  ];
  for (const value of invalidValues) {
    assert.throws(() => validateCornerPoints(value, bounds), ImageValidationError);
  }
});

test('relative points and output pixel limits are enforced', () => {
  assert.deepEqual(
    validateCornerPoints([[0, 0], [1, 0], [1, 1], [0, 1]], { width: 100, height: 50 }, true),
    [[0, 0], [1, 0], [1, 1], [0, 1]],
  );
  assert.throws(
    () => validateCornerPoints([[0, 0], [1.01, 0], [1, 1], [0, 1]], { width: 100, height: 50 }, true),
    ImageValidationError,
  );

  const withinLimits = validateCornerPoints([[0, 0], [3000, 0], [3000, 3000], [0, 3000]], { width: 4000, height: 4000 });
  assert.deepEqual(calculateTransformOutputSize(withinLimits), { width: 3000, height: 3000 });
  const tooManyPixels = validateCornerPoints([[0, 0], [4000, 0], [4000, 4000], [0, 4000]], { width: 4000, height: 4000 });
  assert.throws(() => calculateTransformOutputSize(tooManyPixels), /dimensions exceed/);

  assert.throws(() => validateImageDimensions(20_000_000, 2), /dimensions exceed/);
  assert.throws(() => validateOutputDimensions({ width: 4001, height: 100 }), /dimensions exceed/);
  assert.throws(() => validateOutputDimensions({ width: Number.NaN, height: 100 }), /dimensions exceed/);
});
