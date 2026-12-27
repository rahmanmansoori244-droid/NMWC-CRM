// @vitest-environment node
/**
 * Qareen (2026-12): the stand-in engine of the browser suite (tests/e2e/launch/support/fake-qareen.ts)
 * against the real client, over a real connection. The stories of that suite are worth as much as
 * this stand-in: it must answer every call in the shape the client reads, refuse what the real
 * engine refuses, and count what a story asserts at its end. Those stories run by hand, so what it
 * promises them is held here, in every CI run.
 *
 * Every test starts an engine of its own on a free port of this machine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VECTOR, vectorKey } from '../support/qareen-vector';

vi.mock('@/lib/logger', () => {
  const quiet = () => {};
  return { logger: { debug: quiet, info: quiet, warn: quiet, error: quiet } };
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
import { barWidths, planFilters } from '@/lib/qareen/day-view';
import type { QareenActor } from '@/lib/qareen/identity';
import type { ChatPage, ReadyDay } from '@/lib/qareen/schema';
import { startFakeQareen, type Plan, type Seen } from '../e2e/launch/support/fake-qareen';

const TODAY = '2031-03-04';
const HE: QareenActor = {
  v: 1,
  id: 'cqareenfixture0000000001',
  username: 'e2x-9',
  role: 'SALESMAN',
  routeCode: 'E2X-9',
  fullName: 'سالم التجريبي',
  isTest: true,
};
const ANOTHER: QareenActor = { ...HE, id: 'cqareenfixture0000000002', username: 'e2x-8' };
const requestId = (n: number) => `${n}1111111-1111-4111-8111-111111111111`;

let engine: Awaited<ReturnType<typeof startFakeQareen>>;
beforeEach(async () => {
  engine = await startFakeQareen(0, TODAY);
  vi.stubEnv('NMWC_ENGINE_URL', engine.url);
  vi.stubEnv('NMWC_ENGINE_KEY_ID', VECTOR.keyId);
  vi.stubEnv('NMWC_ENGINE_KEY', vectorKey());
  vi.stubEnv('VERCEL_ENV', '');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await engine.stop();
});

const plan = async (who: QareenActor, change: Plan) => {
  await fetch(`${engine.url}/__fake/plan`, { method: 'POST', body: JSON.stringify({ id: who.id, plan: change }) });
};
type Counts = { seen: Seen[]; turns: unknown[]; positions: number; browserCalls: number; unsigned: number };
const seenOf = async (who: QareenActor) =>
  (await (await fetch(`${engine.url}/__fake/seen?id=${who.id}`)).json()) as Counts;

const day = async (who: QareenActor, lang: 'en' | 'ar' = 'en'): Promise<ReadyDay> => {
  const r = await getQareenDay(who, lang);
  if (r.state !== 'answered' || r.body.status !== 'ready') throw new Error(JSON.stringify(r));
  return r.body;
};
const chat = async (who: QareenActor): Promise<ChatPage> => {
  const r = await getQareenChat(who, 'en');
  if (r.state !== 'answered' || !('messages' in r.body)) throw new Error(JSON.stringify(r));
  return r.body;
};
const itemsOf = (d: ReadyDay, id: string) =>
  d.sections.find((s) => s.id === id)!.blocks.flatMap((b) => (b.t === 'list' ? b.items : []));

describe('the real client is answered in the shape it reads', () => {
  it.each(['en', 'ar'] as const)('his day (%s): every card in its order, and of the raw figures only the widths of the bars', async (lang) => {
    const d = await day(HE, lang);
    expect(d.day).toBe(TODAY);
    expect(d.sections.map((s) => s.id)).toEqual(['standing', 'board', 'plan', 'futureCard', 'collect', 'nearby']);
    // Of the card nobody has heard of, the block nobody can draw is left out.
    expect(d.sections[3]!.blocks).toHaveLength(1);
    expect(JSON.stringify(d)).not.toContain('RAW-');
    expect(barWidths(d.sections[1]!, d.boardBars)).toEqual([71, 50]);
    expect(itemsOf(d, 'nearby').map((i) => i.name)).toEqual(['Blue Door Shop', 'متجر الباب الأزرق', '']);
    expect(d.chat).toMatchObject({ available: true, left: 9 });
    expect(d.chat.quickQuestions).toHaveLength(3);
  });

  it('his plan has twelve shops under three labels, so it gets its coloured line and its buttons', async () => {
    for (const lang of ['en', 'ar'] as const) {
      const filters = planFilters(itemsOf(await day(HE, lang), 'plan'))!;
      expect(filters.labels.map((l) => l.count), lang).toEqual([8, 4, 1]);
      expect(filters.shares.map((s) => s.count), lang).toEqual([8, 4]);
      expect(filters.rest, lang).toBe(0);
    }
  });

  it('a question, the wait for it, and its answer; the same id is the same question', async () => {
    const question = { requestId: requestId(1), text: 'كم بعت اليوم؟', lang: 'ar' } as const;
    expect(await askQareen(HE, question)).toEqual({ state: 'answered', body: { outcome: 'started', day: TODAY, turn: 1 } });
    expect(await askQareen(HE, question)).toEqual({ state: 'answered', body: { outcome: 'replay', day: TODAY, turn: 1 } });
    expect(await chat(HE)).toMatchObject({
      today: TODAY,
      messages: [{ turn: 1, question: question.text, questionDir: 'rtl', state: 'pending' }],
      pending: { day: TODAY, turn: 1 },
    });
    const poll = () => pollQareenTurn(HE, { day: TODAY, turn: 1 });
    expect(await poll()).toMatchObject({ state: 'answered', body: { state: 'pending', answer: null } });
    expect(await poll()).toMatchObject({ state: 'answered', body: { state: 'answered', answer: 'Fixture answer.\n✓ Saved: a fixture note' } });
    expect(await chat(HE)).toMatchObject({ messages: [{ state: 'answered' }], pending: null });
  });

  it('his notes: closed, closed before, and none of his; a closed one is gone from his day', async () => {
    expect((await day(HE)).notes.map((n) => n.id)).toEqual(['71', '72']);
    expect(await closeQareenNote(HE, '71')).toEqual({ state: 'answered', body: { ok: true, already: false } });
    expect(await closeQareenNote(HE, '71')).toEqual({ state: 'answered', body: { ok: true, already: true } });
    expect(await closeQareenNote(HE, '99')).toEqual({ state: 'gone' });
    expect((await day(HE)).notes.map((n) => n.id)).toEqual(['72']);
    expect((await day(ANOTHER)).notes, 'another man keeps his').toHaveLength(2);
  });

  it('the shops near him after a position, those of his route without one', async () => {
    const near = await sendQareenLocation(HE, { lat: 20.5, lon: 57.5, accuracyM: 9 }, 'ar');
    expect(near).toMatchObject({ state: 'answered', body: { ofRoute: false, section: { id: 'nearby', title: 'محلات تجريبية قريبة' } } });
    const route = await getQareenNearby(HE, 'en');
    expect(route).toMatchObject({ state: 'answered', body: { ofRoute: true, section: { title: 'Fixture shops of the route' } } });
  });
});

describe('what a story can plan for one man', () => {
  it('his own customers: those of today’s plan and those near him, by the codes the story names', async () => {
    const of = { customerNo: 'ZZ-9001', branchCode: 'B 2' };
    const near = { ...of, distanceM: 120, area: null };
    // Unplanned, the twelve shops of the card, which the CRM does not have, and nobody near him.
    expect((await day(HE)).planShops).toHaveLength(12);
    const place = { lat: 20.5, lon: 57.5, accuracyM: 9 };
    expect(await sendQareenLocation(HE, place, 'en')).toMatchObject({ body: { yourShops: [] } });
    await plan(HE, { planShops: [of], yourShops: [near] });
    expect((await day(HE)).planShops).toEqual([{ ...of, skip: false }]);
    expect(await sendQareenLocation(HE, place, 'en')).toMatchObject({ body: { yourShops: [near] } });
    expect(await getQareenNearby(HE, 'en')).toMatchObject({ body: { yourShops: [near] } });
  });

  it('a reply that is lost: he cannot know, and the question is there once when he asks again', async () => {
    await plan(HE, { loseNextReply: true });
    const question = { requestId: requestId(3), text: 'How did I do?', lang: 'en' } as const;
    expect(await askQareen(HE, question)).toEqual({ state: 'unreachable' });
    expect(await askQareen(HE, question)).toMatchObject({ body: { outcome: 'replay', turn: 1 } });
    expect((await seenOf(HE)).turns).toHaveLength(1);
  });

  it('what his next questions come to, one after the other', async () => {
    await plan(HE, { outcomes: ['limited', 'busy'] });
    const ask = (n: number) => askQareen(HE, { requestId: requestId(n), quick: 'explain', lang: 'en' });
    expect(await ask(1)).toEqual({ state: 'answered', body: { outcome: 'limited' } });
    expect(await ask(2)).toEqual({ state: 'answered', body: { outcome: 'busy' } });
    expect(await ask(3)).toMatchObject({ body: { outcome: 'started', turn: 1 } });
  });

  it.each(['not_ready', 'no_page_today', 'not_linked', 'switched_off'])('the state %s, on his day and in his chat', async (status) => {
    await plan(HE, { status });
    expect(await getQareenDay(HE, 'en')).toMatchObject({ state: 'answered', body: { status } });
    expect(await getQareenChat(HE, 'en')).toMatchObject({ state: 'answered', body: { status } });
  });

  it('on his day off a position brings no list, but the word that there is no page today', async () => {
    await plan(HE, { status: 'no_page_today' });
    expect(await sendQareenLocation(HE, { lat: 20.5, lon: 57.5, accuracyM: 9 }, 'en')).toEqual({
      state: 'answered',
      body: { status: 'no_page_today' },
    });
  });

  it('an engine that is down, or one that does not have the location part yet; the next man notices nothing', async () => {
    await plan(HE, { noLocation: true });
    expect(await sendQareenLocation(HE, { lat: 20.5, lon: 57.5, accuracyM: 9 }, 'en')).toEqual({ state: 'unreachable' });
    expect(await getQareenNearby(HE, 'en')).toEqual({ state: 'unreachable' });
    expect(await getQareenDay(HE, 'en')).toMatchObject({ state: 'answered' });
    await plan(HE, { down: true });
    expect(await getQareenDay(HE, 'en')).toEqual({ state: 'unreachable' });
    expect(await getQareenDay(ANOTHER, 'en')).toMatchObject({ state: 'answered', body: { status: 'ready' } });
  });

  it('a refusal, and 0 is as usual again: the browser stories say it so', async () => {
    await plan(HE, { http: 503 });
    expect(await getQareenDay(HE, 'en')).toEqual({ state: 'unreachable' });
    await plan(HE, { http: 0 });
    expect(await getQareenDay(HE, 'en')).toMatchObject({ state: 'answered', body: { status: 'ready' } });
  });
});

describe('what the real engine refuses is refused here, and counted', () => {
  const PATH = '/api/v1/qareen/me/day?lang=en';
  const actor = Buffer.from(JSON.stringify(HE), 'utf8').toString('base64url');
  /** The headers of a good call of the client to that address, made now or at another time. */
  const signed = (timestamp = Date.now()) =>
    sign({ method: 'GET', url: new URL(PATH, engine.url), actor, bytes: null, timestamp });
  const call = async (headers: Record<string, string>, path = PATH) => {
    const res = await fetch(engine.url + path, { headers });
    return [res.status, ((await res.json()) as { error?: { code: string } }).error?.code];
  };
  const counts = async () => {
    const { unsigned, browserCalls } = await seenOf(HE);
    return { unsigned, browserCalls };
  };

  it('a good call is neither', async () => {
    expect(await call(signed())).toEqual([200, undefined]);
    await day(HE);
    expect(await counts()).toEqual({ unsigned: 0, browserCalls: 0 });
  });

  it('a wrong key', async () => {
    vi.stubEnv('NMWC_ENGINE_KEY', 'k'.repeat(43));
    expect(await getQareenDay(HE, 'en')).toEqual({ state: 'unreachable' });
    expect(await counts()).toEqual({ unsigned: 1, browserCalls: 0 });
  });

  it('no signature; one of another address; one of six minutes ago; one under another key’s name', async () => {
    const good = signed();
    const without = Object.fromEntries(Object.entries(good).filter(([name]) => name !== 'X-Qareen-Signature'));
    expect(await call({})).toEqual([401, 'unauthorized']);
    expect(await call(without)).toEqual([401, 'unauthorized']);
    expect(await call(good, '/api/v1/qareen/me/chat?lang=en')).toEqual([401, 'unauthorized']);
    expect(await call(signed(Date.now() - 6 * 60_000))).toEqual([401, 'unauthorized']);
    expect(await call({ ...good, 'X-Qareen-Key-Id': 'another' })).toEqual([401, 'unauthorized']);
    expect(await counts()).toEqual({ unsigned: 5, browserCalls: 0 });
  });

  it.each(['origin', 'cookie', 'sec-fetch-site', 'sec-fetch-dest', 'sec-fetch-user'])(
    'a call with a browser’s own header (%s), however well it is signed',
    async (name) => {
      expect(await call({ ...signed(), [name]: 'x' })).toEqual([403, 'browser_refused']);
      expect(await counts()).toEqual({ unsigned: 0, browserCalls: 1 });
      expect((await seenOf(HE)).seen[0]!.browserHeaders).toEqual([name]);
    }
  );
});

