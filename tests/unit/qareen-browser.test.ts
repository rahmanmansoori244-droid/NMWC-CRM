// @vitest-environment node
/**
 * Qareen (2026-12), the phone's side (lib/qareen/browser.ts): every call of a live page, and the
 * little that a tab remembers. What this file holds it to:
 *
 *   - a call goes to this app's own address, says for whom the page was drawn, and always comes to
 *     an end: an answer, or one word for why there is none. It never throws and never hangs;
 *   - a page that Next has kept is known again, so that nothing is sent from it unread; whether it
 *     is of another day is asked of the phone's clock only against the phone's clock;
 *   - a question is never lost between two pages: a page that was drawn before it, or while it was
 *     still on its way, counts as old;
 *   - the one text of his that it may keep, a question he could not be told about, is handed out
 *     once, to the account that wrote it, and does not outlive his sign-in.
 *
 * The module remembers for one tab, so each case here opens a tab of its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { announceSignOut } from '@/lib/device-drafts';
import type { QareenOp } from '@/lib/qareen/browser';
import type { ChatAnswer, ChatPage, QareenResult, Turn } from '@/lib/qareen/schema';

const ME = 'cqareenfixture0000000001';
const DAY = '2031-03-04';
const REQUEST_ID = '11111111-1111-4111-8111-111111111111';

let tab: typeof import('@/lib/qareen/browser');
type Sent = { url: string; init: RequestInit; stoppedBefore: boolean };
let sent: Sent[];
let answer: (signal: AbortSignal) => Response | Promise<Response>;

const JSON_TYPE = { 'content-type': 'application/json' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_TYPE });
const says = (body: unknown) => () => json({ ok: true, data: { state: 'answered', body } });
/** Goes with the signal, as a real request does, and has no other end. */
const never = (signal: AbortSignal) =>
  new Promise<Response>((_resolve, reject) => {
    const stop = () => reject(new DOMException('stopped', 'AbortError'));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop);
  });
/** An answer that is given later, by hand. */
function later() {
  let give: (body: unknown) => void = () => {};
  const come = new Promise<Response>((resolve) => {
    give = (body) => resolve(says(body)());
  });
  return { answer: () => come, give };
}
const ops = () => sent.map((s) => s.url.replace('/api/qareen/', ''));
const bodyOf = (s: Sent) => JSON.parse(String(s.init.body)) as Record<string, unknown>;

beforeEach(async () => {
  vi.resetModules();
  tab = await import('@/lib/qareen/browser');
  sent = [];
  answer = says({});
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, init, stoppedBefore: init.signal!.aborted });
    return answer(init.signal!);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const LIMITS: Record<QareenOp, number> = {
  here: 10_000,
  ask: 15_000,
  poll: 10_000,
  page: 15_000,
  earlier: 15_000,
  done: 15_000,
  lang: 10_000,
  location: 25_000,
  nearby: 15_000,
};
const OPS = Object.keys(LIMITS) as QareenOp[];

