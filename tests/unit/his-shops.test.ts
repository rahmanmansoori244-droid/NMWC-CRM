// @vitest-environment node
/**
 * Qareen (2026-12): whose shops the card "customer data to update" can name (lib/his-shops.ts).
 *
 * The sales dashboard sends codes, and it decides by its own data whose they are. Here the CRM
 * decides, by its own:
 *
 *   - a customer that is not on HIS route in the CRM is nobody: not found, whatever was asked;
 *   - of a customer who is his, a shop on another route, a closed one or a deleted one is not told;
 *   - without a route, or on one that is switched off, there is nothing;
 *   - too slow or failed is no answer, never an error on his page; and the log line about it has
 *     how many, how long and which of the two, and no code, no name, no text of the database's.
 *
 * The database is a stand-in that reads the whole question (tests/support/his-customers.ts).
 * Everybody is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HIS_ROUTE,
  HIS_SCOPE,
  findCustomers,
  madeUpCustomer as customer,
  madeUpShop as shop,
  type FindCustomers,
} from '../support/his-customers';

const h = vi.hoisted(() => ({
  scope: null as unknown,
  customers: [] as Array<Record<string, unknown>>,
  /** Every question put to the database. */
  asked: [] as Array<{ call: string; args: unknown }>,
  /** The limits set for the database, and how many statements each transaction had. */
  limits: [] as string[],
  together: [] as number[],
  /** What stands before its answer: a wait, or a fault. */
  before: null as null | (() => Promise<unknown>),
  log: [] as Array<[level: string, line: Record<string, unknown>, message: string]>,
}));
vi.mock('@/lib/db', () => {
  const question = (call: string, answer: (args: never) => unknown) => async (args: never) => {
    h.asked.push({ call, args });
    await h.before?.();
    return answer(args);
  };
  return {
    prisma: {
      user: { findUniqueOrThrow: question('user', () => h.scope) },
      customer: {
        findMany: question('customer', (args: FindCustomers) => findCustomers(h.customers, args)),
      },
      // As the real client: what is given to a transaction runs in it, one after the other.
      $executeRaw: async (sql: { strings: string[] }) => void h.limits.push(sql.strings.join('?')),
      $transaction: async (steps: Promise<unknown>[]) => {
        h.together.push(steps.length);
        return Promise.all(steps);
      },
    },
  };
});
vi.mock('@/lib/logger', () => {
  const keep =
    (level: string) =>
    (...line: unknown[]) =>
      void h.log.push([level, ...line] as never);
  return {
    logger: {
      debug: keep('debug'),
      info: keep('info'),
      warn: keep('warn'),
      error: keep('error'),
    },
  };
});

import { hisShops } from '@/lib/his-shops';

const ME = 'cqareenfixture0000000001';
const NO_LOCATION = { gpsLat: null, gpsLng: null };
const ask = (customerNo: string, branchCode: string | null = null) => ({ customerNo, branchCode });
/** In a line: the shop's code, what it lacks, and whether an update waits. */
const told = (found: Awaited<ReturnType<typeof hisShops>>) =>
  found!.map((x) => {
    if (!x?.shop) return x && [x.customerId, null];
    const { code, gaps, waiting } = x.shop;
    return [x.customerId, code, gaps.join(' '), ...(waiting ? ['waits'] : [])];
  });
const callsOf = (name: string) => h.asked.filter((q) => q.call === name);

