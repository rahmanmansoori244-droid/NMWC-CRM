// @vitest-environment node
/**
 * The document-expiry worker (scripts/document-expiry), run with injected
 * dependencies: a fake database client that records every call, a fake storage
 * reader, a fake page reader and a fake clock. Nothing is mocked by module, and
 * nothing here opens a database, a socket or a child process.
 *
 * The fixed instant below is the only clock; every date asserted is derived from
 * it (CLAUDE.md: a fixture that reads the real clock is never asserted against a
 * literal).
 */
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  band,
  crComparison,
  holdMs,
  notificationKey,
  plan,
  resultSchema,
  revisionOf,
  type Reading,
} from '../../scripts/document-expiry/policy';
import { openCache, ScanRefused, type Cache } from '../../scripts/document-expiry/adapter';
import {
  group,
  run,
  severalSets,
  type Config,
  type Deps,
} from '../../scripts/document-expiry/worker';
import { src } from '../../lib/change-context';
import { hrefFor } from '../../lib/notification-links';
import { EMAIL_KINDS } from '../../lib/notify-policy';
import { MAX_PAGES_PER_DOCUMENT } from '../../lib/credit-documents';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-17T19:59:59Z'); // 23:59:59 in Muscat
const isoDay = (offsetDays: number) =>
  new Date(Date.UTC(2026, 11, 17 + offsetDays)).toISOString().slice(0, 10);

type Page = {
  id: string;
  kind: 'CR' | 'ID_CARD' | 'VAT_CERT' | 'TAX_CARD' | 'MEMBERSHIP_CERT';
  customerId: string | null;
  branchId: string | null;
  branchExtraId: string | null;
  editId: string | null;
  r2Key: string;
  hash: string | null;
  bytes: number;
  mimeType: string;
};
type Cust = {
  id: string;
  crPhotoId: string | null;
  crNumber: string | null;
  nmwcCode: string;
  attachments: Page[];
};

const page = (over: Partial<Page> = {}): Page => ({
  id: 'A',
  kind: 'VAT_CERT',
  customerId: 'C',
  branchId: null,
  branchExtraId: null,
  editId: 'E',
  r2Key: 'sensitiveKey',
  hash: 'x',
  bytes: 500,
  mimeType: 'image/jpeg',
  ...over,
});
const customer = (over: Partial<Cust> = {}): Cust => ({
  id: 'C',
  crNumber: '001230000',
  crPhotoId: null,
  nmwcCode: 'NMWC-demo',
  attachments: [page()],
  ...over,
});
const hit: Reading = {
  dates: [isoDay(1)],
  wrong: false,
  mismatch: false,
  blank: false,
  recognised: true,
  number: true,
};

/** A fake client: what the worker calls, recording each call. State is mutable per test. */
function fakeDb(init: { customers: Cust[]; stewards?: string[] }) {
  const state = {
    customers: init.customers,
    /** What the notification transaction re-reads; defaults to the batch rows. */
    current: null as null | ((id: string) => Cust | null),
    stewards: new Set(init.stewards ?? ['actor', 'steward']),
    /** Stewards the transaction's recipient re-check sees (defaults to stewards). */
    txStewards: null as null | Set<string>,
    lockFree: true,
    auditError: null as null | Error,
    writeErrors: [] as unknown[],
    audits: [] as Array<Record<string, unknown>>,
    rows: new Map<string, Record<string, unknown>>(),
    writes: [] as Array<{ skipDuplicates?: boolean; data: Array<Record<string, unknown>> }>,
    txOptions: [] as unknown[],
    order: [] as string[],
  };
  const stewardOk = (id: string, set = state.stewards) => set.has(id);
  const currentOf = (id: string) =>
    state.current ? state.current(id) : (state.customers.find((c) => c.id === id) ?? null);
  const base = {
    $queryRaw: async () => {
      state.order.push('lock');
      return [{ locked: state.lockFree }];
    },
    user: {
      count: async (q: { where: { id: string } }) => (stewardOk(q.where.id) ? 1 : 0),
      findMany: async (q: { where: { id: { in: string[] } } }) =>
        q.where.id.in
          .filter((id) => stewardOk(id, state.txStewards ?? state.stewards))
          .map((id) => ({ id })),
    },
    customer: {
      findMany: async (q: { where: { id: { gt: string } }; take: number }) =>
        state.customers
          .filter((c) => c.id > q.where.id.gt)
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .slice(0, q.take),
      findFirst: async (q: { where: { id: string } }) => currentOf(q.where.id),
    },
    attachment: {
      findFirst: async (q: { where: { id: string; customerId: string; r2Key: string } }) => {
        const c = currentOf(q.where.customerId);
        return c?.attachments.find((a) => a.id === q.where.id && a.r2Key === q.where.r2Key) ?? null;
      },
    },
    auditLog: {
      create: async (q: { data: Record<string, unknown> }) => {
        state.order.push('audit');
        if (state.auditError) throw state.auditError;
        state.audits.push(q.data);
        return q.data;
      },
    },
    notification: {
      createMany: async (q: { skipDuplicates?: boolean; data: Array<Record<string, unknown>> }) => {
        if (state.writeErrors.length) throw state.writeErrors.shift();
        state.writes.push(q);
        let count = 0;
        for (const row of q.data) {
          if (state.rows.has(row.id as string)) continue;
          state.rows.set(row.id as string, row);
          count++;
        }
        return { count };
      },
    },
  };
  const db = {
    ...base,
    $transaction: async (fn: (tx: typeof base) => Promise<unknown>, opts?: unknown) => {
      state.txOptions.push(opts);
      return fn(base);
    },
  };
  return { db: db as unknown as Deps['db'], state };
}

