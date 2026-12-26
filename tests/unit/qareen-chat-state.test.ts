// @vitest-environment node
/**
 * Qareen (2026-12): the rules of the chat (lib/qareen/chat-state.ts), without a screen and without a
 * network. What they promise a salesman who writes in a van with one bar of signal:
 *
 *   - a question is never asked twice and never lost. The id of a send that got no answer stays with
 *     its words, and the chat is read again: it tells whether the question arrived;
 *   - his words are never taken from him, and an answer he has read is never taken back;
 *   - a question that is open on the screen is asked about, and there is no box beside it;
 *   - nothing is sent from a page that may be out of date: one that Next kept, one of yesterday;
 *   - it always goes on: whatever happens, he can write, or he is told why he cannot.
 *
 * Every question and answer here is made up.
 */
import { describe, expect, it } from 'vitest';
import type { Lost } from '@/lib/qareen/browser';
import {
  STOP_AFTER_MS,
  type Attempt,
  boxOff,
  boxShown,
  chat,
  closedLine,
  idToSend,
  notSent,
  onItsWay,
  startChat,
  type ChatEvent,
  type ChatState,
} from '@/lib/qareen/chat-state';
import type { AskAnswer, ChatPage, ClosedStatus, Turn } from '@/lib/qareen/schema';

const DAY = '2031-03-04';
const EVE = '2031-03-03';

const turn = (n: number, change: Partial<Turn> = {}): Turn => ({
  day: DAY,
  turn: n,
  question: `Question ${n}`,
  questionDir: 'ltr',
  state: 'answered',
  answer: `Answer ${n}`,
  answerDir: 'ltr',
  answerCode: null,
  beforeCorrection: false,
  ...change,
});
/** A turn whose answer is still being written. */
const open = (n: number, question = `Question ${n}`): Turn => turn(n, { state: 'pending', answer: null, question });
const newest = (messages: Turn[], change: Partial<ChatPage> = {}): ChatPage => ({
  status: 'ready',
  today: DAY,
  messages,
  nextBefore: null,
  available: true,
  left: 9,
  maxChars: 500,
  pending: null,
  retry: null,
  quickQuestions: [{ id: 'explain', label: 'Why is that?' }],
  dataTo: null,
  ...change,
});
/** What a page says of the turn that is being answered: which one, and how long ago it was sent. */
const waitingFor = (n: number, ageMs: number) => ({ pending: { day: DAY, turn: n, ageMs } });

type Page = Extract<ChatEvent, { type: 'page' }>['page'];
const page = (messages: Turn[], change: Partial<ChatPage> = {}): Page => ({ state: 'answered', body: newest(messages, change) });
const comes = (p: Page, now = 0): ChatEvent => ({ type: 'page', page: p, now });
const typed = (text: string): ChatEvent => ({ type: 'typed', text });
const send = (id = 'id-1'): ChatEvent => ({ type: 'send', id });
const tap = (question = 'Why is that?'): ChatEvent => ({ type: 'tap', question });
const answer = (body: AskAnswer, sentAt = 1_000): ChatEvent => ({ type: 'asked', reply: { kind: 'answered', body }, sentAt });
const started = (n = 2, day = DAY): ChatEvent => answer({ outcome: 'started', day, turn: n });
const noAnswer = (kind: Lost = 'failed', sentAt = 0): ChatEvent => ({ type: 'asked', reply: { kind }, sentAt });
/** The same, and his phone says that it has no signal, or that it has one. */
const lostWhile = (noSignal: boolean): ChatEvent => ({ type: 'asked', reply: { kind: 'failed' }, sentAt: 0, noSignal });
const closed = (t: Turn): ChatEvent => ({ type: 'closed', turn: { ...t, pollAfterMs: null } });
const checked = (t: Turn | null): ChatEvent => ({ type: 'checked', turn: t && { ...t, pollAfterMs: null } });
const turnedAway = (why: 'signed_out' | 'other_account', his: boolean, place?: 'notice' | 'earlier'): ChatEvent => ({ type: 'turned_away', why, his, place });

const after = (s: ChatState, ...events: ChatEvent[]): ChatState => events.reduce(chat, s);
/** His chat of this morning: one turn, and he may write. */
const opened = (change: Partial<ChatPage> = {}, messages = [turn(1)]) => startChat(page(messages, change), 0);
/** He wrote this and pressed Send, under the id id-1. */
const sending = (words: string, s = opened()) => after(s, typed(words), send());
const mayWrite = (s: ChatState) => boxShown(s) && !boxOff(s);
/** The id his words would go out under now: 'new' when they need one of their own. */
const id = (s: ChatState) => idToSend(s, () => 'new');
const numbers = (s: ChatState) => s.turns.map((t) => t.turn);

describe('the first page', () => {
  it('shows his turns, how far his figures run, the box and the questions to tap', () => {
    const s = opened({ dataTo: EVE, maxChars: 400 });
    expect(s).toMatchObject({ screen: 'shown', today: DAY, dataTo: EVE, maxChars: 400, text: '', notice: null, leave: false, refresh: 0 });
    expect(s.quickQuestions).toEqual([{ id: 'explain', label: 'Why is that?' }]);
    expect(numbers(s)).toEqual([1]);
    expect(mayWrite(s)).toBe(true);
    expect(closedLine(s)).toBeNull();
  });

  it.each<[string, Partial<ChatPage>, ReturnType<typeof closedLine>]>([
    ['his page is not made yet', { status: 'not_ready', available: false }, 'chat.closedNotReady'],
    ['his day off', { status: 'no_page_today', available: false }, 'chat.closedDayOff'],
    ['no question left', { left: 0 }, 'notice.limit'],
    ['the chat rests', { available: false }, 'notice.rest'],
    ['the chat rests and no question is left', { available: false, left: 0 }, 'notice.limit'],
  ])('%s: no box, the turns stay to be read, and one line says why', (_name, change, line) => {
    const s = opened(change);
    expect(boxShown(s)).toBe(false);
    expect(closedLine(s)).toBe(line);
    expect(numbers(s)).toEqual([1]);
  });

  it('nobody to talk to, or nothing for him: a card and no box', () => {
    const status: ClosedStatus = 'not_linked';
    for (const [p, screen] of [
      [{ state: 'unreachable' }, 'unreachable'],
      [{ state: 'not_connected' }, 'not_connected'],
      [{ state: 'answered', body: { status } }, 'not_linked'],
    ] as Array<[Page, ChatState['screen']]>) {
      const s = startChat(p, 0);
      expect(s.screen).toBe(screen);
      expect(boxShown(s), screen).toBe(false);
      expect(closedLine(s), screen).toBeNull();
    }
  });
});

describe('a question that is still being answered when he opens the chat', () => {
  const at = (ageMs: number) => startChat(page([turn(1), open(2)], waitingFor(2, ageMs)), 5_000);

  it('39 seconds after it was sent it is waited for, for one second more', () => {
    const s = at(39_000);
    expect(s.phase).toEqual({ at: 'writing', day: DAY, turn: 2, until: 6_000 });
    expect(boxShown(s)).toBe(false);
    expect(closedLine(s)).toBeNull();
  });

  it.each([40_000, 41_000])('%i ms after it was sent he is asked to tap', (ageMs) => {
    expect(at(ageMs).phase).toEqual({ at: 'stalled', day: DAY, turn: 2, checking: false });
    expect(boxShown(at(ageMs))).toBe(false);
  });

  it('the page was read in the moment its answer was being finished: still open in the list, and named as open no more. It is asked about all the same', () => {
    const s = startChat(page([turn(1), open(2)]), 5_000);
    expect(s.phase).toEqual({ at: 'writing', day: DAY, turn: 2, until: 45_000 });
    expect(boxShown(s)).toBe(false);
  });
});

