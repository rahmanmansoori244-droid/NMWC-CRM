// @vitest-environment node
/**
 * Qareen (2026-12): lib/qareen/client.ts signs every call to the engine and turns whatever comes
 * back into one of three results. What this file holds it to:
 *
 *   - the signature is the contract's, checked against the published test vector and, for every
 *     call, recomputed here from what really reached fetch and from what reached a real server;
 *   - "not linked", "not ready", "limit reached" are answers. A salesman at his limit must never
 *     read "cannot be reached";
 *   - everything that is not an answer of the agreed shape is the one result `unreachable`, after
 *     one call: never an exception, never a second try, never a word of what came back;
 *   - one item or side text that does not fit costs itself, not his page, and the log says so;
 *   - no result and no log line holds the key, a signature, who asked, his words, an answer, a
 *     name or the engine's address;
 *   - with the settings missing, or on a deployment that is not production, nothing is called.
 *
 * Every name, code and figure here is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http, { type IncomingMessage, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import ts from 'typescript';
import { VECTOR, vectorKey } from '../support/qareen-vector';

type Logged = { level: string; line: Record<string, unknown>; message: string };
const h = vi.hoisted(() => ({ log: [] as Logged[], test: 0 }));
vi.mock('@/lib/logger', () => {
  const at = (level: string) => (line: Logged['line'], message: string) => {
    h.log.push({ level, line, message });
  };
  return { logger: { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') } };
});
vi.mock('@/lib/db', () => ({ prisma: {} }));
// The real limiter, with an allowance of its own for each test: this file makes hundreds of calls.
vi.mock('@/lib/rate-limit', async (original) => {
  const { checkLimitLocal } = await original<typeof import('@/lib/rate-limit')>();
  const own: typeof checkLimitLocal = (key, cfg) => checkLimitLocal(`${h.test} ${key}`, cfg);
  return { checkLimitLocal: own };
});

import {
  askQareen,
  closeQareenNote,
  getQareenChat,
  getQareenDay,
  getQareenHealth,
  getQareenNearby,
  getQareenPlan,
  pollQareenTurn,
  sendQareenAccounts,
  sendQareenLocation,
  sign,
} from '@/lib/qareen/client';
import type { QareenAccount } from '@/lib/qareen/accounts';
import { qareenConfigured } from '@/lib/qareen/config';
import type { QareenActor } from '@/lib/qareen/identity';

const ENGINE = 'https://engine.example.test';
const ACTOR: QareenActor = {
  v: 1,
  id: 'cqareenfixture0000000001',
  username: 'e2x-9',
  role: 'SALESMAN',
  routeCode: 'E2X-9',
  fullName: 'سالم التجريبي',
  isTest: true,
};
const REQUEST_ID = '11111111-1111-4111-8111-111111111111';

const logged = () => h.log;
type Sent = { url: string; method: string; headers: Record<string, string>; init: RequestInit };
let sent: Sent[];
let answer: () => Response | Promise<Response>;

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const says = (body: Record<string, unknown>) => () => reply(200, { api: 'qareen.v1', ...body });

beforeEach(() => {
  h.log.length = 0;
  h.test += 1;
  // Morning in Oman on the day of the pages below: a ready page of an earlier day is not drawn.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2031, 2, 4, 5) });
  sent = [];
  answer = () => reply(503, {});
  vi.stubGlobal('fetch', async (url: URL | string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    sent.push({ url: String(url), method: String(init.method), headers, init });
    return answer();
  });
  vi.stubEnv('NMWC_ENGINE_URL', ENGINE);
  vi.stubEnv('NMWC_ENGINE_KEY_ID', VECTOR.keyId);
  vi.stubEnv('NMWC_ENGINE_KEY', vectorKey());
  vi.stubEnv('VERCEL_ENV', '');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Every call for a salesman, with the request the contract asks for. The morning job's three: at the end. */
const CALLS: Array<{
  name: string;
  op: string;
  run: () => Promise<{ state: string; body?: unknown }>;
  method: string;
  path: string;
  body?: Record<string, unknown>;
}> = [
  {
    name: 'his day',
    op: 'day',
    run: () => getQareenDay(ACTOR, 'ar'),
    method: 'GET',
    path: '/api/v1/qareen/me/day?lang=ar',
  },
  {
    name: 'his chat',
    op: 'chat',
    run: () => getQareenChat(ACTOR, 'en'),
    method: 'GET',
    path: '/api/v1/qareen/me/chat?lang=en',
  },
  {
    name: 'an older page of his chat',
    op: 'chat',
    run: () => getQareenChat(ACTOR, 'ar', '2031-03-01.12'),
    method: 'GET',
    path: '/api/v1/qareen/me/chat?lang=ar&before=2031-03-01.12',
  },
  {
    name: 'a question in his words',
    op: 'ask',
    run: () => askQareen(ACTOR, { requestId: REQUEST_ID, text: 'كم بعت اليوم؟', lang: 'ar' }),
    method: 'POST',
    path: '/api/v1/qareen/me/chat',
    body: { requestId: REQUEST_ID, text: 'كم بعت اليوم؟', lang: 'ar' },
  },
  {
    name: 'a one-tap question',
    op: 'ask',
    run: () => askQareen(ACTOR, { requestId: REQUEST_ID, quick: 'who_owes', lang: 'en' }),
    method: 'POST',
    path: '/api/v1/qareen/me/chat',
    body: { requestId: REQUEST_ID, quick: 'who_owes', lang: 'en' },
  },
  {
    name: 'a poll',
    op: 'poll',
    run: () => pollQareenTurn(ACTOR, { day: '2031-03-04', turn: 3 }),
    method: 'GET',
    path: '/api/v1/qareen/me/chat/turns/3?day=2031-03-04&waitMs=4000',
  },
  {
    name: 'closing a note',
    op: 'done',
    run: () => closeQareenNote(ACTOR, '15'),
    method: 'POST',
    path: '/api/v1/qareen/me/notes/15/done',
    body: {},
  },
  {
    name: 'his position',
    op: 'location',
    run: () => sendQareenLocation(ACTOR, { lat: 20.5, lon: 57.5, accuracyM: 12 }, 'ar'),
    method: 'POST',
    path: '/api/v1/qareen/me/location',
    body: { lat: 20.5, lon: 57.5, accuracyM: 12, lang: 'ar' },
  },
  {
    name: 'the shops near him',
    op: 'nearby',
    run: () => getQareenNearby(ACTOR, 'en'),
    method: 'GET',
    path: '/api/v1/qareen/me/nearby?lang=en',
  },
];

/** The contract's rule once more, written here and not imported: what the engine would compute. */
function expectedSignature(r: {
  timestamp: string;
  method: string;
  pathWithQuery: string;
  actor: string;
  body: Uint8Array | string;
}): string {
  const bodyHash = createHash('sha256').update(r.body).digest('hex');
  const canonical = `qareen-v1\n${r.timestamp}\n${r.method}\n${r.pathWithQuery}\n${r.actor}\n${bodyHash}`;
  return `v1=${createHmac('sha256', vectorKey()).update(canonical).digest('hex')}`;
}
function signatureOf(s: Sent): string {
  const u = new URL(s.url);
  return expectedSignature({
    timestamp: s.headers['X-Qareen-Timestamp']!,
    method: s.method,
    pathWithQuery: u.pathname + u.search,
    actor: s.headers['X-Qareen-Actor'] ?? '',
    body: (s.init.body as Uint8Array | undefined) ?? '',
  });
}

describe('the signature', () => {
  const at = (path: string) => new URL(path, ENGINE);
  const actor = Buffer.from(JSON.stringify(ACTOR), 'utf8').toString('base64url');

  it('is exactly the published one for the published call, which has no actor and no body', () => {
    const headers = sign({
      method: 'GET',
      url: at(VECTOR.path),
      actor: null,
      bytes: null,
      timestamp: VECTOR.timestamp,
    });
    expect(headers).toEqual({
      'X-Qareen-Key-Id': 'test-vector',
      'X-Qareen-Timestamp': '1766102400000',
      'X-Qareen-Signature': VECTOR.signature,
    });
  });

  it('covers the query string and the actor (a vector of our own)', () => {
    const headers = sign({
      method: 'GET',
      url: at('/api/v1/qareen/me/day?lang=ar'),
      actor,
      bytes: null,
      timestamp: VECTOR.timestamp,
    });
    expect(headers['X-Qareen-Signature']).toBe(
      'v1=84039f8795608a3fd996bd7ce891d7fc2e7c1730891e6cc676d7538ccb944d65'
    );
  });

  it('covers the bytes of the body (a vector of our own)', () => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({ requestId: REQUEST_ID, text: 'كم بعت اليوم؟', lang: 'ar' })
    );
    const headers = sign({
      method: 'POST',
      url: at('/api/v1/qareen/me/chat'),
      actor,
      bytes,
      timestamp: VECTOR.timestamp,
    });
    expect(headers['X-Qareen-Signature']).toBe(
      'v1=b57e5f804ec89c5d7d08156acaab7ada37df461c863277570802c0f6817d5970'
    );
  });

  it.each(CALLS)('$name: recomputed from what reached fetch, it is the same', async ({ run }) => {
    await run();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers['X-Qareen-Signature']).toBe(signatureOf(sent[0]!));
  });

  it('a line end pasted after the key or its id changes nothing', async () => {
    vi.stubEnv('NMWC_ENGINE_KEY', `${vectorKey()}\n`);
    vi.stubEnv('NMWC_ENGINE_KEY_ID', ` ${VECTOR.keyId}\r\n`);
    await getQareenDay(ACTOR, 'en');
    expect(sent[0]!.headers['X-Qareen-Key-Id']).toBe(VECTOR.keyId);
    expect(sent[0]!.headers['X-Qareen-Signature']).toBe(signatureOf(sent[0]!));
  });

  it.each([ENGINE, `${ENGINE}/`, `${ENGINE}/x/y?z=1`, ` ${ENGINE}\n`, ENGINE.replace('//', '//somebody@')])(
    'the address %j calls and signs the same path',
    async (address) => {
      vi.stubEnv('NMWC_ENGINE_URL', address);
      await getQareenDay(ACTOR, 'en');
      expect(sent[0]!.url).toBe(`${ENGINE}/api/v1/qareen/me/day?lang=en`);
      expect(sent[0]!.headers['X-Qareen-Signature']).toBe(signatureOf(sent[0]!));
    }
  );

  it('each call carries the time it is made at, in milliseconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const T0 = Date.UTC(2031, 2, 4, 5, 6, 7, 89);
    vi.setSystemTime(T0);
    await getQareenDay(ACTOR, 'en');
    vi.setSystemTime(T0 + 61_000);
    await getQareenDay(ACTOR, 'en');
    const times = sent.map((s) => s.headers['X-Qareen-Timestamp']);
    expect(times).toEqual([String(T0), String(T0 + 61_000)]);
    expect(times[0]).toMatch(/^\d{13}$/);
    expect(sent[0]!.headers['X-Qareen-Signature']).not.toBe(sent[1]!.headers['X-Qareen-Signature']);
  });
});

describe('the request', () => {
  it.each(CALLS)('$name: method, address and body are the contract’s', async (c) => {
    await c.run();
    expect(sent).toHaveLength(1);
    const { url, method, init, headers } = sent[0]!;
    expect(url).toBe(ENGINE + c.path);
    expect(method).toBe(c.method);
    if (c.body === undefined) {
      expect(init.body).toBeUndefined();
      expect(headers).not.toHaveProperty('Content-Type');
    } else {
      expect(new TextDecoder().decode(init.body as Uint8Array)).toBe(JSON.stringify(c.body));
      expect(headers['Content-Type']).toBe('application/json');
    }
  });

  it('no other address stands in the file', () => {
    const file = 'lib/qareen/client.ts';
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const paths = new Set<string>();
    const visit = (n: ts.Node): void => {
      if ((ts.isStringLiteralLike(n) || ts.isTemplateHead(n)) && n.text.startsWith('/')) paths.add(n.text);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect([...paths].sort()).toEqual([
      '/accounts/sync',
      '/api/v1/qareen',
      '/health',
      '/me/chat',
      '/me/chat/turns/',
      '/me/chat?lang=',
      '/me/day?lang=',
      '/me/location',
      '/me/nearby?lang=',
      '/me/notes/',
      '/plan',
    ]);
  });

  it.each(CALLS)('$name: the four headers, a content type with a body, and nothing else', async (c) => {
    await c.run();
    expect(Object.keys(sent[0]!.headers).sort()).toEqual(
      [
        ...(c.body === undefined ? [] : ['Content-Type']),
        'X-Qareen-Actor',
        'X-Qareen-Key-Id',
        'X-Qareen-Signature',
        'X-Qareen-Timestamp',
      ].sort()
    );
  });

  it.each(CALLS)('$name: says who is asking, an Arabic name included', async ({ run }) => {
    await run();
    const header = sent[0]!.headers['X-Qareen-Actor']!;
    expect(header).toMatch(/^[\w-]+$/);
    expect(JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))).toEqual(ACTOR);
  });

  it.each(CALLS)('$name: never kept, never redirected, and given up in time', async ({ op, run }) => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await run();
    const { init } = sent[0]!;
    expect(init.cache).toBe('no-store');
    expect(init.redirect).toBe('error');
    expect(timeout.mock.calls).toEqual([[op === 'poll' ? 5_000 : 8_000]]);
    expect(init.signal).toBe(timeout.mock.results[0]!.value);
  });
});

const CLOSED = ['not_linked', 'not_covered', 'switched_off', 'not_in_pilot', 'not_salesman'];