let clock: Date;
let cache: Cache;
let reads: string[];
let scans: Array<{ slot: string; expected: string | null }>;
let readImpl: (key: string, size: number) => Promise<Buffer>;
let scanImpl: (slot: string) => Promise<Reading>;

const config: Config = {
  actorId: 'actor',
  recipients: ['steward'],
  send: true,
  limit: 10,
  cap: 5,
  namespace: 'dev',
  readerVersion: 'reader-1',
  maxMinutes: 40,
  runId: 'run-1',
};

function deps(db: Deps['db']): Deps {
  return {
    db,
    read: async (key, size) => {
      reads.push(key);
      return readImpl(key, size);
    },
    scan: async (slot, expected) => {
      scans.push({ slot, expected });
      return scanImpl(slot);
    },
    now: () => clock,
  };
}

beforeEach(() => {
  clock = NOW;
  cache = openCache(':memory:', () => clock);
  reads = [];
  scans = [];
  readImpl = async () => Buffer.from('test');
  scanImpl = async () => hit;
});
afterEach(() => cache.close());

describe('policy', () => {
  it('uses the Muscat calendar across midnight', () => {
    expect(band(isoDay(1), NOW)).toBe('7 days');
    expect(band(isoDay(1), new Date(NOW.getTime() + 1000))).toBe('today');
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
  ] as const)('takes only the most urgent band at %i days', (days, b) => {
    expect(band(isoDay(days), NOW)).toBe(b);
  });

  it('accepts exactly the six keys of the reader contract', () => {
    expect(resultSchema.safeParse(hit).success).toBe(true);
    expect(resultSchema.safeParse({ ...hit, dates: ['2026-02-29'] }).success).toBe(false);
    expect(resultSchema.safeParse({ ...hit, identifier: '123' }).success).toBe(false);
    expect(resultSchema.safeParse({ ...hit, missing: true }).success).toBe(false);
    const { number: _number, ...five } = hit;
    expect(resultSchema.safeParse(five).success).toBe(false);
  });

  it('plans the delivered notices: conflicting dates, wrong type, mismatch, one good page among several', () => {
    expect(plan('ID_CARD', [hit, { ...hit, dates: [isoDay(72)] }], NOW)?.stage).toBe('review');
    expect(plan('ID_CARD', [hit, { ...hit, dates: [], number: false }], NOW)?.stage).toBe('7 days');
    expect(plan('ID_CARD', [{ ...hit, wrong: true }], NOW)?.stage).toBe('review');
    expect(plan('CR', [{ ...hit, mismatch: true }], NOW)?.body).toContain('possible CR mismatch');
    expect(plan('VAT_CERT', [{ ...hit, dates: [isoDay(200)] }], NOW)).toBeNull();
  });

  it('words a page with no date by what the reader saw', () => {
    const blank: Reading = {
      dates: [],
      wrong: false,
      mismatch: false,
      blank: true,
      recognised: false,
      number: false,
    };
    const unknown: Reading = { ...blank, blank: false };
    const noDate: Reading = { ...hit, dates: [] };
    expect(plan('TAX_CARD', [blank], NOW)?.body).toBe(
      'no readable expiry · blank page · Verify the current original.'
    );
    expect(plan('TAX_CARD', [unknown, blank], NOW)?.body).toBe(
      'no readable expiry · page not recognised · Verify the current original.'
    );
    expect(plan('TAX_CARD', [noDate], NOW)?.body).toBe(
      'no readable expiry · Verify the current original.'
    );
    // Recognised, a date, but the document's own number unreadable on every recognised page.
    const n = plan('TAX_CARD', [{ ...hit, number: false }, blank], NOW);
    expect(n?.stage).toBe('7 days');
    expect(n?.body).toContain('document number not readable');
    // A blank or unrecognised page never says the number is unreadable.
    expect(plan('TAX_CARD', [unknown], NOW)?.body).not.toContain('number');
  });

  it('titles always use the label, never the raw enum name', () => {
    for (const slot of ['CR', 'ID_CARD', 'VAT_CERT', 'TAX_CARD', 'MEMBERSHIP_CERT'] as const) {
      const notices = [
        plan(slot, [hit], NOW),
        plan(slot, [], NOW),
        plan(slot, [], NOW, ['pages']),
        plan(slot, [hit], NOW, ['picture']),
      ];
      for (const n of notices) {
        expect(n?.title).toBeTruthy();
        expect(n!.title).not.toContain(slot === 'CR' ? 'CR ·' : slot);
      }
    }
  });

  it('a refusal names its cause once per revision and never asks to retry', () => {
    const n = plan('ID_CARD', [], NOW, ['picture']);
    expect(n).toMatchObject({ stage: 'refused', title: 'Owner ID · review' });
    expect(n!.body).toBe('picture cannot be read by the checker · Verify the current original.');
    // The other pages' date is not shown: the delivered notice for a document not
    // fully read showed none.
    expect(plan('VAT_CERT', [hit], NOW, ['picture'])!.body).toBe(
      'picture cannot be read by the checker · Verify the current original.'
    );
    expect(plan('ID_CARD', [], NOW, ['pages'])!.body).toContain(
      `more than ${MAX_PAGES_PER_DOCUMENT} pages on file`
    );
    expect(plan('ID_CARD', [], NOW, ['sets'])!.body).toContain(
      'more than one set of this document is on file'
    );
    for (const c of ['picture', 'format', 'size', 'pages', 'sets'] as const)
      expect(plan('VAT_CERT', [], NOW, [c])!.body.toLowerCase()).not.toMatch(
        /retry|scan incomplete/
      );
  });

  it('holds a failing page 6 h, 24 h, 72 h, then 7 days', () => {
    expect([1, 2, 3, 4, 5, 9].map(holdMs)).toEqual([6, 24, 72, 168, 168, 168].map((h) => h * HOUR));
  });

  it('compares the CR number only as ASCII digits, after lib/cr.ts normalisation', () => {
    expect(crComparison('123 4567')).toBe('1234567');
    expect(crComparison('١٢٣٤٥٦٧')).toBe('1234567');
    expect(crComparison('‏1234567')).toBe('1234567');
    expect(crComparison('CR-1234567')).toBeNull();
    expect(crComparison('1234567/2024')).toBeNull();
    expect(crComparison('0012345')).toBe('0012345');
    expect(crComparison(null)).toBeNull();
    expect(crComparison('  ')).toBeNull();
  });
});