describe('Send', () => {
  it('shows his question at once and keeps his words; nothing else can be sent meanwhile', () => {
    const s = sending(' How much? ');
    expect(s.phase).toEqual({ at: 'sending', how: 'box', question: 'How much?' });
    expect(onItsWay(s)).toBe('How much?');
    expect(s.text).toBe(' How much? ');
    expect(boxShown(s)).toBe(true);
    expect(boxOff(s)).toBe(true);
    expect(chat(s, send('id-2'))).toBe(s);
    expect(chat(s, tap())).toBe(s);
  });

  it('shows words that he asked before, and that were answered, as asked once more', () => {
    expect(onItsWay(sending('How much?', opened({}, [turn(1, { question: 'How much?' })])))).toBe('How much?');
  });

  it('does nothing with an empty box, or without one', () => {
    for (const s of [opened(), after(opened(), typed(' \n ')), after(opened({ left: 0 }), typed('x')), after(opened({ status: 'not_ready' }), typed('x'))]) {
      expect(chat(s, send())).toBe(s);
    }
    const full = opened({ left: 0 });
    expect(chat(full, tap())).toBe(full);
  });

  it('takes the last notice off', () => {
    const s = after(sending('x'), noAnswer());
    expect(s.notice).toBe('sendFailed');
    expect(chat(s, send()).notice).toBeNull();
    expect(chat(s, tap()).notice).toBeNull();
  });

  it.each<[Lost, ChatState['notice']]>([
    ['failed', 'sendFailed'],
    ['unreachable', 'sendFailed'],
    ['signed_out', 'signedOut'],
  ])('no answer (%s): the words stay, and so does their id, so the next tap cannot ask twice', (kind, notice) => {
    const s = after(sending(' How much? '), noAnswer(kind));
    expect(s).toMatchObject({ text: ' How much? ', notice, phase: { at: 'open' }, leave: false });
    expect(mayWrite(s)).toBe(true);
    expect(onItsWay(s)).toBeNull();
    expect(id(s)).toBe('id-1');
    expect(id(after(s, typed('How much?')))).toBe('id-1');
    expect(id(after(s, typed('How many?')))).toBe('new');
    // Changed, and changed back.
    expect(id(after(s, typed('x'), typed('How much?')))).toBe('id-1');
  });

  it.each<AskAnswer['outcome']>(['busy', 'limited', 'allowance', 'resting', 'too_long', 'empty'])(
    'any answer spends the id, %s too: the engine has dealt with it. The words stay',
    (outcome) => {
      const s = after(sending(' How much? '), answer({ outcome } as AskAnswer));
      expect(s.text).toBe(' How much? ');
      expect(id(s)).toBe('new');
      expect(s.phase).toEqual({ at: 'open' });
    }
  );
});

describe('what the engine makes of a question', () => {
  it('started: the box is empty and gone, the question stands there, and its answer is waited for, 40 seconds from the send', () => {
    const s = after(sending(' How much? '), started());
    expect(s.text).toBe('');
    expect(s.phase).toEqual({ at: 'writing', day: DAY, turn: 2, until: 1_000 + STOP_AFTER_MS });
    expect(STOP_AFTER_MS).toBe(40_000);
    expect(s.turns.at(-1)).toMatchObject({ day: DAY, turn: 2, question: 'How much?', state: 'pending', answer: null });
    expect(boxShown(s)).toBe(false);
    expect(onItsWay(s)).toBeNull();
  });

  it.each(['limited', 'allowance'] as const)('%s: the box goes and says why; tomorrow it is back with his words', (outcome) => {
    const s = after(sending('How much?'), answer({ outcome }));
    expect(boxShown(s)).toBe(false);
    expect(closedLine(s)).toBe('notice.limit');
    const tomorrow = after(s, comes(page([turn(1)], { left: 30 })));
    expect(mayWrite(tomorrow)).toBe(true);
    expect(tomorrow.text).toBe('How much?');
  });

  it('resting, or too long: said, and he can go on', () => {
    expect(after(sending('x'), answer({ outcome: 'resting' }))).toMatchObject({ notice: 'rest', text: 'x' });
    expect(after(sending('x'), answer({ outcome: 'too_long' }))).toMatchObject({ notice: 'long', text: 'x' });
  });

  it('too many questions at this moment: that others are asking, never that the chat is resting', () => {
    const full = after(sending('x'), answer({ outcome: 'resting', soon: true }));
    expect(full).toMatchObject({ notice: 'others', text: 'x' });
    expect(mayWrite(full)).toBe(true);
    // Not said any more once the page is read again: his words still stand in the box.
    expect(after(full, comes(page([turn(1)])))).toMatchObject({ text: 'x', notice: 'sendFailed' });
  });

  it('resting is not said any more once a page has a box again: then it is that his words were not sent', () => {
    const rests = after(sending('How much?'), answer({ outcome: 'resting' }), comes(page([turn(1)], { available: false })));
    expect(closedLine(rests)).toBe('notice.rest');
    expect(after(rests, comes(page([turn(1)])))).toMatchObject({ text: 'How much?', notice: 'sendFailed' });
    // A one-tap question leaves nothing in the box.
    expect(after(opened(), tap(), answer({ outcome: 'resting' }), comes(page([turn(1)]))).notice).toBeNull();
  });

  it.each<[string, AskAnswer]>([
    ['no question is left', { outcome: 'limited' }],
    ['his page is not ready', { outcome: 'not_ready', status: 'not_ready' }],
  ])('refused because %s: once there is a box again his words are in it, he reads that they were not sent, and they go out under a new id', (_why, body) => {
    const s = after(sending('How much?'), answer(body));
    expect(boxShown(s)).toBe(false);
    const later = after(s, comes(page([turn(1)])));
    expect(later).toMatchObject({ text: 'How much?', notice: 'sendFailed' });
    expect([mayWrite(later), id(later)]).toEqual([true, 'new']);
    // Somebody else's question that is being answered says nothing about them; those very words do.
    const other = after(s, comes(page([turn(1), open(2)], waitingFor(2, 500))), closed(turn(2)));
    expect(other).toMatchObject({ text: 'How much?', notice: 'sendFailed' });
    expect(after(s, comes(page([turn(1), turn(2, { question: 'How much?' })])))).toMatchObject({ text: '', notice: null, attempt: null });
  });

  it.each([
    ['not_ready', 'chat.closedNotReady'],
    ['no_page_today', 'chat.closedDayOff'],
    ['ready', 'chat.closedNotReady'],
  ] as const)('no page to ask about (%s): the day has turned under an open page, so it is read again', (status, line) => {
    const s = after(sending('How much?'), answer({ outcome: 'not_ready', status }));
    expect(closedLine(s)).toBe(line);
    expect(s.refresh).toBe(1);
    expect(s.text).toBe('How much?');
  });

  it('nothing for him any more: the card, and his words are kept', () => {
    const s = after(sending('How much?'), answer({ outcome: 'not_ready', status: 'switched_off' }));
    expect(s.screen).toBe('switched_off');
    expect(s.text).toBe('How much?');
  });

  it('not connected: said, and the words stay', () => {
    expect(after(sending('How much?'), noAnswer('not_connected'))).toMatchObject({ notice: 'notConnected', text: 'How much?' });
  });

  it('an answer that comes when nothing is on its way changes nothing', () => {
    const s = opened();
    expect(chat(s, started())).toBe(s);
    expect(chat(s, noAnswer())).toBe(s);
  });
});

describe('a one-tap question', () => {
  const tapped = after(opened(), typed('my own words'), tap());

  it('is shown as his question, and leaves the words in the box alone', () => {
    expect(onItsWay(tapped)).toBe('Why is that?');
    expect(tapped.text).toBe('my own words');
    expect(boxOff(tapped)).toBe(true);
    expect(after(tapped, started())).toMatchObject({ text: 'my own words', phase: { at: 'writing', turn: 2 } });
  });

  it('without an answer: said without speaking of words in a box', () => {
    expect(after(tapped, noAnswer())).toMatchObject({ notice: 'tapFailed', text: 'my own words' });
  });

  it('does not spend the id of words that had no answer', () => {
    const s = after(sending('hello'), noAnswer(), tap(), answer({ outcome: 'busy' }));
    expect(s.text).toBe('hello');
    expect(id(s)).toBe('id-1');
  });
});

describe('the answer', () => {
  const writing = after(sending('How much?'), started());

  it('takes the place of "writing", the box comes back, and the chat is read again: how many are left?', () => {
    const s = after(writing, closed(turn(2, { question: 'How much?', answer: 'Sixty.' })));
    expect(s.turns.map((t) => t.answer)).toEqual(['Answer 1', 'Sixty.']);
    expect(mayWrite(s)).toBe(true);
    expect(s.refresh).toBe(writing.refresh + 1);
  });

  it('is not taken back by a page that was drawn a moment earlier', () => {
    const s = after(writing, closed(turn(2, { question: 'How much?', answer: 'Sixty.' })));
    const late = after(s, comes(page([turn(1), open(2, 'How much?')], waitingFor(2, 100))));
    expect(late.turns[1]).toMatchObject({ state: 'answered', answer: 'Sixty.' });
    expect(late.phase).toEqual({ at: 'open' });
    expect(mayWrite(late)).toBe(true);
  });

  it('to another turn that comes late opens nothing: he still waits for his own', () => {
    const s = after(writing, closed(turn(1, { answer: 'again' })));
    expect(s.turns[0]!.answer).toBe('again');
    expect(s.phase).toEqual(writing.phase);
    expect(s.refresh).toBe(writing.refresh);
  });

  it('goes to the turn of its own day: the numbers begin anew each day', () => {
    const s = after(opened({}, [turn(2, { day: EVE })]), typed('How much?'), send(), started(2));
    expect(s.turns.map((t) => `${t.day}.${t.turn} ${t.state}`)).toEqual([`${EVE}.2 answered`, `${DAY}.2 pending`]);
    expect(after(s, closed(turn(2, { answer: 'Sixty.' }))).turns.map((t) => t.answer)).toEqual(['Answer 2', 'Sixty.']);
  });

  it('is put at the end when the page that named the question had not listed it yet', () => {
    const named = startChat(page([turn(1)], waitingFor(2, 1_000)), 0);
    expect(named.phase).toMatchObject({ at: 'writing', turn: 2 });
    expect(numbers(after(named, closed(turn(2))))).toEqual([1, 2]);
  });
});