const READY_DAY = {
  api: 'qareen.v1',
  status: 'ready',
  lang: 'en',
  day: '2031-03-04',
  salesman: { displayName: 'Salim Fixture', routes: ['ZZ-9'] },
  briefing: { id: 7, version: 1, date: '2031-03-04', dataStatus: 'ready', arComplete: true },
  header: { brand: 'Q', tagline: 'made up', name: 'Salim Fixture', asOfLabel: 'to Mon 3 Mar' },
  guide: {
    greeting: 'Morning, Salim',
    line: 'A made-up line',
    stepsTitle: 'Three steps',
    steps: [
      {
        kind: 'visit',
        label: 'Go',
        text: 'Blue Door Shop',
        customers: [{ customerNo: 'ZZ-4407', name: 'Blue Door Shop' }],
      },
    ],
    tail: 'That is all',
  },
  notes: [
    {
      id: 15,
      text: 'أحضر المفتاح',
      dir: 'rtl',
      customerNo: 'ZZ-4407',
      customer: 'Blue Door Shop',
      from: null,
      on: 'Wed 5 Mar',
    },
  ],
  banner: { tone: 'behind', title: 'Late', lines: ['one', 'two'], dates: 'to 3 Mar' },
  sections: [
    { id: 'standing', title: 'First card', blocks: [{ t: 'text', text: 'kept' }] },
    { id: 'plan', title: 'Second card', blocks: [] },
  ],
  footer: 'The foot',
  chat: { available: true, left: 9, limit: 30, quickQuestions: [{ id: 'explain', label: 'Why?' }] },
  generatedAt: '2031-03-04T03:00:00Z',
};
const WAITING_DAY = {
  api: 'qareen.v1',
  status: 'not_ready',
  lang: 'en',
  day: '2031-03-04',
  nextDay: null,
  salesman: { displayName: 'Salim Fixture' },
  notes: READY_DAY.notes,
  chat: { available: false },
};
const TURN = {
  day: '2031-03-04',
  turn: 3,
  question: 'How did I do?',
  questionDir: 'ltr',
  state: 'answered',
  answer: 'Well enough',
  answerDir: 'ltr',
  answerCode: null,
  beforeCorrection: false,
  askedAt: 'x',
  answeredAt: 'y',
};
const CHAT = {
  api: 'qareen.v1',
  status: 'ready',
  lang: 'en',
  today: '2031-03-04',
  windowFrom: '2031-02-03',
  viewDays: 30,
  messages: [TURN],
  nextBefore: '2031-03-01.12',
  available: true,
  left: 5,
  limit: 30,
  allowance: false,
  maxChars: 500,
  pending: null,
  pollAfterMs: null,
  retry: null,
  quickQuestions: [{ id: 'explain', label: 'Why?' }],
  dataTo: '2031-03-03',
};

const day = async (body: unknown) => {
  answer = () => reply(200, body);
  return getQareenDay(ACTOR, 'en');
};
const chat = async (body: unknown) => {
  answer = () => reply(200, body);
  return getQareenChat(ACTOR, 'en');
};
/** The day as the screens get it; fails the test when it is not an answered, ready day. */
async function readyDay(changes: Record<string, unknown>) {
  const r = await day({ ...READY_DAY, ...changes });
  if (r.state !== 'answered' || r.body.status !== 'ready') throw new Error(JSON.stringify(r));
  return r.body;
}

describe('every business state of the contract is an answer', () => {
  it('his day: all eight states', async () => {
    expect(await day(READY_DAY)).toMatchObject({ state: 'answered', body: { status: 'ready' } });
    for (const status of ['not_ready', 'no_page_today']) {
      expect(await day({ ...WAITING_DAY, status }), status).toMatchObject({
        state: 'answered',
        body: { status, day: '2031-03-04' },
      });
    }
    for (const status of CLOSED) {
      expect(await day({ api: 'qareen.v1', status, lang: 'en' }), status).toEqual({
        state: 'answered',
        body: { status },
      });
    }
  });

  it('his chat: all eight states', async () => {
    for (const status of ['ready', 'not_ready', 'no_page_today']) {
      expect(await chat({ ...CHAT, status }), status).toMatchObject({
        state: 'answered',
        body: { status, messages: [{ turn: 3, answer: 'Well enough' }] },
      });
    }
    for (const status of CLOSED) {
      expect(await chat({ api: 'qareen.v1', status, lang: 'en' }), status).toEqual({
        state: 'answered',
        body: { status },
      });
    }
  });

  const ask = () => askQareen(ACTOR, { requestId: REQUEST_ID, text: 'x', lang: 'en' });

  it('a question: all nine outcomes, with or without a status beside them', async () => {
    answer = () =>
      reply(202, {
        api: 'qareen.v1',
        status: 'ready',
        outcome: 'started',
        day: '2031-03-04',
        turn: 4,
        pollAfterMs: 3000,
      });
    const started = { outcome: 'started', day: '2031-03-04', turn: 4 };
    expect(await ask()).toEqual({ state: 'answered', body: started });
    answer = says({ status: 'not_ready', outcome: 'replay', day: '2031-03-03', turn: 9 });
    const replay = { outcome: 'replay', day: '2031-03-03', turn: 9 };
    expect(await ask()).toEqual({ state: 'answered', body: replay });
    for (const outcome of ['busy', 'limited', 'allowance', 'resting', 'too_long', 'empty']) {
      answer = says({ outcome, keepText: true, notice: 'limit' });
      expect(await ask(), outcome).toEqual({ state: 'answered', body: { outcome } });
    }
    answer = says({ outcome: 'resting', keepText: true, notice: 'rest', soon: true });
    expect(await ask()).toEqual({ state: 'answered', body: { outcome: 'resting', soon: true } });
    answer = says({ outcome: 'resting', keepText: true, soon: 'yes' });
    expect(await ask()).toEqual({ state: 'answered', body: { outcome: 'resting' } });
    for (const status of ['not_ready', 'no_page_today', ...CLOSED]) {
      answer = says({ status, outcome: 'not_ready', keepText: true });
      expect(await ask(), status).toEqual({ state: 'answered', body: { outcome: 'not_ready', status } });
    }
  });

  it('a poll: all four states of a turn', async () => {
    const poll = () => pollQareenTurn(ACTOR, { day: '2031-03-04', turn: 3 });
    answer = says({ status: 'ready', ...TURN, pollAfterMs: null });
    expect(await poll()).toMatchObject({
      state: 'answered',
      body: { day: '2031-03-04', turn: 3, state: 'answered', answer: 'Well enough', answerCode: null },
    });
    answer = says({ status: 'ready', ...TURN, state: 'pending', answer: null, pollAfterMs: 3000 });
    expect(await poll()).toMatchObject({
      state: 'answered',
      body: { state: 'pending', answer: null, answerCode: null, pollAfterMs: 3000 },
    });
    for (const [state, answerCode] of [
      ['failed', 'failed'],
      ['failed', 'unfinished'],
      ['refused', 'refused'],
    ]) {
      answer = says({ status: 'ready', ...TURN, state, answer: null, answerCode });
      expect(await poll()).toMatchObject({ state: 'answered', body: { state, answerCode } });
    }
  });

  it('a note closed now, or closed before', async () => {
    for (const already of [false, true]) {
      answer = says({ status: 'ready', ok: true, already });
      expect(await closeQareenNote(ACTOR, '15')).toEqual({
        state: 'answered',
        body: { ok: true, already },
      });
    }
  });

  it('a status that comes alone answers a question, a poll and a note too', async () => {
    // The contract puts `status` on every answer about him, and these five with nothing else:
    // an account switched off while his question is being answered is a state, not an outage.
    for (const status of CLOSED) {
      answer = says({ status, lang: 'en' });
      const alone = { state: 'answered', body: { status } };
      expect(await ask(), status).toEqual({ state: 'answered', body: { outcome: 'not_ready', status } });
      expect(await pollQareenTurn(ACTOR, { day: '2031-03-04', turn: 3 }), status).toEqual(alone);
      expect(await closeQareenNote(ACTOR, '15'), status).toEqual(alone);
    }
    expect(logged().filter((l) => l.level === 'error').map((l) => l.line.code)).toEqual(
      ['not_salesman', 'not_salesman', 'not_salesman'] // nobody else is asked for: strange each time
    );
  });
});

describe('everything else is one result, after one call', () => {
  const timedOut = () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  const noNetwork = () => {
    throw new TypeError('fetch failed');
  };
  const BAD: Array<[string, () => Response]> = [
    ['a time-out', timedOut],
    ['no connection', noNetwork],
    ...[400, 401, 403, 429, 500, 502, 503].map((status): [string, () => Response] => [
      `HTTP ${status}`,
      () => reply(status, { api: 'qareen.v1', error: { code: 'internal' } }, { 'retry-after': '1' }),
    ]),
    ['a good body with HTTP 500', () => reply(500, READY_DAY)],
    ['a page of HTML with 200', () => reply(200, '<html>hello</html>')],
    ['broken JSON', () => reply(200, '{"api":"qareen.v1","status":')],
    ['nothing at all', () => reply(200, '')],
    ['a JSON list', () => reply(200, [READY_DAY])],
    ['null', () => reply(200, 'null')],
    ['no "api"', () => reply(200, { ...READY_DAY, api: undefined })],
    ['another "api"', () => reply(200, { ...READY_DAY, api: 'qareen.v2' })],
  ];

  it.each(BAD)('%s, whatever was asked', async (_name, bad) => {
    for (const c of CALLS) {
      sent = [];
      answer = bad;
      // toEqual: not a status, not a reason, not a word more.
      expect(await c.run(), c.name).toEqual({ state: 'unreachable' });
      expect(sent, `${c.name}: never a second try`).toHaveLength(1);
    }
  });

  it.each([
    ['a ready day without its cards', { ...READY_DAY, sections: undefined }],
    ['a ready day whose cards are not a list', { ...READY_DAY, sections: { a: 1 } }],
    ['a ready day without a day', { ...READY_DAY, day: undefined }],
    ['a day in another form', { ...READY_DAY, day: '4 March' }],
    ['a day that no calendar has', { ...READY_DAY, day: '2031-99-99' }],
    ['30 February', { ...READY_DAY, day: '2032-02-30' }],
    ['a waiting day without a day', { ...WAITING_DAY, day: undefined }],
    ['a status we do not know', { ...READY_DAY, status: 'paused' }],
    ['no status', { ...READY_DAY, status: undefined }],
  ])('%s', async (_name, body) => {
    expect(await day(body)).toEqual({ state: 'unreachable' });
    expect(sent).toHaveLength(1);
  });

  it('a chat, a question, a poll and a note of the wrong shape', async () => {
    expect(await chat({ ...CHAT, messages: 'none' })).toEqual({ state: 'unreachable' });
    expect(await chat({ ...CHAT, status: 'paused' })).toEqual({ state: 'unreachable' });
    const cases: Array<[() => Promise<unknown>, Record<string, unknown>]> = [
      [CALLS[3]!.run, { status: 'ready', outcome: 'later' }],
      [CALLS[3]!.run, { status: 'ready' }],
      [CALLS[3]!.run, { status: 'ready', outcome: 'started', day: '2031-03-04' }],
      [CALLS[3]!.run, { status: 'paused', outcome: 'not_ready' }],
      [CALLS[3]!.run, { status: 'paused', outcome: 'started', day: '2031-03-04', turn: 4 }],
      [CALLS[3]!.run, { outcome: 'not_ready' }],
      [CALLS[5]!.run, { status: 'ready', state: 'answered', answer: 'no turn' }],
      [CALLS[5]!.run, { status: 'paused', ...TURN }],
      [CALLS[6]!.run, { status: 'ready' }],
      [CALLS[6]!.run, { status: 'ready', ok: false }],
      [CALLS[6]!.run, { status: 'paused', ok: true }],
    ];
    for (const [run, body] of cases) {
      answer = says(body);
      expect(await run(), JSON.stringify(body)).toEqual({ state: 'unreachable' });
    }
  });

  it('a 404 says so only for a note: that one is his no longer; elsewhere it is an outage', async () => {
    answer = () => reply(404, { api: 'qareen.v1', error: { code: 'not_found' } });
    for (const c of CALLS) {
      const gone = c.op === 'done';
      expect(await c.run(), c.name).toEqual({ state: gone ? 'gone' : 'unreachable' });
    }
  });

  it.each([
    ['a page of HTML', '<html>Not Found</html>', 'http_error'],
    ['JSON of its own', { status: 'error', code: 404, message: 'Application not found' }, 'http_error'],
    ['the same word, but not as the engine says it', { error: { code: 'not_found' } }, 'http_error'],
    ['nothing', '', 'http_error'],
    ['an answer that was cut', '{"api":"qareen.v1","error":{"code":"not_fo', 'http_error'],
    ['another code of the engine', { api: 'qareen.v1', error: { code: 'bad_request' } }, 'bad_request'],
  ])('any other 404 is an outage for a note too: the host in front answers, not the engine (%s)', async (_name, body, code) => {
    answer = () => reply(404, body);
    expect(await closeQareenNote(ACTOR, '15')).toEqual({ state: 'unreachable' });
    expect(logged()).toMatchObject([{ level: 'warn', line: { http: 404, code } }]);
  });

  describe('an answer of more than 512 KB', () => {
    const LIMIT = 512 * 1024;
    const padded = (bytes: number) => {
      const json = JSON.stringify(READY_DAY);
      return json + ' '.repeat(bytes - Buffer.byteLength(json));
    };

    it('is refused at one byte more, and read at the limit', async () => {
      answer = () => reply(200, padded(LIMIT));
      expect(await getQareenDay(ACTOR, 'en')).toMatchObject({ state: 'answered' });
      answer = () => reply(200, padded(LIMIT + 1));
      expect(await getQareenDay(ACTOR, 'en')).toEqual({ state: 'unreachable' });
      expect(logged().at(-1)!.line.code).toBe('too_large');
    });

    it('is counted in bytes, not in letters', async () => {
      const extra = 'س'.repeat(LIMIT / 2); // two bytes each
      expect(await day({ ...READY_DAY, extra })).toEqual({ state: 'unreachable' });
      expect(logged().at(-1)!.line.code).toBe('too_large');
    });

    it('is given up while it is still coming', async () => {
      let chunks = 0;
      let cancelled = false;
      const long = new ReadableStream<Uint8Array>({
        pull(c) {
          chunks += 1;
          // 6 MB in all, not endless: read to its end, this case must fail, not hang.
          if (chunks > 100) c.close();
          else c.enqueue(new Uint8Array(64 * 1024));
        },
        cancel() {
          cancelled = true;
        },
      });
      answer = () => new Response(long, { status: 200 });
      expect(await getQareenDay(ACTOR, 'en')).toEqual({ state: 'unreachable' });
      expect(cancelled).toBe(true);
      expect(chunks).toBeLessThan(12);
    });
  });

  describe('an answer of more than 5,000 objects', () => {
    const objects = (body: unknown) => JSON.stringify(body).split('{').length - 1;

    it('is refused before it is even parsed, and read at the limit', async () => {
      const of = (n: number) => ({ ...READY_DAY, sections: [{ id: 'a', title: 'A', blocks: Array(n).fill({}) }] });
      const most = 5_000 - objects(of(0));
      expect(objects(of(most))).toBe(5_000);
      expect(await day(of(most))).toMatchObject({ state: 'answered', body: { sections: [{ blocks: [] }] } });
      // Counted any later, half a megabyte of empty items would hold the whole server first.
      const parse = vi.spyOn(JSON, 'parse');
      expect(await day(of(most + 1))).toEqual({ state: 'unreachable' });
      expect(await chat({ ...CHAT, messages: Array(5_001).fill({}) })).toEqual({ state: 'unreachable' });
      expect(parse).not.toHaveBeenCalled();
      expect(logged().map((l) => l.line.code)).toEqual(['left_out', 'too_large', 'too_large']);
    });

    it('no real page comes near it: the longest page of a chat, and a day far fuller than any', async () => {
      // The contract: 40 turns and 256 KB at most.
      const pending = { day: '2031-03-04', turn: 41, ageMs: 900 };
      const turns = (answer: string) => Array.from({ length: 40 }, (_, i) => ({ ...TURN, turn: i + 1, answer }));
      const page = (answer: string) => ({ ...CHAT, pending, messages: turns(answer) });
      const room = 256 * 1024 - Buffer.byteLength(JSON.stringify(page('')));
      const longest = page('م'.repeat(Math.floor(room / 40 / 2)));
      expect(Buffer.byteLength(JSON.stringify(longest))).toBeGreaterThan(256 * 1024 - 100);
      expect(objects(longest)).toBeLessThan(50);
      const r = await chat(longest);
      expect(r).toMatchObject({ state: 'answered' });
      expect(r.state === 'answered' && 'messages' in r.body && r.body.messages).toHaveLength(40);

      // Twelve cards with a hundred shops each: many times what a day holds.
      const chips = [{ label: 'a', tone: 'good' }, { label: 'b', tone: 'warn' }];
      const items = Array.from({ length: 100 }, (_, i) => ({ name: `Shop ${i}`, sub: ['one', 'two'], chips }));
      const sections = Array.from({ length: 12 }, (_, i) => ({ id: `card${i}`, title: 'T', badge: chips[0], blocks: [{ t: 'list', items }] }));
      const rows = Array.from({ length: 100 }, () => ({ name: 'x', pct: 50, you: false }));
      const full = { ...READY_DAY, sections, figures: { board: { available: true, rows } } };
      expect(objects(full)).toBeLessThan(4_000);
      expect(await day(full)).toMatchObject({ state: 'answered' });
      expect(logged().map((l) => l.line.code)).toEqual(['ready', 'ready']);
    });
  });
});