describe('revision', () => {
  const c = customer();
  const rev = group(c, 'VAT_CERT').revision;

  it('is stable: page order, unused columns and key order do not change it', () => {
    const two = customer({ attachments: [page({ id: 'B' }), page()] });
    const swapped = customer({ attachments: [page(), page({ id: 'B' })] });
    expect(group(two, 'VAT_CERT').revision).toBe(group(swapped, 'VAT_CERT').revision);
    const moved = customer({ attachments: [{ ...page(), branchId: 'other', editId: 'E2' }] });
    expect(group(moved, 'VAT_CERT').revision).toBe(rev);
    const reordered = {
      attachments: [page()],
      nmwcCode: 'other',
      crPhotoId: null,
      crNumber: '001230000',
      id: 'C',
    };
    expect(group(reordered, 'VAT_CERT').revision).toBe(rev);
  });

  it('changes with a page, its key, hash, size or type, and with the customer', () => {
    for (const p of [
      { id: 'B' },
      { r2Key: 'k2' },
      { hash: 'y' },
      { hash: null },
      { bytes: 501 },
      { mimeType: 'image/png' },
    ])
      expect(
        group(customer({ attachments: [page(p)] }), 'VAT_CERT').revision,
        JSON.stringify(p)
      ).not.toBe(rev);
    expect(
      group(customer({ id: 'D', attachments: [page({ customerId: 'D' })] }), 'VAT_CERT').revision
    ).not.toBe(rev);
  });

  it('carries the CR comparison value only where the reading uses it (not the ID card)', () => {
    const id = customer({ attachments: [page({ kind: 'ID_CARD' })] });
    const idRev = group(id, 'ID_CARD').revision;
    expect(group({ ...id, crNumber: '999' }, 'ID_CARD').revision).toBe(idRev);
    expect(group({ ...c, crNumber: '999' }, 'VAT_CERT').revision).not.toBe(rev);
    // Spelling of the same digits is the same comparison value.
    expect(group({ ...c, crNumber: '0012 30000' }, 'VAT_CERT').revision).toBe(rev);
  });

  it('takes for the CR only the page the CR pointer names', () => {
    const cr = page({ id: 'P', kind: 'CR' });
    const old = page({ id: 'O', kind: 'CR' });
    expect(group(customer({ attachments: [cr, old] }), 'CR').pages).toHaveLength(0);
    const g = group(customer({ crPhotoId: 'P', attachments: [cr, old] }), 'CR');
    expect(g.pages.map((p) => p.id)).toEqual(['P']);
    expect(g.revision).not.toBe(
      group(customer({ crPhotoId: 'O', attachments: [cr, old] }), 'CR').revision
    );
  });

  it('is an explicit tuple, not a hash of whole rows', () => {
    const pages = [{ id: 'A', r2Key: 'k', hash: null, bytes: 1, mimeType: 'image/jpeg' }];
    const a = revisionOf({
      customerId: 'C',
      slot: 'TAX_CARD',
      crPhotoId: 'Z',
      crNumber: '1',
      pages,
    });
    // The CR pointer counts only for the CR slot.
    expect(
      revisionOf({ customerId: 'C', slot: 'TAX_CARD', crPhotoId: null, crNumber: '1', pages })
    ).toBe(a);
    expect(notificationKey('a', a, 'today')).not.toBe(notificationKey('b', a, 'today'));
    expect(notificationKey('a', a, 'today')).not.toBe(notificationKey('a', a, 'overdue'));
  });

  it('tells two document sets apart by their originating request', () => {
    expect(severalSets([{ editId: 'E1' }, { editId: 'E1' }, { editId: null }])).toBe(false);
    expect(severalSets([{ editId: 'E1' }, { editId: 'E2' }])).toBe(true);
  });
});