describe('no answer within 40 seconds', () => {
  const writing = after(sending('How much?'), started());
  const stalled = chat(writing, { type: 'time_up' });

  it('he is asked to tap; the box stays away while the question is open', () => {
    expect(stalled.phase).toEqual({ at: 'stalled', day: DAY, turn: 2, checking: false });
    expect(boxShown(stalled)).toBe(false);
    expect(closedLine(stalled)).toBeNull();
  });

  it('a tap looks once; still nothing, or no answer to the look: the button is back and the chat is read again', () => {
    const checking = chat(stalled, { type: 'check' });
    expect(checking.phase).toMatchObject({ at: 'stalled', checking: true });
    for (const found of [open(2, 'How much?'), null]) {
      const s = after(checking, checked(found));
      expect(s.phase).toEqual(stalled.phase);
      expect(s.refresh).toBe(checking.refresh + 1);
    }
  });

  it('the look finds the answer: he can write again', () => {
    const s = after(stalled, { type: 'check' }, checked(turn(2, { question: 'How much?' })));
    expect(mayWrite(s)).toBe(true);
    expect(s.turns[1]!.answer).toBe('Answer 2');
  });

  it('a clock or a tap that comes too late changes nothing', () => {
    const s = after(writing, closed(turn(2)));
    expect(chat(s, { type: 'time_up' })).toBe(s);
    expect(chat(s, { type: 'check' })).toBe(s);
    expect(chat(s, checked(null))).toBe(s);
  });

  it('the page read again says that it is being written after all: he is asked to tap all the same', () => {
    const s = after(stalled, { type: 'check' }, comes(page([turn(1), open(2, 'How much?')], waitingFor(2, 50_000)), 51_000));
    expect(s.phase).toEqual(stalled.phase);
  });
});

describe('his words after a failure', () => {
  const FAILED = turn(2, { state: 'failed', answer: null, answerCode: 'failed', question: 'How much?' });
  const writing = after(sending('How much?'), started());
  const failed = after(writing, comes(page([turn(1), FAILED], { retry: 'How much?' })));

  it('are put back into the empty box', () => {
    expect(failed.text).toBe('How much?');
    expect(mayWrite(failed)).toBe(true);
  });

  it('once: what he has emptied stays empty', () => {
    expect(after(failed, typed(''), comes(page([turn(1), FAILED], { retry: 'How much?' }))).text).toBe('');
  });

  it('and once more when the same words fail again', () => {
    const again = page([turn(1), FAILED, { ...FAILED, turn: 3 }], { retry: 'How much?' });
    expect(after(failed, typed(''), comes(again)).text).toBe('How much?');
  });

  it('not by a page that was drawn before he sent them again: they are being answered', () => {
    const asked = after(failed, send('id-2'), started(3));
    const late = after(asked, comes(page([turn(1), FAILED], { retry: 'How much?' })));
    expect(late).toMatchObject({ text: '', phase: { at: 'writing', turn: 3 } });
    // Should that one fail as well, they are put back once more.
    expect(after(late, comes(page([turn(1), FAILED, { ...FAILED, turn: 3 }], { retry: 'How much?' }))).text).toBe('How much?');
  });

  it('never over words of his own', () => {
    expect(after(opened(), typed('something new'), comes(page([turn(1), FAILED], { retry: 'How much?' }))).text).toBe('something new');
  });
});

describe('"I am still answering your last question"', () => {
  const busy = after(sending('How much?'), answer({ outcome: 'busy' }));

  it('is said, his words stay, and the chat is read again', () => {
    expect(busy).toMatchObject({ notice: 'busy', text: 'How much?', refresh: 1 });
  });

  it('the turn that page names is waited for; then the box with his words, and that they were not sent', () => {
    const waits = after(busy, comes(page([turn(1), open(2)], waitingFor(2, 10_000)), 7));
    expect(waits.phase).toEqual({ at: 'writing', day: DAY, turn: 2, until: 30_007 });
    expect(waits.notice).toBe('busy');
    expect(boxShown(waits)).toBe(false);
    const s = after(waits, closed(turn(2)));
    // "A moment, please" is over, and nobody has asked it for him.
    expect(s).toMatchObject({ text: 'How much?', notice: 'sendFailed' });
    expect(mayWrite(s)).toBe(true);
    // Unless he has written something else meanwhile, or had only tapped.
    expect(after(busy, typed('Another one'), comes(page([turn(1), turn(2)]))).notice).toBeNull();
    expect(after(opened(), tap(), answer({ outcome: 'busy' }), comes(page([turn(1), turn(2)]))).notice).toBeNull();
  });

  it('that page names none any more: nothing says busy over an open box', () => {
    const s = after(busy, comes(page([turn(1), turn(2)])));
    expect(s).toMatchObject({ text: 'How much?', notice: 'sendFailed' });
    expect(mayWrite(s)).toBe(true);
  });
});

describe('a question the engine had already (replay)', () => {
  it('and has answered: there is nothing to wait for, and it stands there once', () => {
    const s = after(sending('How much?'), answer({ outcome: 'replay', day: DAY, turn: 1 }));
    expect(s).toMatchObject({ phase: { at: 'open' }, text: '', refresh: 1 });
    expect(numbers(s)).toEqual([1]);
  });

  it('from the evening before: it is waited for under its own day', () => {
    const s = after(sending('How much?'), answer({ outcome: 'replay', day: EVE, turn: 7 }));
    expect(s.phase).toMatchObject({ at: 'writing', day: EVE, turn: 7 });
  });

  it('that already stands there as being written stands there once', () => {
    const s = after(sending('How much?'), comes(page([turn(1), open(2, 'How much?')], waitingFor(2, 100))), answer({ outcome: 'replay', day: DAY, turn: 2 }));
    expect(numbers(s)).toEqual([1, 2]);
    expect(s.phase).toMatchObject({ at: 'writing', turn: 2 });
  });
});

describe('earlier messages', () => {
  const start = opened({ nextBefore: `${DAY}.5` }, [turn(5), turn(6)]);
  const older = newest([turn(3), turn(4)], { nextBefore: `${DAY}.3` });
  const loaded = after(start, { type: 'earlier' }, { type: 'earlier_came', page: older });

  it('come on top, and the place to go on from moves with them', () => {
    expect(chat(start, { type: 'earlier' }).earlier).toBe('loading');
    expect(numbers(loaded)).toEqual([3, 4, 5, 6]);
    expect(loaded).toMatchObject({ earlier: 'idle', nextBefore: `${DAY}.3` });
  });

  it('that stand there already do not come twice', () => {
    const overlapping = newest([turn(9, { day: EVE }), turn(4), turn(5)], { nextBefore: null });
    expect(chat(start, { type: 'earlier_came', page: overlapping }).turns.map((t) => `${t.day}.${t.turn}`)).toEqual([
      `${EVE}.9`,
      `${DAY}.4`,
      `${DAY}.5`,
      `${DAY}.6`,
    ]);
  });

  it('that do not come: said, and what stands there stays', () => {
    const s = after(start, { type: 'earlier' }, { type: 'earlier_came', page: null });
    expect(s.earlier).toBe('failed');
    expect(numbers(s)).toEqual([5, 6]);
    expect(s.nextBefore).toBe(`${DAY}.5`);
  });

  it('stay when the chat is read again, and so does their place', () => {
    const s = after(loaded, comes(page([turn(5), turn(6), turn(7)], { nextBefore: `${DAY}.5` })));
    expect(numbers(s)).toEqual([3, 4, 5, 6, 7]);
    expect(s.nextBefore).toBe(`${DAY}.3`);
  });

  it('go when his account was linked anew: that chat starts empty', () => {
    expect(numbers(after(loaded, comes(page([]))))).toEqual([]);
    // Nor do they stay above somebody's turns that only have the same numbers.
    const others = page([turn(5, { question: 'Of the new link' }), turn(6, { question: 'Of the new link too' })], { nextBefore: `${DAY}.5` });
    expect(numbers(after(loaded, comes(others)))).toEqual([5, 6]);
  });

  it('go when forty new turns lie between: no hole in the history', () => {
    const s = after(loaded, comes(page([turn(60), turn(61)], { nextBefore: `${DAY}.60` })));
    expect(numbers(s)).toEqual([60, 61]);
    expect(s.nextBefore).toBe(`${DAY}.60`);
  });

  it('go when the engine says that there are none before this page', () => {
    expect(numbers(after(loaded, comes(page([turn(5), turn(6)]))))).toEqual([5, 6]);
  });
});