describe('a call', () => {
  it.each(OPS)('%s goes to its own address in this app, and says for whom the page was drawn', async (op) => {
    await tab.askServer(op, ME, { id: '71' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(`/api/qareen/${op}`);
    expect(sent[0]!.init).toMatchObject({ method: 'POST', headers: JSON_TYPE });
    expect(bodyOf(sent[0]!)).toEqual({ id: '71', account: ME });
  });

  it('goes with his sign-in, is kept by nobody, and follows no redirect', async () => {
    await tab.askServer('here', ME);
    expect(sent[0]!.init).toMatchObject({ credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
    expect(bodyOf(sent[0]!)).toEqual({ account: ME });
  });

  it('the account is the page’s own, whatever stands in the body', async () => {
    await tab.askServer('done', ME, { id: '71', account: 'somebody-else' });
    expect(bodyOf(sent[0]!).account).toBe(ME);
  });
});

describe('what comes back is an answer, or one word for why there is none', () => {
  /** What a browser makes of a redirect that it was told not to follow. */
  const redirected = () => Object.defineProperty(Response.error(), 'type', { value: 'opaqueredirect' });
  const refused = (code: string, status = 200) => () => json({ ok: false, code, message: 'no' }, status);
  const CASES: Array<[string, () => Response, unknown]> = [
    ['an answer', says({ outcome: 'busy' }), { kind: 'answered', body: { outcome: 'busy' } }],
    ['an answer without a body', says(null), { kind: 'answered', body: null }],
    [
      'an answer whose type names its letters',
      () => new Response('{"ok":true,"data":{"state":"answered","body":1}}', { headers: { 'content-type': 'application/json; charset=utf-8' } }),
      { kind: 'answered', body: 1 },
    ],
    ['the engine did not answer', () => json({ ok: true, data: { state: 'unreachable' } }), { kind: 'unreachable' }],
    ['Qareen is not connected', () => json({ ok: true, data: { state: 'not_connected' } }), { kind: 'not_connected' }],
    ['no such note of his', () => json({ ok: true, data: { state: 'gone' } }), { kind: 'gone' }],
    ['the page is of another day', refused('ANOTHER_DAY'), { kind: 'another_day' }],
    ['signed out', refused('SIGNED_OUT', 401), { kind: 'signed_out' }],
    ['a password to be changed first', refused('PASSWORD_CHANGE_REQUIRED', 403), { kind: 'signed_out' }],
    ['a redirect to the sign-in', redirected, { kind: 'signed_out' }],
    ['switched off since the page was drawn', refused('FORBIDDEN'), { kind: 'signed_out' }],
    ['a password to be changed, found by the action', refused('PASSWORD_CHANGE_REQUIRED'), { kind: 'signed_out' }],
    ['somebody else is signed in', refused('OTHER_ACCOUNT', 409), { kind: 'other_account' }],
    ['what he sent is refused', refused('VALIDATION_FAILED'), { kind: 'failed' }],
    ['the database does not answer', refused('DB_UNAVAILABLE'), { kind: 'failed' }],
    ['an op that this release does not know', refused('NOT_FOUND', 404), { kind: 'failed' }],
    ['a body that is too large', refused('BODY_TOO_LARGE', 413), { kind: 'failed' }],
    ['a fault', () => json({}, 500), { kind: 'failed' }],
    ['a fault with a good body', () => json({ ok: true, data: { state: 'answered', body: 1 } }, 500), { kind: 'failed' }],
    ['a page of HTML', () => new Response('<html>', { headers: { 'content-type': 'text/html' } }), { kind: 'failed' }],
    [
      'a good body that does not say it is JSON',
      () => new Response('{"ok":true,"data":{"state":"answered","body":1}}', { headers: { 'content-type': 'text/plain' } }),
      { kind: 'failed' },
    ],
    ['a good body that does not say it went well', () => json({ data: { state: 'answered', body: 1 } }), { kind: 'failed' }],
    ['JSON that ends in the middle', () => new Response('{"ok":true,"da', { headers: JSON_TYPE }), { kind: 'failed' }],
    ['null', () => json(null), { kind: 'failed' }],
    ['an answer without a state', () => json({ ok: true }), { kind: 'failed' }],
    ['a state that nobody has heard of', () => json({ ok: true, data: { state: 'melted', body: 1 } }), { kind: 'failed' }],
    [
      'no signal',
      () => {
        throw new TypeError('Failed to fetch');
      },
      { kind: 'failed' },
    ],
  ];
  it.each(CASES)('%s', async (_name, reply, want) => {
    answer = reply;
    expect(await tab.askServer('ask', ME, {})).toEqual(want);
    expect(sent).toHaveLength(1);
  });
});

describe('a call always comes to an end', () => {
  /** What has come of it so far. */
  function follow(op: QareenOp, signal?: AbortSignal) {
    const so = { far: 'waiting' };
    void tab.askServer(op, ME, {}, signal).then((r) => (so.far = r.kind));
    return so;
  }

  it('every op has its time, longer than its longest on the server', () => {
    // lib/qareen/client.ts gives up a call after 8 s, a poll after 5; a position may take two calls.
    expect(tab.QAREEN_LIMIT_MS).toEqual(LIMITS);
  });

  it.each(Object.entries(LIMITS) as Array<[QareenOp, number]>)('%s is given up after %i ms, not before', async (op, ms) => {
    vi.useFakeTimers();
    answer = never;
    const so = follow(op);
    await vi.advanceTimersByTimeAsync(ms - 1);
    expect(so.far).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(so.far).toBe('failed');
    expect(sent[0]!.init.signal!.aborted).toBe(true);
  });

  it('an answer that stops in the middle is given up at the same time', async () => {
    vi.useFakeTimers();
    answer = (signal) => {
      const half = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"ok":true,'));
          signal.addEventListener('abort', () => c.error(new DOMException('stopped', 'AbortError')));
        },
      });
      return new Response(half, { headers: JSON_TYPE });
    };
    const so = follow('poll');
    await vi.advanceTimersByTimeAsync(LIMITS.poll - 1);
    expect(so.far).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(so.far).toBe('failed');
  });

  it('once there is an answer no clock is left running', async () => {
    vi.useFakeTimers();
    await tab.askServer('ask', ME);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the screen can stop it at any time', async () => {
    vi.useFakeTimers();
    answer = never;
    const screen = new AbortController();
    const so = follow('poll', screen.signal);
    await vi.advanceTimersByTimeAsync(20);
    expect(so.far).toBe('waiting');
    screen.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(so.far).toBe('failed');
    expect(sent[0]!.init.signal!.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('and before it began: then the request is stopped before it leaves', async () => {
    answer = never;
    expect(await tab.askServer('poll', ME, {}, AbortSignal.abort())).toEqual({ kind: 'failed' });
    expect(sent.map((s) => s.stoppedBefore)).toEqual([true]);
  });
});

describe('what his phone says of its signal', () => {
  it.each([
    ['that it has none', { onLine: false }, true],
    ['that it has one', { onLine: true }, false],
    ['nothing: an older browser', {}, false],
  ])('%s', (_what, navigator, want) => {
    vi.stubGlobal('navigator', navigator);
    expect(tab.noSignal()).toBe(want);
  });

  it('it can be wrong, so it holds no call back and changes no answer', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(await tab.askServer('ask', ME)).toEqual({ kind: 'answered', body: {} });
    answer = () => json({ ok: true, data: { state: 'unreachable' } });
    expect(await tab.askServer('ask', ME)).toEqual({ kind: 'unreachable' });
    expect(sent).toHaveLength(2);
  });
});

describe('a page that this tab has shown before', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  const clock = (iso: string) => vi.setSystemTime(new Date(iso));

  it('is known by the very object: a page drawn anew is another, however alike', () => {
    clock('2031-03-04T06:00:00Z');
    const page = { day: DAY };
    expect(tab.isKeptCopy(page)).toBe(false);
    tab.noteShown(page);
    expect(tab.isKeptCopy(page)).toBe(true);
    expect(tab.isKeptCopy({ day: DAY })).toBe(false);
  });

  it('is of another day from midnight in Oman on, not a second before', () => {
    clock('2031-03-04T06:00:00Z');
    const page = {};
    expect(tab.hasTurned(page)).toBe(false);
    tab.noteShown(page);
    clock('2031-03-04T19:59:59Z');
    expect(tab.hasTurned(page)).toBe(false);
    clock('2031-03-04T20:00:00Z');
    expect(tab.hasTurned(page)).toBe(true);
    // Shown once more it is still the page of the day on which it was first shown.
    tab.noteShown(page);
    expect(tab.hasTurned(page)).toBe(true);
  });

  it('on a phone with a wrong date the page it was just given is not of another day; the next morning it is', () => {
    clock('2036-11-20T08:00:00Z');
    const page = { day: DAY };
    tab.noteShown(page);
    expect(tab.hasTurned(page)).toBe(false);
    clock('2036-11-21T03:30:00Z');
    expect(tab.hasTurned(page)).toBe(true);
  });
});

describe('is a kept page of his day still as the server would draw it?', () => {
  const seen = () => {
    const page = { day: DAY };
    tab.noteShown(page);
    return page;
  };

  it('yes, for five minutes, while this tab changes nothing', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2031, 2, 4, 6) });
    const page = seen();
    expect(tab.isStillGood(page)).toBe(true);
    vi.setSystemTime(Date.now() + 5 * 60_000 - 1);
    expect(tab.isStillGood(page)).toBe(true);
    // Shown again it does not begin anew.
    tab.noteShown(page);
    vi.setSystemTime(Date.now() + 1);
    expect(tab.isStillGood(page)).toBe(false);
    // Nor on a phone whose clock was put back meanwhile.
    const other = seen();
    vi.setSystemTime(Date.now() - 60 * 60_000);
    expect(tab.isStillGood(other)).toBe(false);
  });

  it('a page this tab has never shown is no kept one', () => {
    expect(tab.isStillGood({ day: DAY })).toBe(false);
  });

  it.each(OPS)('after %s: only a question, its answer, Done and a language change what stands there', async (op) => {
    const page = seen();
    // Whatever comes back: it may have arrived.
    answer = () => json({}, 500);
    await tab.askServer(op, ME);
    expect(tab.isStillGood(page)).toBe(!['ask', 'poll', 'done', 'lang'].includes(op));
    expect(tab.isStillGood(seen()), 'a page that came after it').toBe(true);
  });

  it('a page that came while such a call was on its way may lack it', async () => {
    const slow = later();
    answer = slow.answer;
    const closing = tab.askServer('done', ME, { id: '71' });
    const page = seen();
    slow.give({ ok: true });
    await closing;
    expect(tab.isStillGood(page)).toBe(false);
  });

  it('no page is, until the chat has said what became of his last question: it may leave a note on his day', async () => {
    answer = says({ outcome: 'started', day: DAY, turn: 2 });
    await tab.askQuestion(ME, { requestId: REQUEST_ID, text: 'Remember this' });
    const page = seen();
    expect(tab.isStillGood(page)).toBe(false);
    answer = says(chatPage(1, 2));
    await tab.readChat(ME, new AbortController().signal);
    expect(tab.isStillGood(page), 'drawn before the chat said so').toBe(false);
    expect(tab.isStillGood(seen())).toBe(true);
    // Reading the chat once more tells nothing new.
    const next = seen();
    await tab.readChat(ME, new AbortController().signal);
    expect(tab.isStillGood(next)).toBe(true);
  });
});