describe('run(): reading and notifying', () => {
  it('audits before fetching, then posts one customer-linked notice with only notifyUsers columns', async () => {
    const f = fakeDb({ customers: [customer()] });
    readImpl = async () => {
      f.state.order.push('read');
      return Buffer.from('test');
    };
    const stats = await run(config, cache, deps(f.db));
    expect(stats).toMatchObject({ customers: 1, scans: 1, inserted: 1, failed: 0, candidates: 1 });
    expect(f.state.order.filter((o) => o !== 'lock')).toEqual(['audit', 'read']);
    expect(reads).toEqual(['sensitiveKey']);
    expect(f.state.audits).toEqual([
      {
        actorId: 'actor',
        action: 'PHOTO_VIEW',
        entityType: 'Attachment',
        entityId: 'A',
        after: {
          kind: 'VAT_CERT',
          customerId: 'C',
          branchId: null,
          branchExtraId: null,
          editId: 'E',
        },
        reason: 'system: document expiry OCR',
        ip: null,
        userAgent: null,
        source: src.script('document-expiry', 'run-1'),
      },
    ]);
    const write = f.state.writes[0]!;
    expect(write.skipDuplicates).toBe(true);
    expect(Object.keys(write.data[0]!).sort()).toEqual([
      'body',
      'customerId',
      'id',
      'kind',
      'title',
      'userId',
    ]);
    expect(write.data[0]).toMatchObject({
      userId: 'steward',
      kind: 'DOCUMENT_EXPIRY',
      customerId: 'C',
      title: 'VAT certificate · due within 7 days',
      body: `NMWC-demo · OCR date ${isoDay(1)} · Verify the current original.`,
    });
    expect(JSON.stringify(f.state.writes)).not.toMatch(/001230000|sensitiveKey/);
    expect(f.state.txOptions.at(-1)).toEqual({ isolationLevel: 'Serializable' });
    expect(hrefFor({ kind: 'DOCUMENT_EXPIRY', editId: null, customerId: 'C' }, 'STEWARD')).toBe(
      '/customers/C'
    );
    expect(EMAIL_KINDS as readonly string[]).not.toContain('DOCUMENT_EXPIRY');
  });

  it('hands the reader the CR comparison value, and none for the ID card', async () => {
    const f = fakeDb({
      customers: [
        customer({
          crNumber: '١٢٣ 4',
          attachments: [page(), page({ id: 'I', kind: 'ID_CARD', r2Key: 'k-id' })],
        }),
      ],
    });
    await run(config, cache, deps(f.db));
    expect(scans).toEqual([
      { slot: 'ID_CARD', expected: null },
      { slot: 'VAT_CERT', expected: '1234' },
    ]);
  });

  it('reads once, notifies once per recipient, revision and band, and again in the next band', async () => {
    const f = fakeDb({ customers: [customer()] });
    await run(config, cache, deps(f.db));
    await run(config, cache, deps(f.db));
    expect(reads).toHaveLength(1);
    expect(f.state.audits).toHaveLength(1);
    expect(f.state.writes).toHaveLength(1);
    clock = new Date(NOW.getTime() + 13 * HOUR); // the next Muscat day: due today
    const third = await run(config, cache, deps(f.db));
    expect(third.cached).toBe(1);
    expect(f.state.writes).toHaveLength(2);
    expect(f.state.writes[1]!.data[0]!.title).toBe('VAT certificate · due today');
  });

  it('a changed page is a new revision: read and notified again', async () => {
    const f = fakeDb({ customers: [customer()] });
    await run(config, cache, deps(f.db));
    f.state.customers = [customer({ attachments: [page({ r2Key: 'k2', hash: 'y' })] })];
    await run(config, cache, deps(f.db));
    expect(reads).toEqual(['sensitiveKey', 'k2']);
    expect(f.state.writes).toHaveLength(2);
  });

  it('writes to several recipients in one transaction', async () => {
    const f = fakeDb({ customers: [customer()], stewards: ['actor', 's1', 's2'] });
    const stats = await run({ ...config, recipients: ['s1', 's2'] }, cache, deps(f.db));
    expect(stats.inserted).toBe(2);
    expect(f.state.writes[0]!.data.map((d) => d.userId)).toEqual(['s1', 's2']);
  });

  it('preview reads (audited) and counts, and writes no notice', async () => {
    const f = fakeDb({ customers: [customer()] });
    const stats = await run({ ...config, send: false }, cache, deps(f.db));
    expect(f.state.audits).toHaveLength(1);
    expect(stats.candidates).toBe(1);
    expect(f.state.writes).toHaveLength(0);
  });

  it('does not notify after deletion or replacement under the run', async () => {
    const f = fakeDb({ customers: [customer()] });
    let calls = 0;
    f.state.current = (id) => {
      calls++;
      // The live attachment re-read sees the page; the notification transaction does not.
      return calls === 1 ? customer({ id }) : null;
    };
    const stats = await run(config, cache, deps(f.db));
    expect(stats.changed).toBe(1);
    expect(f.state.writes).toHaveLength(0);
    f.state.current = () => customer({ attachments: [] });
    const again = await run(config, cache, deps(f.db));
    expect(again.changed).toBe(1);
    expect(f.state.writes).toHaveLength(0);
  });

  it('does not read a page that is no longer live', async () => {
    const f = fakeDb({ customers: [customer()] });
    f.state.current = () => customer({ attachments: [] });
    const stats = await run(config, cache, deps(f.db));
    expect(stats.changed).toBe(1);
    expect(f.state.audits).toHaveLength(0);
    expect(reads).toHaveLength(0);
  });

  it('takes the run lock first; a held lock does nothing at all', async () => {
    const f = fakeDb({ customers: [customer()] });
    f.state.lockFree = false;
    const stats = await run(config, cache, deps(f.db));
    expect(stats.busy).toBe(true);
    expect(f.state.order).toEqual(['lock']);
    expect(reads).toHaveLength(0);
  });

  it('re-checks the lock: losing it stops the run before the next batch or notice', async () => {
    // Free for the first N checks only, then taken by "another run".
    const losingAfter = (n: number) => {
      const f = fakeDb({ customers: [customer()] });
      let calls = 0;
      (f.db as unknown as { $queryRaw: () => Promise<unknown> }).$queryRaw = async () => {
        f.state.order.push('lock');
        return [{ locked: ++calls <= n }];
      };
      return f;
    };
    // Lost before the first batch: nothing audited, read or written.
    const early = losingAfter(1);
    await expect(run(config, cache, deps(early.db))).rejects.toThrow(/run lock/);
    expect(early.state.audits).toHaveLength(0);
    expect(reads).toHaveLength(0);
    // Lost after the page was read, before the notice: no notice is written.
    const late = losingAfter(2);
    await expect(run(config, cache, deps(late.db))).rejects.toThrow(/run lock/);
    expect(late.state.audits).toHaveLength(1);
    expect(late.state.writes).toHaveLength(0);
  });

  it('refuses to start when the audit actor is not an eligible Steward', async () => {
    const f = fakeDb({ customers: [customer()], stewards: ['steward'] });
    await expect(run(config, cache, deps(f.db))).rejects.toThrow(/audit actor/);
    expect(f.state.audits).toHaveLength(0);
  });
});