describe('one man cannot use up what all salesmen share', () => {
  it('120 calls at once, then two a second; over it nothing is sent, and the log does not say who', async () => {
    const T0 = Date.UTC(2031, 2, 4, 5);
    answer = () => reply(200, CHAT);
    for (let i = 0; i < 120; i++) expect((await getQareenChat(ACTOR, 'en')).state).toBe('answered');
    h.log.length = 0;
    for (const c of CALLS) expect(await c.run(), c.name).toEqual({ state: 'unreachable' });
    expect(sent).toHaveLength(120);
    expect(logged()).toEqual(
      CALLS.map((c) => ({
        level: 'warn',
        message: 'qareen.call',
        line: { evt: 'qareen', op: c.op, http: null, ms: 0, code: 'too_many', ref: null },
      }))
    );
    // Another salesman is still answered.
    const other = { ...ACTOR, id: 'cqareenfixture0000000002' };
    expect(await getQareenChat(other, 'en')).toMatchObject({ state: 'answered' });
    vi.setSystemTime(T0 + 1_000);
    const next = [];
    for (let i = 0; i < 3; i++) next.push((await getQareenChat(ACTOR, 'en')).state);
    expect(next).toEqual(['answered', 'answered', 'unreachable']);
  });
});

describe('without the settings, or off production, nothing is called', () => {
  const KEY = 'k'.repeat(43);
  const SET = { NMWC_ENGINE_URL: ENGINE, NMWC_ENGINE_KEY_ID: 'made-up', NMWC_ENGINE_KEY: KEY };
  const cases: Array<[string, Record<string, string | undefined>, boolean]> = [
    ['all three set, https', {}, true],
    ['all three set, on production', { VERCEL_ENV: 'production' }, true],
    ['no address', { NMWC_ENGINE_URL: undefined }, false],
    ['no key id', { NMWC_ENGINE_KEY_ID: undefined }, false],
    ['no key', { NMWC_ENGINE_KEY: undefined }, false],
    ['a blank address', { NMWC_ENGINE_URL: '  ' }, false],
    ['a blank key id', { NMWC_ENGINE_KEY_ID: '  ' }, false],
    ['a blank key', { NMWC_ENGINE_KEY: ' \n' }, false],
    ['http to another machine', { NMWC_ENGINE_URL: 'http://engine.example.test' }, false],
    [
      'http to another machine, on production',
      { NMWC_ENGINE_URL: 'http://engine.example.test', VERCEL_ENV: 'production', NODE_ENV: 'production' },
      false,
    ],
    [
      'http to another machine, in development',
      { NMWC_ENGINE_URL: 'http://engine.example.test', NODE_ENV: 'development' },
      false,
    ],
    ['http to a look-alike', { NMWC_ENGINE_URL: 'http://127.0.0.1.example.test' }, false],
    ['http to this machine', { NMWC_ENGINE_URL: 'http://127.0.0.1:55616' }, true],
    [
      'http to this machine, as "next start" runs',
      { NMWC_ENGINE_URL: 'http://localhost:55616', NODE_ENV: 'production' },
      true,
    ],
    ['another protocol', { NMWC_ENGINE_URL: 'ftp://engine.example.test' }, false],
    ['no address at all', { NMWC_ENGINE_URL: 'engine' }, false],
    ['a preview, with everything set', { VERCEL_ENV: 'preview' }, false],
    ['a development pull, with everything set', { VERCEL_ENV: 'development' }, false],
  ];

  it.each(cases)('%s', async (_name, change, configured) => {
    for (const [k, v] of Object.entries({ ...SET, ...change })) vi.stubEnv(k, v);
    expect(qareenConfigured()).toBe(configured);
    for (const c of CALLS) {
      const r = await c.run();
      if (configured) expect(r, c.name).toEqual({ state: 'unreachable' }); // the 503 of beforeEach
      else expect(r, c.name).toEqual({ state: 'not_connected' });
    }
    expect(sent).toHaveLength(configured ? CALLS.length : 0);
    expect(logged()).toHaveLength(configured ? CALLS.length : 0);
  });
});

describe('the log line', () => {
  const REF = { 'x-qareen-request-ref': 'q_7f3a.b-1' };

  it('is one per call, with exactly six fields', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2031, 2, 4, 5));
    answer = () => {
      vi.setSystemTime(Date.UTC(2031, 2, 4, 5) + 321);
      return reply(200, READY_DAY, REF);
    };
    await getQareenDay(ACTOR, 'en');
    expect(logged()).toEqual([
      {
        level: 'info',
        message: 'qareen.call',
        line: { evt: 'qareen', op: 'day', http: 200, ms: 321, code: 'ready', ref: 'q_7f3a.b-1' },
      },
    ]);
    for (const c of CALLS) {
      h.log.length = 0;
      await c.run();
      expect(logged(), c.name).toHaveLength(1);
      expect(Object.keys(logged()[0]!.line), c.name).toEqual(['evt', 'op', 'http', 'ms', 'code', 'ref']);
      expect(logged()[0]!.line.op).toBe(c.op);
    }
  });

  const failure = (code: string) => ({ api: 'qareen.v1', error: { code }, requestRef: 'q_1' });
  const byName: Record<string, () => Promise<unknown>> = {
    day: () => getQareenDay(ACTOR, 'en'),
    chat: () => getQareenChat(ACTOR, 'en'),
    ask: () => askQareen(ACTOR, { requestId: REQUEST_ID, text: 'x', lang: 'en' }),
    poll: () => pollQareenTurn(ACTOR, { day: '2031-03-04', turn: 3 }),
    done: () => closeQareenNote(ACTOR, '15'),
  };
  const cases: Array<[string, string, () => Response, number | null, string, string]> = [
    // what, call, answer, http, code, level
    ['an answer', 'chat', () => reply(200, CHAT), 200, 'ready', 'info'],
    ['not linked yet', 'day', says({ status: 'not_linked' }), 200, 'not_linked', 'info'],
    ['not a salesman, which cannot be', 'day', says({ status: 'not_salesman' }), 200, 'not_salesman', 'error'],
    ['his limit', 'ask', says({ outcome: 'limited' }), 200, 'limited', 'info'],
    ['no page to ask about', 'ask', says({ outcome: 'not_ready', status: 'not_ready' }), 200, 'not_ready', 'info'],
    ['an answer still being written', 'poll', says({ ...TURN, state: 'pending', answer: null }), 200, 'pending', 'info'],
    ['a turn without an answer', 'poll', says({ ...TURN, state: 'failed', answer: null, answerCode: 'unfinished' }), 200, 'unfinished', 'info'],
    ['a note closed', 'done', says({ ok: true, already: false }), 200, 'done', 'info'],
    ['a note closed before', 'done', says({ ok: true, already: true }), 200, 'already', 'info'],
    ['400', 'day', () => reply(400, failure('bad_request')), 400, 'bad_request', 'warn'],
    ['401: key or clock', 'day', () => reply(401, failure('unauthorized')), 401, 'unauthorized', 'error'],
    ['403', 'day', () => reply(403, failure('browser_refused')), 403, 'browser_refused', 'error'],
    ['404', 'done', () => reply(404, failure('not_found')), 404, 'not_found', 'warn'],
    ['429', 'poll', () => reply(429, failure('rate_limited')), 429, 'rate_limited', 'warn'],
    ['500', 'day', () => reply(500, failure('internal')), 500, 'internal', 'warn'],
    ['503, off', 'day', () => reply(503, failure('not_configured')), 503, 'not_configured', 'warn'],
    ['503, a restore', 'day', () => reply(503, failure('maintenance')), 503, 'maintenance', 'warn'],
    ['502 from something in between', 'day', () => reply(502, '<html>Bad gateway</html>'), 502, 'http_error', 'warn'],
    ['another shape', 'day', () => reply(200, { ...READY_DAY, sections: 1 }), 200, 'bad_shape', 'warn'],
    ['a page of HTML', 'day', () => reply(200, '<html>hello</html>'), 200, 'bad_shape', 'warn'],
    ['another version', 'day', () => reply(200, { ...READY_DAY, api: 'v9' }), 200, 'wrong_api', 'warn'],
    ['a new status', 'day', says({ status: 'paused' }), 200, 'unknown:paused', 'error'],
    ['a new status of a poll', 'poll', says({ ...TURN, status: 'paused' }), 200, 'unknown:paused', 'error'],
    ['a new outcome', 'ask', says({ outcome: 'later' }), 200, 'unknown:later', 'error'],
    ['a new answer code', 'poll', says({ ...TURN, answer: null, answerCode: 'melted' }), 200, 'unknown:melted', 'error'],
    ['a new state in a chat', 'chat', () => reply(200, { ...CHAT, messages: [TURN, { ...TURN, state: 'asleep' }] }), 200, 'unknown:asleep', 'error'],
    ['a status that is a sentence', 'day', says({ status: 'Blue Door owes 640' }), 200, 'unknown:unreadable', 'error'],
  ];

  it.each(cases)('%s', async (_name, op, bad, http, code, level) => {
    answer = bad;
    await byName[op]!();
    expect(logged()).toHaveLength(1);
    expect(logged()[0]).toMatchObject({ level, line: { op, http, code } });
  });

  it('a time-out and a lost connection have no status; the reason is a word of ours', async () => {
    answer = () => {
      throw new DOMException('aborted', 'TimeoutError');
    };
    await getQareenDay(ACTOR, 'en');
    answer = () => {
      throw new TypeError('fetch failed');
    };
    await getQareenDay(ACTOR, 'en');
    expect(logged().map((l) => [l.level, l.line.http, l.line.code])).toEqual([
      ['warn', null, 'timeout'],
      ['warn', null, 'network'],
    ]);
  });

  it('repeats nothing of the engine’s but a code from the contract and a reference of its form', async () => {
    const odd = reply(500, { error: { code: 'Blue Door owes 640' } });
    Object.defineProperty(odd, 'headers', { value: { get: () => 'a b\nc' } });
    answer = () => odd;
    await getQareenDay(ACTOR, 'en');
    answer = () => reply(500, { error: 'x' }, { 'x-qareen-request-ref': 'r'.repeat(65) });
    await getQareenDay(ACTOR, 'en');
    answer = () => reply(200, READY_DAY, { 'x-qareen-request-ref': 'Blue Door owes 640' });
    await getQareenDay(ACTOR, 'en');
    expect(logged().map((l) => [l.line.code, l.line.ref])).toEqual([
      ['http_error', null],
      ['http_error', null],
      ['ready', null],
    ]);
  });
});

