// @vitest-environment node
/**
 * Qareen (2026-12): app/api/qareen/[op]/route.ts, the one road of every live Qareen page. It must
 * run the SAME action the page would have called, hand on that action's own answer, and refuse
 * what a server action would have refused: another site, a body that is not JSON, nobody signed in,
 * a password still to be changed. And one thing more: a page that was drawn for one man asks and
 * sends nothing once another is signed in on that phone.
 *
 * The real lib/session.ts and lib/fetch-route.ts run here; the session and the actions are
 * stand-ins. What the actions themselves refuse: tests/unit/qareen-identity-actions.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  session: null as null | { user: Record<string, unknown> },
  ask: vi.fn(),
  poll: vi.fn(),
  page: vi.fn(),
  earlier: vi.fn(),
  done: vi.fn(),
  lang: vi.fn(),
  location: vi.fn(),
  nearby: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ auth: async () => h.session }));
vi.mock('@/services/qareen-actions', () => ({
  askQareenAction: h.ask,
  pollQareenTurnAction: h.poll,
  readQareenChatAction: h.page,
  loadEarlierChatAction: h.earlier,
  closeQareenNoteAction: h.done,
  setQareenLanguageAction: h.lang,
  sendQareenLocationAction: h.location,
  loadQareenNearbyAction: h.nearby,
}));

import * as route from '@/app/api/qareen/[op]/route';
import { QAREEN_LIMIT_MS, type QareenOp } from '@/lib/qareen/browser';

const HOST = 'crm.example.test';
const ME = 'cqareenfixture0000000001';
const OTHER = 'cqareenfixture0000000002';

const params = (op: string) => ({ params: Promise.resolve({ op }) });
function post(op: string, body: unknown, headers: Record<string, string> = {}) {
  const req = new NextRequest(`https://${HOST}/api/qareen/${op}`, {
    method: 'POST',
    headers: { host: HOST, origin: `https://${HOST}`, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return route.POST(req, params(op));
}

/** Each op with a body the phone sends, and the action that must answer it. */
const ROADS: Record<Exclude<QareenOp, 'here'>, { runs: ReturnType<typeof vi.fn>; body: Record<string, unknown>; gets: unknown[] }> = {
  ask: { runs: h.ask, body: { requestId: 'r', text: 'How did I do?' }, gets: [{ requestId: 'r', text: 'How did I do?' }] },
  poll: { runs: h.poll, body: { day: '2031-03-04', turn: 3 }, gets: [{ day: '2031-03-04', turn: 3 }] },
  // It takes no argument: whatever comes with it is not even looked at.
  page: { runs: h.page, body: { x: 1 }, gets: [] },
  earlier: { runs: h.earlier, body: { before: '2031-03-01.12' }, gets: [{ before: '2031-03-01.12' }] },
  done: { runs: h.done, body: { id: '71' }, gets: [{ id: '71' }] },
  lang: { runs: h.lang, body: { to: 'ar' }, gets: ['ar'] },
  location: {
    runs: h.location,
    body: { day: '2031-03-04', lat: 20.5, lon: 57.5, accuracyM: 12 },
    gets: [{ day: '2031-03-04', lat: 20.5, lon: 57.5, accuracyM: 12 }],
  },
  nearby: { runs: h.nearby, body: { day: '2031-03-04' }, gets: [{ day: '2031-03-04' }] },
};
const OPS = Object.keys(ROADS) as Array<keyof typeof ROADS>;
const ALL = [...OPS, 'here'] as QareenOp[];
const ACTIONS = OPS.map((op) => ROADS[op].runs);
const nothingRan = () => {
  for (const f of ACTIONS) expect(f).not.toHaveBeenCalled();
};