describe('a page that comes while he waits', () => {
  const writing = after(sending('How much?'), started());

  it('and does not know his question was drawn a moment before it: the question stays', () => {
    const s = after(writing, comes(page([turn(1)])));
    expect(numbers(s)).toEqual([1, 2]);
    expect(s.phase).toEqual(writing.phase);
  });

  it('and knows it never makes the 40 seconds longer; it may make them shorter', () => {
    const younger = after(writing, comes(page([turn(1), open(2, 'How much?')], waitingFor(2, 0)), 20_000));
    expect(younger.phase).toEqual(writing.phase);
    const older = after(writing, comes(page([turn(1), open(2, 'How much?')], waitingFor(2, 25_000)), 20_000));
    expect(older.phase).toMatchObject({ at: 'writing', until: 35_000 });
  });

  it('and holds the answer: he can write again', () => {
    const s = after(writing, comes(page([turn(1), turn(2, { question: 'How much?' })])));
    expect(mayWrite(s)).toBe(true);
  });

  it('and still lists his question as open, but names none: he goes on waiting, for its answer is there in a moment', () => {
    const s = after(writing, comes(page([turn(1), open(2, 'How much?')]), 20_000));
    expect(s.phase).toEqual(writing.phase);
    expect(boxShown(s)).toBe(false);
    expect(after(s, closed(turn(2, { question: 'How much?' }))).turns[1]!.answer).toBe('Answer 2');
  });

  it('while a send is on its way leaves that send alone', () => {
    const s = after(sending('How much?'), noAnswer(), send(), comes(page([turn(1), turn(2, { question: 'How much?' })])));
    expect(s.phase).toMatchObject({ at: 'sending' });
    expect(s).toMatchObject({ text: 'How much?', attempt: { id: 'id-1', text: 'How much?' } });
  });
});

describe('his sign-in has ended', () => {
  const once = after(sending('a long question'), noAnswer('signed_out'));

  it('with words in the box: the first time they stay, the second time in a row leads to the sign-in', () => {
    expect(once).toMatchObject({ leave: false, text: 'a long question', notice: 'signedOut' });
    expect(after(once, send(), noAnswer('signed_out')).leave).toBe(true);
  });

  /** Where the state says it: under the chat, at "Show earlier messages", where the chat is held shut. */
  const saidAt = (s: ChatState) => (['notice', 'earlier', 'old'] as const).filter((at) => s[at] === 'signedOut');
  const typing = after(opened(), typed('my own words'));
  const stalled = after(typing, tap(), started(), { type: 'time_up' });
  const night = after(typing, { type: 'again', turned: true });
  it.each<[what: string, before: ChatState, event: ChatEvent, at: ReturnType<typeof saidAt>]>([
    ['he sends his words', sending('my own words'), noAnswer('signed_out'), ['notice']],
    ['he taps a question', after(typing, tap()), noAnswer('signed_out'), ['notice']],
    ['he looks for an answer again', after(stalled, { type: 'check' }), turnedAway('signed_out', true, 'notice'), ['notice']],
    ['he asks for older messages', after(typing, { type: 'earlier' }), turnedAway('signed_out', true, 'earlier'), ['earlier']],
    ['the same in a chat that is held shut', after(night, { type: 'not_read' }, { type: 'earlier' }), turnedAway('signed_out', true, 'earlier'), ['earlier']],
    ['he looks for an answer again in one', after(stalled, { type: 'again', turned: true }, { type: 'not_read' }, { type: 'check' }), turnedAway('signed_out', true, 'notice'), ['notice']],
    ['the chat has to be read first, and he waits for it', night, turnedAway('signed_out', true), ['old']],
    ['he changes the language: that is said beside it', typing, turnedAway('signed_out', true), []],
    ['the same while the chat is held shut: it is said there', night, turnedAway('signed_out', true), ['old']],
    ['a poll of our own', after(typing, tap(), started()), turnedAway('signed_out', false, 'notice'), []],
    ['a reading of our own', typing, turnedAway('signed_out', false), []],
    ['another man is signed in', typing, turnedAway('other_account', true, 'notice'), []],
    ['his words cannot be kept: he has none', after(opened(), tap()), noAnswer('signed_out'), []],
    ['nor the second time', after(once, send()), noAnswer('signed_out'), []],
  ])('is said where he acted, and only if he stays with his words: %s', (_what, before, event, at) => {
    const s = chat(before, event);
    expect(saidAt(s)).toEqual(at);
    expect(s.text).toBe(before.text);
    if (at.length > 0) expect(s.leave).toBe(false);
  });

  it('a poll or a reading of our own leaves the reason that he reads already', () => {
    for (const noSignal of [true, false]) {
      const shut = after(night, { type: 'not_read', noSignal });
      expect(chat(shut, turnedAway('signed_out', false)).old).toBe(shut.old);
    }
  });

  it.each<[string, ChatEvent, ChatState['notice']]>([
    ['he sends once more', send(), null],
    ['he taps a question', tap(), null],
    ['he asks for older messages', { type: 'earlier' }, 'sendFailed'],
    ['the chat has been read: he is signed in again', comes(page([turn(1)])), 'sendFailed'],
    ['and it had arrived', comes(page([turn(1), turn(2, { question: 'a long question' })])), null],
    ['the language has changed', { type: 'language' }, 'sendFailed'],
    ['the chat is read again before anything can be sent', { type: 'again', turned: true }, 'sendFailed'],
  ])('it goes, and that his words were not sent is said then if it is still so: %s', (_what, event, notice) => {
    expect(chat(once, event).notice).toBe(notice);
  });

  it('it goes with an answer too: to a look of his, or to a poll', () => {
    const looked = after(stalled, { type: 'check' }, turnedAway('signed_out', true, 'notice'), checked(null));
    expect(looked).toMatchObject({ notice: 'signedOut', leave: false });
    expect(chat(looked, { type: 'check' }).notice).toBeNull();
    expect(after(looked, closed(turn(2))).notice).toBeNull();
    // At "Show earlier messages" it goes with his next tap (below), or when the chat has been read.
    const older = after(typing, { type: 'earlier' }, turnedAway('signed_out', true, 'earlier'));
    expect(after(older, comes(page([turn(1)]))).earlier).toBe('idle');
    // Where the chat is held shut, also when older messages have come; it stays shut.
    const shut = after(night, turnedAway('signed_out', true));
    expect(shut.old).toBe('signedOut');
    const came = after(shut, { type: 'earlier' }, { type: 'earlier_came', page: newest([turn(9, { day: EVE })]) });
    expect([came.old, boxOff(came)]).toEqual(['told', true]);
  });

  it('led away, he finds the button for older messages free, should the browser hand him this page again', () => {
    const led = after(opened(), { type: 'earlier' }, turnedAway('signed_out', true, 'earlier'));
    expect(led).toMatchObject({ leave: true, earlier: 'idle' });
  });

  it('an answer in between, and it counts from the beginning', () => {
    const answered = after(once, send(), answer({ outcome: 'resting' }));
    expect(after(answered, send(), noAnswer('signed_out')).leave).toBe(false);
    const readAgain = after(once, comes(page([turn(1)])));
    expect(after(readAgain, send(), noAnswer('signed_out')).leave).toBe(false);
  });

  it('with an empty box there is nothing to keep: to the sign-in at once', () => {
    expect(after(opened(), tap(), noAnswer('signed_out')).leave).toBe(true);
    expect(after(opened(), typed('  '), turnedAway('signed_out', true)).leave).toBe(true);
    expect(after(sending('x'), started(), turnedAway('signed_out', false)).leave).toBe(true);
  });

  it('a poll or a reading of our own never takes his words, however often it is turned away', () => {
    const waits = after(opened(), typed('my own words'), tap(), started());
    const s = after(waits, turnedAway('signed_out', false), turnedAway('signed_out', false), turnedAway('signed_out', false));
    expect(s).toMatchObject({ leave: false, text: 'my own words' });
  });
});