describe('his position', () => {
  const at = { lat: 20.123456, lon: 57.654321, accuracyM: 9 };
  const NUMBERS = /20\.1234|57\.6543/;

  it('is counted and never written down', async () => {
    await sendQareenLocation(HE, at, 'en');
    await askQareen(HE, { requestId: requestId(1), text: 'near 20.1234', lang: 'en' });
    const counts = await seenOf(HE);
    expect(counts.positions).toBe(1);
    expect(counts.seen.map((s) => `${s.method} ${s.path}`)).toEqual(['POST /api/v1/qareen/me/location', 'POST /api/v1/qareen/me/chat']);
    expect(JSON.stringify(counts.seen[0])).not.toMatch(NUMBERS);
    // Not vacuous: what he writes is kept, for a story to look at.
    expect(counts.seen[1]!.body).toMatch(NUMBERS);
  });

  it('nor is one that was refused; and that one is not counted', async () => {
    vi.stubEnv('NMWC_ENGINE_KEY', 'k'.repeat(43));
    await sendQareenLocation(HE, at, 'en');
    const counts = await seenOf(HE);
    expect(counts).toMatchObject({ positions: 0, unsigned: 1 });
    expect(counts.seen).toHaveLength(1);
    expect(JSON.stringify(counts)).not.toMatch(NUMBERS);
  });
});