describe('run(): failures send nothing; content refusals send one notice', () => {
  it('a failed audit insert means no read and no notice; the page is held, then retried with back-off', async () => {
    const f = fakeDb({ customers: [customer()] });
    f.state.auditError = new Error('insert failed');
    const first = await run(config, cache, deps(f.db));
    expect(first).toMatchObject({ failed: 1, inserted: 0, candidates: 0 });
    expect(reads).toHaveLength(0);
    expect(f.state.writes).toHaveLength(0);

    // Held for 6 hours: skipped without an audit row or a read.
    clock = new Date(NOW.getTime() + 5 * HOUR);
    const held = await run(config, cache, deps(f.db));
    expect(held).toMatchObject({ held: 1, failed: 0, scans: 0 });
    expect(f.state.order.filter((o) => o === 'audit')).toHaveLength(1);

    // After 6 hours it is tried again; a second failure holds it for 24 hours.
    clock = new Date(NOW.getTime() + 6 * HOUR + 1);
    expect((await run(config, cache, deps(f.db))).failed).toBe(1);
    clock = new Date(NOW.getTime() + (6 + 23) * HOUR);
    expect((await run(config, cache, deps(f.db))).held).toBe(1);
    clock = new Date(NOW.getTime() + (6 + 24) * HOUR + 2);
    f.state.auditError = null;
    const ok = await run(config, cache, deps(f.db));
    expect(ok).toMatchObject({ failed: 0, scans: 1 });
    expect(reads).toHaveLength(1);
  });

  it.each([
    ['storage', () => (readImpl = async () => Promise.reject(new Error('timeout')))],
    ['reader', () => (scanImpl = async () => Promise.reject(new Error('exit 4')))],
  ])('a %s failure sends nothing and holds the page', async (_name, arrange) => {
    arrange();
    const f = fakeDb({ customers: [customer()] });
    const stats = await run(config, cache, deps(f.db));
    expect(stats).toMatchObject({ failed: 1, candidates: 0, inserted: 0 });
    expect(f.state.writes).toHaveLength(0);
    expect((await run(config, cache, deps(f.db))).held).toBe(1);
    expect(f.state.writes).toHaveLength(0);
  });

  it('a picture the reader refuses is cached: one notice for the revision, never read or audited again', async () => {
    scanImpl = async () => Promise.reject(new ScanRefused());
    const f = fakeDb({ customers: [customer()] });
    const stats = await run(config, cache, deps(f.db));
    expect(stats).toMatchObject({ refused: 1, failed: 0, inserted: 1 });
    expect(f.state.writes[0]!.data[0]).toMatchObject({
      title: 'VAT certificate · review',
      body: 'NMWC-demo · picture cannot be read by the checker · Verify the current original.',
    });
    clock = new Date(NOW.getTime() + 40 * 24 * HOUR);
    await run(config, cache, deps(f.db));
    expect(f.state.audits).toHaveLength(1);
    expect(scans).toHaveLength(1);
    expect(f.state.writes).toHaveLength(1);
  });

  it('the worker refuses a type or size it will not read, without an audit row', async () => {
    const f = fakeDb({
      customers: [
        customer({
          attachments: [
            page({ mimeType: 'text/html' }),
            page({ id: 'T', kind: 'TAX_CARD', bytes: 13_000_000 }),
          ],
        }),
      ],
    });
    const stats = await run(config, cache, deps(f.db));
    expect(stats.refused).toBe(2);
    expect(f.state.audits).toHaveLength(0);
    expect(reads).toHaveLength(0);
    const bodies = f.state.writes.map((w) => w.data[0]!.body);
    expect(bodies).toEqual([
      'NMWC-demo · picture is not a JPEG, PNG or WebP file · Verify the current original.',
      'NMWC-demo · picture is empty or too large for the checker · Verify the current original.',
    ]);
  });

  it(`more than ${MAX_PAGES_PER_DOCUMENT} pages: one notice, nothing read`, async () => {
    const pages = Array.from({ length: MAX_PAGES_PER_DOCUMENT + 1 }, (_, i) =>
      page({ id: `P${i}`, r2Key: `k${i}` })
    );
    const f = fakeDb({ customers: [customer({ attachments: pages })] });
    const stats = await run(config, cache, deps(f.db));
    expect(stats.refused).toBe(1);
    expect(reads).toHaveLength(0);
    expect(f.state.audits).toHaveLength(0);
    expect(f.state.writes[0]!.data[0]!.body).toContain(
      `more than ${MAX_PAGES_PER_DOCUMENT} pages on file`
    );
    await run(config, cache, deps(f.db));
    expect(f.state.writes).toHaveLength(1);
  });

  it('two document sets in one slot: one notice, nothing read', async () => {
    const f = fakeDb({
      customers: [
        customer({
          attachments: [page({ editId: 'E1' }), page({ id: 'B', r2Key: 'k2', editId: 'E2' })],
        }),
      ],
    });
    await run(config, cache, deps(f.db));
    expect(reads).toHaveLength(0);
    expect(f.state.writes[0]!.data[0]!.body).toContain(
      'more than one set of this document is on file'
    );
  });

  it('the actor lost mid-run stops the run: no notice for pages not yet read', async () => {
    const f = fakeDb({
      customers: [
        customer(),
        customer({ id: 'D', attachments: [page({ id: 'B', customerId: 'D', r2Key: 'k2' })] }),
      ],
    });
    const d = deps(f.db);
    const inner = d.scan;
    d.scan = async (slot, expected, bytes) => {
      const r = await inner(slot, expected, bytes);
      f.state.stewards.delete('actor');
      return r;
    };
    await expect(run(config, cache, d)).rejects.toThrow(/no longer an eligible Data Steward/);
    expect(reads).toEqual(['sensitiveKey']);
    expect(f.state.writes).toHaveLength(1);
    expect(f.state.writes[0]!.data[0]!.customerId).toBe('C');
  });
});