describe('his phone says that it has no signal when something of his fails', () => {
  const typing = after(opened(), typed('my own words'));
  it.each<[what: string, before: ChatState, event: (noSignal: boolean) => ChatEvent, at: 'notice' | 'earlier' | 'old', without: string]>([
    ['a one-tap question', after(typing, tap()), lostWhile, 'notice', 'tapFailed'],
    ['older messages', after(typing, { type: 'earlier' }), (noSignal) => ({ type: 'earlier_came', page: null, noSignal }), 'earlier', 'failed'],
    ['the chat that has to be read first', after(typing, { type: 'again', turned: true }), (noSignal) => ({ type: 'not_read', noSignal }), 'old', 'unread'],
  ])('%s: he reads it there; with a signal he does not', (_what, before, event, at, otherwise) => {
    expect(chat(before, event(true))[at]).toBe('noSignal');
    expect(chat(before, event(false))[at]).toBe(otherwise);
  });

  it('his own words are in the box, and that is what is said of them, with a signal or without', () => {
    for (const noSignal of [true, false]) expect(after(sending('How much?'), lostWhile(noSignal)).notice).toBe('sendFailed');
    expect(after(opened(), tap(), { ...noAnswer('not_connected'), noSignal: true } as ChatEvent).notice).toBe('notConnected');
  });

  it('it stays as it was noted: a reading that nobody waits for changes nothing', () => {
    const shut = after(typing, { type: 'again', turned: true }, { type: 'not_read', noSignal: true });
    expect(chat(shut, { type: 'not_read', noSignal: false })).toBe(shut);
    const unread = after(typing, { type: 'again', turned: true }, { type: 'not_read', noSignal: false });
    expect(chat(unread, { type: 'not_read', noSignal: true })).toBe(unread);
    expect(chat(typing, { type: 'not_read', noSignal: true })).toBe(typing);
  });

  it('a phone can be wrong: nothing but those words depends on it', () => {
    const there = turn(2, { question: 'Why is that?' });
    /** The rest of the state, with the ordinary words in their place. */
    const but = (s: ChatState) => ({
      ...s,
      notice: s.notice === 'noSignal' ? 'tapFailed' : s.notice,
      earlier: s.earlier === 'noSignal' ? 'failed' : s.earlier,
      old: s.old === 'noSignal' ? 'unread' : s.old,
    });
    const stories: Array<(noSignal: boolean) => ChatEvent[]> = [
      (noSignal) => [tap(), lostWhile(noSignal), comes(page([turn(1)])), tap(), started()],
      // The question had arrived all the same.
      (noSignal) => [tap(), lostWhile(noSignal), comes(page([turn(1), there]))],
      (noSignal) => [tap(), lostWhile(noSignal), comes(page([turn(1), open(2, 'Why is that?')], waitingFor(2, 100)))],
      (noSignal) => [typed('How much?'), send(), lostWhile(noSignal), send(), lostWhile(noSignal), comes(page([turn(1)]))],
      (noSignal) => [{ type: 'earlier' }, { type: 'earlier_came', page: null, noSignal }, comes(page([turn(1)])), { type: 'earlier' }],
      (noSignal) => [{ type: 'again', turned: true }, { type: 'not_read', noSignal }, { type: 'reread' }, { type: 'again', turned: false }],
      (noSignal) => [tap(), lostWhile(noSignal), { type: 'earlier' }, { type: 'language' }],
    ];
    let differed = 0;
    for (const story of stories) {
      let [a, b] = [opened(), opened()];
      for (const [i, event] of story(true).entries()) {
        a = chat(a, event);
        b = chat(b, story(false)[i]!);
        if (JSON.stringify(a) !== JSON.stringify(b)) differed += 1;
        expect(but(a), `${stories.indexOf(story)}, ${event.type}`).toEqual(b);
      }
    }
    expect(differed, 'the words did differ').toBeGreaterThan(5);
  });
});

describe('why something he tapped had no answer: one line, where he tapped last', () => {
  const typing = after(opened(), typed('my own words'));
  const stalled = after(typing, tap(), started(), { type: 'time_up' });
  const night = after(typing, { type: 'again', turned: true });
  const shut = after(night, { type: 'not_read' });
  const olderLost = (noSignal = false): ChatEvent => ({ type: 'earlier_came', page: null, noSignal });
  const olderCame: ChatEvent = { type: 'earlier_came', page: newest([turn(9, { day: EVE })]) };

  it.each<[what: string, before: ChatState, taps: ChatEvent]>([
    ['he sends', typing, send()],
    ['he taps a question', typing, tap()],
    ['he asks for older messages', typing, { type: 'earlier' }],
    ['he looks for an answer again', stalled, { type: 'check' }],
    ['he tries again to have the chat read', shut, { type: 'again', turned: false }],
    ['he has changed the language', typing, { type: 'language' }],
  ])('why an older tap had no answer goes with his next one, and from the state, wherever it stood: %s', (_what, before, taps) => {
    const own = taps.type === 'earlier' ? 'loading' : 'idle';
    for (const earlier of ['failed', 'noSignal', 'signedOut'] as const) {
      expect(chat({ ...before, earlier }, taps).earlier, earlier).toBe(own);
    }
    for (const notice of ['tapFailed', 'noSignal', 'signedOut'] as const) {
      expect(chat({ ...before, notice }, taps).notice, notice).toBeNull();
    }
    // Older messages that are still on their way go on coming.
    expect(chat({ ...before, earlier: 'loading' }, taps).earlier).toBe('loading');
  });

  it('nothing else takes it away: what the page does by itself, or a chat that has been read', () => {
    const older = after(typing, { type: 'earlier' }, olderLost(true));
    for (const event of [{ type: 'reread' }, { type: 'not_read' }, comes(page([turn(1)])), typed('more words')] as ChatEvent[]) {
      expect(chat(older, event).earlier, event.type).toBe('noSignal');
    }
  });

  it.each([true, false])('older messages do not come to a chat that is held shut (no signal: %s): it is said there, and no more at its end', (noSignal) => {
    const s = after(shut, { type: 'earlier' }, olderLost(noSignal));
    expect(s).toMatchObject({ earlier: noSignal ? 'noSignal' : 'failed', old: 'told' });
    expect(boxOff(s)).toBe(true);
    // Not while he tries once more either, nor when they come; "Try again" says it anew.
    expect(chat(s, { type: 'earlier' })).toMatchObject({ earlier: 'loading', old: 'told' });
    expect(after(s, { type: 'earlier' }, olderCame)).toMatchObject({ earlier: 'idle', old: 'told' });
    const again = after(s, { type: 'again', turned: false }, { type: 'not_read', noSignal });
    expect(again).toMatchObject({ earlier: 'idle', old: noSignal ? 'noSignal' : 'unread' });
    // Had they come at once, its end would go on saying why it is shut.
    expect(after(shut, { type: 'earlier' }, olderCame).old).toBe('unread');
  });

  it('two of them on their way at once: the newer one is told, whichever fails first', () => {
    const both = after(typing, { type: 'earlier' }, tap());
    const oneThenOther = after(both, lostWhile(true), olderLost(true));
    const otherThenOne = after(both, olderLost(true), lostWhile(true));
    for (const s of [oneThenOther, otherThenOne]) expect(s).toMatchObject({ notice: 'noSignal', earlier: 'idle' });
  });

  it('and then the chat, which he waits for, does not come either: that is not said a second time', () => {
    const older = after(typing, { type: 'earlier' }, { type: 'again', turned: true }, olderLost());
    expect(older).toMatchObject({ earlier: 'failed', old: 'reading' });
    expect(chat(older, { type: 'not_read' })).toMatchObject({ earlier: 'failed', old: 'told' });
    const asked = after(typing, tap(), { type: 'again', turned: true }, noAnswer(), { type: 'not_read' });
    expect(asked).toMatchObject({ notice: 'tapFailed', old: 'told' });
    // That his own words were not sent is something else: both are said.
    const sent = after(sending('How much?'), { type: 'again', turned: true }, noAnswer(), { type: 'not_read' });
    expect(sent).toMatchObject({ notice: 'sendFailed', old: 'unread' });
  });

  it('the chat closes over it: when it opens again only that his own words were not sent is said', () => {
    const rests = comes(page([turn(1)], { available: false }));
    const tapped = after(typing, tap(), noAnswer(), rests);
    expect(closedLine(tapped)).toBe('notice.rest');
    expect(after(tapped, comes(page([turn(1)]))).notice).toBeNull();
    const words = after(sending('How much?'), noAnswer(), tap(), noAnswer(), rests);
    expect(after(words, comes(page([turn(1)]))).notice).toBe('sendFailed');
  });
});

describe('somebody else is signed in on this phone', () => {
  it('his page goes at once, with words in the box or without', () => {
    const typing = after(opened(), typed('his own words'));
    expect(chat(typing, turnedAway('other_account', false)).leave).toBe(true);
    expect(after(sending('x'), noAnswer('other_account')).leave).toBe(true);
  });

  it('a page that was asked for before and comes late does not bring it back; reading it again decides anew (a document the browser had kept)', () => {
    const gone = chat(opened(), turnedAway('other_account', false));
    expect(after(gone, comes(page([turn(1)]))).leave).toBe(true);
    const back = chat(gone, { type: 'again', turned: false });
    expect(back.leave).toBe(false);
    expect(chat(back, turnedAway('other_account', true)).leave).toBe(true);
  });

  it('and nothing of his would stand among the other one’s turns', () => {
    const his = (n: number, day = DAY) => turn(n, { day, question: `His ${n}`, answer: `For him ${n}` });
    const loaded = after(startChat(page([his(1), his(2)], { nextBefore: `${DAY}.1` }), 0), {
      type: 'earlier_came',
      page: newest([his(5, '2031-03-02'), his(6, EVE)]),
    });
    const theirs = page([turn(1, { question: 'Theirs 1' }), open(2, 'Theirs 2')], { nextBefore: `${DAY}.1`, ...waitingFor(2, 10) });
    const s = after(loaded, comes(theirs));
    expect(s.turns.map((t) => [t.question, t.answer])).toEqual([
      ['Theirs 1', 'Answer 1'],
      ['Theirs 2', null],
    ]);
    expect(s.phase).toMatchObject({ at: 'writing', turn: 2 });
    expect(s.nextBefore).toBe(`${DAY}.1`);
  });
});