describe('what never leaves the client', () => {
  // Letters only, so that no encoding can hide one.
  const W = {
    question: 'QUESTIONWORDS',
    answer: 'ANSWERWORDS',
    shop: 'SHOPNAMEWORDS',
    note: 'NOTEWORDS',
    person: 'FULLNAMEWORDS',
    signIn: 'signinnamewords',
    host: 'engine.example.test',
    signature: `v1=${'ab'.repeat(32)}`,
  };
  const asker: QareenActor = { ...ACTOR, fullName: W.person, username: W.signIn };
  const run = () => [
    getQareenDay(asker, 'en'),
    getQareenChat(asker, 'en'),
    askQareen(asker, { requestId: REQUEST_ID, text: W.question, lang: 'en' }),
    pollQareenTurn(asker, { day: '2031-03-04', turn: 3 }),
    closeQareenNote(asker, '15'),
  ];
  const actor = () => Buffer.from(JSON.stringify(asker), 'utf8').toString('base64url');
  const search = (text: string) =>
    Object.entries({ ...W, key: vectorKey(), actor: actor(), id: asker.id })
      .filter(([, v]) => text.includes(v))
      .map(([k]) => k);

  it('a failure hands on nothing: not in the result, not in the log', async () => {
    const all = `${W.question} ${W.answer} ${W.shop} ${W.note} ${W.signature} https://${W.host}/`;
    const failures: Array<() => Response> = [
      () => reply(400, { api: 'qareen.v1', error: { code: all, message: all }, requestRef: all }),
      () => reply(500, `<html>${all} ${vectorKey()}</html>`),
      () => reply(200, all),
      () => reply(200, { api: 'qareen.v1', status: all, outcome: all, state: all, answerCode: all }),
      () => reply(200, { ...READY_DAY, sections: all }),
      () => {
        const cause = new Error(`getaddrinfo ENOTFOUND ${W.host}`);
        throw new TypeError(`fetch failed: ${all} ${vectorKey()} ${actor()}`, { cause });
      },
    ];
    for (const bad of failures) {
      answer = bad;
      const results = await Promise.all(run());
      expect(results).toEqual(results.map(() => ({ state: 'unreachable' })));
    }
    expect(sent).toHaveLength(5 * failures.length);
    expect(logged()).toHaveLength(5 * failures.length);
    expect(search(JSON.stringify(logged()))).toEqual([]);
    // Not vacuous: the same search finds each of them where it belongs, in the requests.
    const requests = sent.map((s) => {
      const body = new TextDecoder().decode(s.init.body as Uint8Array | undefined);
      return `${s.url} ${JSON.stringify(s.headers)} ${body}`;
    });
    expect(search(requests.join('\n'))).toEqual(['question', 'host', 'actor']);
    expect(JSON.parse(Buffer.from(sent[0]!.headers['X-Qareen-Actor']!, 'base64url').toString()).fullName).toBe(W.person);
  });

  it('an answer reaches the caller, and the log says only that there was one', async () => {
    answer = () => reply(200, { ...CHAT, messages: [{ ...TURN, question: W.question, answer: W.answer }] });
    const r = await getQareenChat(asker, 'en');
    expect(search(JSON.stringify(r))).toEqual(['question', 'answer']);
    expect(search(JSON.stringify(logged()))).toEqual([]);
    expect(logged()).toHaveLength(1);
  });

  it('nothing it exports, and nothing it returns, holds the key', async () => {
    const mod = (await import('@/lib/qareen/client')) as Record<string, unknown>;
    expect(Object.keys(mod).sort()).toEqual([
      'askQareen',
      'closeQareenNote',
      'getQareenChat',
      'getQareenDay',
      'getQareenHealth',
      'getQareenNearby',
      'getQareenPlan',
      'pollQareenTurn',
      'sendQareenAccounts',
      'sendQareenLocation',
      'sign',
    ]);
    const headers = sign({
      method: 'GET',
      url: new URL('/api/v1/qareen/me/day', ENGINE),
      actor: null,
      bytes: null,
      timestamp: 1,
    });
    answer = () => reply(200, READY_DAY);
    const seen = JSON.stringify([headers, await getQareenDay(ACTOR, 'en'), Object.values(mod).map(String)]);
    expect(seen).not.toContain(vectorKey());
    expect(sent.map((s) => s.url + JSON.stringify(s.headers)).join()).not.toContain(vectorKey());
  });
});

describe('a ready page is of today', () => {
  it('one of an earlier day is not drawn: its figures are not today’s', async () => {
    for (const earlier of ['2031-03-03', '2030-12-31']) {
      expect(await day({ ...READY_DAY, day: earlier }), earlier).toEqual({ state: 'unreachable' });
      expect(logged().at(-1)).toMatchObject({ level: 'error', line: { http: 200, code: 'other_day' } });
    }
    expect(sent).toHaveLength(2);
    // Without figures there is nothing to mistake for today's.
    expect(await day({ ...WAITING_DAY, day: '2031-03-03' })).toMatchObject({ state: 'answered' });
  });

  it('today is Oman’s day at the moment the call begins: the call can cross midnight', async () => {
    const lastSecond = Date.UTC(2031, 2, 4, 19, 59, 59);
    for (const sentDay of ['2031-03-04', '2031-03-05']) {
      vi.setSystemTime(lastSecond);
      answer = () => {
        vi.setSystemTime(lastSecond + 2_000);
        return reply(200, { ...READY_DAY, day: sentDay });
      };
      expect(await getQareenDay(ACTOR, 'en')).toMatchObject({ state: 'answered', body: { day: sentDay } });
    }
    vi.setSystemTime(lastSecond + 1_000); // midnight in Oman; in UTC it is still the 4th
    expect(await day(READY_DAY)).toEqual({ state: 'unreachable' });
  });
});

describe('a day', () => {
  it('holds what the screens draw', async () => {
    const r = await readyDay({});
    expect(r).toEqual({
      status: 'ready',
      day: '2031-03-04',
      salesman: { displayName: 'Salim Fixture' },
      briefing: { arComplete: true },
      header: { brand: 'Q', tagline: 'made up', asOfLabel: 'to Mon 3 Mar' },
      guide: {
        greeting: 'Morning, Salim',
        line: 'A made-up line',
        stepsTitle: 'Three steps',
        steps: [
          { kind: 'visit', label: 'Go', text: 'Blue Door Shop', customers: [{ name: 'Blue Door Shop' }] },
        ],
        tail: 'That is all',
      },
      notes: [
        {
          id: '15',
          text: 'أحضر المفتاح',
          dir: 'rtl',
          customer: 'Blue Door Shop',
          from: null,
          on: 'Wed 5 Mar',
        },
      ],
      banner: { tone: 'behind', title: 'Late', lines: ['one', 'two'], dates: 'to 3 Mar' },
      sections: [
        {
          id: 'standing',
          title: 'First card',
          badge: null,
          tone: null,
          blocks: [{ t: 'text', text: 'kept', tone: null }],
        },
        { id: 'plan', title: 'Second card', badge: null, tone: null, blocks: [] },
      ],
      footer: 'The foot',
      chat: { available: true, left: 9, quickQuestions: [{ id: 'explain', label: 'Why?' }] },
      boardBars: null,
      planShops: [],
    });
  });

  it('keeps a card it has never heard of, in its place, and leaves out only the block it cannot draw', async () => {
    const r = await readyDay({
      surprise: { deep: true },
      sections: [
        READY_DAY.sections[0],
        {
          id: 'futureCard',
          title: 'A new card',
          tone: 'purple',
          badge: { label: 'B', tone: 'odd', more: 1 },
          blocks: [
            { t: 'hologram', x: 1 },
            { t: 'text', text: 'still here', tone: 'loud' },
            { t: 'text', text: 42 },
            { t: 'figure', value: '7', pct: '70%', label: 'So far', sub: 'of ten', subTone: 'odd' },
            { t: 'progress', pct: 131, tone: 'odd' },
            { t: 'progress', pct: -3, tone: 'good' },
          ],
        },
        // A name every object has: it must not be looked up anywhere.
        { id: 'constructor', title: 'Another', blocks: null },
      ],
    });
    expect(r.sections.map((s) => s.id)).toEqual(['standing', 'futureCard', 'constructor']);
    expect(r.sections[1]).toEqual({
      id: 'futureCard',
      title: 'A new card',
      tone: null,
      badge: { label: 'B', tone: 'neutral' },
      blocks: [
        { t: 'text', text: 'still here', tone: null },
        { t: 'figure', value: '7', pct: '70%', label: 'So far', sub: 'of ten', subTone: null },
        { t: 'progress', pct: 100, tone: 'info' },
        { t: 'progress', pct: 0, tone: 'good' },
      ],
    });
    expect(r.sections[2]!.blocks).toEqual([]);
    expect(JSON.stringify(r)).not.toContain('surprise');
  });

  it('a list keeps every line of a shop, its map link and its amount; a shop without a name stays', async () => {
    const maps = 'https://www.google.com/maps/search/?api=1&query=1,2';
    const items = [
      { name: 'Blue Door Shop', customerNo: 'ZZ-4407', sub: ['one', 'two', 'three'], amount: '12', tone: 'bad' },
      { name: null, customerNo: null, sub: ['behind the school'], mapsUrl: maps, distance: 40 },
      { name: 'Wooden Spoon', chips: [{ label: 'soon', tone: 'warn' }, { tone: 'good' }] },
      'not a shop',
      { name: 7 },
    ];
    const r = await readyDay({
      sections: [{ id: 'nearby', title: 'Shops', blocks: [{ t: 'list', items, showFirst: 2 }, { t: 'list', items: [], showFirst: 0 }] }],
    });
    // Not how far it is: the engine's line says it, so it is not read.
    const none = { sub: [], amount: null, chips: [], tone: null, mapsUrl: null, customerNo: null };
    expect(r.sections[0]!.blocks).toEqual([
      {
        t: 'list',
        showFirst: 2,
        items: [
          { ...none, name: 'Blue Door Shop', customerNo: 'ZZ-4407', sub: ['one', 'two', 'three'], amount: '12', tone: 'bad' },
          { ...none, name: '', sub: ['behind the school'], mapsUrl: maps },
          { ...none, name: 'Wooden Spoon', chips: [{ label: 'soon', tone: 'warn' }] },
        ],
      },
      { t: 'list', showFirst: null, items: [] },
    ]);
  });

  it('what may be missing may be missing', async () => {
    const r = await readyDay({
      briefing: undefined,
      banner: null,
      footer: undefined,
      notes: null,
      header: { brand: 'Q' },
      guide: { greeting: 'Morning', line: null, stepsTitle: null, tail: null },
      chat: { available: false, left: null },
    });
    expect(r).toMatchObject({
      briefing: { arComplete: true },
      banner: null,
      footer: null,
      notes: [],
      header: { brand: 'Q', tagline: null, asOfLabel: null },
      guide: { greeting: 'Morning', line: null, stepsTitle: null, steps: [], tail: null },
      chat: { available: false, left: null, quickQuestions: [] },
    });
    expect((await readyDay({ briefing: { arComplete: false } })).briefing).toEqual({ arComplete: false });
    expect((await readyDay({ banner: { tone: 'pink', title: 'T' } })).banner).toEqual({
      tone: 'unknown',
      title: 'T',
      lines: [],
      dates: null,
    });
    // An odd note or one-tap question costs itself.
    const notes = [{ id: '16', text: 'b', dir: 'up' }, { text: 'no id' }];
    const quickQuestions = [{ id: 'new_one', label: 'x' }, { id: 'who_owes', label: 'y' }];
    const odd = await readyDay({ notes, chat: { available: true, left: 1, quickQuestions } });
    expect(odd.notes).toEqual([{ id: '16', text: 'b', dir: 'auto', customer: null, from: null, on: null }]);
    expect(odd.chat.quickQuestions).toEqual([{ id: 'who_owes', label: 'y' }]);
  });

  it('every tone of the contract arrives as it was sent', async () => {
    for (const tone of ['ok', 'behind', 'stale']) {
      expect((await readyDay({ banner: { tone, title: 'T' } })).banner?.tone, tone).toBe(tone);
    }
    const chips = ['good', 'warn', 'info', 'neutral', 'bad'].map((tone) => ({ label: 'c', tone }));
    const blocks = [
      ...['muted', 'small', 'warn', 'bad', 'good'].map((tone) => ({ t: 'text', text: 'x', tone })),
      ...['good', 'bad'].map((subTone) => ({ t: 'figure', value: '1', subTone })),
      ...['good', 'info', 'warn'].map((tone) => ({ t: 'progress', pct: 1, tone })),
      { t: 'list', items: [{ name: 'n', tone: 'bad', chips }] },
    ];
    const r = await readyDay({ sections: [{ id: 'a', title: 'A', tone: 'warn', blocks }] });
    expect(r.sections[0]).toMatchObject({ tone: 'warn', blocks });
  });

  it('nothing is cut: every card, every shop', async () => {
    const items = Array.from({ length: 120 }, (_, i) => ({ name: `Shop ${i}` }));
    const sections = Array.from({ length: 12 }, (_, i) => ({ id: `card${i}`, title: 'T', blocks: [{ t: 'list', items, showFirst: 10 }] }));
    const r = await readyDay({ sections });
    expect(r.sections).toHaveLength(12);
    expect(r.sections[11]!.blocks[0]).toMatchObject({ t: 'list', showFirst: 10, items });
  });

  it('a percentage beside a figure may be a text or a number: the contract does not say which', async () => {
    const pct = async (json: string) => {
      const body = { ...READY_DAY, sections: [{ id: 'standing', title: 'A', blocks: [{ t: 'figure', value: '7', pct: 'PCT' }] }] };
      const r = await day(JSON.stringify(body).replace('"PCT"', json));
      if (r.state !== 'answered' || r.body.status !== 'ready') throw new Error(JSON.stringify(r));
      const [figure] = r.body.sections[0]!.blocks;
      return [figure?.t === 'figure' && figure.pct, logged().at(-1)!.line.code];
    };
    expect(await pct('"35% of it"')).toEqual(['35% of it', 'ready']);
    expect(await pct('35')).toEqual(['35%', 'ready']);
    expect(await pct('64.4')).toEqual(['64.4%', 'ready']);
    expect(await pct('0')).toEqual(['0%', 'ready']);
    expect(await pct('null')).toEqual([null, 'ready']);
    for (const other of ['{"of":35}', '[35]', 'true', '1e999']) expect(await pct(other), other).toEqual([null, 'left_out']);
  });

  it('nought questions left is nought, never "unknown": it closes his box', async () => {
    expect((await readyDay({ chat: { available: true, left: 0 } })).chat.left).toBe(0);
    expect(await chat({ ...CHAT, left: 0 })).toMatchObject({ body: { left: 0 } });
  });

  describe('the class list’s bars', () => {
    // Everything the engine keeps beside the percentages, each with a word to look for.
    const rows = [
      { rank: 4401, tied: true, name: 'COLLEAGUEONE', pct: 131, you: false, omr: 7702 },
      { rank: 4402, tied: false, name: 'COLLEAGUETWO', pct: 64, you: true, omr: 7703 },
      { rank: 4403, tied: false, name: 'COLLEAGUETHREE', pct: 12.5, you: false, omr: 7704 },
    ];
    const board = {
      available: true,
      class: 'CLASSCODE',
      day: '2031-03-03',
      of: 8801,
      total: 8802,
      rows,
      gaps: [{ after: 3, count: 8803 }],
    };
    const figures = {
      board,
      collect: { amountTotal: 9901 },
      coach: { classMedian: 9902 },
      plan: { items: [{ owesOverdue: 9903, name: 'COLLEAGUESHOP' }] },
    };

    it('are the percentages in the engine’s order, as wide as a bar can be, and nothing else of its figures', async () => {
      const r = await readyDay({ figures });
      expect(r.boardBars).toEqual([100, 64, 13]);
      expect(r).not.toHaveProperty('figures');
      expect({ ...r, boardBars: null }).toEqual(await readyDay({ figures: undefined }));
      expect(JSON.stringify(r)).not.toMatch(/COLLEAGUE|CLASSCODE|44\d\d|77\d\d|88\d\d|99\d\d|"you"|"rank"/);
    });

    it('say no more than the cards do: a month under nothing is 0, and no decimals go to the phone', async () => {
      const pcts = [71.3846, 50, 0.4, -0.2, -37.25, -1e6, 131, 1e6];
      const r = await readyDay({ figures: { board: { ...board, rows: pcts.map((pct) => ({ pct })) } } });
      // Plain 0, never -0, which would be another number to whoever reads the page.
      expect(r.boardBars!.map((n) => Object.is(n, -0) ? '-0' : n)).toEqual([71, 50, 0, 0, 0, 0, 100, 100]);
      expect(JSON.stringify(r)).not.toMatch(/71\.|37|1000000/);
    });

    it.each([
      ['no figures', undefined],
      ['null', null],
      ['a text', 'x'],
      ['a list', [board]],
      ['no class list', { collect: {} }],
      ['a class list that is null', { board: null }],
      ['withheld', { board: { available: false, reason: 'early' } }],
      ['withheld, with rows', { board: { ...board, available: false } }],
      ['"available" in another form', { board: { ...board, available: 'true' } }],
      ['"available" missing', { board: { ...board, available: undefined } }],
      ['no rows', { board: { ...board, rows: undefined } }],
      ['rows that are not a list', { board: { ...board, rows: { 0: rows[0] } } }],
      ['a row without a percentage', { board: { ...board, rows: [...rows, { name: 'COLLEAGUEFOUR' }] } }],
      ['a percentage that is null', { board: { ...board, rows: [{ pct: null }, ...rows] } }],
      ['a percentage that is a text', { board: { ...board, rows: [...rows, { pct: '64' }] } }],
      ['a row that is a number', { board: { ...board, rows: [64] } }],
    ])('are left out: %s', async (_name, odd) => {
      const r = await readyDay({ figures: odd });
      expect(r.boardBars).toBeNull();
      expect(JSON.stringify(r)).not.toMatch(/COLLEAGUE|CLASSCODE/);
    });

    it('are left out when a percentage is no finite number', async () => {
      const body = JSON.stringify({ ...READY_DAY, figures: { board: { ...board, rows: [{ pct: 1 }, { pct: 'BIG' }] } } });
      answer = () => reply(200, body.replace('"BIG"', '1e999'));
      const r = await getQareenDay(ACTOR, 'en');
      expect(r).toMatchObject({ state: 'answered', body: { status: 'ready', boardBars: null } });
    });
  });

  describe('the shops of his own plan', () => {
    const items = [
      { customer_no: 'ZZ-4401', branch_code: null, name: 'PLANSHOP', owesOverdue: 9901 },
      { customer_no: 'ZZ-4401', branch_code: 'MQ 1', name: 'PLANSHOP', dormant: true },
      { customer_no: 'ZZ-4402', branch_code: 'X', name: 'PLANSHOP', doNotSell: true },
      { customer_no: 'ZZ-4403', dormant: false, doNotSell: false },
    ];
    const plan = { available: true, items, value: 9902 };

    it('come as codes, in the engine’s order, with whether he is to sell there; nothing else of them', async () => {
      const r = await readyDay({ figures: { plan } });
      expect(r.planShops).toEqual([
        { customerNo: 'ZZ-4401', branchCode: null, skip: false },
        { customerNo: 'ZZ-4401', branchCode: 'MQ 1', skip: true },
        { customerNo: 'ZZ-4402', branchCode: 'X', skip: true },
        { customerNo: 'ZZ-4403', branchCode: null, skip: false },
      ]);
      expect(r).not.toHaveProperty('figures');
      expect({ ...r, planShops: [] }).toEqual(await readyDay({ figures: undefined }));
      expect(JSON.stringify(r)).not.toMatch(/PLANSHOP|99\d\d/);
    });

    it('one that has no customer number is left out, the others stay', async () => {
      const odd = [{ branch_code: 'X' }, { customer_no: '' }, { customer_no: 4401 }, 7, null, items[0]];
      const r = await readyDay({ figures: { plan: { available: true, items: odd } } });
      expect(r.planShops).toEqual([{ customerNo: 'ZZ-4401', branchCode: null, skip: false }]);
    });

    it.each([
      ['no figures', undefined],
      ['a text', 'x'],
      ['no plan', { board: null }],
      ['a plan that is null', { plan: null }],
      ['withheld', { plan: { ...plan, available: false } }],
      ['"available" in another form', { plan: { ...plan, available: 'true' } }],
      ['"available" missing', { plan: { items } }],
      ['no list', { plan: { available: true } }],
      ['a list that is none', { plan: { available: true, items: { 0: items[0] } } }],
    ])('are none in doubt: %s', async (_name, odd) => {
      expect((await readyDay({ figures: odd })).planShops).toEqual([]);
    });
  });

  it('while his page is not made yet, no figure is handed on even if one is sent', async () => {
    for (const status of ['not_ready', 'no_page_today']) {
      const r = await day({ ...READY_DAY, status, nextDay: '2031-03-05', figures: { board: { available: true, rows: [{ pct: 1 }] } } });
      expect(r).toEqual({
        state: 'answered',
        body: {
          status,
          day: '2031-03-04',
          nextDay: '2031-03-05',
          notes: [{ id: '15', text: 'أحضر المفتاح', dir: 'rtl', customer: 'Blue Door Shop', from: null, on: 'Wed 5 Mar' }],
        },
      });
    }
    // And of the states that come alone, only the state.
    expect(await day({ ...READY_DAY, status: 'switched_off' })).toEqual({
      state: 'answered',
      body: { status: 'switched_off' },
    });
  });
});

