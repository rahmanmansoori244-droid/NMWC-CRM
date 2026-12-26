// @vitest-environment node
/**
 * Qareen (2026-12): whose page a salesman could ever see.
 *
 * The engine answers for the account the CRM server names, so the one thing to get right is that
 * name. It is User.id, from the session and the database (lib/qareen/identity.ts), whatever the
 * phone sends: a link by sign-in name would open the leaver's page, debts and notes to the
 * joiner who is given that name (lib/account-edit.ts). Nobody but an active salesman with his own
 * password gets as far as a call.
 *
 * The eight actions (services/qareen-actions.ts) are public endpoints like every server action: a
 * hand-made request reaches them with any argument. So everything that goes into an address or a
 * body is checked first, and a refusal never repeats what was sent.
 *
 * With the shops near his position the engine names his own customers there, by their codes. Those
 * codes stop here: his phone gets what the CRM has of the customers of his own route, and the engine
 * learns nothing back.
 *
 * The real lib/session.ts, lib/errors.ts, identity and client run here; the session, the
 * database, the cookie jar, the page cache and the network are stand-ins. Every name is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '@prisma/client';
import { ResponseCookies } from 'next/dist/compiled/@edge-runtime/cookies';

type StoredUser = {
  username: string;
  fullName: string;
  role: string;
  isActive: boolean;
  isTest: boolean;
  ownedRoute: { code: string } | null;
};
const h = vi.hoisted(() => ({
  session: null as null | { user: Record<string, unknown> },
  users: new Map<string, Record<string, unknown>>(),
  dbDown: false,
  /** The audit log alone takes nothing. */
  auditDown: false,
  /** The customers of the CRM; and that table alone does not answer. */
  customers: [] as Array<Record<string, unknown>>,
  customersDown: false,
  /** Every database call, whatever the table. */
  db: [] as Array<{ call: string; args: unknown }>,
  /** Every page dropped from the cache. */
  paths: [] as string[],
  jar: null as unknown as InstanceType<typeof ResponseCookies>,
  log: [] as unknown[],
}));

vi.mock('@/lib/auth', () => ({ auth: async () => h.session }));
vi.mock('@/lib/logger', () => {
  const keep = (...a: unknown[]) => void h.log.push(a);
  return { logger: { debug: keep, info: keep, warn: keep, error: keep } };
});
vi.mock('@/lib/db', async () => {
  const { findCustomers, inOneTransaction } = await import('../support/his-customers');
  type Find = { where: { id: string }; select: Record<string, unknown> };
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_t, method) => async (args: Find) => {
          h.db.push({ call: `${name}.${String(method)}`, args });
          if (h.dbDown) throw new Error("Can't reach database server at `127.0.0.1:5432`");
          if (name === 'auditLog') {
            if (h.auditDown) throw new Error('the row was not written');
            return {};
          }
          if (name === 'customer') {
            if (h.customersDown) throw new Error("Can't reach database server; PLANTED-1");
            return findCustomers(h.customers, args as unknown as FindCustomers);
          }
          const row = h.users.get(args.where.id);
          // Only what was asked for, as Prisma answers.
          return row ? Object.fromEntries(Object.keys(args.select).map((k) => [k, row[k]])) : null;
        },
      }
    );
  const prisma = new Proxy(inOneTransaction, {
    get: (own, p) => (p === 'then' ? undefined : (Reflect.get(own, p) ?? model(String(p)))),
  });
  return { prisma, directPrisma: prisma };
});
// The limit for each man is tested in qareen-client.test.ts; this file asks more than a man does.
vi.mock('@/lib/rate-limit', () => ({ checkLimitLocal: () => ({ ok: true }) }));
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => void h.paths.push(p) }));
vi.mock('next/headers', () => ({
  cookies: async () => h.jar,
  headers: async () => new Headers({ 'user-agent': 'a made-up phone' }),
}));

import {
  askQareenAction,
  closeQareenNoteAction,
  loadEarlierChatAction,
  loadQareenNearbyAction,
  pollQareenTurnAction,
  readQareenChatAction,
  sendQareenLocationAction,
  setQareenLanguageAction,
} from '@/services/qareen-actions';
import { qareenIdentity } from '@/lib/qareen/identity';
import { QAREEN_LANG_COOKIE } from '@/lib/qareen/lang';
import { scrubEvent } from '@/lib/sentry-scrub';
import { omanDateISO } from '@/lib/tz';
import {
  HIS_SCOPE,
  madeUpCustomer,
  madeUpShop,
  type FindCustomers,
} from '../support/his-customers';

const ID = 'cqareenfixture0000000001';
const OTHER = 'cqareenfixture0000000002';
const REQUEST_ID = '11111111-1111-4111-8111-111111111111';
const BOTH_PAGES = ['/qareen', '/qareen/chat'];

type Sent = { url: string; actor: Record<string, unknown>; body: string | null };
let sent: Sent[];
let answer: { status: number; body: Record<string, unknown> } | 'no network';

const engine = (body: Record<string, unknown>, status = 200) => {
  answer = { status, body: { api: 'qareen.v1', ...body } };
};
const STARTED = { status: 'ready', outcome: 'started', day: '2031-03-04', turn: 2 };
const TURN = {
  status: 'ready',
  day: '2031-03-04',
  turn: 2,
  question: 'q',
  questionDir: 'ltr',
  state: 'answered',
  answer: 'a',
};
const CHAT = { status: 'ready', today: '2031-03-04', messages: [] };