describe('the engine is gone while he reads', () => {
  it('nothing on his screen changes', () => {
    const s = after(opened(), typed('half a question'));
    expect(chat(s, comes({ state: 'unreachable' }))).toBe(s);
    expect(chat(s, comes({ state: 'not_connected' }))).toBe(s);
    expect(chat(s, { type: 'not_read' })).toBe(s);
  });

  it('a card that says so gives way to the next answer, whatever it is', () => {
    const card = startChat({ state: 'unreachable' }, 0);
    expect(after(card, comes({ state: 'not_connected' })).screen).toBe('not_connected');
    expect(mayWrite(after(card, comes(page([turn(1)]))))).toBe(true);
  });
});

describe('a page that came during a send, and the send then has no answer', () => {
  const during = (question: string) =>
    after(sending('How much?'), comes(page([turn(1), open(2, question)], waitingFor(2, 500)), 1_000));

  it('the page shows this very question: it did arrive. It is shown once, waited for, and the words are spent', () => {
    const s = during('How much?');
    expect(s.phase).toMatchObject({ at: 'sending' });
    expect(onItsWay(s)).toBeNull();
    expect(numbers(s)).toEqual([1, 2]);
    const f = after(s, noAnswer('failed', 500));
    expect(f).toMatchObject({ text: '', attempt: null, notice: null, phase: { at: 'writing', day: DAY, turn: 2, until: 40_500 } });
    expect(boxShown(f)).toBe(false);
  });

  it('the page shows another question: that one is waited for; his words and their id stay for afterwards', () => {
    const s = during('Another one');
    expect(onItsWay(s)).toBe('How much?');
    const f = after(s, noAnswer('failed', 500));
    expect(f).toMatchObject({ text: 'How much?', notice: 'busy', phase: { at: 'writing', turn: 2, until: 40_500 } });
    const later = after(f, closed(turn(2, { question: 'Another one' })));
    expect(mayWrite(later)).toBe(true);
    expect(later.notice).toBe('sendFailed');
    expect(id(later)).toBe('id-1');
  });

  it('a one-tap question is not taken for a typed one: it is waited for, and his words stay', () => {
    const s = after(opened(), typed('How much?'), tap('How much?'), comes(page([turn(1), open(2, 'How much?')], waitingFor(2, 500)), 1_000), noAnswer('failed', 500));
    expect(s).toMatchObject({ text: 'How much?', phase: { at: 'writing', turn: 2 } });
  });
});

describe('a send without an answer that had arrived after all', () => {
  const failed = after(sending(' How much? '), noAnswer());

  it('the chat is read again to find out; he may write meanwhile', () => {
    expect(failed.refresh).toBe(1);
    expect(mayWrite(failed)).toBe(true);
  });

  it('it is answered already: nothing says "could not send", and the words are not left to be sent twice', () => {
    const s = after(failed, comes(page([turn(1), turn(2, { question: 'How much?' })])));
    expect(s).toMatchObject({ notice: null, text: '', attempt: null, phase: { at: 'open' } });
    expect(numbers(s)).toEqual([1, 2]);
  });

  it('it is being answered: it is waited for', () => {
    const s = after(failed, comes(page([turn(1), open(2, 'How much?')], waitingFor(2, 16_000)), 50_000));
    expect(s).toMatchObject({ notice: null, text: '', phase: { at: 'writing', turn: 2, until: 74_000 } });
  });

  it('it is not there: everything stays, with its id', () => {
    const s = after(failed, comes(page([turn(1)])));
    expect(s).toMatchObject({ notice: 'sendFailed', text: ' How much? ' });
    expect(id(s)).toBe('id-1');
  });

  it('his very first question: it is the only turn there, and it is his', () => {
    const first = after(sending('How much?', opened({}, [])), noAnswer());
    expect(after(first, comes(page([turn(1, { question: 'How much?' })])))).toMatchObject({ notice: null, text: '' });
  });

  it('he had tried again meanwhile, and a page showed the answer during that second try: it did arrive all the same', () => {
    const there = page([turn(1), turn(2, { question: 'How much?' })]);
    const twice = after(failed, send(id(failed)), comes(there), noAnswer());
    expect(after(twice, comes(there))).toMatchObject({ notice: null, text: '', attempt: null });
    // Or while a one-tap question was on its way, and he tried again after that.
    const tapped = after(failed, tap(), comes(there), answer({ outcome: 'resting' }));
    const again = after(tapped, send(id(tapped)), noAnswer(), comes(there));
    expect(again).toMatchObject({ notice: null, text: '', attempt: null });
  });

  it('other words count from where the chat stands when they first go out, not from an earlier try', () => {
    const asked = page([turn(1), turn(2, { question: 'How many?' })]);
    const s = after(failed, comes(asked), typed('How many?'), send('id-2'), noAnswer(), comes(asked));
    expect(s).toMatchObject({ notice: 'sendFailed', text: 'How many?' });
  });

  it('the same words of this morning prove nothing', () => {
    const morning = turn(1, { question: 'How much?' });
    const s = after(sending('How much?', opened({}, [morning])), noAnswer(), comes(page([morning])));
    expect(s).toMatchObject({ notice: 'sendFailed', text: 'How much?' });
  });

  it('nor does another question that came meanwhile, from his other phone', () => {
    const s = after(failed, comes(page([turn(1), turn(2, { question: 'Another one' })])));
    expect(s).toMatchObject({ notice: 'sendFailed', text: ' How much? ' });
    expect(id(s)).toBe('id-1');
  });

  it('words he has changed meanwhile stay', () => {
    const s = after(failed, typed('Something else'), comes(page([turn(1), turn(2, { question: 'How much?' })])));
    expect(s).toMatchObject({ text: 'Something else', attempt: null, notice: null });
  });

  it('a one-tap question that had arrived: nothing says that it did not, whether it is being answered or has been', () => {
    // The engine writes that question out in its own words.
    const words = 'Why is my number down?';
    const s = after(opened(), tap(), noAnswer(), comes(page([turn(1), open(2, words)], waitingFor(2, 5_000))));
    expect(s).toMatchObject({ notice: null, phase: { at: 'writing', turn: 2 } });
    const answered = page([turn(1), turn(2, { question: words })]);
    expect(after(opened(), tap(), noAnswer(), comes(answered)).notice).toBeNull();
    // A page that brings nothing new proves nothing.
    expect(after(opened(), tap(), noAnswer(), comes(page([turn(1)]))).notice).toBe('tapFailed');
  });
});

describe('another question is still being answered, and its reply was lost', () => {
  // He tapped, no reply came; he sends words of his own, and only then a page shows the first one.
  const first = open(2, 'Why is that?');
  const both = after(
    opened(),
    tap(),
    noAnswer(),
    typed('his words'),
    send(),
    comes(page([turn(1), first], waitingFor(2, 500)), 1_000)
  );

  it.each<[string, AskAnswer, ChatState['notice']]>([
    ['busy', { outcome: 'busy' }, 'busy'],
    ['resting', { outcome: 'resting' }, 'rest'],
    ['too long', { outcome: 'too_long' }, 'long'],
    ['empty', { outcome: 'empty' }, null],
  ])('his words are not taken (%s): no open box beside "writing", and that question is asked about', (_what, body, notice) => {
    const s = after(both, answer(body, 500));
    expect(s).toMatchObject({ text: 'his words', notice, phase: { at: 'writing', day: DAY, turn: 2, until: 40_500 } });
    expect(boxShown(s)).toBe(false);
    // Its answer comes, and the box is back with his words.
    const later = after(s, closed(turn(2, { question: 'Why is that?' })));
    expect(later.text).toBe('his words');
    expect(mayWrite(later)).toBe(true);
  });

  it('his own is taken and answered, and the page after it is lost: the first one is asked about then', () => {
    const s = after(both, answer({ outcome: 'started', day: DAY, turn: 3 }, 500), closed(turn(3, { question: 'his words' })), { type: 'not_read' });
    expect(s.phase).toEqual({ at: 'writing', day: DAY, turn: 2, until: 40_500 });
    // Or he is asked to tap for it, if he had to for his own.
    const late = after(both, answer({ outcome: 'started', day: DAY, turn: 3 }, 500), { type: 'time_up' }, closed(turn(3, { question: 'his words' })));
    expect(late.phase).toEqual({ at: 'stalled', day: DAY, turn: 2, checking: false });
  });

  it('he has waited, and the page still lists it as open but names none: nobody is at work on it. It is let go, and he can write', () => {
    const listed = comes(page([turn(1), first]));
    const waited = after(both, answer({ outcome: 'busy' }, 500), { type: 'time_up' });
    const letGo = after(waited, listed);
    expect(letGo.phase).toEqual({ at: 'open' });
    expect(mayWrite(letGo)).toBe(true);
    expect(letGo.text).toBe('his words');
    // It does not go on "writing" beside the open box: nobody knows what became of it.
    expect(letGo.turns[1]).toMatchObject({ state: 'failed', answer: null, answerCode: 'unknown' });
    // The next page says the same, and he does not wait for it again; one with its answer is taken.
    expect(after(letGo, listed)).toMatchObject({ phase: { at: 'open' }, turns: letGo.turns });
    expect(after(letGo, comes(page([turn(1), turn(2)]))).turns[1]!.answer).toBe('Answer 2');
  });
});

