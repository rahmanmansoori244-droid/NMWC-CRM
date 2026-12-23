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
 * The five actions (services/qareen-actions.ts) are public endpoints like every server action: a
 * hand-made request reaches them with any argument. So everything that goes into an address or a
 * body is checked first, and a refusal never repeats what was sent.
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
vi.mock('@/lib/db', () => {
  type Find = { where: { id: string }; select: Record<string, unknown> };
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_t, method) => async (args: Find) => {
          h.db.push({ call: `${name}.${String(method)}`, args });
          if (h.dbDown) throw new Error("Can't reach database server at `127.0.0.1:5432`");
          const row = h.users.get(args.where.id);
          // Only what was asked for, as Prisma answers.
          return row ? Object.fromEntries(Object.keys(args.select).map((k) => [k, row[k]])) : null;
        },
      }
    );
  const prisma = new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : model(String(p))) });
  return { prisma, directPrisma: prisma };
});
// The limit for each man is tested in qareen-client.test.ts; this file asks more than a man does.
vi.mock('@/lib/rate-limit', () => ({ checkLimitLocal: () => ({ ok: true }) }));
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => void h.paths.push(p) }));
vi.mock('next/headers', () => ({ cookies: async () => h.jar }));

import {
  askQareenAction,
  closeQareenNoteAction,
  loadEarlierChatAction,
  pollQareenTurnAction,
  setQareenLanguageAction,
} from '@/services/qareen-actions';
import { qareenIdentity } from '@/lib/qareen/identity';
import { QAREEN_LANG_COOKIE } from '@/lib/qareen/lang';
import { scrubEvent } from '@/lib/sentry-scrub';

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

/** Each action with an argument it accepts. */
const ACTIONS: Array<{ name: string; act: AnyAction; good: unknown; calls: boolean }> = [
  { name: 'ask', act: any(askQareenAction), good: { requestId: REQUEST_ID, text: 'hello' }, calls: true },
  { name: 'poll', act: any(pollQareenTurnAction), good: { day: '2031-03-04', turn: 2 }, calls: true },
  { name: 'earlier', act: any(loadEarlierChatAction), good: { before: '2031-03-01.12' }, calls: true },
  { name: 'close a note', act: any(closeQareenNoteAction), good: { id: '15' }, calls: true },
  { name: 'language', act: any(setQareenLanguageAction), good: 'ar', calls: false },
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
    async ({ act, good }) => {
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
      expect(h.db.map((c) => c.call)).toEqual(['user.findUnique']);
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