beforeEach(() => {
  h.session = { user: { id: ME, role: 'SALESMAN', username: 'e2x-9' } };
  for (const f of ACTIONS) f.mockReset().mockResolvedValue({ ok: true, data: { state: 'answered', body: { hello: 1 } } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('who gets through', () => {
  it('nothing but POST is answered, and no answer is kept', () => {
    expect(Object.keys(route).sort()).toEqual(['POST', 'dynamic', 'runtime']);
    expect(route.dynamic).toBe('force-dynamic');
  });

  it('an op that does not exist is unknown, also one that every object has as a name', async () => {
    for (const op of ['nope', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'ASK', '']) {
      const res = await post(op, { account: ME });
      expect(res.status, op).toBe(404);
      expect(await res.json()).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    }
    nothingRan();
  });

  it('another site is refused, and an origin that cannot be read; a proxy that names our own host is not', async () => {
    for (const origin of ['https://elsewhere.example.test', 'null', 'not a url']) {
      expect((await post('ask', { account: ME }, { origin })).status, origin).toBe(403);
    }
    nothingRan();
    const behind = await post('ask', { account: ME }, { host: 'internal:3000', 'x-forwarded-host': HOST });
    expect(behind.status).toBe(200);
  });

  it('a body that is not sent as JSON is refused: another site can send one without asking first', async () => {
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', '']) {
      expect((await post('done', { account: ME, id: '71' }, { 'content-type': type })).status, type).toBe(415);
    }
    nothingRan();
  });

  it('nobody signed in: 401; a password still to be changed: 403', async () => {
    h.session = null;
    for (const op of ALL) {
      const res = await post(op, { account: ME });
      expect(res.status, op).toBe(401);
      expect(await res.json(), op).toMatchObject({ ok: false, code: 'SIGNED_OUT' });
    }
    h.session = { user: { id: ME, role: 'SALESMAN', username: 'e2x-9', mustChangePassword: true } };
    for (const op of ALL) {
      const res = await post(op, { account: ME });
      expect(res.status, op).toBe(403);
      expect(await res.json(), op).toMatchObject({ ok: false, code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    nothingRan();
  });

  it.each([
    ['an unknown op', 404, 'nope', {}, true],
    ['another site', 403, 'ask', { origin: 'https://elsewhere.example.test' }, true],
    ['another kind of body', 415, 'ask', { 'content-type': 'text/plain' }, true],
    ['nobody signed in', 401, 'ask', {}, false],
  ] as const)('%s: refused with %i before a byte of the body is read', async (_name, status, op, headers, signedIn) => {
    if (!signedIn) h.session = null;
    const pull = vi.fn();
    const req = new NextRequest(`https://${HOST}/api/qareen/${op}`, {
      method: 'POST',
      headers: { host: HOST, origin: `https://${HOST}`, 'content-type': 'application/json', ...headers },
      body: new ReadableStream({ pull }, { highWaterMark: 0 }),
    });
    expect((await route.POST(req, params(op))).status).toBe(status);
    expect(pull).not.toHaveBeenCalled();
    nothingRan();
  });
});

describe('what may be sent', () => {
  const LIMIT = 16 * 1024;
  const padded = (bytes: number) => {
    const json = JSON.stringify({ account: ME, text: '' });
    return json.replace('""', `"${'x'.repeat(bytes - json.length)}"`);
  };

  it('16 KB and no more, counted in bytes and not in letters', async () => {
    expect(Buffer.byteLength(padded(LIMIT))).toBe(LIMIT);
    expect((await post('ask', padded(LIMIT))).status).toBe(200);
    expect(h.ask).toHaveBeenCalledOnce();
    h.ask.mockClear();
    const res = await post('ask', padded(LIMIT + 1));
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ ok: false, code: 'BODY_TOO_LARGE' });
    expect((await post('ask', { account: ME, text: 'س'.repeat(LIMIT / 2) })).status).toBe(413);
    nothingRan();
  });

  it('the longest question that is sent on still fits, written out at six bytes a letter', async () => {
    // services/qareen-actions.ts hands on 2,000 characters at most.
    const text = '\u0001'.repeat(2_000);
    const requestId = '11111111-1111-4111-8111-111111111111';
    expect((await post('ask', { account: ME, requestId, text })).status).toBe(200);
    expect(h.ask).toHaveBeenCalledWith({ requestId, text });
  });

  it('JSON that is broken, or is no object, is refused', async () => {
    for (const raw of ['{not json', '', '[1,2]', '"x"', 'null', '7']) {
      const res = await post('ask', raw);
      expect(res.status, raw).toBe(400);
      expect(await res.json(), raw).toMatchObject({ ok: false, code: 'INVALID_JSON' });
    }
    nothingRan();
  });
});

describe('each op runs its own action, and hands on what that answers', () => {
  it('every op the phone knows has its road here', () => {
    expect([...ALL].sort()).toEqual(Object.keys(QAREEN_LIMIT_MS).sort());
  });

  it.each(OPS)('%s: with the body as it was sent, without the account', async (op) => {
    const { runs, body, gets } = ROADS[op];
    const res = await post(op, { ...body, account: ME });
    expect(res.status).toBe(200);
    expect(runs.mock.calls).toEqual([gets]);
    for (const other of ACTIONS.filter((f) => f !== runs)) expect(other).not.toHaveBeenCalled();
  });

  it.each(OPS.filter((op) => op !== 'lang'))('%s: its answer goes out as it is, a refusal and "cannot be reached" too, with 200', async (op) => {
    for (const said of [
      { ok: true, data: { state: 'answered', body: { any: ['thing'], left: null } } },
      { ok: true, data: { state: 'unreachable' } },
      { ok: true, data: { state: 'gone' } },
      { ok: false, code: 'VALIDATION_FAILED', message: 'Validation failed', fields: { x: 'No.' } },
      { ok: false, code: 'ANOTHER_DAY', message: 'This page is of another day.' },
      { ok: false, code: 'FORBIDDEN', message: 'Qareen is for active salesmen.' },
    ]) {
      ROADS[op].runs.mockResolvedValue(said);
      const res = await post(op, { ...ROADS[op].body, account: ME });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^application\/json/);
      expect(await res.json()).toEqual(said);
    }
  });

  it('the language answers like the others, though its action has nothing to say; its refusal passes through', async () => {
    h.lang.mockResolvedValue({ ok: true, data: undefined });
    const res = await post('lang', { to: 'ar', account: ME });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, data: { state: 'answered', body: null } });
    const refusal = { ok: false, code: 'VALIDATION_FAILED', message: 'Validation failed', fields: { lang: 'English or Arabic only.' } };
    h.lang.mockResolvedValue(refusal);
    expect(await (await post('lang', { to: 'fr', account: ME })).json()).toEqual(refusal);
    expect(h.lang.mock.calls).toEqual([['ar'], ['fr']]);
  });

  it('a fault of ours is not dressed up as an answer: it goes on, and is reported', async () => {
    h.ask.mockRejectedValue(new Error('a bug'));
    await expect(post('ask', { account: ME })).rejects.toThrow('a bug');
  });
});

describe('"here": is he still signed in, as the same man, which day is it, and is it an hour for his location?', () => {
  it('is answered by this server alone, by its own clock in Oman; the engine is not asked', async () => {
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const [now, day, locationHour] of [
      ['2031-03-04T01:59:59Z', '2031-03-04', false],
      ['2031-03-04T02:00:00Z', '2031-03-04', true], // 06:00
      ['2031-03-04T15:59:59Z', '2031-03-04', true],
      ['2031-03-04T16:00:00Z', '2031-03-04', false], // 20:00
      ['2031-03-04T19:59:59Z', '2031-03-04', false],
      ['2031-03-04T20:00:00Z', '2031-03-05', false], // midnight
    ] as const) {
      vi.setSystemTime(new Date(now));
      const res = await post('here', { account: ME });
      expect(res.status).toBe(200);
      expect(await res.json(), now).toEqual({ ok: true, data: { state: 'answered', body: { day, locationHour } } });
    }
    nothingRan();
    expect(network).not.toHaveBeenCalled();
  });
});

describe('a page that was drawn for somebody else', () => {
  it.each(ALL)('%s: refused with 409, nothing is asked, sent or closed in either name', async (op) => {
    const body = op === 'here' ? {} : ROADS[op].body;
    for (const account of [OTHER, '', null, 7, [ME], { id: ME }, `${ME} `, undefined]) {
      const res = await post(op, { ...body, account });
      expect(res.status, JSON.stringify(account)).toBe(409);
      expect(await res.json()).toMatchObject({ ok: false, code: 'OTHER_ACCOUNT' });
    }
    nothingRan();
  });

  it('the account it names only refuses: it is handed on to no action, and no answer holds it', async () => {
    const res = await post('done', { id: '71', account: OTHER });
    expect(JSON.stringify(await res.json())).not.toMatch(/cqareenfixture/);
    await post('done', { id: '71', account: ME });
    expect(JSON.stringify(h.done.mock.calls)).not.toMatch(/cqareenfixture|account/);
  });
});