describe('run(): the notification transaction and the budgets', () => {
  const p2034 = () => Object.assign(new Error('conflict'), { code: 'P2034' });

  it('retries a serialization failure up to 3 times', async () => {
    const f = fakeDb({ customers: [customer()] });
    f.state.writeErrors.push(p2034(), p2034(), p2034());
    const stats = await run(config, cache, deps(f.db));
    expect(stats).toMatchObject({ inserted: 1, failed: 0 });
  });

  it('a fourth serialization failure, or any other error, is counted and the run goes on', async () => {
    const f = fakeDb({
      customers: [
        customer(),
        customer({ id: 'D', attachments: [page({ id: 'B', customerId: 'D', r2Key: 'k2' })] }),
      ],
    });
    f.state.writeErrors.push(p2034(), p2034(), p2034(), p2034());
    const stats = await run(config, cache, deps(f.db));
    expect(stats).toMatchObject({ failed: 1, inserted: 1 });
    expect(f.state.writes[0]!.data[0]!.customerId).toBe('D');
    // Not marked sent: the next run writes it.
    f.state.writeErrors.push(new Error('other'));
    const next = await run(config, cache, deps(f.db));
    expect(next).toMatchObject({ failed: 1, inserted: 0 });
    expect((await run(config, cache, deps(f.db))).inserted).toBe(1);
  });

  it('a recipient no longer eligible skips the document for this run, and it is written later', async () => {
    const f = fakeDb({ customers: [customer()], stewards: ['actor', 's1', 's2'] });
    f.state.txStewards = new Set(['actor', 's1']);
    const stats = await run({ ...config, recipients: ['s1', 's2'] }, cache, deps(f.db));
    expect(stats).toMatchObject({ recipientsChanged: 1, inserted: 0 });
    f.state.txStewards = null;
    expect((await run({ ...config, recipients: ['s1', 's2'] }, cache, deps(f.db))).inserted).toBe(
      2
    );
  });

  it('the notice budget defers the rest', async () => {
    const f = fakeDb({
      customers: [
        customer(),
        customer({ id: 'D', attachments: [page({ id: 'B', customerId: 'D', r2Key: 'k2' })] }),
      ],
    });
    const stats = await run({ ...config, cap: 1 }, cache, deps(f.db));
    expect(stats).toMatchObject({ inserted: 1, deferred: 1 });
  });

  it('the page budget cannot produce a partial alert', async () => {
    const f = fakeDb({
      customers: [customer({ attachments: [page(), page({ id: 'P2', r2Key: 'k2' })] })],
    });
    const stats = await run({ ...config, limit: 1 }, cache, deps(f.db));
    expect(stats).toMatchObject({ deferred: 1, scans: 1, inserted: 0 });
    expect(f.state.writes).toHaveLength(0);
  });

  it('the wall-clock limit stops new reads and defers the rest', async () => {
    const f = fakeDb({
      customers: [
        customer(),
        customer({ id: 'D', attachments: [page({ id: 'B', customerId: 'D', r2Key: 'k2' })] }),
      ],
    });
    scanImpl = async () => {
      clock = new Date(clock.getTime() + 41 * 60_000);
      return hit;
    };
    const stats = await run(config, cache, deps(f.db));
    expect(stats).toMatchObject({ scans: 1, deferred: 1 });
    expect(reads).toEqual(['sensitiveKey']);
  });
});