describe('a chat', () => {
  it('holds what the screen needs, the page before it included', async () => {
    const r = await chat({
      ...CHAT,
      pending: { day: '2031-03-04', turn: 4, ageMs: 900, more: 1 },
      retry: 'say it again',
      messages: [{ ...TURN, beforeCorrection: true }],
    });
    expect(r).toEqual({
      state: 'answered',
      body: {
        status: 'ready',
        today: '2031-03-04',
        messages: [
          {
            day: '2031-03-04',
            turn: 3,
            question: 'How did I do?',
            questionDir: 'ltr',
            state: 'answered',
            answer: 'Well enough',
            answerDir: 'ltr',
            answerCode: null,
            beforeCorrection: true,
          },
        ],
        nextBefore: '2031-03-01.12',
        available: true,
        left: 5,
        maxChars: 500,
        pending: { day: '2031-03-04', turn: 4, ageMs: 900 },
        retry: 'say it again',
        quickQuestions: [{ id: 'explain', label: 'Why?' }],
        dataTo: '2031-03-03',
      },
    });
  });

  it('a code or a state it does not know costs that one turn its answer, never the history', async () => {
    const messages = [
      TURN,
      { ...TURN, turn: 4, state: 'failed', answer: null, answerCode: 'failed' },
      { ...TURN, turn: 5, state: 'failed', answer: null, answerCode: 'unfinished' },
      { ...TURN, turn: 6, state: 'refused', answer: null, answerCode: 'refused' },
      { ...TURN, turn: 7, state: 'refused', answer: null, answerCode: null },
      { ...TURN, turn: 8, state: 'pending', answer: null, answerDir: null },
      { ...TURN, turn: 9, state: 'failed', answer: null, answerCode: 'melted' },
      { ...TURN, turn: 10, state: 'asleep', answer: 'half an answer' },
      { ...TURN, turn: 11, state: 'answered', answer: null },
      { turn: 12 },
    ];
    const r = await chat({ ...CHAT, messages });
    if (r.state !== 'answered' || !('messages' in r.body)) throw new Error(JSON.stringify(r));
    expect(r.body.messages.map((m) => [m.turn, m.state, m.answerCode, m.answer])).toEqual([
      [3, 'answered', null, 'Well enough'],
      [4, 'failed', 'failed', null],
      [5, 'failed', 'unfinished', null],
      [6, 'refused', 'refused', null],
      [7, 'refused', 'refused', null],
      [8, 'pending', null, null],
      [9, 'failed', 'unknown', null],
      [10, 'failed', 'unknown', null],
      [11, 'answered', 'unknown', null],
    ]);
    expect(r.body.messages[5]!.answerDir).toBe('auto');
    expect(logged()).toHaveLength(1);
    expect(logged()[0]).toMatchObject({ level: 'error', line: { code: 'unknown:melted' } });
  });

  it('a turn whose code cannot be read is left out: its answer may be one he should not see', async () => {
    const messages = [TURN, { ...TURN, turn: 4, answerCode: { a: 1 } }];
    expect(await chat({ ...CHAT, messages })).toMatchObject({ body: { messages: [{ turn: 3 }] } });
    expect(logged()).toMatchObject([{ level: 'error', line: { code: 'unknown:unreadable' } }]);
  });

  it('every turn of a page is kept, and one that failed without a code reads as failed', async () => {
    const messages = Array.from({ length: 40 }, (_, i) => ({ ...TURN, turn: i + 1 }));
    messages.push({ ...TURN, turn: 41, state: 'failed', answer: null as never });
    const r = await chat({ ...CHAT, messages });
    if (r.state !== 'answered' || !('messages' in r.body)) throw new Error(JSON.stringify(r));
    expect(r.body.messages.map((m) => m.turn)).toEqual(messages.map((m) => m.turn));
    expect(r.body.messages.at(-1)).toMatchObject({ state: 'failed', answerCode: 'failed' });
  });

  it('a turn is pending whatever its age says: two clocks can make it less than nothing', async () => {
    const pending = async (ageMs: unknown) => {
      const r = await chat({ ...CHAT, pending: { day: '2031-03-04', turn: 4, ageMs } });
      return r.state === 'answered' && 'pending' in r.body && r.body.pending;
    };
    const turn = { day: '2031-03-04', turn: 4 };
    expect(await pending(900.5)).toEqual({ ...turn, ageMs: 900.5 });
    for (const odd of [-12, 0, '900', undefined]) expect(await pending(odd), String(odd)).toEqual({ ...turn, ageMs: 0 });
    expect(logged().map((l) => l.line.code)).toEqual(Array(5).fill('ready'));
  });

  it('a poll too says that the question was asked before his page was corrected', async () => {
    answer = says({ status: 'ready', ...TURN, beforeCorrection: true });
    expect(await pollQareenTurn(ACTOR, { day: '2031-03-04', turn: 3 })).toMatchObject({ body: { beforeCorrection: true } });
  });

  it('is closed when in doubt', async () => {
    const r = await chat({
      api: 'qareen.v1',
      status: 'ready',
      today: '2031-03-04',
      messages: [],
      nextBefore: '2031-03-01.12&x=1',
      pending: { day: 'x' },
      maxChars: 0,
    });
    expect(r).toEqual({
      state: 'answered',
      body: {
        status: 'ready',
        today: '2031-03-04',
        messages: [],
        nextBefore: null,
        available: false,
        left: null,
        maxChars: 500,
        pending: null,
        retry: null,
        quickQuestions: [],
        dataTo: null,
      },
    });
  });
});