beforeEach(() => {
  h.session = { user: { id: ID, role: 'SALESMAN', username: 'an-older-sign-in-name' } };
  h.users.clear();
  h.users.set(ID, {
    username: 'e2x-9',
    fullName: 'سالم التجريبي',
    role: 'SALESMAN',
    isActive: true,
    isTest: true,
    ownedRoute: { code: 'E2X-9' },
  } satisfies StoredUser);
  h.users.set(OTHER, {
    username: 'e2x-8',
    fullName: 'Somebody Else',
    role: 'SALESMAN',
    isActive: true,
    isTest: false,
    ownedRoute: { code: 'E2X-8' },
  } satisfies StoredUser);
  h.dbDown = false;
  h.auditDown = false;
  h.customers = [];
  h.customersDown = false;
  h.db = [];
  h.paths = [];
  h.log = [];
  h.jar = new ResponseCookies(new Headers());
  sent = [];
  engine(STARTED);
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    sent.push({
      url: url.pathname + url.search,
      actor: JSON.parse(Buffer.from(headers['X-Qareen-Actor']!, 'base64url').toString('utf8')),
      body: init.body ? new TextDecoder().decode(init.body as Uint8Array) : null,
    });
    if (answer === 'no network') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  });
  vi.stubEnv('NMWC_ENGINE_URL', 'https://engine.example.test');
  vi.stubEnv('NMWC_ENGINE_KEY_ID', 'made-up');
  vi.stubEnv('NMWC_ENGINE_KEY', 'k'.repeat(43));
  vi.stubEnv('VERCEL_ENV', '');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** The argument a hand-made request may bring: anything at all. */
type AnyAction = (input: unknown) => Promise<{ ok: boolean } & Record<string, unknown>>;
const any = (f: unknown) => f as AnyAction;

/** Each action with an argument it accepts. A day is read when the test runs: midnight may lie between. */
const ACTIONS: Array<{ name: string; act: AnyAction; good: unknown; calls: boolean }> = [
  { name: 'ask', act: any(askQareenAction), good: { requestId: REQUEST_ID, text: 'hello' }, calls: true },
  { name: 'poll', act: any(pollQareenTurnAction), good: { day: '2031-03-04', turn: 2 }, calls: true },
  { name: 'earlier', act: any(loadEarlierChatAction), good: { before: '2031-03-01.12' }, calls: true },
  { name: 'close a note', act: any(closeQareenNoteAction), good: { id: '15' }, calls: true },
  { name: 'language', act: any(setQareenLanguageAction), good: 'ar', calls: false },
  { name: 'read the chat again', act: any(readQareenChatAction), good: undefined, calls: true },
  { name: 'his position', act: any(sendQareenLocationAction), get good() { return { day: omanDateISO(), lat: 20.5, lon: 57.5, accuracyM: 12.4 }; }, calls: true },
  { name: 'shops near him', act: any(loadQareenNearbyAction), get good() { return { day: omanDateISO() }; }, calls: true },
];
const nothingHappened = () => {
  expect(sent).toEqual([]);
  expect(h.paths).toEqual([]);
  expect(h.jar.getAll()).toEqual([]);
};

describe('who is asking', () => {
  it('is the signed-in account, as the database describes it: one read, by the session’s id', async () => {
    expect(await qareenIdentity()).toEqual({
      v: 1,
      id: ID,
      username: 'e2x-9', // the database's, not the session's older one
      role: 'SALESMAN',
      routeCode: 'E2X-9',
      fullName: 'سالم التجريبي',
      isTest: true,
    });
    expect(h.db).toEqual([
      {
        call: 'user.findUnique',
        args: {
          where: { id: ID },
          select: {
            username: true,
            fullName: true,
            role: true,
            isActive: true,
            isTest: true,
            ownedRoute: { select: { code: true } },
          },
        },
      },
    ]);
  });

  it('cannot be named by a parameter: there is none', () => {
    expect(qareenIdentity).toHaveLength(0);
  });

  it('refuses by itself, whoever calls it: a page has no action’s check before it', async () => {
    const refused: Array<[string, typeof h.session]> = [
      ['FORBIDDEN', null],
      ['FORBIDDEN', { user: { id: ID, role: 'MANAGER', username: 'x' } }],
      ['PASSWORD_CHANGE_REQUIRED', { user: { id: ID, role: 'SALESMAN', username: 'x', mustChangePassword: true } }],
    ];
    for (const [code, session] of refused) {
      h.session = session;
      await expect(qareenIdentity(), code).rejects.toMatchObject({ code, httpStatus: 403 });
    }
    expect(h.db).toEqual([]);
  });

  it('is written so that the error reports recognise it, and take it out (lib/sentry-scrub.ts)', async () => {
    const header = Buffer.from(JSON.stringify(await qareenIdentity()), 'utf8').toString('base64url');
    const event = scrubEvent({ message: `refused ${header} here` } as Parameters<typeof scrubEvent>[0]);
    expect(event.message).toBe('refused [qareen-actor] here');
  });

  it.each(ACTIONS.filter((a) => a.calls))(
    '$name: an id or a name planted in the argument changes nothing',
    async ({ name, act, good }) => {
      const planted = {
        id: OTHER,
        userId: OTHER,
        username: 'e2x-8',
        role: 'STEWARD',
        actor: { id: OTHER },
        routeCode: 'E2X-8',
      };
      await act({ ...planted, ...(good as object) });
      expect(sent).toHaveLength(1);
      expect(sent[0]!.actor).toMatchObject({ v: 1, id: ID, username: 'e2x-9', role: 'SALESMAN' });
      expect(JSON.stringify(sent[0])).not.toContain(OTHER);
      expect(JSON.stringify(sent[0])).not.toMatch(/e2x-8/i);
      // One of them writes: that he agreed to share his location, in his own name.
      const writes = name === 'his position' ? ['auditLog.create'] : [];
      expect(h.db.map((c) => c.call)).toEqual(['user.findUnique', ...writes]);
      expect(JSON.stringify(h.db)).not.toMatch(new RegExp(`${OTHER}|e2x-8`, 'i'));
    }
  );

  it('what the CRM allows and the engine refuses is tidied, so that he is not cut off for ever', async () => {
    const stored = h.users.get(ID)!;
    const as = async (change: Partial<StoredUser>) => {
      h.users.set(ID, { ...stored, ...change });
      return qareenIdentity();
    };
    expect((await as({ fullName: 'ن'.repeat(130) })).fullName).toBe('ن'.repeat(100));
    // An emoji is two units long: it is left out whole rather than cut in half.
    expect((await as({ fullName: `${'ن'.repeat(99)}😀x` })).fullName).toBe('ن'.repeat(99));
    expect((await as({ fullName: `${'ن'.repeat(98)}😀x` })).fullName).toBe(`${'ن'.repeat(98)}😀`);
    expect((await as({ fullName: '  Salim Fixture ' })).fullName).toBe('Salim Fixture');
    expect((await as({ fullName: '   ' })).fullName).toBeNull();
    expect((await as({ username: 'a b/ü' })).username).toBe('a_b__');
    expect((await as({ username: 'x'.repeat(80) })).username).toBe('x'.repeat(64));
    expect((await as({ ownedRoute: { code: ' E2X 9 ' } })).routeCode).toBe('E2X 9');
    for (const ownedRoute of [null, { code: 'خط ٤' }, { code: 'X'.repeat(21) }, { code: ' ' }]) {
      expect((await as({ ownedRoute })).routeCode, JSON.stringify(ownedRoute)).toBeNull();
    }
    // The longest of all still fits the engine's 2 KB for the header.
    const longest = await as({
      fullName: '語'.repeat(200),
      username: 'x'.repeat(80),
      ownedRoute: { code: 'X'.repeat(20) },
    });
    expect(Buffer.from(JSON.stringify(longest), 'utf8').toString('base64url').length).toBeLessThan(2_048);
  });
});