/** The chat's newest page as this app's server hands it on, with these turns on it. */
const chatPage = (...turns: number[]): ChatPage => ({
  status: 'ready',
  today: DAY,
  messages: turns.map((turn): Turn => ({
    day: DAY,
    turn,
    question: `Question ${turn}`,
    questionDir: 'ltr',
    state: 'answered',
    answer: `Answer ${turn}`,
    answerDir: 'ltr',
    answerCode: null,
    beforeCorrection: false,
  })),
  nextBefore: null,
  available: true,
  left: 5,
  maxChars: 500,
  pending: null,
  retry: null,
  quickQuestions: [],
  dataTo: null,
});
const drawn = (...turns: number[]): QareenResult<ChatAnswer> => ({ state: 'answered', body: chatPage(...turns) });
const started = (turn: number) => ({ outcome: 'started', day: DAY, turn });
const ask = () => tab.askQuestion(ME, { requestId: REQUEST_ID, text: 'How did I do?' });
const read = () => tab.readChat(ME, new AbortController().signal);

describe('a question', () => {
  it('goes out with its id and his words, or with the id of a one-tap question and never its label', async () => {
    answer = says(started(1));
    expect(await ask()).toEqual({ kind: 'answered', body: started(1) });
    await tab.askQuestion(ME, { requestId: REQUEST_ID, quick: 'who_owes' });
    expect(ops()).toEqual(['ask', 'ask']);
    expect(sent.map(bodyOf)).toEqual([
      { requestId: REQUEST_ID, text: 'How did I do?', account: ME },
      { requestId: REQUEST_ID, quick: 'who_owes', account: ME },
    ]);
  });

  it('that is still on its way is waited for before the chat is read, so the page holds it', async () => {
    const slow = later();
    answer = slow.answer;
    const asking = ask();
    const reading = read();
    await new Promise((resolve) => setImmediate(resolve));
    expect(ops()).toEqual(['ask']);
    answer = says(chatPage(1, 2));
    slow.give(started(2));
    await asking;
    expect(await reading).toEqual({ kind: 'answered', body: chatPage(1, 2) });
    expect(ops()).toEqual(['ask', 'page']);
  });

  it('and so is every other one, whichever comes back first: he can tap a question on his day meanwhile', async () => {
    const [first, second] = [later(), later()];
    answer = first.answer;
    const one = ask();
    answer = second.answer;
    const two = ask();
    answer = says(chatPage(1));
    second.give(started(2));
    await two;
    const reading = read();
    await new Promise((resolve) => setImmediate(resolve));
    expect(ops()).toEqual(['ask', 'ask']);
    expect(tab.isOldChat(drawn(1, 2))).toBe(true);
    first.give({ outcome: 'busy' });
    await one;
    await reading;
    expect(ops()).toEqual(['ask', 'ask', 'page']);
    expect(tab.isOldChat(drawn(1, 2))).toBe(false);
  });

  it('left again meanwhile: the chat is not read at all', async () => {
    const slow = later();
    answer = slow.answer;
    const asking = ask();
    const screen = new AbortController();
    const reading = tab.readChat(ME, screen.signal);
    screen.abort();
    slow.give(started(2));
    await asking;
    expect(await reading).toEqual({ kind: 'failed' });
    expect(ops()).toEqual(['ask']);
  });

  it('a reading can be stopped by the screen while it is under way', async () => {
    answer = never;
    const screen = new AbortController();
    const reading = tab.readChat(ME, screen.signal);
    await vi.waitFor(() => expect(ops()).toEqual(['page']));
    screen.abort();
    expect(await reading).toEqual({ kind: 'failed' });
    expect(sent[0]!.init.signal!.aborted).toBe(true);
  });
});