describe('what does not fit costs itself, not his page, and the log says so', () => {
  const card = (blocks: unknown) => ({ sections: [{ id: 'collect', title: 'Collect', blocks }] });
  const shop = (odd: Record<string, unknown>) => card([{ t: 'list', items: [{ name: 'Blue Door Shop' }, { name: 'Wooden Spoon', ...odd }] }]);
  const shops = (...items: unknown[]) => card([{ t: 'list', items }]);
  const [note] = READY_DAY.notes;
  const [step] = READY_DAY.guide.steps;
  /** One odd thing a row: with two, one would be logged for the other. What then stands on the page. */
  const DAY: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ['a card without a title', { sections: [...READY_DAY.sections, { id: 'collect' }] }, { sections: [{ id: 'standing' }, { id: 'plan' }] }],
    ['every card, because the engine changed one thing in all', { sections: READY_DAY.sections.map((s) => ({ ...s, title: { en: s.title } })) }, { sections: [] }],
    ['the badge of a card', { sections: [{ id: 'a', title: 'A', badge: { tone: 'info' }, blocks: [] }] }, { sections: [{ id: 'a', badge: null }] }],
    ['the blocks of a card', card({ 0: 'x' }), card([])],
    ['the blocks of a card, not sent at all', card(undefined), card([])],
    ['a block that does not say what it is', card([{ text: 'x' }, { t: 'text', text: 'kept' }]), card([{ t: 'text', text: 'kept' }])],
    ['a block that is nothing', card([null, { t: 'text', text: 'kept' }]), card([{ t: 'text', text: 'kept' }])],
    ['a text that is a number', card([{ t: 'text', text: 7 }]), card([])],
    ['a shop', shop({ name: 7 }), shops({ name: 'Blue Door Shop' })],
    ['the amount of a shop', shop({ amount: 120.5 }), shop({ amount: null })],
    ['the map link of a shop', shop({ mapsUrl: ['x'] }), shop({ mapsUrl: null })],
    ['one line of a shop', shop({ sub: ['one', 2] }), shop({ sub: ['one'] })],
    ['the lines of a shop, sent as one text', shop({ sub: 'one' }), shop({ sub: [] })],
    ['a chip', shop({ chips: [{ tone: 'good' }, { label: 'soon', tone: 'warn' }] }), shop({ chips: [{ label: 'soon', tone: 'warn' }] })],
    ['the words over a figure', card([{ t: 'figure', value: '7', label: 1 }]), card([{ t: 'figure', value: '7', label: null }])],
    ['the words under a figure', card([{ t: 'figure', value: '7', sub: 2 }]), card([{ t: 'figure', value: '7', sub: null }])],
    ['a note', { notes: [note, { text: 'no id' }] }, { notes: [{ id: '15' }] }],
    ['whom a note is about', { notes: [{ ...note, customer: 1 }] }, { notes: [{ id: '15', customer: null }] }],
    ['since when there is a note', { notes: [{ ...note, from: 2 }] }, { notes: [{ id: '15', from: null }] }],
    ['the day a note is for', { notes: [{ ...note, on: 3 }] }, { notes: [{ id: '15', on: null }] }],
    ['the notes', { notes: 'none' }, { notes: [] }],
    ['the banner', { banner: { tone: 'behind' } }, { banner: null }],
    ['a line of the banner', { banner: { title: 'T', lines: ['one', 2] } }, { banner: { title: 'T', lines: ['one'] } }],
    ['the dates of the banner', { banner: { title: 'T', lines: [], dates: 3 } }, { banner: { title: 'T', dates: null } }],
    ['the line under the name at the top', { header: { brand: 'Q', tagline: {} } }, { header: { brand: 'Q', tagline: null } }],
    ['how old his figures are', { header: { brand: 'Q', asOfLabel: 5 } }, { header: { brand: 'Q', asOfLabel: null } }],
    ['the line of the guide', { guide: { greeting: 'G', line: 1 } }, { guide: { greeting: 'G', line: null } }],
    ['the title of the steps', { guide: { greeting: 'G', stepsTitle: 2 } }, { guide: { greeting: 'G', stepsTitle: null } }],
    ['the end of the guide', { guide: { greeting: 'G', tail: 3 } }, { guide: { greeting: 'G', tail: null } }],
    ['a step of the guide', { guide: { greeting: 'G', steps: [step, { kind: 'visit' }] } }, { guide: { steps: [{ label: 'Go' }] } }],
    ['the foot', { footer: ['a', 'b'] }, { footer: null }],
    ['the chat: closed', { chat: undefined }, { chat: { available: false, left: null, quickQuestions: [] } }],
    ['whether the chat is open: closed', { chat: { left: 3 } }, { chat: { available: false, left: null, quickQuestions: [] } }],
    ['how many questions are left', { chat: { available: true, left: '12' } }, { chat: { available: true, left: null } }],
    ['a one-tap question', { chat: { available: true, left: 3, quickQuestions: [{ id: 'new_one', label: 'x' }, { id: 'explain', label: 'y' }] } }, { chat: { quickQuestions: [{ id: 'explain', label: 'y' }] } }],
  ];
  const partly = [{ level: 'warn', line: { http: 200, code: 'left_out' } }];

  it.each(DAY)('of a day: %s', async (_name, change, left) => {
    const r = await readyDay(change);
    expect(r).toMatchObject(left);
    expect(logged()).toMatchObject(partly);
    // The rest of his day is there.
    expect(r).toMatchObject({ day: '2031-03-04', salesman: { displayName: 'Salim Fixture' } });
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['a turn without a day', { messages: [TURN, { ...TURN, day: undefined }] }, { messages: [{ turn: 3 }] }],
    ['a turn whose number is a text', { messages: [{ ...TURN, turn: '3' }, TURN] }, { messages: [{ turn: 3 }] }],
    ['a turn of a day that no calendar has', { messages: [TURN, { ...TURN, day: '2031-02-29' }] }, { messages: [{ day: '2031-03-04' }] }],
    ['an answer that is no text', { messages: [{ ...TURN, answer: 7 }] }, { messages: [{ answer: null, answerCode: 'unknown' }] }],
    ['his words after a failure', { retry: ['x'] }, { retry: null }],
    ['the place of the page before', { nextBefore: '2031-03-01' }, { nextBefore: null }],
    ['how far his figures run', { dataTo: '2031-02-30' }, { dataTo: null }],
    ['the turn that is pending', { pending: { day: '2031-03-04', turn: '4', ageMs: 9 } }, { pending: null }],
    ['whether the chat is open: closed', { available: 'yes' }, { available: false }],
    ['how many questions are left', { left: '12' }, { left: null }],
    ['a one-tap question', { quickQuestions: [{ id: 'new_one', label: 'x' }, { id: 'explain', label: 'y' }] }, { quickQuestions: [{ id: 'explain', label: 'y' }] }],
  ])('of a chat: %s', async (_name, change, left) => {
    expect(await chat({ ...CHAT, ...change })).toMatchObject({ state: 'answered', body: { today: '2031-03-04', ...left } });
    expect(logged()).toMatchObject(partly);
  });

  it('of a day without a page, and of a poll', async () => {
    expect(await day({ ...WAITING_DAY, nextDay: '2031-99-99' })).toMatchObject({ body: { nextDay: null, notes: [{ id: '15' }] } });
    answer = says({ status: 'ready', ...TURN, answer: 7 });
    expect(await pollQareenTurn(ACTOR, { day: '2031-03-04', turn: 3 })).toMatchObject({ body: { answer: null, answerCode: 'unknown' } });
    expect(logged()).toMatchObject([...partly, ...partly]);
  });

  it('what the contract says to pass over, and what his page does not miss, is no loss: a new kind of block, a new tone, a new field, a gap', async () => {
    await readyDay({
      surprise: 1,
      sections: [
        { id: 'new', title: 'A new card', tone: 'purple', extra: {}, blocks: [{ t: 'hologram' }, { t: 'text', text: 'x', tone: 'loud' }] },
        { id: 'old', title: 'B', badge: null, blocks: [{ t: 'list', showFirst: 0, items: [{ name: null, tone: 'odd', chips: [{ label: 'c', tone: 'odd' }] }] }] },
      ],
      notes: [{ ...note, dir: 'up' }],
      banner: { tone: 'pink', title: 'T' },
      guide: { greeting: 'G', line: null },
      header: { brand: 'Q' },
      footer: undefined,
    });
    await day({ ...WAITING_DAY, notes: null });
    await chat({ ...CHAT, nextBefore: null, retry: undefined, dataTo: null, messages: [{ ...TURN, questionDir: 'up' }] });
    answer = says({ status: 'ready', ...TURN, state: 'pending', answer: null, pollAfterMs: 'soon' });
    await pollQareenTurn(ACTOR, { day: '2031-03-04', turn: 3 });
    expect(logged().map((l) => [l.level, l.line.code])).toEqual([
      ['info', 'ready'],
      ['info', 'not_ready'],
      ['info', 'ready'],
      ['info', 'pending'],
    ]);
  });

  it('each answer is judged alone, and a code we do not know says more', async () => {
    const odd = { ...TURN, day: undefined };
    await chat({ ...CHAT, messages: [odd, TURN] });
    await chat(CHAT);
    await chat({ ...CHAT, messages: [odd, { ...TURN, answer: null, answerCode: 'melted' }] });
    // Two at once: the first loses something, the second nothing.
    const bodies = [{ ...CHAT, messages: [odd] }, CHAT];
    answer = () => reply(200, bodies.shift());
    await Promise.all([getQareenChat(ACTOR, 'en'), getQareenChat(ACTOR, 'ar')]);
    expect(logged().map((l) => [l.level, l.line.code])).toEqual([
      ['warn', 'left_out'],
      ['info', 'ready'],
      ['error', 'unknown:melted'],
      ['warn', 'left_out'],
      ['info', 'ready'],
    ]);
  });
});

describe('over a real connection', () => {
  type Seen = { method: string; url: string; headers: IncomingMessage['headers']; body: Buffer };
  let seen: Seen[];
  let close: () => Promise<void>;

  /** A server that checks the signature by the contract's rule before it says anything. */
  async function engine(then: (r: Seen, res: Parameters<RequestListener>[1]) => void) {
    seen = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const r = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) };
        seen.push(r);
        const right = expectedSignature({
          timestamp: String(r.headers['x-qareen-timestamp']),
          method: r.method,
          pathWithQuery: r.url,
          actor: String(r.headers['x-qareen-actor'] ?? ''),
          body: r.body,
        });
        if (r.headers['x-qareen-signature'] !== right) {
          res.writeHead(401).end('{"api":"qareen.v1","error":{"code":"unauthorized"}}');
        } else then(r, res);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    vi.unstubAllGlobals(); // the real fetch
    vi.stubEnv('NMWC_ENGINE_URL', `http://127.0.0.1:${port}/`);
    close = async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    };
  }
  afterEach(() => close());
  const send = (res: Parameters<RequestListener>[1], status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'x-qareen-request-ref': 'q_real' });
    res.end(JSON.stringify(body));
  };

  it('the engine’s own check accepts every call, and no header of a browser is on it', async () => {
    await engine((r, res) => {
      if (r.url.startsWith('/api/v1/qareen/me/day')) send(res, 200, READY_DAY);
      else if (r.url.startsWith('/api/v1/qareen/me/chat/turns/')) send(res, 200, { api: 'qareen.v1', ...TURN });
      else if (r.url.startsWith('/api/v1/qareen/me/notes/')) send(res, 200, { api: 'qareen.v1', ok: true });
      else if (/\/me\/(?:location|nearby)/.test(r.url)) send(res, 200, { api: 'qareen.v1', status: 'ready', section: null });
      else if (r.method === 'GET') send(res, 200, CHAT);
      else send(res, 202, { api: 'qareen.v1', outcome: 'started', day: '2031-03-04', turn: 4 });
    });
    for (const c of CALLS) expect(await c.run(), c.name).toMatchObject({ state: 'answered' });
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(CALLS.map((c) => `${c.method} ${c.path}`));
    expect(logged().every((l) => l.level === 'info' && l.line.ref === 'q_real')).toBe(true);
    for (const r of seen) {
      for (const name of ['origin', 'cookie', 'referer', 'sec-fetch-site', 'sec-fetch-dest', 'sec-fetch-user']) {
        expect(r.headers, `${r.url}: ${name}`).not.toHaveProperty(name);
      }
    }
    expect(JSON.parse(seen[3]!.body.toString('utf8'))).toEqual(CALLS[3]!.body);
  });

  it('a wrong key is refused by it, and is an error in the log', async () => {
    await engine((_r, res) => send(res, 200, READY_DAY));
    vi.stubEnv('NMWC_ENGINE_KEY', 'k'.repeat(43));
    expect(await getQareenDay(ACTOR, 'en')).toEqual({ state: 'unreachable' });
    expect(logged()[0]).toMatchObject({ level: 'error', line: { http: 401, code: 'unauthorized' } });
  });

  it('a redirect is not followed: nothing signed goes anywhere else', async () => {
    await engine((_r, res) => {
      res.writeHead(302, { location: '/api/v1/qareen/elsewhere' }).end();
    });
    expect(await getQareenDay(ACTOR, 'en')).toEqual({ state: 'unreachable' });
    expect(seen).toHaveLength(1);
    expect(logged()[0]).toMatchObject({ level: 'warn', line: { code: 'network' } });
  });

  it('an engine that never answers is given up at the time limit', async () => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => real(50));
    await engine(() => {});
    expect(await pollQareenTurn(ACTOR, { day: '2031-03-04', turn: 3 })).toEqual({ state: 'unreachable' });
    expect(logged()[0]).toMatchObject({ level: 'warn', line: { http: null, code: 'timeout' } });
  });

  it('and one that stops in the middle of its answer too', async () => {
    // The limit passes once the answer has begun: set off here, not waited for.
    const limit = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    await engine((_r, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"api":"qareen.v1",'); // and never ends
    });
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
      const res = await realFetch(...a);
      setTimeout(() => limit.abort(new DOMException('time is up', 'TimeoutError')), 0);
      return res;
    });
    expect(await getQareenDay(ACTOR, 'en')).toEqual({ state: 'unreachable' });
    expect(logged()[0]).toMatchObject({ level: 'warn', line: { http: 200, code: 'timeout' } });
  });

  it('an engine that is not there', async () => {
    await engine((_r, res) => send(res, 200, READY_DAY));
    await close();
    expect(await getQareenDay(ACTOR, 'en')).toEqual({ state: 'unreachable' });
    expect(logged()[0]).toMatchObject({ level: 'warn', line: { http: null, code: 'network' } });
    expect(JSON.stringify(logged())).not.toContain('127.0.0.1');
  });
});

/**
 * Part 2 (2026-12): the two calls about shops near him, and the one warning about his Arabic. The
 * contract's text of the two calls is not here yet, so what is held here is our own reading of
 * them (lib/qareen/schema.ts parseNearby): the list, and whether it is his route's. Nothing else
 * beside the list is read, so nothing else can fail it.
 */