describe('nobody else gets as far as a call', () => {
  const OTHER_ROLES = Object.values(Role).filter((r) => r !== 'SALESMAN');

  it('there are other roles to try', () => {
    expect(OTHER_ROLES).toEqual(expect.arrayContaining(['MANAGER', 'STEWARD', 'SUPERVISOR', 'GM']));
  });

  it.each(ACTIONS)('$name: signed out, or another role: nothing is read, nothing is sent', async ({ act, good }) => {
    h.session = null;
    expect(await act(good)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    for (const role of OTHER_ROLES) {
      h.session = { user: { id: ID, role, username: 'x' } };
      expect(await act(good), role).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    }
    expect(h.db).toEqual([]);
    nothingHappened();
  });

  it.each(ACTIONS)('$name: a password still to be changed is refused before the argument is looked at', async ({ act }) => {
    h.session = { user: { id: ID, role: 'SALESMAN', username: 'x', mustChangePassword: true } };
    const looked: string[] = [];
    const trap = new Proxy({}, { get: (_t, k) => void looked.push(String(k)) });
    expect(await act(trap)).toMatchObject({ ok: false, code: 'PASSWORD_CHANGE_REQUIRED' });
    expect(looked).toEqual([]);
    expect(h.db).toEqual([]);
    nothingHappened();
  });

  it.each(ACTIONS)('$name: switched off, moved to another role or gone since he signed in: nothing is sent', async ({ act, good }) => {
    const stored = h.users.get(ID)!;
    for (const change of [{ isActive: false }, { role: 'MANAGER' }, null]) {
      if (change) h.users.set(ID, { ...stored, ...change });
      else h.users.delete(ID);
      expect(await act(good), JSON.stringify(change)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    }
    nothingHappened();
  });

  it.each(ACTIONS)('$name: a database that does not answer is said so, and nothing is sent', async ({ act, good }) => {
    h.dbDown = true;
    expect(await act(good)).toMatchObject({ ok: false, code: 'DB_UNAVAILABLE' });
    nothingHappened();
  });
});

describe('asking', () => {
  it('sends his words trimmed, in the language of the screen', async () => {
    const ask = (text: string) => askQareenAction({ requestId: REQUEST_ID, text });
    expect(await ask('  كم بعت اليوم؟ \n')).toEqual({
      ok: true,
      data: { state: 'answered', body: { outcome: 'started', day: '2031-03-04', turn: 2 } },
    });
    for (const [cookie, lang] of [['fr', 'en'], ['ar', 'ar'], ['en', 'en']] as const) {
      h.jar.set(QAREEN_LANG_COOKIE, cookie);
      await ask('x');
      expect(JSON.parse(sent.at(-1)!.body!).lang, cookie).toBe(lang);
    }
    expect(sent[0]).toMatchObject({
      url: '/api/v1/qareen/me/chat',
      body: JSON.stringify({ requestId: REQUEST_ID, text: 'كم بعت اليوم؟', lang: 'en' }),
    });
  });

  it('between their first and last letter his words go as he typed them: lines, spaces and digits', async () => {
    const words = 'one\n  two  ٣\n\nthree';
    await askQareenAction({ requestId: REQUEST_ID, text: ` ${words}\n` });
    expect(JSON.parse(sent[0]!.body!).text).toBe(words);
  });

  it('nothing to ask, or far too much, is answered here; 2,000 characters are the engine’s to judge', async () => {
    const ask = (text: string) => askQareenAction({ requestId: REQUEST_ID, text });
    const said = (outcome: string) => ({ ok: true, data: { state: 'answered', body: { outcome } } });
    for (const nothing of ['', '   ', ' \n\t ']) expect(await ask(nothing)).toEqual(said('empty'));
    expect(await ask('a'.repeat(2_001))).toEqual(said('too_long'));
    nothingHappened();
    await ask(` ${'a'.repeat(2_000)} `);
    expect(JSON.parse(sent[0]!.body!).text).toHaveLength(2_000);
    // Written out at its longest (six bytes a character), that still fits the engine's 16 KB.
    await ask('\u0001'.repeat(2_000));
    expect(Buffer.byteLength(sent[1]!.body!)).toBeGreaterThan(12_000);
    expect(Buffer.byteLength(sent[1]!.body!)).toBeLessThan(16_384);
  });

  it('a one-tap question goes by its id', async () => {
    for (const quick of ['what_first', 'who_owes', 'explain'] as const) {
      await askQareenAction({ requestId: REQUEST_ID, quick });
      expect(sent.at(-1)!.body).toBe(JSON.stringify({ requestId: REQUEST_ID, quick, lang: 'en' }));
    }
  });

  it.each([
    ['a version-1 id', { requestId: '11111111-1111-1111-8111-111111111111', text: 'x' }],
    ['an id of zeros', { requestId: '00000000-0000-0000-0000-000000000000', text: 'x' }],
    ['a short id', { requestId: '11111111-1111-4111-8111', text: 'x' }],
    ['an id with more after it', { requestId: `${REQUEST_ID}\n`, text: 'x' }],
    ['no id', { text: 'x' }],
    ['a number for an id', { requestId: 4, text: 'x' }],
    ['neither words nor a question', { requestId: REQUEST_ID }],
    ['both', { requestId: REQUEST_ID, text: 'x', quick: 'explain' }],
    ['a label instead of its id', { requestId: REQUEST_ID, quick: 'Why is that?' }],
    ['a question that does not exist', { requestId: REQUEST_ID, quick: 'constructor' }],
    ['words that are no text', { requestId: REQUEST_ID, text: ['x'] }],
    ['no words', { requestId: REQUEST_ID, text: null }],
    ['nothing', null],
    ['a text', 'x'],
    ['a form', new FormData()],
  ])('%s is refused, and nothing is sent', async (_name, input) => {
    expect(await any(askQareenAction)(input)).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    nothingHappened();
  });

  it('takes the id a browser makes', async () => {
    const requestId = crypto.randomUUID();
    await askQareenAction({ requestId, text: 'x' });
    expect(JSON.parse(sent[0]!.body!).requestId).toBe(requestId);
  });
});

describe('what goes into an address is digits only', () => {
  it.each([
    [{ day: '2031-03-04', turn: '../../../accounts/sync' }],
    [{ day: '2031-03-04', turn: '3' }],
    [{ day: '2031-03-04', turn: -1 }],
    [{ day: '2031-03-04', turn: 1.5 }],
    [{ day: '2031-03-04', turn: 1e7 }],
    [{ day: '2031-03-04', turn: NaN }],
    [{ day: '2031-03-04', turn: Infinity }],
    [{ day: '2031-03-04' }],
    [{ day: '../x', turn: 1 }],
    [{ day: '2031-03-04&waitMs=0', turn: 1 }],
    [{ day: '2031-03-04\n', turn: 1 }],
    [{ day: 20310304, turn: 1 }],
    [{}],
    [null],
  ])('a poll of %j is refused, and nothing is sent', async (input) => {
    expect(await any(pollQareenTurnAction)(input)).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    nothingHappened();
  });

  it.each([
    ['2031-03-01'],
    ['2031-03-01.'],
    ['2031-03-01.1234567'],
    ['2031-03-01.1&lang=ar'],
    ['2031-03-01.1\n'],
    ['x2031-03-01.1'],
    [''],
    [undefined],
    [12],
  ])('a place in the chat of %j is refused, and nothing is sent', async (before) => {
    expect(await any(loadEarlierChatAction)({ before })).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    nothingHappened();
  });

  it.each([['12a'], [''], ['1234567890123'], ['-1'], ['1/../2'], ['15\n'], [15], [undefined]])(
    'a note of %j is refused, and nothing is sent',
    async (id) => {
      expect(await any(closeQareenNoteAction)({ id })).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
      nothingHappened();
    }
  );

  it('good ones reach the address the contract names', async () => {
    await pollQareenTurnAction({ day: '2031-03-04', turn: 0 });
    await loadEarlierChatAction({ before: '2031-03-01.12' });
    await closeQareenNoteAction({ id: '123456789012' });
    expect(sent.map((s) => s.url)).toEqual([
      '/api/v1/qareen/me/chat/turns/0?day=2031-03-04&waitMs=4000',
      '/api/v1/qareen/me/chat?lang=en&before=2031-03-01.12',
      '/api/v1/qareen/me/notes/123456789012/done',
    ]);
    // An older page of the chat too is asked for in the language of the screen.
    h.jar.set(QAREEN_LANG_COOKIE, 'ar');
    await loadEarlierChatAction({ before: '2031-03-01.12' });
    expect(sent.at(-1)!.url).toBe('/api/v1/qareen/me/chat?lang=ar&before=2031-03-01.12');
  });

  it('no refusal repeats what was sent', async () => {
    const W = 'PLANTEDWORDS';
    const tries: Array<[AnyAction, unknown]> = [
      [any(askQareenAction), { requestId: W, text: W }],
      [any(askQareenAction), { requestId: REQUEST_ID, quick: W }],
      [any(askQareenAction), { requestId: REQUEST_ID, text: W, quick: W }],
      [any(askQareenAction), { requestId: REQUEST_ID, text: { [W]: W } }],
      [any(pollQareenTurnAction), { day: W, turn: 1 }],
      [any(pollQareenTurnAction), { day: '2031-03-04', turn: W }],
      [any(loadEarlierChatAction), { before: W }],
      [any(closeQareenNoteAction), { id: W }],
      [any(setQareenLanguageAction), W],
    ];
    for (const [act, input] of tries) {
      const r = await act(input);
      expect(r).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
      expect(JSON.stringify(r)).not.toContain(W);
    }
    expect(JSON.stringify(h.log)).not.toContain(W);
    expect(sent).toEqual([]);
  });
});

describe('the language of his screens', () => {
  it('is English or Arabic, and nothing else is ever stored', async () => {
    for (const to of ['fr', 'AR', '', null, undefined, ['ar'], { lang: 'ar' }]) {
      expect(await any(setQareenLanguageAction)(to), JSON.stringify(to)).toMatchObject({
        ok: false,
        code: 'VALIDATION_FAILED',
      });
    }
    nothingHappened();
  });

  it('is kept in a cookie on his phone for a year, out of the reach of a script', async () => {
    expect(await setQareenLanguageAction('ar')).toEqual({ ok: true, data: undefined });
    expect(h.jar.get('nmwc_qareen_lang')).toMatchObject({
      value: 'ar',
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 31_536_000,
    });
    expect(sent).toEqual([]);
    await setQareenLanguageAction('en');
    expect(h.jar.get('nmwc_qareen_lang')!.value).toBe('en');
  });

  it('travels over https only in production, as the sign-in does', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.resetModules();
    const fresh = await import('@/services/qareen-actions');
    await fresh.setQareenLanguageAction('ar');
    expect(h.jar.get('nmwc_qareen_lang')!.secure).toBe(true);
    vi.resetModules();
  });
});

describe('when both screens are read again', () => {
  const after = async (act: () => Promise<unknown>) => {
    h.paths = [];
    await act();
    return h.paths;
  };

  it('asking: on any answer of the engine, and not on what is answered here', async () => {
    const ask = (text = 'x') => askQareenAction({ requestId: REQUEST_ID, text });
    expect(await after(ask)).toEqual(BOTH_PAGES);
    engine({ outcome: 'limited', keepText: true });
    expect(await after(ask)).toEqual(BOTH_PAGES);
    expect(await after(() => ask(' '))).toEqual([]);
    expect(await after(() => ask('a'.repeat(2_001)))).toEqual([]);
  });

  it('a poll: when its turn has closed, not while the answer is being written', async () => {
    const poll = () => pollQareenTurnAction({ day: '2031-03-04', turn: 2 });
    engine({ ...TURN, state: 'pending', answer: null });
    expect(await after(poll)).toEqual([]);
    engine(TURN);
    expect(await after(poll)).toEqual(BOTH_PAGES);
    engine({ ...TURN, state: 'failed', answer: null, answerCode: 'unfinished' });
    expect(await after(poll)).toEqual(BOTH_PAGES);
    // Switched off while he waited: his page has changed too.
    engine({ status: 'switched_off' });
    expect(await after(poll)).toEqual(BOTH_PAGES);
  });

  it('an older page of the chat: never, it changes nothing', async () => {
    engine(CHAT);
    expect(await loadEarlierChatAction({ before: '2031-03-01.12' })).toMatchObject({
      ok: true,
      data: { state: 'answered', body: { status: 'ready', messages: [] } },
    });
    expect(h.paths).toEqual([]);
  });

  it('a note: when it is closed, was closed before, or is his no longer', async () => {
    const close = () => closeQareenNoteAction({ id: '15' });
    for (const already of [false, true]) {
      engine({ status: 'ready', ok: true, already });
      expect(await after(close)).toEqual(BOTH_PAGES);
    }
    engine({ error: { code: 'not_found' } }, 404);
    expect(await closeQareenNoteAction({ id: '15' })).toEqual({ ok: true, data: { state: 'gone' } });
    expect(await after(close)).toEqual(BOTH_PAGES);
  });

  it('the language: always', async () => {
    expect(await after(() => setQareenLanguageAction('ar'))).toEqual(BOTH_PAGES);
  });

  it('never after a call that failed, or while Qareen is not connected: his day must not give way to an error', async () => {
    const failures: Array<[string, () => void]> = [
      ['no network', () => (answer = 'no network')],
      ['HTTP 503', () => engine({ error: { code: 'maintenance' } }, 503)],
      ['a 404 of the host in front', () => (answer = { status: 404, body: { message: 'Application not found' } })],
      ['another shape', () => engine({ status: 'paused' })],
      ['not connected', () => vi.stubEnv('NMWC_ENGINE_KEY', '')],
    ];
    for (const [name, fail] of failures) {
      fail();
      const state = name === 'not connected' ? 'not_connected' : 'unreachable';
      for (const { name: what, act, good, calls } of ACTIONS) {
        if (!calls) continue;
        // An engine that cannot be reached is a result, never an error.
        expect(await act(good), `${what}, ${name}`).toEqual({ ok: true, data: { state } });
      }
    }
    expect(h.paths).toEqual([]);
  });
});

/**
 * Part 2 (2026-12): his position, the shops near him, and the chat that reads itself again. His
 * position is signed, sent and forgotten: what stays on his phone is that he pressed the button,
 * never where he was. On working days only (owner, 2026-12-22), so a page of another day sends
 * nothing: the new day may be his day off.
 */
describe('his position, and what is read without changing anything', () => {
  const LIST = {
    id: 'nearby',
    title: 'Shops of the fixture',
    blocks: [{ t: 'list', items: [{ name: 'Blue Door Shop', sub: ['90 m'] }] }],
  };
  const DAY = '2031-03-04';
  const AT = { day: DAY, lat: 20.123456, lon: 57.654321, accuracyM: 12.4 };
  const NUMBERS = /20\.1234|57\.6543/;
  const COOKIE = 'nmwc_qareen_loc';
  const position = any(sendQareenLocationAction);
  const nearby = any(loadQareenNearbyAction);
  /** Each call is answered with the next of these; more calls than answers find no network. */
  const engineSays = (...list: Array<{ status?: number; body: Record<string, unknown> }>) => {
    const left = [...list];
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      sent.push({ url: url.pathname + url.search, actor: {}, body: init.body ? new TextDecoder().decode(init.body as Uint8Array) : null });
      const next = left.shift();
      if (!next) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ api: 'qareen.v1', ...next.body }), { status: next.status ?? 200 });
    });
  };
  const stored = { body: { status: 'ready', outcome: 'stored', source: 'phone', section: LIST } };
  const routeList = { body: { status: 'ready', source: 'route', section: LIST } };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2031-03-04T06:00:00Z')); // 10:00 in Oman
    engineSays(stored);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<[string, unknown]>([
    ['nothing', null],
    ['no numbers', { day: DAY }],
    ['a latitude that is a text', { ...AT, lat: '20.123456' }],
    ['a longitude that is no number', { ...AT, lon: NaN }],
    ['a place without an end', { ...AT, lon: Infinity }],
    ['no accuracy', { day: DAY, lat: AT.lat, lon: AT.lon }],
    ['an accuracy without an end', { ...AT, accuracyM: Infinity }],
    ['an accuracy below nothing', { ...AT, accuracyM: -1 }],
    ['beyond the pole', { ...AT, lat: 90.001 }],
    ['once round the world', { ...AT, lon: -180.001 }],
    ['a form', new FormData()],
  ])('%s is no position: refused, nothing is sent and nothing is kept', async (_name, input) => {
    const r = await position(input);
    expect(r).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    expect(JSON.stringify(r)).not.toMatch(NUMBERS);
    nothingHappened();
  });

  it('the ends of the world and an accuracy of nothing are positions', async () => {
    engineSays(stored, stored);
    expect(await position({ day: DAY, lat: -90, lon: 180, accuracyM: 0 })).toMatchObject({ ok: true });
    expect(await position({ day: DAY, lat: 90, lon: -180, accuracyM: 0 })).toMatchObject({ ok: true });
    expect(sent.map((s) => s.body)).toEqual([
      '{"lat":-90,"lon":180,"accuracyM":0,"lang":"en"}',
      '{"lat":90,"lon":-180,"accuracyM":0,"lang":"en"}',
    ]);
  });

  it('is sent once, as it is, with the accuracy in whole metres; and it stands nowhere else', async () => {
    h.jar.set(QAREEN_LANG_COOKIE, 'ar');
    const r = await position(AT);
    expect(r).toMatchObject({ ok: true, data: { state: 'answered', body: { ofRoute: false, section: { title: LIST.title } } } });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('/api/v1/qareen/me/location');
    expect(sent[0]!.body).toBe('{"lat":20.123456,"lon":57.654321,"accuracyM":12,"lang":"ar"}');
    expect(h.log.length).toBeGreaterThan(0);
    expect(JSON.stringify([r, h.log, sent[0]!.url, h.jar.getAll(), h.db])).not.toMatch(NUMBERS);
  });

  it('what stays on his phone is a cookie that says who pressed the button, for a year, out of the reach of a script', async () => {
    await position(AT);
    expect(h.jar.getAll().map((c) => c.name)).toEqual([COOKIE]);
    expect(h.jar.get(COOKIE)).toMatchObject({ value: ID, path: '/', httpOnly: true, sameSite: 'lax', maxAge: 31_536_000 });
  });

  it('his browser refuses the location: that takes his yes back, and only a press brings it again', async () => {
    engineSays(stored, routeList, routeList, routeList, stored);
    const yes = () => h.jar.get(COOKIE)?.value || null;
    await position(AT);
    // The list alone, or anything but a plain true: no word about his browser.
    await nearby({ day: DAY });
    await nearby({ day: DAY, refused: 'true' });
    expect(yes()).toBe(ID);
    expect(await nearby({ day: DAY, refused: true })).toMatchObject({ ok: true, data: { state: 'answered', body: { ofRoute: true } } });
    expect(yes()).toBeNull();
    // Taken off the phone, not only emptied on the way.
    expect(new Date(h.jar.get(COOKIE)!.expires!).getTime()).toBe(0);
    expect(sent.map((s) => s.url).slice(1)).toEqual(Array(3).fill('/api/v1/qareen/me/nearby?lang=en'));
    await position(AT);
    expect(yes()).toBe(ID);
    // Said by a page of another day: that is refused before anything is touched.
    expect(await nearby({ day: '2031-03-03', refused: true })).toMatchObject({ ok: false, code: 'ANOTHER_DAY' });
    expect(yes()).toBe(ID);
  });

  /** What was written into the audit log. */
  const records = () =>
    h.db.filter((c) => c.call === 'auditLog.create').map((c) => (c.args as { data: Record<string, unknown> }).data);

  it('that he agreed is written down, once for this phone: who, on what, and never where', async () => {
    engineSays(stored, stored);
    await position(AT);
    await position({ ...AT, lat: 21.123456 });
    expect(records()).toEqual([
      {
        actorId: ID,
        action: 'UPDATE',
        entityType: 'User',
        entityId: ID,
        before: { qareenLocation: false },
        after: { qareenLocation: true },
        reason: 'agreed to share the location of this phone with Qareen',
        ip: null,
        userAgent: 'a made-up phone',
      },
    ]);
  });

  it('it is written before anything is sent: without the record there is no position, and no yes on his phone', async () => {
    h.auditDown = true;
    await expect(position(AT)).rejects.toThrow('the row was not written'); // reported, as every fault
    expect(sent).toEqual([]);
    expect(h.jar.getAll()).toEqual([]);
    // The next press begins anew.
    h.auditDown = false;
    expect(await position(AT)).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
  });

  it('another man had agreed on this phone: that is no yes of this one, and his own is written down', async () => {
    h.jar.set(COOKIE, OTHER);
    await position(AT);
    expect(records().map((r) => [r.actorId, r.entityId, r.after])).toEqual([[ID, ID, { qareenLocation: true }]]);
    expect(h.jar.get(COOKIE)!.value).toBe(ID);
  });

  it('that it ended is written down as well, once; and not in the name of a man who had not agreed', async () => {
    engineSays(stored, routeList, routeList, routeList);
    await position(AT);
    await nearby({ day: DAY, refused: true });
    await nearby({ day: DAY, refused: true });
    expect(records().map((r) => [r.before, r.after])).toEqual([
      [{ qareenLocation: false }, { qareenLocation: true }],
      [{ qareenLocation: true }, { qareenLocation: false }],
    ]);
    expect(records()[1]!.reason).toBe('no longer shares the location with Qareen: the browser or the phone refused it');
    // The same browser refuses it for everybody: the other man's yes goes too.
    h.jar.set(COOKIE, OTHER);
    await nearby({ day: DAY, refused: true });
    expect(h.jar.get(COOKIE)!.value).toBe('');
    expect(records()).toHaveLength(2);
  });

  it('that cookie travels over https only in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.resetModules();
    const fresh = await import('@/services/qareen-actions');
    await fresh.sendQareenLocationAction(AT);
    expect(h.jar.get(COOKIE)!.secure).toBe(true);
    vi.resetModules();
  });

  it('asking for the shops alone says nothing about a button: no cookie', async () => {
    engineSays(routeList);
    expect(await nearby({ day: DAY })).toMatchObject({ ok: true, data: { state: 'answered', body: { ofRoute: true } } });
    expect(sent.map((s) => s.url)).toEqual(['/api/v1/qareen/me/nearby?lang=en']);
    expect(h.jar.getAll()).toEqual([]);
  });

  it('a position the engine did not take: the list of his route is asked for, once', async () => {
    engineSays({ status: 404, body: { error: { code: 'not_found' } } }, routeList);
    h.jar.set(QAREEN_LANG_COOKIE, 'ar');
    expect(await position(AT)).toMatchObject({ ok: true, data: { state: 'answered', body: { ofRoute: true } } });
    expect(sent.map((s) => s.url)).toEqual(['/api/v1/qareen/me/location', '/api/v1/qareen/me/nearby?lang=ar']);
  });

  it('that fails too: it cannot be reached, after two calls and not one more', async () => {
    engineSays();
    expect(await position(AT)).toEqual({ ok: true, data: { state: 'unreachable' } });
    expect(sent).toHaveLength(2);
  });

  it('an answer without a list is an answer: nothing more is asked', async () => {
    for (const body of [{ status: 'ready', section: null }, { status: 'not_linked' }]) {
      sent = [];
      engineSays({ body }, routeList);
      expect(await position(AT)).toMatchObject({ ok: true, data: { state: 'answered' } });
      expect(sent).toHaveLength(1);
    }
  });

  it('not connected: nothing is asked', async () => {
    vi.stubEnv('NMWC_ENGINE_KEY', '');
    expect(await position(AT)).toEqual({ ok: true, data: { state: 'not_connected' } });
    expect(sent).toEqual([]);
    // Nothing was sent, so there is nothing he agreed to.
    expect([records(), h.jar.getAll()]).toEqual([[], []]);
  });

  it.each<[string, unknown]>([
    ['yesterday', '2031-03-03'],
    ['tomorrow', '2031-03-05'],
    ['no day', undefined],
    ['an empty day', ''],
    ['a word', 'today'],
    ['something that only reads like today', { toString: () => DAY }],
  ])('a page of another day (%s) sends no position and asks for no shops: refused before the cookie and before any call', async (_name, day) => {
    for (const r of [await position({ ...AT, day }), await nearby({ day })]) {
      expect(r).toMatchObject({ ok: false, code: 'ANOTHER_DAY' });
      expect(JSON.stringify(r)).not.toMatch(NUMBERS);
    }
    nothingHappened();
  });

  it('that day ends at midnight in Oman, by this server’s clock', async () => {
    vi.setSystemTime(new Date('2031-03-04T19:59:59Z'));
    expect(await position(AT)).toMatchObject({ ok: true });
    vi.setSystemTime(new Date('2031-03-04T20:00:00Z'));
    expect(await position(AT)).toMatchObject({ ok: false, code: 'ANOTHER_DAY' });
    expect(sent).toHaveLength(1);
  });

  it('the chat reads itself again: its newest page, in the language of the screen', async () => {
    engineSays({ body: CHAT });
    h.jar.set(QAREEN_LANG_COOKIE, 'ar');
    expect(await readQareenChatAction()).toMatchObject({ ok: true, data: { state: 'answered', body: { status: 'ready', messages: [] } } });
    expect(sent.map((s) => s.url)).toEqual(['/api/v1/qareen/me/chat?lang=ar']);
  });

  it('the shops of his route come in the language of the screen', async () => {
    engineSays(routeList);
    h.jar.set(QAREEN_LANG_COOKIE, 'ar');
    expect(await nearby({ day: DAY })).toMatchObject({ ok: true, data: { state: 'answered' } });
    expect(sent.map((s) => s.url)).toEqual(['/api/v1/qareen/me/nearby?lang=ar']);
  });

  it('none of the three has a page read again: they change nothing', async () => {
    engineSays(stored, routeList, { body: CHAT });
    expect(await position(AT)).toMatchObject({ ok: true, data: { state: 'answered' } });
    expect(await nearby({ day: DAY })).toMatchObject({ ok: true, data: { state: 'answered' } });
    expect(await readQareenChatAction()).toMatchObject({ ok: true, data: { state: 'answered' } });
    expect(h.paths).toEqual([]);
  });

  describe('his own customers near him, whose data lacks something', () => {
    /** As the engine names them: codes that no customer of the CRM shows, so each can be told. */
    const yourShops = [
      { customerNo: 'PLANTED-1', branchCode: null, distanceM: 120, area: null },
      { customerNo: 'PLANTED-2', branchCode: null, distanceM: null, area: 'Fixture Quarter' },
      { customerNo: 'PLANTED-3', branchCode: null, distanceM: 200, area: null },
      { customerNo: 'PLANTED-4', branchCode: null, distanceM: 210, area: null },
    ];
    const withHis = { body: { ...stored.body, yourShops } };
    const customer = (n: number, shop: object = {}, more: object = {}) =>
      madeUpCustomer(`customer-${n}`, `OWN-${n}`, { temixCode: `PLANTED-${n}`, ...more }, [
        madeUpShop(`shop-${n}`, `OWN-${n}-01`, { gpsLat: null, ...shop }),
      ]);
    const readCustomers = () => h.db.filter((q) => q.call === 'customer.findMany');
    const bodyOf = (r: Record<string, unknown>) =>
      (r.data as { body: Record<string, unknown> }).body;

    beforeEach(() => {
      h.users.set(ID, { ...h.users.get(ID), ...HIS_SCOPE });
      h.customers = [
        customer(1),
        customer(2, { shopPhotoId: null }),
        customer(3, { routeId: 'route-of-another-man' }),
        // The fourth is not in the CRM at all.
      ];
    });

    it('come with the shops near him: what the CRM has of them, and how far they are', async () => {
      const row = { distanceM: null, area: null, gaps: ['location'] };
      const card = {
        near: true,
        missing: 2,
        rows: [
          { ...row, customerId: 'customer-1', shopId: 'shop-1', code: 'OWN-1', name: 'Fixture Customer customer-1', distanceM: 120 },
          {
            ...row,
            customerId: 'customer-2',
            shopId: 'shop-2',
            code: 'OWN-2',
            name: 'Fixture Customer customer-2',
            area: 'Fixture Quarter',
            gaps: ['location', 'shopPhoto'],
          },
        ],
      };
      engineSays(withHis, withHis);
      for (const r of [await position(AT), await nearby({ day: DAY })]) {
        const body = bodyOf(r);
        expect(Object.keys(body).sort()).toEqual(['ofRoute', 'section', 'toUpdate']);
        expect(body.toUpdate).toEqual(card);
      }
      expect(readCustomers()).toHaveLength(2);
    });

    it('the engine’s codes stop at this server, one that is not his is not told, and where he is stands nowhere', async () => {
      engineSays(withHis);
      const r = await position(AT);
      expect(bodyOf(r).toUpdate).toMatchObject({ missing: 2 });
      expect(JSON.stringify(r)).not.toMatch(/PLANTED|yourShops|OWN-3|customer-3/);
      expect(JSON.stringify([r, h.db, h.log])).not.toMatch(NUMBERS);
    });

    it('the engine learns nothing back: one call, with his position and the language', async () => {
      engineSays(withHis);
      await position(AT);
      expect(sent.map((s) => [s.url, s.body])).toEqual([
        ['/api/v1/qareen/me/location', '{"lat":20.123456,"lon":57.654321,"accuracyM":12,"lang":"en"}'],
      ]);
    });

    it('no line of the log has a code, a name or a place, whether they are found or not', async () => {
      engineSays(withHis, withHis);
      await position(AT);
      expect(h.log).toHaveLength(1); // the call to the engine
      h.customersDown = true;
      await position(AT);
      const line = { evt: 'his_shops', asked: 4, ms: expect.any(Number), code: 'failed' };
      expect(h.log).toHaveLength(3);
      expect(h.log.at(-1)).toEqual([line, 'his_shops.none']);
      expect(JSON.stringify(h.log)).not.toMatch(/PLANTED|OWN-|Fixture|customer-\d|20\.12|57\.65/);
    });

    it('the database does not answer for them: he has the shops near him as ever', async () => {
      h.customersDown = true;
      engineSays(withHis);
      expect(bodyOf(await position(AT))).toMatchObject({ section: { title: LIST.title }, ofRoute: false, toUpdate: null });
    });

    it('an engine that names none, or does not know them yet: no card, and nobody is looked for', async () => {
      engineSays(stored, { body: { ...stored.body, yourShops: [] } });
      for (let i = 0; i < 2; i++) expect(bodyOf(await position(AT)).toUpdate).toBeNull();
      expect(readCustomers()).toEqual([]);
    });

    it('on his day off there is neither a list nor a card', async () => {
      engineSays({ body: { status: 'no_page_today', yourShops } });
      expect(await nearby({ day: DAY })).toEqual({ ok: true, data: { state: 'answered', body: { status: 'no_page_today' } } });
      expect(readCustomers()).toEqual([]);
    });
  });
});