describe('the reading cache', () => {
  it('keeps a reading 30 days after its last use, a sent mark 365 days', () => {
    const DAY = 24 * HOUR;
    const dir = mkdtempSync(join(tmpdir(), 'nmwc-expiry-cache-'));
    try {
      const file = join(dir, 'worker.sqlite');
      let t = NOW;
      const reopen = () => openCache(file, () => t);
      let c = reopen();
      c.put('k', { reading: hit });
      c.mark('s');
      c.close();
      t = new Date(NOW.getTime() + 29 * DAY);
      c = reopen();
      expect(c.get('k')).toEqual({ reading: hit }); // used: kept another 30 days
      c.close();
      t = new Date(NOW.getTime() + 58 * DAY);
      c = reopen();
      expect(c.get('k')).toEqual({ reading: hit });
      c.close();
      t = new Date(NOW.getTime() + 89 * DAY);
      c = reopen();
      expect(c.get('k')).toBeUndefined();
      expect(c.sent('s')).toBe(true); // seen: kept another 365 days
      c.close();
      t = new Date(NOW.getTime() + (89 + 366) * DAY);
      c = reopen();
      expect(c.sent('s')).toBe(false);
      c.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('forgets failures on success', () => {
    expect(cache.fail('p')).toBe(1);
    expect(cache.fail('p')).toBe(2);
    expect(cache.held('p')).toBe(true);
    cache.put('p', { refused: 'picture' });
    expect(cache.attempts('p')).toBe(0);
    expect(cache.held('p')).toBe(false);
    expect(cache.get('p')).toEqual({ refused: 'picture' });
  });
});