describe('the calls of part 2', () => {
  const AT = { lat: 20.123456, lon: 57.654321, accuracyM: 12 };
  const NUMBERS = /20\.1234|57\.6543/;
  const MAPS = 'https://www.google.com/maps/search/?api=1&query=1,2';
  const LIST = {
    id: 'nearby',
    title: 'Shops of the fixture',
    blocks: [{ t: 'list', items: [{ name: 'Blue Door Shop', sub: ['90 m'], mapsUrl: MAPS }] }],
  };
  /** That card as the screens get it. */
  const CARD = {
    id: 'nearby',
    title: 'Shops of the fixture',
    badge: null,
    tone: null,
    blocks: [
      {
        t: 'list',
        showFirst: null,
        items: [{ name: 'Blue Door Shop', sub: ['90 m'], amount: null, chips: [], tone: null, mapsUrl: MAPS, customerNo: null }],
      },
    ],
  };
  const locate = () => sendQareenLocation(ACTOR, AT, 'en');
  const nearby = () => getQareenNearby(ACTOR, 'en');

  it('his position goes into the body of one call, with the language and nothing more: no day, not a word about his channel', async () => {
    const more = { ...AT, day: '2031-03-04', channel: 'CHANNELWORD', routeCode: 'E2X-9' };
    await sendQareenLocation(ACTOR, more, 'ar');
    await getQareenNearby(ACTOR, 'ar');
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual([
      `POST ${ENGINE}/api/v1/qareen/me/location`,
      `GET ${ENGINE}/api/v1/qareen/me/nearby?lang=ar`,
    ]);
    expect(new TextDecoder().decode(sent[0]!.init.body as Uint8Array)).toBe(
      '{"lat":20.123456,"lon":57.654321,"accuracyM":12,"lang":"ar"}'
    );
    expect(sent[1]!.init.body).toBeUndefined();
  });

  it('the log says which call it was and how it ended, never where he is', async () => {
    answer = says({ status: 'ready', outcome: 'stored', section: LIST });
    await locate();
    answer = says({ status: 'ready', outcome: 'outside_oman', section: LIST });
    await locate();
    answer = says({ status: 'ready', source: 'route', section: LIST });
    await nearby();
    answer = says({ section: LIST });
    await nearby();
    answer = () => reply(404, { api: 'qareen.v1', error: { code: 'not_found', message: '20.123456, 57.654321' } });
    await locate();
    expect(logged().map((l) => [l.level, l.line.op, l.line.code])).toEqual([
      ['info', 'location', 'stored'],
      ['info', 'location', 'outside_oman'],
      ['info', 'nearby', 'ready'],
      ['info', 'nearby', 'list'],
      ['warn', 'location', 'not_found'],
    ]);
    expect(JSON.stringify([logged(), sent.map((s) => s.url)])).not.toMatch(NUMBERS);
    expect(new TextDecoder().decode(sent[0]!.init.body as Uint8Array)).toMatch(NUMBERS);
  });

  it('the list is drawn like any card; the raw shops, the time and the channel beside it are not handed on', async () => {
    answer = says({
      status: 'ready',
      outcome: 'stored',
      source: 'phone',
      at: '2031-03-04T05:00:00Z',
      channel: 'CHANNELWORD',
      radiusM: 500,
      section: LIST,
      items: [{ name: 'RAWSHOPWORD' }],
    });
    const answered = { state: 'answered', body: { section: CARD, ofRoute: false, yourShops: [] } };
    expect(await locate()).toEqual(answered);
    expect(await nearby()).toEqual(answered);
  });

  /** `odd`: something of it did not fit and is left out, which the log says as of any answer. */
  it('his own customers near him come as codes, with how far they are or in which area, and nothing else of them', async () => {
    const own = { status: 'ready', source: 'phone', section: LIST };
    answer = says({
      ...own,
      yourShops: [
        { customerNo: 'ZZ-4401', branchCode: null, distanceM: 350, area: null, owes: 9901 },
        { customerNo: 'ZZ-4402', branchCode: 'MQ 1', distanceM: null, area: 'Fixture Quarter' },
      ],
    });
    const yourShops = [
      { customerNo: 'ZZ-4401', branchCode: null, distanceM: 350, area: null },
      { customerNo: 'ZZ-4402', branchCode: 'MQ 1', distanceM: null, area: 'Fixture Quarter' },
    ];
    const body = { section: CARD, ofRoute: false, yourShops };
    expect(await locate()).toEqual({ state: 'answered', body });
    expect(await nearby()).toEqual({ state: 'answered', body });
    expect(logged().map((l) => l.level)).toEqual(['info', 'info']);

    // One of another shape is left out, and the log says so; the others and the list stay.
    const odd = [{ customerNo: '' }, { distanceM: 5 }, 'x', { customerNo: 'ZZ-4403', distanceM: -1 }];
    answer = says({ ...own, yourShops: odd });
    const left = { customerNo: 'ZZ-4403', branchCode: null, distanceM: null, area: null };
    expect(await nearby()).toEqual({ state: 'answered', body: { ...body, yourShops: [left] } });
    expect(logged().at(-1)).toMatchObject({ level: 'warn', line: { op: 'nearby', code: 'left_out' } });
  });

  it.each<[string, Record<string, unknown>, { section: unknown; ofRoute: boolean } | { status: string }, odd?: true]>([
    ['his route’s list says so', { status: 'ready', source: 'route', section: LIST }, { section: CARD, ofRoute: true }],
    ['from outside Oman too', { status: 'ready', outcome: 'outside_oman', source: 'route', section: LIST }, { section: CARD, ofRoute: true }],
    ['another word for where it is from', { status: 'ready', source: 'van', section: LIST }, { section: CARD, ofRoute: false }],
    ['no word for where it is from', { status: 'ready', section: LIST }, { section: CARD, ofRoute: false }],
    ['a number for where it is from', { status: 'ready', source: 5, section: LIST }, { section: CARD, ofRoute: false }, true],
    ['before his page is made', { status: 'not_ready', source: 'route', section: LIST }, { section: CARD, ofRoute: true }],
    ['no list', { status: 'ready', source: 'route' }, { section: null, ofRoute: true }],
    ['no list, said so', { status: 'ready', section: null }, { section: null, ofRoute: false }],
    ['a list of another shape', { status: 'ready', section: 7 }, { section: null, ofRoute: false }, true],
    // Not "no list": the page it was asked from is out of date, and has to go.
    ['on his day off, whatever was sent', { status: 'no_page_today', source: 'route', section: LIST }, { status: 'no_page_today' }],
  ])('what else may come: %s', async (_name, body, want, odd) => {
    answer = says(body);
    // An engine that says nothing of his own customers is no fault: there are none then.
    const whole = 'section' in want ? { ...want, yourShops: [] } : want;
    expect(await nearby()).toEqual({ state: 'answered', body: whole });
    expect(await locate()).toEqual({ state: 'answered', body: whole });
    expect(logged().map((l) => l.level)).toEqual(odd ? ['warn', 'warn'] : ['info', 'info']);
    expect(logged().filter((l) => l.line.code === 'left_out')).toHaveLength(odd ? 2 : 0);
  });

  it('an outcome nobody has heard of: the list is drawn all the same, and it is an error in the log', async () => {
    answer = says({ status: 'ready', outcome: 'later', section: LIST });
    expect(await locate()).toMatchObject({ state: 'answered', body: { section: CARD } });
    expect(logged()).toHaveLength(1);
    expect(logged()[0]).toMatchObject({ level: 'error', line: { op: 'location', code: 'unknown:later' } });
  });

  it('a status that comes alone is an answer here too, without a list; one nobody has heard of is none', async () => {
    for (const status of CLOSED) {
      answer = says({ status, lang: 'en', section: LIST });
      expect(await locate(), status).toEqual({ state: 'answered', body: { status } });
      expect(await nearby(), status).toEqual({ state: 'answered', body: { status } });
    }
    answer = says({ status: 'paused', section: LIST });
    expect(await nearby()).toEqual({ state: 'unreachable' });
  });

  it('an Arabic day with a sentence that had no Arabic is drawn as it came, and one line warns whoever keeps the engine', async () => {
    const lines = async (body: Record<string, unknown>, lang: 'en' | 'ar') => {
      h.log.length = 0;
      answer = () => reply(200, body);
      const r = await getQareenDay(ACTOR, lang);
      return { r, warned: logged().filter((l) => l.message !== 'qareen.call') };
    };
    const half = { ...READY_DAY, briefing: { arComplete: false } };
    const { r, warned } = await lines(half, 'ar');
    expect(r).toMatchObject({ state: 'answered', body: { status: 'ready', briefing: { arComplete: false } } });
    expect(warned).toEqual([
      { level: 'warn', message: 'qareen.ar_incomplete', line: { evt: 'qareen', op: 'day', code: 'ar_incomplete' } },
    ]);
    // Beside the one line of the call, not in its place.
    expect(logged()).toHaveLength(2);
    expect((await lines(half, 'en')).warned, 'an English screen').toEqual([]);
    expect((await lines(READY_DAY, 'ar')).warned, 'a day that is all Arabic').toEqual([]);
    expect((await lines({ ...WAITING_DAY, briefing: { arComplete: false } }, 'ar')).warned, 'not ready').toEqual([]);
    expect((await lines({ ...half, sections: 7 }, 'ar')).warned, 'not an answer').toEqual([]);
  });
});

/**
 * The three calls of the morning job (2026-12; app/api/cron/qareen-morning, qareen-morning.test.ts).
 * They are about nobody who is signed in: no actor goes with them, and no man's allowance is used.
 * That the engine itself refuses the key is a result of its own here: the job says so.
 */