describe('a question that was not taken after he had left the chat', () => {
  const ATTEMPT: Attempt = { id: 'id-9', text: 'Remember the rack key', after: { day: DAY, turn: 1 } };
  const unheard = (attempt = ATTEMPT): ChatEvent => ({ type: 'unheard', attempt });

  it('his words are in the box again, under their id, and he reads that they were not sent', () => {
    const s = after(opened(), unheard());
    expect(s).toMatchObject({ text: ATTEMPT.text, notice: 'sendFailed' });
    expect(id(s)).toBe('id-9');
    expect(mayWrite(s)).toBe(true);
    // As after any send without an answer: a later page may still show that it did arrive.
    expect(after(s, comes(page([turn(1), turn(2, { question: ATTEMPT.text })])))).toMatchObject({ text: '', notice: null, attempt: null });
  });

  it.each([
    ['answered', turn(2, { question: ATTEMPT.text })],
    ['being answered', open(2, ATTEMPT.text)],
    ['failed', turn(2, { question: ATTEMPT.text, state: 'failed', answer: null, answerCode: 'failed' })],
  ])('it did arrive (%s): nothing is said and nothing is put back', (_what, there) => {
    const s = opened({}, [turn(1), there]);
    expect(chat(s, unheard())).toBe(s);
  });

  it('the same words of this morning are not it; those of an empty chat are', () => {
    const s = opened({}, [turn(1, { question: ATTEMPT.text })]);
    expect(after(s, unheard()).text).toBe(ATTEMPT.text);
    expect(chat(s, unheard({ ...ATTEMPT, after: null }))).toBe(s);
  });

  it('what he has begun to write meanwhile stays, under them', () => {
    const s = after(opened(), typed('How much'), unheard());
    expect(s).toMatchObject({ text: `${ATTEMPT.text}\nHow much`, notice: 'sendFailed' });
    // Other words than those that were sent: an id of their own.
    expect(id(s)).toBe('new');
  });

  it('words that the engine had put back after an older failure give way, also when they are the very same', () => {
    const FAILED = turn(1, { question: 'How much?', state: 'failed', answer: null, answerCode: 'failed' });
    const s = opened({ retry: 'How much?' }, [FAILED]);
    expect(s.text).toBe('How much?');
    expect(after(s, unheard()).text).toBe(ATTEMPT.text);
    expect(after(s, unheard({ ...ATTEMPT, text: 'How much?' })).text).toBe('How much?');
  });

});

describe('a question that stays open for ever, though the engine takes one at a time', () => {
  it('with a later one under it, or among the earlier messages: nobody is at work on it, and it keeps the box from nobody', () => {
    for (const s of [
      opened({}, [open(1), turn(2)]),
      after(opened({ nextBefore: `${DAY}.5` }, [turn(5)]), { type: 'earlier_came', page: newest([open(1), turn(2)]) }),
    ]) {
      expect(s.turns[0]).toMatchObject({ state: 'failed', answerCode: 'unknown' });
      expect(mayWrite(s)).toBe(true);
      expect(mayWrite(after(s, comes(page([turn(5)], { nextBefore: `${DAY}.5` }))))).toBe(true);
    }
    // Not the one the page names, wherever it stands.
    const named = opened({ pending: { day: DAY, turn: 1, ageMs: 0 } }, [open(1), turn(2)]);
    expect(named.phase).toMatchObject({ at: 'writing', turn: 1 });
  });
});

describe('his last question was not sent, and the chat is closed: he is told under the reason why', () => {
  const SHUT: Partial<ChatPage> = { left: 0 };
  const WAITS: Attempt = { id: null, text: 'Remember the rack key', after: { day: DAY, turn: 1 } };
  const lost = after(sending('How much?'), noAnswer());
  const shuts = (messages = [turn(1)]) => comes(page(messages, SHUT));

  it.each<[why: string, s: ChatState, waits?: Attempt]>([
    ['none was left', after(sending('How much?'), answer({ outcome: 'limited' }))],
    ['his page is not ready', after(sending('How much?'), answer({ outcome: 'not_ready', status: 'not_ready' }))],
    ['it is his day off', after(sending('How much?'), answer({ outcome: 'not_ready', status: 'no_page_today' }))],
    ['no answer came, and then it closed', after(lost, shuts())],
    ['it rests', after(sending('How much?'), answer({ outcome: 'resting' }), comes(page([turn(1)], { available: false })))],
    ['it was too long, and then it closed', after(sending('How much?'), answer({ outcome: 'too_long' }), shuts())],
    ['Qareen was not connected, and then it closed', after(sending('How much?'), noAnswer('not_connected'), shuts())],
    ['another one was being answered, and that was the last', after(sending('How much?'), answer({ outcome: 'busy' }), comes(page([turn(1), open(2)], waitingFor(2, 100))), closed(turn(2)), shuts([turn(1), turn(2)]))],
    ['his sign-in had ended; he has signed in again, and it closed meanwhile', after(sending('How much?'), noAnswer('signed_out'), shuts())],
    ['a tap after it failed as well', after(lost, tap(), noAnswer(), shuts())],
    ['a question he tapped after it was not taken either: none was left', after(lost, tap(), answer({ outcome: 'limited' }))],
    ['he tapped one, had its answer, and sent the same words once more', after(lost, tap(), started(), closed(turn(2)), send(), answer({ outcome: 'limited' }))],
    ['the chat before this one could not tell him', opened(SHUT), WAITS],
    ['the same, and what he tapped on his day since was not taken either', opened(SHUT), { ...WAITS, tapped: true }],
  ])('%s', (_why, s, waits) => {
    expect(closedLine(s)).not.toBeNull();
    expect(notSent(s, waits ?? null)).toBe(true);
    // The box is back: it is said there, and this line goes.
    const later = after(s, comes(page(s.turns)));
    expect(boxShown(later)).toBe(true);
    expect(notSent(later, waits ?? null)).toBe(false);
  });

  it.each<[why: string, s: ChatState, waits?: Attempt]>([
    ['he has a box, and reads it there', lost],
    ['it is only closed: he has asked nothing', opened(SHUT)],
    ['his words were taken, and they were the last', after(sending('How much?'), started(), closed(turn(2)), shuts([turn(1), turn(2)]))],
    ['they did arrive', after(lost, shuts([turn(1), turn(2, { question: 'How much?' })]))],
    ['he has taken them out of the box himself', after(lost, typed(''), shuts())],
    ['a one-tap question was not taken: there are no words of his', after(opened(), tap(), answer({ outcome: 'limited' }))],
    ['he has gone on to a one-tap question, and that was answered', after(lost, tap(), started(), closed(turn(2)), shuts([turn(1), turn(2)]))],
    ['the same, and only its reply was lost', after(lost, tap(), noAnswer(), shuts([turn(1), turn(2)]))],
    ['the same, and he has asked for older messages since', after(lost, tap(), noAnswer(), { type: 'earlier' }, shuts([turn(1), turn(2)]))],
    ['Qareen is still writing', after(lost, comes(page([turn(1), open(2, 'Another one')], waitingFor(2, 100))))],
    ['the chat is being read again: why there is no box is not known', after(lost, shuts(), { type: 'again', turned: true })],
    ['and could not be read', after(lost, shuts(), { type: 'again', turned: true }, { type: 'not_read' })],
    ['those of the chat before this one did arrive', opened(SHUT, [turn(1), turn(2, { question: WAITS.text })]), WAITS],
    ['those of the chat before this one, and he has a box', opened(), WAITS],
    ['he has tapped a question on his day since, and that was taken', opened(SHUT, [turn(1), turn(2)]), { ...WAITS, tapped: true }],
    ['the same, and his words had been the first of all', opened(SHUT, [turn(1)]), { ...WAITS, after: null, tapped: true }],
  ])('but not when %s', (_why, s, waits) => {
    expect(notSent(s, waits ?? null)).toBe(false);
  });

  it('the same words of this morning are no proof that they arrived', () => {
    expect(notSent(opened(SHUT, [turn(1, { question: WAITS.text })]), WAITS)).toBe(true);
  });

  it('nor is a question from his other phone: it may have been asked before them', () => {
    expect(notSent(opened(SHUT, [turn(1), turn(2)]), WAITS)).toBe(true);
  });

  const CARDS: ClosedStatus[] = ['not_linked', 'not_covered', 'switched_off', 'not_in_pilot', 'not_salesman'];
  it.each(CARDS)('a card has taken the place of the chat (%s): there too, if an answer has refused them', (status) => {
    const card: Page = { state: 'answered', body: { status } };
    const refused = after(sending('How much?'), answer({ outcome: 'not_ready', status }));
    expect(refused.screen).toBe(status);
    expect(notSent(refused, null)).toBe(true);
    expect(notSent(startChat(card, 0), WAITS)).toBe(true);
    // The card shows no turns. So not where nobody knows: no answer came, or he has tapped one since.
    expect(notSent(after(lost, comes(card)), null)).toBe(false);
    expect(notSent(startChat(card, 0), { ...WAITS, id: 'id-9' })).toBe(false);
    expect(notSent(startChat(card, 0), { ...WAITS, tapped: true })).toBe(false);
    // Nor where he had asked nothing, nor from a kept card before it has been read again.
    expect(notSent(startChat(card, 0), null)).toBe(false);
    expect(notSent(startChat(card, 0, 'kept'), WAITS)).toBe(false);
  });

  it('but not on the card of a chat that could not be reached: it may have a box at the next try', () => {
    for (const state of ['unreachable', 'not_connected'] as const) expect(notSent(startChat({ state }, 0), WAITS)).toBe(false);
  });
});