/** qareen-morning.test.ts runs the job itself against this stand-in. */
describe('the three calls of the morning job, which are about nobody', () => {
  const NOBODY = { ...HE, id: encodeURIComponent('?') };
  const { id, username, fullName, role, routeCode, isTest } = HE;
  const ROW = { id, username, fullName, role, routeCode, isTest, isActive: true };
  const row = (change: Record<string, unknown> = {}) => ({ ...ROW, ...change }) as QareenAccount;
  const plan = async (change: Plan) => {
    await fetch(`${engine.url}/__fake/plan`, { method: 'POST', body: JSON.stringify({ id: '?', plan: change }) });
  };

  it('are answered without an actor; every other call is refused without one', async () => {
    expect(await sendQareenAccounts([row()])).toEqual({ state: 'answered', body: null });
    const today = { workingDay: true, pilots: 8, pages: 8, linked: 8 };
    expect(await getQareenHealth()).toEqual({ state: 'answered', body: { today } });
    expect(await getQareenPlan()).toEqual({ state: 'answered', body: null });
    const { seen, unsigned, browserCalls } = await seenOf(NOBODY);
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
      'POST /api/v1/qareen/accounts/sync',
      'GET /api/v1/qareen/health',
      'GET /api/v1/qareen/plan',
    ]);
    expect(JSON.parse(seen[0]!.body)).toEqual({ accounts: [row()] });
    expect({ unsigned, browserCalls }).toEqual({ unsigned: 0, browserCalls: 0 });
    const url = new URL('/api/v1/qareen/me/day?lang=en', engine.url);
    const headers = sign({ method: 'GET', url, actor: null, bytes: null, timestamp: Date.now() });
    expect((await fetch(url, { headers })).status).toBe(400);
  });

  it('one row the contract does not know, or one account twice, and the whole list is refused', async () => {
    const lists: QareenAccount[][] = [
      [row(), row()],
      ...[
        { id: 'short' },
        { id: 7 },
        { username: 'two words' },
        { username: '' },
        { role: 'Salesman' },
        { routeCode: 'ROUTE/7' },
        { routeCode: 'R'.repeat(21) },
        { fullName: 7 },
        { isActive: 'yes' },
        { isTest: 1 },
      ].map((change) => [row({ id: 'cqareenfixture0000000009' }), row(change)]),
      Array.from({ length: 501 }, (_, i) => row({ id: `cqareenfixture${i}` })),
    ];
    for (const list of lists) {
      expect(await sendQareenAccounts(list), JSON.stringify(list.at(-1))).toEqual({ state: 'unreachable' });
    }
    // What may be missing may be missing.
    expect(await sendQareenAccounts([row({ routeCode: null, fullName: null })])).toMatchObject({ state: 'answered' });
    expect(await sendQareenAccounts([])).toMatchObject({ state: 'answered' });
  });

  it('a test plans what is said of today, and the failure of one path alone', async () => {
    await plan({ today: null });
    expect(await getQareenHealth()).toEqual({ state: 'answered', body: { today: null } });
    await plan({ paths: { '/health': 0, '/accounts/sync': 401 } });
    expect(await getQareenHealth()).toEqual({ state: 'unreachable' });
    expect(await sendQareenAccounts([row()])).toEqual({ state: 'refused' });
    await plan({ paths: { '/health': 500 } });
    expect(await getQareenHealth()).toEqual({ state: 'unreachable' });
    expect(await sendQareenAccounts([row()])).toMatchObject({ state: 'answered' });
    expect(await getQareenDay(HE, 'en'), 'a salesman notices nothing').toMatchObject({ state: 'answered' });
  });

  it('and RoutePro’s plan, or an engine that does not know the call', async () => {
    const columns = ['route', 'customerNo', 'branchCode', 'days'];
    const routePlan = {
      version: 'a1',
      planDate: '2031-03-01',
      routes: ['E2X-9'],
      columns,
      rows: [['E2X-9', 'ZZ4401', null, 'SAT']],
    };
    await plan({ routePlan });
    const rows = [{ route: 'E2X-9', customerNo: 'ZZ4401', branchCode: null, days: ['SAT'] }];
    const body = { version: 'a1', planDate: '2031-03-01', routes: ['E2X-9'], rows };
    expect(await getQareenPlan()).toEqual({ state: 'answered', body });
    await plan({ routePlan: { ...routePlan, noVisit: [['E2X-9', 'ZZ4402', 'MQ1', 'FRI']] } });
    const noVisit = [{ route: 'E2X-9', customerNo: 'ZZ4402', branchCode: 'MQ1', parked: true }];
    expect(await getQareenPlan()).toEqual({ state: 'answered', body: { ...body, noVisit } });
    await plan({ paths: { '/plan': 404 } });
    expect(await getQareenPlan()).toEqual({ state: 'unknown' });
    await plan({ paths: { '/plan': 500 } });
    expect(await getQareenPlan()).toEqual({ state: 'unreachable' });
  });

  it('a wrong key is refused, and counted', async () => {
    vi.stubEnv('NMWC_ENGINE_KEY', 'k'.repeat(43));
    expect(await sendQareenAccounts([row()])).toEqual({ state: 'refused' });
    expect(await getQareenHealth()).toEqual({ state: 'refused' });
    expect(await getQareenPlan()).toEqual({ state: 'refused' });
    expect((await seenOf(NOBODY)).unsigned).toBe(3);
  });
});