describe('must this page of the chat be read again before he writes on it?', () => {
  it('a copy that this tab has shown: yes, whatever stands on it', () => {
    const page = drawn(1);
    expect(tab.isOldChat(page)).toBe(false);
    tab.noteShown(page);
    expect(tab.isOldChat(page)).toBe(true);
    const nothing: QareenResult<ChatAnswer> = { state: 'unreachable' };
    tab.noteShown(nothing);
    expect(tab.isOldChat(nothing)).toBe(true);
  });

  it('a page without the last question of this tab was drawn before it: yes; with it: no', async () => {
    answer = says(started(2));
    await ask();
    expect(tab.isOldChat(drawn(1))).toBe(true);
    expect(tab.isOldChat(drawn(1, 2))).toBe(false);
    // The same number on another day is another question.
    const other = chatPage(2);
    other.messages[0]!.day = '2031-03-03';
    expect(tab.isOldChat({ state: 'answered', body: other })).toBe(true);
  });

  it('a page without any turns to look at says nothing about it: no', async () => {
    answer = says(started(2));
    await ask();
    expect(tab.isOldChat({ state: 'unreachable' })).toBe(false);
    expect(tab.isOldChat({ state: 'not_connected' })).toBe(false);
    expect(tab.isOldChat({ state: 'answered', body: { status: 'not_linked' } })).toBe(false);
  });

  it('while a question is on its way: yes, every page; once it was not taken, no', async () => {
    const slow = later();
    answer = slow.answer;
    const asking = ask();
    expect(tab.isOldChat(drawn(1))).toBe(true);
    slow.give({ outcome: 'busy' });
    await asking;
    expect(tab.isOldChat(drawn(1))).toBe(false);
  });

  it('a second question on its way is waited for although the first has been answered', async () => {
    const [first, second] = [later(), later()];
    answer = first.answer;
    const one = ask();
    answer = second.answer;
    const two = ask();
    first.give({ outcome: 'busy' });
    await one;
    expect(tab.isOldChat(drawn(1))).toBe(true);
    second.give({ outcome: 'busy' });
    await two;
    expect(tab.isOldChat(drawn(1))).toBe(false);
  });

  it('once the chat has been read again the matter is closed, also where the question is no more (a changed link)', async () => {
    answer = says(started(2));
    await ask();
    answer = () => json({}, 500);
    await read();
    expect(tab.isOldChat(drawn(1)), 'a reading that failed closes nothing').toBe(true);
    answer = says(chatPage(1));
    await read();
    expect(tab.isOldChat(drawn(1))).toBe(false);
  });

  it('a question asked while the chat was being read is not forgotten by that reading', async () => {
    const slow = later();
    answer = slow.answer;
    const reading = read();
    await vi.waitFor(() => expect(ops()).toEqual(['page']));
    answer = says(started(3));
    await ask();
    slow.give(chatPage(1, 2));
    await reading;
    expect(tab.isOldChat(drawn(1, 2))).toBe(true);
  });
});