describe('the calls of the morning job', () => {
  const ROWS: QareenAccount[] = [
    {
      id: ACTOR.id,
      username: 'e2x-9',
      fullName: 'سالم التجريبي',
      role: 'SALESMAN',
      routeCode: 'E2X-9',
      isActive: true,
      isTest: true,
    },
    {
      id: 'cqareenfixture0000000002',
      username: 'e2x-8.left.20310301',
      fullName: null,
      role: 'SALESMAN',
      routeCode: null,
      isActive: false,
      isTest: false,
    },
  ];
  const TODAY = { day: '2031-03-04', workingDay: true, pilots: 8, pages: 5, linked: 6 };
  const HEALTH = {
    api: 'qareen.v1',
    ok: true,
    serverTime: '2031-03-04T03:20:00.000Z',
    keyId: 'test-vector',
    keySlot: 'current',
    today: TODAY,
  };
  const TAKEN = { api: 'qareen.v1', received: 2, recorded: 2, linked: 1 };
  /** RoutePro's plan of every route. */
  const PLAN = {
    version: '0123456789abcdef',
    loadedAt: '2031-03-01T06:41:12Z',
    planDate: '2031-02-28',
    routes: ['E2X-8', 'E2X-9'],
    columns: ['route', 'customerNo', 'branchCode', 'days'],
    rows: [
      ['E2X-9', 'ZZ4401', null, 'SAT,TUE'],
      ['E2X-9', 'ZZ4402', 'MQ 1', 'MON'],
    ],
  };
  const list = () => sendQareenAccounts(ROWS);
  const ALL = [
    { op: 'accounts', run: list, good: TAKEN, code: 'taken' },
    { op: 'health', run: getQareenHealth, good: HEALTH, code: 'up' },
    { op: 'plan', run: getQareenPlan, good: { api: 'qareen.v1', plan: PLAN }, code: 'plan' },
  ];

  it('the list: the contract’s address and bytes, signed, never kept and given up in time, and it says nobody is asking', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    answer = () => reply(200, TAKEN);
    expect(await list()).toEqual({ state: 'answered', body: null });
    const { url, method, headers, init } = sent[0]!;
    expect(`${method} ${url}`).toBe(`POST ${ENGINE}/api/v1/qareen/accounts/sync`);
    expect(new TextDecoder().decode(init.body as Uint8Array)).toBe(JSON.stringify({ accounts: ROWS }));
    expect(headers).toEqual({
      'Content-Type': 'application/json',
      'X-Qareen-Key-Id': VECTOR.keyId,
      'X-Qareen-Signature': signatureOf(sent[0]!),
      'X-Qareen-Timestamp': String(Date.now()),
    });
    expect([init.cache, init.redirect, timeout.mock.calls]).toEqual(['no-store', 'error', [[8_000]]]);
  });

  it.each([
    ['the question about today', getQareenHealth, HEALTH, VECTOR.path],
    [
      'the question for the plan',
      getQareenPlan,
      { api: 'qareen.v1', plan: PLAN },
      '/api/v1/qareen/plan',
    ],
  ])('%s: the same, without a body', async (_name, run, good, path) => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    answer = () => reply(200, good);
    await run();
    const { url, method, headers, init } = sent[0]!;
    expect(`${method} ${url}`).toBe(`GET ${ENGINE}${path}`);
    expect(init.body).toBeUndefined();
    expect(headers).toEqual({
      'X-Qareen-Key-Id': VECTOR.keyId,
      'X-Qareen-Signature': signatureOf(sent[0]!),
      'X-Qareen-Timestamp': String(Date.now()),
    });
    expect([init.cache, init.redirect, timeout.mock.calls]).toEqual(['no-store', 'error', [[8_000]]]);
  });

  it('the list is taken when the engine answers: nothing it says about it is needed, so nothing can fail it', async () => {
    for (const body of [TAKEN, {}, { received: 'two', linked: null, status: 'paused', more: [1] }]) {
      h.log.length = 0;
      answer = says(body);
      expect(await list(), JSON.stringify(body)).toEqual({ state: 'answered', body: null });
      expect(logged()).toMatchObject([{ level: 'info', line: { op: 'accounts', http: 200, code: 'taken' } }]);
    }
  });

  const COUNTS = { workingDay: true, pilots: 8, pages: 5, linked: 6 };
  /** `odd`: something of it did not fit. */
  it.each<[string, Record<string, unknown>, unknown, odd?: true]>([
    ['the four it needs, and nothing else of the answer', {}, COUNTS],
    ['an engine that cannot tell', { today: null }, null],
    ['an older engine, which does not say', { today: undefined }, null],
    ['fields nobody has heard of, in it and beside it', { today: { ...TODAY, asked: 1, by: ['x'] }, status: 'paused', region: 3 }, COUNTS],
    ['nothing beside it', { ok: undefined, serverTime: undefined, keyId: undefined, keySlot: undefined }, COUNTS],
    ['a day off', { today: { ...TODAY, workingDay: false, pages: 0 } }, { ...COUNTS, workingDay: false, pages: 0 }],
    ['no word about the links', { today: { ...TODAY, linked: undefined } }, { ...COUNTS, linked: null }],
    ['links that are no number: only they are left out', { today: { ...TODAY, linked: 'six' } }, { ...COUNTS, linked: null }, true],
    ['pilots that are no number', { today: { ...TODAY, pilots: '8' } }, null, true],
    ['no pilots at all in it', { today: { ...TODAY, pilots: undefined } }, null, true],
    ['half a page', { today: { ...TODAY, pages: 4.5 } }, null, true],
    ['fewer pages than none', { today: { ...TODAY, pages: -1 } }, null, true],
    ['a working day that is a word', { today: { ...TODAY, workingDay: 'yes' } }, null, true],
    ['a number in its place', { today: 5 }, null, true],
    ['a list in its place', { today: [TODAY] }, null, true],
  ])('today, as it is read: %s', async (_name, change, today, odd) => {
    answer = says({ ...HEALTH, ...change });
    expect(await getQareenHealth()).toEqual({ state: 'answered', body: { today } });
    const line = { op: 'health', http: 200, code: odd ? 'left_out' : 'up' };
    expect(logged()).toMatchObject([{ level: odd ? 'warn' : 'info', line }]);
  });

  const says200 = (plan: unknown) => () => reply(200, { api: 'qareen.v1', plan });
  const planLine = (code: string, level = 'info') => [
    { level, line: { op: 'plan', http: 200, code } },
  ];
  const READ = {
    version: PLAN.version,
    planDate: '2031-02-28',
    routes: ['E2X-8', 'E2X-9'],
    rows: [
      { route: 'E2X-9', customerNo: 'ZZ4401', branchCode: null, days: ['SAT', 'TUE'] },
      { route: 'E2X-9', customerNo: 'ZZ4402', branchCode: 'MQ 1', days: ['MON'] },
    ],
  };

  it.each<[string, Record<string, unknown>, Record<string, unknown>?]>([
    ['the four it needs, and nothing else', {}],
    ['fields nobody has heard of', { loadedAt: 7, source: 'x', notes: [1] }],
    [
      'a new column, and the known ones in another order',
      {
        columns: ['days', 'week', 'route', 'branchCode', 'customerNo'],
        rows: [
          ['SAT,TUE', 2, 'E2X-9', null, 'ZZ4401'],
          ['MON', 1, 'E2X-9', 'MQ 1', 'ZZ4402'],
        ],
      },
    ],
    ['a row longer than its columns', { rows: PLAN.rows.map((r) => [...r, 'more']) }],
    [
      'a blank branch code is none, and the spaces around one are not its own',
      {
        rows: [
          ['E2X-9', 'ZZ4401', '  ', 'SAT,TUE'],
          ['E2X-9', 'ZZ4402', ' MQ 1 ', 'MON'],
        ],
      },
    ],
    ['no day on which RoutePro was read', { planDate: null }, { planDate: null }],
    ['a route without a row, and no row at all', { rows: [] }, { rows: [] }],
  ])('the plan, as it is read: %s', async (_name, change, read = {}) => {
    answer = says200({ ...PLAN, ...change });
    expect(await getQareenPlan()).toEqual({ state: 'answered', body: { ...READ, ...read } });
    expect(logged()).toMatchObject(planLine('plan'));
  });

  it('and the shops that nobody visits: on the Friday, where the closed ones are parked, or on no day', async () => {
    const noVisit = [
      ['FRI', 2, 'E2X-9', null, 'ZZ4403'],
      ['', 1, 'E2X-9', ' MQ2 ', 'ZZ4402'],
    ];
    // The columns are said once, for both lists.
    const columns = ['days', 'week', 'route', 'branchCode', 'customerNo'];
    const rows = [
      ['SAT,TUE', 2, 'E2X-9', null, 'ZZ4401'],
      ['MON', 1, 'E2X-9', 'MQ 1', 'ZZ4402'],
    ];
    answer = says200({ ...PLAN, columns, rows, noVisit });
    const read = [
      { route: 'E2X-9', customerNo: 'ZZ4403', branchCode: null, parked: true },
      { route: 'E2X-9', customerNo: 'ZZ4402', branchCode: 'MQ2', parked: false },
    ];
    expect(await getQareenPlan()).toEqual({ state: 'answered', body: { ...READ, noVisit: read } });
    answer = says200({ ...PLAN, noVisit: [] });
    expect(await getQareenPlan()).toEqual({ state: 'answered', body: { ...READ, noVisit: [] } });
    expect(logged()).toMatchObject([...planLine('plan'), ...planLine('plan')]);
  });

  it('an engine that does not send that list is read as before, and nothing stands in its place', async () => {
    answer = says200(PLAN);
    const r = await getQareenPlan();
    expect(r).toMatchObject({ state: 'answered' });
    expect(Object.keys((r as { body: object }).body)).toEqual(Object.keys(READ));
  });

  it('no plan on file is an answer too', async () => {
    answer = says200(null);
    expect(await getQareenPlan()).toEqual({ state: 'answered', body: null });
    expect(logged()).toMatchObject(planLine('no_plan'));
  });

  it('a day of reading that is none is left out, and the plan is taken', async () => {
    answer = says200({ ...PLAN, planDate: '2031-02-30' });
    expect(await getQareenPlan()).toEqual({ state: 'answered', body: { ...READ, planDate: null } });
    expect(logged()).toMatchObject(planLine('left_out', 'warn'));
  });

  // One row that is left out would take one shop off somebody's Today, and nobody would know.
  const GOOD = PLAN.rows[0]!;
  const CLOSED = ['E2X-9', 'ZZ4403', null, 'FRI'];
  it.each<[string, Record<string, unknown> | string | undefined]>([
    ['a Friday among the days', { rows: [GOOD, ['E2X-9', 'ZZ4402', null, 'THU,FRI']] }],
    ['a day in small letters', { rows: [GOOD, ['E2X-9', 'ZZ4402', null, 'sat']] }],
    ['a row without a day', { rows: [GOOD, ['E2X-9', 'ZZ4402', null, '']] }],
    ['the days as a list', { rows: [GOOD, ['E2X-9', 'ZZ4402', null, ['SAT']]] }],
    ['a customer that is a number', { rows: [GOOD, ['E2X-9', 4402, null, 'SAT']] }],
    ['a row that is too short', { rows: [GOOD, ['E2X-9', 'ZZ4402', null]] }],
    ['a row that is an object', { rows: [GOOD, { route: 'E2X-9' }] }],
    ['a column that is not there', { columns: ['route', 'customerNo', 'branch', 'days'] }],
    ['no columns', { columns: undefined }],
    ['no rows', { rows: undefined }],
    ['no routes', { routes: undefined }],
    ['a route that is a number', { routes: ['E2X-9', 9] }],
    ['no version', { version: undefined }],
    ['a word in its place', 'none'],
    ['nothing in its place', undefined],
    // And one row of the other list would bring a parked shop back among those without a day.
    ['a visit among the shops without one', { noVisit: [CLOSED, ['E2X-9', 'Z', null, 'SAT']] }],
    ['a Friday beside another day there', { noVisit: [CLOSED, ['E2X-9', 'Z', null, 'THU,FRI']] }],
    ['a Friday in small letters there', { noVisit: [CLOSED, ['E2X-9', 'Z', null, 'fri']] }],
    ['no word about the day there', { noVisit: [CLOSED, ['E2X-9', 'Z', null]] }],
    ['a customer that is a number there', { noVisit: [CLOSED, ['E2X-9', 7, null, 'FRI']] }],
    ['a row that is an object there', { noVisit: [CLOSED, { route: 'E2X-9' }] }],
    ['null in the place of that list', { noVisit: null }],
    ['a number in the place of that list', { noVisit: 3 }],
  ])('the plan is taken whole or not at all: %s', async (_name, change) => {
    answer = says200(typeof change === 'object' ? { ...PLAN, ...change } : change);
    expect(await getQareenPlan()).toEqual({ state: 'unreachable' });
    expect(logged()).toMatchObject([
      { level: 'warn', line: { op: 'plan', http: 200, code: 'bad_shape' } },
    ]);
  });

  it('a plan three times as long as a large one is read; one of more than 512 KB is not', async () => {
    const rows = (n: number) =>
      Array.from({ length: n }, (_, i) => ['E2X-9', `ZZ${10_000 + i}`, null, 'SAT,TUE']);
    answer = says200({ ...PLAN, rows: rows(12_000) });
    expect(await getQareenPlan()).toMatchObject({
      state: 'answered',
      body: { rows: { length: 12_000 } },
    });
    answer = says200({ ...PLAN, rows: rows(16_000) });
    expect(await getQareenPlan()).toEqual({ state: 'unreachable' });
    expect(logged().at(-1)!.line.code).toBe('too_large');
  });

  it('20,000 rows are read; with one more none is, however short they are', async () => {
    const rows = (n: number) => Array.from({ length: n }, () => ['R', 'Z', null, 'SAT']);
    answer = says200({ ...PLAN, rows: rows(20_000) });
    expect(await getQareenPlan()).toMatchObject({
      state: 'answered',
      body: { rows: { length: 20_000 } },
    });
    answer = says200({ ...PLAN, rows: rows(20_001) });
    expect(await getQareenPlan()).toEqual({ state: 'unreachable' });
    expect(logged().at(-1)!.line.code).toBe('bad_shape');
    // They are the rows of both lists together.
    const noVisit = (n: number) => Array.from({ length: n }, () => ['R', 'Z', null, 'FRI']);
    answer = says200({ ...PLAN, rows: rows(12_000), noVisit: noVisit(8_000) });
    expect(await getQareenPlan()).toMatchObject({
      state: 'answered',
      body: { rows: { length: 12_000 }, noVisit: { length: 8_000 } },
    });
    answer = says200({ ...PLAN, rows: rows(12_000), noVisit: noVisit(8_001) });
    expect(await getQareenPlan()).toEqual({ state: 'unreachable' });
    expect(logged().at(-1)!.line.code).toBe('bad_shape');
  });

  it.each(['rows', 'noVisit'])('half a megabyte of empty %s: the server goes on', async (list) => {
    answer = says200({ ...PLAN, [list]: Array.from({ length: 170_000 }, () => []) });
    const from = performance.now();
    expect(await getQareenPlan()).toEqual({ state: 'unreachable' });
    expect(performance.now() - from).toBeLessThan(2_000);
    expect(logged().at(-1)!.line.code).toBe('bad_shape');
  });

  it('the engine itself does not know the call: "unknown". The host in front of it says nothing about that', async () => {
    answer = () => reply(404, { api: 'qareen.v1', error: { code: 'not_found' } });
    expect(await getQareenPlan()).toEqual({ state: 'unknown' });
    expect(logged()).toMatchObject([
      { level: 'warn', line: { op: 'plan', http: 404, code: 'not_found' } },
    ]);
    answer = () => reply(404, { error: { code: 'not_found' } });
    expect(await getQareenPlan()).toEqual({ state: 'unreachable' });
    answer = () => reply(404, '<html>Not found</html>');
    expect(await getQareenPlan()).toEqual({ state: 'unreachable' });
  });

  it('the engine itself refuses the key: a result of its own, and an error in the log', async () => {
    answer = () => reply(401, { api: 'qareen.v1', error: { code: 'unauthorized' } });
    for (const { op, run } of ALL) {
      h.log.length = 0;
      expect(await run(), op).toEqual({ state: 'refused' });
      expect(logged(), op).toMatchObject([{ level: 'error', line: { op, http: 401, code: 'unauthorized' } }]);
    }
  });

  it.each<[string, () => Response]>([
    ['a 401 of the host in front of the engine', () => reply(401, '<html>Log in</html>')],
    ...[400, 403, 404, 429, 500, 503].map((status): [string, () => Response] => [
      `HTTP ${status}`,
      () => reply(status, { api: 'qareen.v1', error: { code: 'internal' } }),
    ]),
    ['a good answer with HTTP 500', () => reply(500, HEALTH)],
    ['a page of HTML with 200', () => reply(200, '<html>hello</html>')],
    ['nothing at all', () => reply(200, '')],
    ['a JSON list', () => reply(200, [HEALTH])],
    ['another "api"', () => reply(200, { ...HEALTH, api: 'qareen.v2' })],
    ['no "api"', () => reply(200, { ...HEALTH, api: undefined })],
    [
      'no connection',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
  ])('everything else is "unreachable", after one call: %s', async (_name, bad) => {
    answer = bad;
    for (const { op, run } of ALL) {
      sent = [];
      expect(await run(), op).toEqual({ state: 'unreachable' });
      expect(sent, op).toHaveLength(1);
    }
  });

  it('one log line a call, of six fields: no name of the list, no key, no address', async () => {
    const all = `سالم التجريبي e2x-9 ${vectorKey()} engine.example.test`;
    const answers = [
      () => reply(200, { ...TAKEN, today: all }),
      () => reply(400, { api: 'qareen.v1', error: { code: all, message: all } }),
      () => {
        throw new TypeError(`fetch failed: ${all}`);
      },
    ];
    for (const next of answers) {
      answer = next;
      for (const { run } of ALL) await run();
    }
    expect(logged()).toHaveLength(9);
    for (const { line } of logged()) {
      expect(Object.keys(line)).toEqual(['evt', 'op', 'http', 'ms', 'code', 'ref']);
    }
    expect(JSON.stringify(logged())).not.toMatch(/سالم|e2x|engine\.example/);
    expect(JSON.stringify(logged())).not.toContain(vectorKey());
    // Not vacuous: the list itself holds the names.
    expect(new TextDecoder().decode(sent[0]!.init.body as Uint8Array)).toMatch(/e2x-9.*سالم/);
  });

  it('they use no salesman’s allowance, and no salesman uses theirs', async () => {
    answer = () => reply(200, CHAT);
    for (let i = 0; i < 121; i++) await getQareenChat(ACTOR, 'en');
    expect(await getQareenChat(ACTOR, 'en')).toEqual({ state: 'unreachable' });
    for (const { op, run, good, code } of ALL) {
      answer = () => reply(200, good);
      expect(await run(), op).toMatchObject({ state: 'answered' });
      expect(logged().at(-1), op).toMatchObject({ line: { op, code } });
    }
    for (let i = 0; i < 121; i++) await getQareenHealth();
    expect(await getQareenHealth()).toEqual({ state: 'unreachable' });
    expect(logged().at(-1)).toMatchObject({ line: { op: 'health', code: 'too_many' } });
    answer = () => reply(200, CHAT);
    const another = { ...ACTOR, id: 'cqareenfixture0000000002' };
    expect(await getQareenChat(another, 'en')).toMatchObject({ state: 'answered' });
  });

  it('without the settings none is sent', async () => {
    vi.stubEnv('NMWC_ENGINE_KEY', '');
    for (const { op, run } of ALL) expect(await run(), op).toEqual({ state: 'not_connected' });
    expect([sent, logged()]).toEqual([[], []]);
  });
});