beforeEach(() => {
  h.scope = HIS_SCOPE;
  h.limits = [];
  h.together = [];
  h.customers = [];
  h.asked = [];
  h.before = null;
  h.log = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe('whose shop it is', () => {
  it('each that was asked for has its answer, in the order asked', async () => {
    h.customers = [
      customer('a', 'ZZ1', {}, [
        shop('a1', 'ZZ1-01', NO_LOCATION),
        shop('a2', 'ZZ1-MQ1', { shopPhotoId: null }),
      ]),
      customer('b', 'ZZ2', { primaryPhone: null }),
    ];
    const asked = [ask('ZZ2'), ask('ZZ1', 'MQ1'), ask('ZZ9'), ask(' zz1 '), ask('ZZ1', 'Q9')];
    expect(told(await hisShops(ME, asked))).toEqual([
      ['b', 'ZZ2', 'phone'],
      ['a', 'ZZ1-MQ1', 'shopPhoto'],
      null,
      ['a', 'ZZ1', 'location'],
      // The customer is his, that shop is not known.
      ['a', null],
    ]);
    expect(h.log).toEqual([]);
  });

  it('a customer of another route is nobody, and so is one who is not in the CRM any more', async () => {
    const elsewhere = { ...NO_LOCATION, routeId: 'route-of-another-man' };
    h.customers = [
      customer('theirs', 'ZZ1', {}, [shop('t1', 'ZZ1-01', elsewhere)]),
      customer('gone', 'ZZ2', { deletedAt: new Date() }, [shop('g1', 'ZZ2-01', NO_LOCATION)]),
      customer('without', 'ZZ3', {}, []),
    ];
    expect(await hisShops(ME, [ask('ZZ1'), ask('ZZ2'), ask('ZZ3')])).toEqual([null, null, null]);
  });

  it('of a customer who is his, only the shops of his own route are told', async () => {
    h.customers = [
      customer('chain', 'ZZ1', {}, [
        shop('his', 'ZZ1-MQ1', NO_LOCATION),
        shop('theirs', 'ZZ1-01', { ...NO_LOCATION, routeId: 'route-of-another-man' }),
        shop('deleted', 'ZZ1-MQ2', { ...NO_LOCATION, deletedAt: new Date() }),
      ]),
    ];
    const asked = [ask('ZZ1', 'MQ1'), ask('ZZ1'), ask('ZZ1', 'MQ2')];
    expect(told(await hisShops(ME, asked))).toEqual([
      ['chain', 'ZZ1-MQ1', 'location'],
      ['chain', null],
      ['chain', null],
    ]);
  });

  it('a closed customer and a closed shop lack nothing: there is no form for them', async () => {
    h.customers = [
      customer('closed', 'ZZ1', { status: 'CLOSED' }, [shop('c1', 'ZZ1-01', NO_LOCATION)]),
      customer('b', 'ZZ2', {}, [
        shop('b1', 'ZZ2-01', { ...NO_LOCATION, status: 'CLOSED' }),
        shop('b2', 'ZZ2-MQ1', NO_LOCATION),
      ]),
    ];
    const asked = [ask('ZZ1'), ask('ZZ2'), ask('ZZ2', 'MQ1')];
    expect(told(await hisShops(ME, asked))).toEqual([
      ['closed', null],
      ['b', null],
      ['b', 'ZZ2-MQ1', 'location'],
    ]);
  });

  it('on a route that is switched off there is nobody: the form takes nothing for it', async () => {
    const off = { ...NO_LOCATION, route: { isActive: false } };
    h.customers = [customer('a', 'ZZ1', {}, [shop('a1', 'ZZ1-01', off)])];
    expect(await hisShops(ME, [ask('ZZ1')])).toEqual([null]);
  });

  it('without a route of his own there is nobody, and no customer is read', async () => {
    h.scope = { ownedRouteId: null, reports: [], managedRegions: [] };
    h.customers = [customer('a', 'ZZ1', {}, [shop('a1', 'ZZ1-01', { routeId: null })])];
    expect(await hisShops(ME, [ask('ZZ1'), ask('ZZ2')])).toEqual([null, null]);
    expect(callsOf('customer')).toEqual([]);
  });

  it('a customer made in the app is known by its Temix code; a code of its own goes before one', async () => {
    const own = 'NMWC-2031-000001';
    h.customers = [
      customer('its-own', 'ZZ2'),
      customer('made-here', own, { temixCode: 'ZZ1' }, [shop('m1', `${own}-01`, NO_LOCATION)]),
      customer('the-same-as-temix', 'NMWC-2031-000002', { temixCode: 'ZZ2' }),
    ];
    expect(told(await hisShops(ME, [ask('ZZ1'), ask('ZZ2')]))).toEqual([
      ['made-here', own, 'location'],
      ['its-own', 'ZZ2', ''],
    ]);
  });

  it('an update that waits for approval is told; a draft, a decided one or a sent-back one is not', async () => {
    const edits = (...states: string[]) => ({ edits: states.map((state) => ({ id: 'e', state })) });
    h.customers = [
      customer('waits', 'ZZ1', edits('DRAFT', 'SUBMITTED')),
      customer('does-not', 'ZZ2', edits('DRAFT', 'APPROVED', 'NEEDS_CORRECTION')),
    ];
    const found = await hisShops(ME, [ask('ZZ1'), ask('ZZ2')]);
    expect(found!.map((x) => x!.shop!.waiting)).toEqual([true, false]);
  });

  it('a shop is named as he knows it: by its customer, and by its own name where it has one', async () => {
    h.customers = [
      customer('a', 'ZZ1', { legalName: 'TEAPOT' }, [
        shop('a1', 'ZZ1-01'),
        shop('a2', 'ZZ1-MQ1', { branchName: 'By the gate' }),
      ]),
    ];
    const found = await hisShops(ME, [ask('ZZ1'), ask('ZZ1', 'MQ1')]);
    expect(found!.map((x) => x!.shop!.name)).toEqual(['TEAPOT', 'TEAPOT — By the gate']);
  });
});

describe('what it costs', () => {
  it('one read of the customers for the whole page, each code once', async () => {
    h.customers = [customer('a', 'ZZ1')];
    await hisShops(ME, [ask('ZZ1'), ask('zz1', 'MQ1'), ask('ZZ2'), ask('  ')]);
    expect(h.asked.map((q) => q.call)).toEqual(['user', 'customer']);
    const { where } = callsOf('customer')[0]!.args as FindCustomers;
    expect(where).toEqual({
      OR: [{ nmwcCode: { in: ['ZZ1', 'ZZ2'] } }, { temixCode: { in: ['ZZ1', 'ZZ2'] } }],
      deletedAt: null,
    });
    expect(callsOf('user')[0]!.args).toMatchObject({ where: { id: ME } });
  });

  it('a page that names far too many is read up to a limit', async () => {
    const many = Array.from({ length: 900 }, (_, i) => ask(`ZZ${i}`));
    expect(await hisShops(ME, many)).toHaveLength(900);
    const { where } = callsOf('customer')[0]!.args as FindCustomers;
    const [own] = where.OR as Array<{ nmwcCode: { in: string[] } }>;
    expect(own!.nmwcCode.in).toHaveLength(250);
  });

  it('nothing at all when no shop was named', async () => {
    expect(await hisShops(ME, [])).toEqual([]);
    expect([h.asked, h.log]).toEqual([[], []]);
  });
});

describe('without the database his page goes on without the card', () => {
  const NAMED = [ask('ZZ-CODEWORD'), ask('ZZ-CODEWORD', 'MQ1')];
  const line = (code: string) => [
    'warn',
    { evt: 'his_shops', asked: 2, ms: expect.any(Number), code },
    'his_shops.none',
  ];

  it('it is down: no answer, and the log says how many, how long and "failed"', async () => {
    h.before = async () => {
      throw new Error("Can't reach database server at `made-up-host`; ZZ-CODEWORD");
    };
    expect(await hisShops(ME, NAMED)).toBeNull();
    expect(h.log).toEqual([line('failed')]);
    expect(JSON.stringify(h.log)).not.toMatch(/CODEWORD|made-up-host|cqareen/);
  });

  it('it is slow: after a second and a half he has his page, and what comes later changes nothing', async () => {
    vi.useFakeTimers();
    h.customers = [customer('a', 'ZZ-CODEWORD')];
    let late!: { comes: () => void; fails: (e: Error) => void };
    h.before = () =>
      new Promise<void>((comes, fails) => {
        late = { comes, fails };
      });
    const seen = vi.fn();
    void hisShops(ME, NAMED).then(seen);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(seen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.mock.calls).toEqual([[null]]);
    expect(h.log).toEqual([line('timeout')]);
    // The rest of the question ends by itself, with an answer or without: nobody waits for it.
    late.fails(new Error('late, ZZ-CODEWORD'));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.log).toHaveLength(1);
  });

  it('one that hangs ends in the database too: the limit stands in the same transaction, a little above the wait', async () => {
    h.customers = [customer('a', 'ZZ1')];
    await hisShops(ME, [ask('ZZ1')]);
    expect(h.limits).toEqual(['SET LOCAL statement_timeout = 2000']);
    expect(h.together).toEqual([2]);
  });

  it('a question that is quick leaves no clock running behind it', async () => {
    vi.useFakeTimers();
    h.customers = [customer('a', 'ZZ1')];
    await hisShops(ME, [ask('ZZ1')]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('the route that is asked about is his own, read from the database for his account', async () => {
  await hisShops(ME, [ask('ZZ1')]);
  const { select } = callsOf('customer')[0]!.args as FindCustomers;
  expect(select.branches).toMatchObject({
    where: { routeId: HIS_ROUTE, deletedAt: null, route: { isActive: true } },
  });
});