describe('a question of his that was not taken, and he could not be told', () => {
  const OTHER = 'cqareenfixture0000000002';
  const attempt = { id: REQUEST_ID, text: 'Remember the rack key', after: { day: DAY, turn: 1 } };
  /** What Sign out says to the page (lib/device-drafts.ts), and who listens for it. */
  let window: EventTarget;
  let listeners: number;
  beforeEach(() => {
    listeners = 0;
    window = new EventTarget();
    const [add, remove] = [window.addEventListener.bind(window), window.removeEventListener.bind(window)];
    vi.stubGlobal(
      'window',
      Object.assign(window, {
        location: { href: 'https://crm.test/qareen' },
        addEventListener: (...a: Parameters<typeof add>) => (listeners++, add(...a)),
        removeEventListener: (...a: Parameters<typeof remove>) => (listeners--, remove(...a)),
      })
    );
  });

  it('is handed out once, to the man who wrote it', () => {
    expect(tab.takeUnheard(ME)).toBeNull();
    tab.keepUnheard(ME, attempt);
    expect(tab.takeUnheard(ME)).toEqual(attempt);
    expect(tab.takeUnheard(ME)).toBeNull();
  });

  it('is gone when another man opens the chat, and is not shown to him', () => {
    tab.keepUnheard(ME, attempt);
    expect(tab.takeUnheard(OTHER)).toBeNull();
    expect(tab.takeUnheard(ME)).toBeNull();
  });

  it('can be looked at while the chat is closed, by him alone, and goes on waiting', () => {
    expect(tab.unheardOf(ME)).toBeNull();
    tab.keepUnheard(ME, attempt);
    expect(tab.unheardOf(OTHER)).toBeNull();
    expect(tab.unheardOf(ME)).toEqual(attempt);
    expect(tab.takeUnheard(ME)).toEqual(attempt);
    expect(tab.unheardOf(ME)).toBeNull();
  });

  it('knows that he has tapped a question on his day since, taken or not: the chat will tell. Another man’s tap is none of his', async () => {
    tab.keepUnheard(ME, attempt);
    await tab.askQuestion(OTHER, { requestId: REQUEST_ID, quick: 'explain' });
    await tab.askQuestion(ME, { requestId: REQUEST_ID, text: 'His own words' });
    expect(tab.unheardOf(ME)).toEqual(attempt);
    answer = () => json({}, 500);
    await tab.askQuestion(ME, { requestId: REQUEST_ID, quick: 'explain' });
    expect(tab.takeUnheard(ME)).toEqual({ ...attempt, tapped: true });
  });

  it('is one text at most: the last one', () => {
    tab.keepUnheard(ME, attempt);
    tab.keepUnheard(ME, { ...attempt, text: 'Another one' });
    expect(tab.takeUnheard(ME)!.text).toBe('Another one');
    expect(tab.takeUnheard(ME)).toBeNull();
  });

  it('is gone at Sign out; and nothing listens for that while there is nothing to forget', () => {
    tab.keepUnheard(ME, attempt);
    tab.keepUnheard(ME, attempt);
    expect(listeners).toBe(1);
    announceSignOut();
    expect(listeners).toBe(0);
    expect(tab.takeUnheard(ME)).toBeNull();
    tab.keepUnheard(ME, attempt);
    tab.takeUnheard(ME);
    expect(listeners).toBe(0);
  });
});

describe('the language he picked', () => {
  it('is asked of the server, and a tap that failed changes nothing', async () => {
    const kept = {};
    tab.noteShown(kept);
    answer = () => json({}, 500);
    expect(await tab.pickLanguage(ME, 'ar')).toEqual({ kind: 'failed' });
    expect(ops()).toEqual(['lang']);
    expect(bodyOf(sent[0]!)).toEqual({ to: 'ar', account: ME });
    expect(tab.langOf(kept, 'en')).toBe('en');
  });

  it('is that of every page this tab has kept; a page the server has just drawn knows better', async () => {
    const kept = {};
    tab.noteShown(kept);
    expect(tab.langOf(kept, 'en')).toBe('en');
    answer = says(null);
    expect(await tab.pickLanguage(ME, 'ar')).toEqual({ kind: 'answered', body: null });
    expect(tab.langOf(kept, 'en')).toBe('ar');
    expect(tab.langOf({}, 'en')).toBe('en');
    await tab.pickLanguage(ME, 'en');
    expect(tab.langOf(kept, 'ar')).toBe('en');
  });
});