describe('what a send leaves in memory', () => {
  it('is its words, its id and which turn stood last, never the text of that turn', () => {
    const s = sending('How much?', opened({}, [turn(1, { question: 'his secret', answer: 'her figure' })]));
    expect(s.attempt).toEqual({ id: 'id-1', text: 'How much?', after: { day: DAY, turn: 1 } });
    // Of a question he taps after that: only that he did.
    expect(after(s, noAnswer(), tap()).attempt).toEqual({ ...s.attempt, tapped: true });
    expect(sending('How much?', opened({}, [])).attempt!.after).toBeNull();
  });
});

describe('the question he waits for is gone: his account was linked anew', () => {
  const stalled = after(sending('How much?'), started(), { type: 'time_up' });

  it('no page knows it any more: it is let go, and he can write', () => {
    const s = after(stalled, { type: 'check' }, checked(null), comes(page([]), 60_000));
    expect(numbers(s)).toEqual([]);
    expect(mayWrite(s)).toBe(true);
  });

  it('not while a page still names it', () => {
    const s = after(stalled, comes(page([turn(1)], waitingFor(2, 45_000))));
    expect(s.phase).toMatchObject({ at: 'stalled', turn: 2 });
    expect(numbers(s)).toEqual([1, 2]);
  });
});

describe('a copy of the chat that Next had kept', () => {
  const kept = startChat(page([turn(1)]), 20_000, 'kept');

  it('is read again by itself; until then its box and its questions are there but off, and it says nothing of today', () => {
    expect(kept).toMatchObject({ old: 'reading', refresh: 1, today: DAY });
    expect(boxShown(kept)).toBe(true);
    expect(boxOff(kept)).toBe(true);
    expect(closedLine(startChat(page([turn(1)], { left: 0 }), 0, 'kept'))).toBeNull();
  });

  it('neither words nor a tap go out from it', () => {
    const typing = after(kept, typed('How much?'));
    expect(chat(typing, send())).toBe(typing);
    expect(chat(typing, tap())).toBe(typing);
  });

  it('the question he asked before he left is on the page that comes, and is waited for', () => {
    const s = after(kept, comes(page([turn(1), open(2, 'How much?')], waitingFor(2, 12_000)), 20_500));
    expect(s).toMatchObject({ old: null, phase: { at: 'writing', turn: 2, until: 48_500 } });
    expect(boxShown(s)).toBe(false);
  });

  it('it cannot be read: said, the box stays off, and "Try again" reads once more', () => {
    const unread = after(kept, { type: 'not_read' });
    expect(unread.old).toBe('unread');
    expect(boxOff(unread)).toBe(true);
    expect(chat(unread, { type: 'again', turned: false })).toMatchObject({ old: 'reading', refresh: 2 });
  });

  it('a kept "cannot be reached" is asked again too', () => {
    expect(startChat({ state: 'unreachable' }, 0, 'kept')).toMatchObject({ screen: 'unreachable', refresh: 1 });
  });

  it('that shows a question being written does not make its 40 seconds longer', () => {
    // Kept at the first second, shown again 25 seconds later: by itself it would wait for 39 more.
    const old = startChat(page([turn(1), open(2)], waitingFor(2, 1_000)), 30_000, 'kept');
    const s = after(old, comes(page([turn(1), open(2)], waitingFor(2, 26_000)), 30_500));
    expect(s.phase).toMatchObject({ at: 'writing', until: 44_500 });
  });

  it('that had put his words back after a failure does not do so again: he may have sent them since, and have his answer', () => {
    const FAILED = turn(2, { state: 'failed', answer: null, answerCode: 'failed', question: 'How much?' });
    const old = page([turn(1), FAILED], { retry: 'How much?' });
    expect(startChat(old, 0).text).toBe('How much?');
    for (const why of ['kept', 'turned'] as const) {
      const again = startChat(old, 0, why);
      expect(again.text, why).toBe('');
      const sentSince = page([turn(1), FAILED, turn(3, { question: 'How much?' })]);
      expect(after(again, comes(sentSince)).text, why).toBe('');
      // He has not: the page that is read now puts them back.
      expect(after(again, comes(old)).text, why).toBe('How much?');
    }
  });

  it('there is nothing for him any more: the card, at once', () => {
    expect(after(kept, comes({ state: 'answered', body: { status: 'not_covered' } }))).toMatchObject({ screen: 'not_covered', old: null });
  });
});

describe('the chat left open over night', () => {
  const evening = startChat(page([turn(30, { day: EVE })], { today: EVE, left: 0 }), 0);
  const morning = chat(evening, { type: 'again', turned: true });

  it('in the morning nothing is called today and nobody says "that is all for today", until it has been read', () => {
    expect(closedLine(evening)).toBe('notice.limit');
    expect(morning).toMatchObject({ today: '', old: 'reading', refresh: 1 });
    expect(closedLine(morning)).toBeNull();
    expect(boxOff(morning)).toBe(true);
  });

  it('a copy of that evening, by the Back button, begins the same way', () => {
    const copy = startChat(page([turn(30, { day: EVE })], { today: EVE, left: 0 }), 0, 'turned');
    expect(copy).toEqual(morning);
  });

  it('then it is the new day: with a box, or with the reason why not', () => {
    const ready = after(morning, comes(page([turn(30, { day: EVE })], { left: 30 })));
    expect(ready.today).toBe(DAY);
    expect(mayWrite(ready)).toBe(true);
    const early = after(morning, comes(page([turn(30, { day: EVE })], { status: 'not_ready', available: false })));
    expect(closedLine(early)).toBe('chat.closedNotReady');
  });

  it('without a signal his turns stay to be read, and nothing can be sent', () => {
    const s = chat(morning, { type: 'not_read' });
    expect(s.old).toBe('unread');
    expect(numbers(s)).toEqual([30]);
    expect(boxOff(s)).toBe(true);
  });

  it('the sign-in has ended: with an empty box to the sign-in; with words they stay, and the next tap leads there', () => {
    expect(chat(morning, turnedAway('signed_out', true)).leave).toBe(true);
    const typing = after(opened(), typed('half a question'), { type: 'again', turned: true }, turnedAway('signed_out', true));
    expect(typing).toMatchObject({ leave: false, old: 'signedOut', text: 'half a question' });
    expect(after(typing, { type: 'again', turned: false }, turnedAway('signed_out', true)).leave).toBe(true);
  });
});

describe('what else happens while the chat is open', () => {
  it('another language: the questions to tap are read again in it, and he can go on writing', () => {
    const s = after(opened(), typed('half a question'), { type: 'language' });
    expect(s).toMatchObject({ refresh: 1, old: null, text: 'half a question' });
    expect(mayWrite(s)).toBe(true);
    // It is something he did, and it was answered: an ended sign-in counts from the beginning.
    expect(after(sending('x'), noAnswer('signed_out'), { type: 'language' }).signedOut).toBe(0);
  });

  it('another language for a chat that could not be read: he waits for it once more, and why it did not come is not said again in the other one', () => {
    const shut = after(opened(), { type: 'again', turned: true }, { type: 'not_read', noSignal: true });
    const s = chat(shut, { type: 'language' });
    expect(s).toMatchObject({ old: 'reading', refresh: shut.refresh + 1 });
    expect(boxOff(s)).toBe(true);
    expect(chat(s, { type: 'not_read', noSignal: false }).old).toBe('unread');
    expect(mayWrite(after(s, comes(page([turn(1)]))))).toBe(true);
  });

  it('a quiet reading keeps the box on; not beside one that is under way', () => {
    const s = chat(opened(), { type: 'reread' });
    expect(s).toMatchObject({ refresh: 1, old: null });
    expect(mayWrite(s)).toBe(true);
    expect(chat(s, { type: 'not_read' })).toBe(s);
    const kept = startChat(page([turn(1)]), 0, 'kept');
    expect(chat(kept, { type: 'reread' })).toBe(kept);
  });

  it('switched off while he writes, and on again: the card, then the chat with his words', () => {
    const off = after(opened(), typed('half a question'), comes({ state: 'answered', body: { status: 'switched_off' } }));
    expect(off.screen).toBe('switched_off');
    expect(boxShown(off)).toBe(false);
    const on = after(off, comes(page([turn(1)])));
    expect(on).toMatchObject({ screen: 'shown', text: 'half a question' });
    expect(mayWrite(on)).toBe(true);
  });
});
