import { ExportThumbnailQueue } from './ExportThumbnailQueue';

it('limits 1000 queued metadata requests to two active resolutions and skips revoked pending work', async () => {
  const queue = new ExportThumbnailQueue(2);
  let active = 0; let maximum = 0; let valid = true; let calls = 0;
  const release: Array<() => void> = [];
  const pending = Array.from({ length: 1000 }, () => queue.run(() => valid, async () => {
    active += 1; calls += 1; maximum = Math.max(maximum, active);
    await new Promise<void>(resolve => release.push(resolve)); active -= 1;
  }));
  expect(calls).toBe(2); valid = false; release.forEach(resolve => resolve());
  await Promise.all(pending); expect(maximum).toBe(2); expect(calls).toBe(2); expect(active).toBe(0);
});
