// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { band, notificationKey, plan, resultSchema } from '../../scripts/document-expiry/policy';
import { openCache } from '../../scripts/document-expiry/adapter';
import { group, run } from '../../scripts/document-expiry/worker';
import { hrefFor } from '../../lib/notification-links';
import { EMAIL_KINDS } from '../../lib/notify-policy';

const mock = vi.hoisted(() => ({
  customer: vi.fn(),
  batch: vi.fn(),
  actor: vi.fn(),
  live: vi.fn(),
  read: vi.fn(),
  ocr: vi.fn(),
  audit: vi.fn(),
  access: vi.fn(),
  users: vi.fn(),
  write: vi.fn(),
}));
vi.mock('../../lib/access', () => ({
  loadScope: async () => ({}),
  assertCanAccessAttachment: mock.access,
}));
vi.mock('../../lib/audit', () => ({ systemAuditEnvelope: () => ({}), writeAudit: mock.audit }));
vi.mock('../../lib/db', () => {
  const db = {
    customer: { findMany: mock.batch, findFirst: mock.customer },
    attachment: { findFirstOrThrow: mock.live },
    user: { findFirstOrThrow: mock.actor, findMany: mock.users },
    notification: { createMany: mock.write },
  };
  return { prisma: { ...db, $transaction: (fn: (tx: typeof db) => unknown) => fn(db) } };
});
vi.mock('../../scripts/document-expiry/adapter', async (original) => ({
  ...(await original<typeof import('../../scripts/document-expiry/adapter')>()),
  bytesFor: mock.read,
  scan: mock.ocr,
}));
const page = {
  id: 'A',
  customerId: 'C',
  capturedById: 'S',
  editId: 'E',
  branchId: null,
  branchExtraId: null,
  kind: 'VAT_CERT' as const,
  hash: 'x',
  mimeType: 'image/jpeg',
  bytes: 500,
  r2Key: 'sensitiveKey',
};
const c = {
  id: 'C',
  crNumber: '001230000',
  crPhotoId: null,
  nmwcCode: 'NMWC-demo',
  attachments: [page],
};
const config = {
  actorId: 'system',
  binary: 'python',
  send: true,
  recipients: ['steward'],
  limit: 10,
  cap: 5,
  namespace: 'dev',
};
const hit = { dates: ['2026-12-18'], wrong: false, missing: false, mismatch: false };
let cache: ReturnType<typeof openCache>;
const now = new Date('2026-12-17T19:59:59Z');
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  cache = openCache(':memory:');
  mock.batch.mockResolvedValueOnce([c]).mockResolvedValue([]);
  mock.customer.mockResolvedValue(c);
  mock.users.mockResolvedValue([{ id: 'steward' }]);
  mock.live.mockResolvedValue(page);
  mock.actor.mockResolvedValue({ id: 'system', role: 'STEWARD' });
  mock.read.mockResolvedValue(Buffer.from('test'));
  mock.ocr.mockResolvedValue(hit);
  mock.write.mockResolvedValue({ count: 1 });
});
afterEach(() => {
  cache.close();
  vi.useRealTimers();
});
it('uses the Muscat calendar across midnight', () => {
  expect(band('2026-12-18', now)).toBe('7 days');
  expect(band('2026-12-18', new Date('2026-12-17T20:00:00Z'))).toBe('today');
});
it.each([
  [61, null],
  [60, '60 days'],
  [31, '60 days'],
  [30, '30 days'],
  [8, '30 days'],
  [7, '7 days'],
  [0, 'today'],
  [-10, 'overdue'],
] as const)('takes only the most urgent band at %i', (days, b) => {
  expect(band(new Date(Date.UTC(2026, 11, 17 + days)).toISOString().slice(0, 10), now)).toBe(b);
});
it('rejects impossible dates, raw fields and overlapping copies', () => {
  expect(resultSchema.safeParse({ ...hit, dates: ['2026-02-29'] }).success).toBe(false);
  expect(resultSchema.safeParse({ ...hit, identifier: '123' }).success).toBe(false);
  expect(plan('ID_CARD', [hit, { ...hit, dates: ['2027-02-28'] }], now)?.stage).toBe('review');
  expect(plan('ID_CARD', [hit, { ...hit, dates: [], missing: true }], now)?.stage).toBe('7 days');
  expect(plan('ID_CARD', [{ ...hit, wrong: true }], now)?.stage).toBe('review');
  expect(plan('CR', [{ ...hit, mismatch: true }], now)?.body).toContain('mismatch');
});
it('binds reminders to one current revision and recipient', () => {
  const rev = group(c, 'VAT_CERT').revision;
  expect(group({ ...c, attachments: [{ ...page, id: 'B' }] }, 'VAT_CERT').revision).not.toBe(rev);
  expect(group({ ...c, attachments: [{ ...page, kind: 'CR' }] }, 'CR').pages).toHaveLength(0);
  expect(notificationKey('a', rev, 'today')).not.toBe(notificationKey('b', rev, 'today'));
  expect(notificationKey('a', rev, 'today')).not.toBe(notificationKey('a', rev, 'overdue'));
});
it('audits before fetching and posts a private customer-linked notification once', async () => {
  const stats = await run(config, cache);
  expect(stats.inserted).toBe(1);
  expect(mock.audit.mock.invocationCallOrder[0]).toBeLessThan(
    mock.read.mock.invocationCallOrder[0]
  );
  expect(mock.access.mock.invocationCallOrder[0]).toBeLessThan(
    mock.audit.mock.invocationCallOrder[0]
  );
  const payload = mock.write.mock.calls[0][0];
  expect(payload.skipDuplicates).toBe(true);
  expect(payload.data[0]).toMatchObject({
    userId: 'steward',
    kind: 'DOCUMENT_EXPIRY',
    emailStatus: 'IN_APP_ONLY',
    customerId: 'C',
  });
  expect(JSON.stringify(payload)).not.toMatch(/001230000|sensitiveKey/);
  expect(hrefFor({ ...payload.data[0], editId: null }, 'STEWARD')).toBe('/customers/C');
  expect(EMAIL_KINDS).not.toContain('DOCUMENT_EXPIRY');
  mock.batch.mockResolvedValueOnce([c]);
  await run(config, cache);
  expect(mock.read).toHaveBeenCalledTimes(1);
  expect(mock.write).toHaveBeenCalledTimes(1);
  vi.setSystemTime(new Date('2026-12-18T09:00Z'));
  mock.batch.mockResolvedValueOnce([c]);
  await run(config, cache);
  expect(mock.write).toHaveBeenCalledTimes(2);
});
it('never reads when photo auditing fails', async () => {
  mock.audit.mockRejectedValue(new Error());
  const stats = await run(config, cache);
  expect(mock.read).not.toHaveBeenCalled();
  expect(stats.failed).toBe(1);
  expect(mock.write.mock.calls[0][0].data[0].body).toContain('Scan incomplete');
});
it('does not notify after deletion or replacement', async () => {
  mock.customer.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...c, attachments: [] });
  await run(config, cache);
  mock.batch.mockResolvedValueOnce([c]);
  await run(config, cache);
  expect(mock.write).not.toHaveBeenCalled();
});
it('preview performs audited reads only', async () => {
  await run({ ...config, send: false }, cache);
  expect(mock.audit).toHaveBeenCalledTimes(1);
  expect(mock.write).not.toHaveBeenCalled();
});
it('deferred pages cannot produce partial alerts', async () => {
  mock.batch
    .mockReset()
    .mockResolvedValueOnce([{ ...c, attachments: [page, { ...page, id: 'P2' }] }])
    .mockResolvedValue([]);
  const stats = await run({ ...config, limit: 1 }, cache);
  expect(stats.deferred).toBe(1);
  expect(mock.write).not.toHaveBeenCalled();
});
it('does not mark a rolled back insert as sent', async () => {
  mock.write.mockRejectedValueOnce(new Error('retry'));
  await expect(run(config, cache)).rejects.toThrow('retry');
  mock.batch.mockResolvedValueOnce([c]);
  expect((await run(config, cache)).inserted).toBe(1);
});
