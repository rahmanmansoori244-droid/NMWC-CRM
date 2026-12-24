/**
 * Qareen (2026-12): the chat as a state machine. Pure: no React, no network, no clock (times come
 * with the events). components/qareen/ChatView.tsx draws it and does the calls. Its rules:
 *   - a question he typed is never asked twice, and never lost without a word (a one-tap question
 *     is asked anew whenever he taps it);
 *   - his words are never taken from him, and an answer is never taken back;
 *   - a question that is open on the screen is asked about, and there is no box meanwhile;
 *   - nothing is sent from a page that may be out of date (`old`): it is read again first.
 */
import type { Lost, Reply } from './browser';
import type {
  AskAnswer,
  ChatAnswer,
  ChatPage,
  ClosedStatus,
  PolledTurn,
  QareenResult,
  QuickQuestion,
  Turn,
} from './schema';

/** The engine's rule: stop asking 40 s after the send. */
export const STOP_AFTER_MS = 40_000;

type Key = { day: string; turn: number };
/**
 * The words of a send that was not taken, or of which nobody knows. With the id they went out
 * under; null once an answer has spent it: the next send needs a new one. And with the last turn on
 * the screen when they first did: a later turn with those very words is theirs.
 */
export type Attempt = { id: string | null; text: string; after: Key | null };
export type Phase =
  /** He may write (when the box is shown at all: boxShown). */
  | { at: 'open' }
  | { at: 'sending'; how: 'box' | 'tap'; question: string }
  | ({ at: 'writing'; until: number } & Key)
  | ({ at: 'stalled'; checking: boolean } & Key);
export type Notice = 'busy' | 'rest' | 'long' | 'sendFailed' | 'tapFailed' | 'notConnected';

export type ChatState = {
  /** 'shown', or why there is only a card. */
  screen: 'shown' | 'unreachable' | 'not_connected' | ClosedStatus;
  status: ChatPage['status'];
  /** The engine's today; '' while it is not known (the page was left open over night). */
  today: string;
  turns: Turn[];
  nextBefore: string | null;
  available: boolean;
  left: number | null;
  maxChars: number;
  quickQuestions: QuickQuestion[];
  dataTo: string | null;
  text: string;
  attempt: Attempt | null;
  filledFor: string | null;
  phase: Phase;
  notice: Notice | null;
  earlier: 'idle' | 'loading' | 'failed';
  /** What stands here may be out of date: it is being read again, or that failed. Else null. */
  old: 'reading' | 'unread' | null;
  /** How often in a row something he did was turned away because his sign-in had ended. */
  signedOut: number;
  /** The document has to be loaded anew: to the sign-in, or to the page of whoever is signed in. */
  leave: boolean;
  /** Goes up by one whenever the chat must be read again (op `page` of app/api/qareen/[op]). */
  refresh: number;
};

export type ChatEvent =
  | { type: 'page'; page: QareenResult<ChatAnswer>; now: number }
  /** The chat was asked for again and did not come. */
  | { type: 'not_read' }
  /** Read the chat again before anything is sent from here. `turned`: it may be another day. */
  | { type: 'again'; turned: boolean }
  /** Read the chat again when it suits: nothing on the screen is in doubt. */
  | { type: 'reread' }
  /** `his`: an answer to something he did; false: to a poll or to a reading of our own. */
  | { type: 'turned_away'; why: 'signed_out' | 'other_account'; his: boolean }
  | { type: 'typed'; text: string }
  | { type: 'send'; id: string }
  | { type: 'tap'; question: string }
  | { type: 'asked'; reply: Reply<AskAnswer>; sentAt: number }
  | { type: 'closed'; turn: PolledTurn }
  | { type: 'time_up' }
  | { type: 'check' }
  | { type: 'checked'; turn: PolledTurn | null }
  | { type: 'earlier' }
  | { type: 'earlier_came'; page: ChatPage | null }
  /** The screen is in the other language now: the one-tap questions are read again in it. */
  | { type: 'language' }
  /**
   * This question of his was not taken, and he could not be told (./browser.ts keepUnheard). It
   * comes only once he has a box.
   */
  | { type: 'unheard'; attempt: Attempt };

const EMPTY: ChatState = {
  screen: 'unreachable',
  status: 'ready',
  today: '',
  turns: [],
  nextBefore: null,
  available: false,
  left: null,
  maxChars: 500,
  quickQuestions: [],
  dataTo: null,
  text: '',
  attempt: null,
  filledFor: null,
  phase: { at: 'open' },
  notice: null,
  earlier: 'idle',
  old: null,
  signedOut: 0,
  leave: false,
  refresh: 0,
};

const same = (a: Key) => (b: Key) => a.day === b.day && a.turn === b.turn;
const before = (a: Key, b: Key) => a.day < b.day || (a.day === b.day && a.turn < b.turn);
const isClosed = (t: Turn) => t.state !== 'pending';
/** Nobody is at work on it any more: from now on it is drawn as an answer that nobody knows. */
const letGo = (t: Turn): Turn =>
  isClosed(t) ? t : { ...t, state: 'failed', answerCode: 'unknown' };
const waitingFor = (s: ChatState): Key | null =>
  s.phase.at === 'writing' || s.phase.at === 'stalled' ? s.phase : null;
const isTurnOf = (a: Attempt, t: Turn) =>
  t.question === a.text && (a.after === null || before(a.after, t));
/** The last thing to say of words that were not taken and still stand in the box. */
const unsent = ({ text, attempt }: Pick<ChatState, 'text' | 'attempt'>): Notice | null =>
  attempt !== null && text.includes(attempt.text) ? 'sendFailed' : null;

/**
 * Nothing of his own is waited for any more. A question on the screen that is still being answered
 * then is: a page that came during a send may have brought it. `until`: null when he has to tap.
 */
function goOn(turns: Turn[], until: number | null): Phase {
  const t = turns.find((x) => !isClosed(x));
  if (!t) return { at: 'open' };
  const key = { day: t.day, turn: t.turn };
  return until === null
    ? { at: 'stalled', ...key, checking: false }
    : { at: 'writing', ...key, until };
}

/** The newest page replaces everything from its first turn on. */
function merge(s: ChatState, p: ChatPage): Pick<ChatState, 'turns' | 'nextBefore'> {
  const first = p.messages[0];
  const onScreen = (t: Turn) => s.turns.find((h) => same(t)(h) && h.question === t.question);
  const w = waitingFor(s);
  // Listed as open, and yet nobody is at work on it: a later question stands under it (the engine
  // takes one at a time), or he was asked to tap and the page names none that is being answered.
  // Waited for, it would keep the box from him for ever.
  const isOver = (t: Turn, i: number) => {
    if (p.pending) return i < p.messages.length - 1 && !same(p.pending)(t);
    return i < p.messages.length - 1 || (s.phase.at === 'stalled' && same(s.phase)(t));
  };
  // Older turns he loaded stay only while the page joins them: the engine says there are older
  // ones, and one turn stands in both. After a changed link, or forty new turns, nothing joins.
  const joins = p.nextBefore !== null && p.messages.some((t) => onScreen(t) !== undefined);
  const older = joins && first ? s.turns.filter((t) => before(t, first)) : [];
  // An answer already on the screen is never taken back by a page drawn a moment earlier.
  const fresh = p.messages.map((t, i) => {
    const h = isClosed(t) ? undefined : onScreen(t);
    if (h && isClosed(h)) return h;
    return isOver(t, i) ? letGo(t) : t;
  });
  // The question he waits for stays even if this page does not know it: the page was drawn a
  // moment before. Not after 40 s: then it is gone (his account was linked anew meanwhile).
  const named = w !== null && (fresh.some(same(w)) || (p.pending !== null && same(w)(p.pending)));
  const held = w && !fresh.some(same(w)) && (named || s.phase.at === 'writing');
  return {
    turns: [...older, ...fresh, ...(held ? s.turns.filter(same(w)) : [])],
    nextBefore: older.length > 0 ? s.nextBefore : p.nextBefore,
  };
}

/** Where the chat stands once a page has come: go on waiting, stop waiting, or begin to. */
function phaseAfter(s: ChatState, p: ChatPage, turns: Turn[], now: number): Phase {
  const w = waitingFor(s);
  const mine = w && turns.find(same(w));
  const phase: Phase = w && (!mine || isClosed(mine)) ? { at: 'open' } : s.phase;
  if (phase.at === 'stalled') return { ...phase, checking: false };
  const { pending } = p;
  // The list and this name may be read one after the other: an answer that is just being finished
  // is then still open in the first and gone from the second. It is asked about all the same.
  if (!pending) return phase.at === 'open' ? goOn(turns, now + STOP_AFTER_MS) : phase;
  if (turns.some((t) => same(pending)(t) && isClosed(t))) return phase;
  const until = now + STOP_AFTER_MS - pending.ageMs;
  if (phase.at === 'writing') {
    return same(pending)(phase) ? { ...phase, until: Math.min(phase.until, until) } : phase;
  }
  if (phase.at !== 'open') return phase;
  const key = { day: pending.day, turn: pending.turn };
  return until > now
    ? { at: 'writing', ...key, until }
    : { at: 'stalled', ...key, checking: false };
}

/**
 * What the page says about a send that got no answer: a new turn with those very words, or a new
 * turn that is being answered, and it did arrive. Then nothing says "could not send" any more, and
 * the words are not left in the box to be sent again. A one-tap question stands there in the
 * engine's own words: any new turn is taken for it.
 */
function settled(s: ChatState, p: ChatPage): Pick<ChatState, 'text' | 'attempt' | 'notice'> {
  const { text, attempt, notice } = s;
  const isNew = (k: Key) => !s.turns.some(same(k));
  const arrived = attempt !== null && p.messages.some((t) => isTurnOf(attempt, t));
  // Words that an answer has refused are on no way: another question says nothing about them.
  const came = arrived || (attempt?.id !== null && p.pending !== null && isNew(p.pending));
  const untrue =
    (notice === 'sendFailed' && came) ||
    (notice === 'tapFailed' && (came || p.messages.some(isNew)));
  return {
    text: arrived && text.trim() === attempt.text ? '' : text,
    attempt: arrived ? null : attempt,
    notice: untrue ? null : notice,
  };
}

function withPage(s: ChatState, p: ChatPage, now: number): ChatState {
  const { turns, nextBefore } = merge(s, p);
  const phase = phaseAfter(s, p, turns, now);
  const waits = phase.at === 'writing' || phase.at === 'stalled';
  // While a send is under way its own answer settles it.
  const { text, attempt, notice } = phase.at === 'sending' ? s : settled(s, p);
  // His words after a failure go back into an empty box, once per failed turn.
  const last = p.messages.at(-1);
  const retryKey = p.retry === null ? null : `${last?.day}.${last?.turn}|${p.retry}`;
  const fill = p.retry !== null && retryKey !== s.filledFor && text === '';
  return {
    ...s,
    attempt,
    screen: 'shown',
    status: p.status,
    today: p.today,
    turns,
    nextBefore,
    available: p.available,
    left: p.left,
    maxChars: p.maxChars,
    quickQuestions: p.quickQuestions,
    dataTo: p.dataTo,
    text: fill ? p.retry! : text,
    filledFor: retryKey ?? s.filledFor,
    phase,
    notice: notice === 'rest' || (notice === 'busy' && !waits) ? unsent({ text, attempt }) : notice,
    old: null,
    signedOut: 0,
  };
}

/**
 * The turn is closed: its answer takes the place of "writing", the box may come back, and the
 * chat is read again (how many are left, his words after a failure).
 */
function close(s: ChatState, t: PolledTurn): ChatState {
  const turns = s.turns.some(same(t)) ? s.turns.map((h) => (same(t)(h) ? t : h)) : [...s.turns, t];
  const w = waitingFor(s);
  if (!w || !same(w)(t)) return { ...s, turns };
  const notice = s.notice === 'busy' ? unsent(s) : s.notice;
  const phase = goOn(turns, s.phase.at === 'writing' ? s.phase.until : null);
  return { ...s, turns, phase, notice, signedOut: 0, refresh: s.refresh + 1 };
}

/**
 * Turned away. The page of another man goes at once. An ended sign-in: with his words in the box
 * the first answer keeps them; the second, or an empty box, leads to the sign-in page.
 */
function turnedAway(s: ChatState, why: 'signed_out' | 'other_account', his: boolean): ChatState {
  const signedOut = s.signedOut + (why === 'signed_out' && his ? 1 : 0);
  return {
    ...s,
    old: s.old === null ? null : 'unread',
    signedOut,
    leave: s.leave || why === 'other_account' || s.text.trim() === '' || signedOut > 1,
  };
}

type Sent = Extract<Phase, { at: 'sending' }>;

/**
 * A send that got no answer: it may have arrived. His words and their id stay, so the next tap
 * cannot ask twice, and the chat is read again: it tells whether the question is there.
 */
function unanswered(s: ChatState, sent: Sent, kind: Lost, sentAt: number): ChatState {
  const failed: Notice =
    kind === 'not_connected' ? 'notConnected' : sent.how === 'tap' ? 'tapFailed' : 'sendFailed';
  // A page that came meanwhile may hold a question the engine is still answering: the box is gone
  // then, and that turn is polled. If it is this very question, it did arrive.
  const phase = goOn(s.turns, sentAt + STOP_AFTER_MS);
  const p = s.turns.find((t) => !isClosed(t));
  if (sent.how === 'box' && p?.question === sent.question) {
    return { ...s, text: '', attempt: null, phase, signedOut: 0 };
  }
  if (kind === 'signed_out' || kind === 'other_account') {
    return turnedAway({ ...s, phase, notice: failed }, kind, true);
  }
  return { ...s, phase, notice: p ? 'busy' : failed, signedOut: 0, refresh: s.refresh + 1 };
}

function answered(s: ChatState, sent: Sent, a: AskAnswer, sentAt: number): ChatState {
  const typed = sent.how === 'box';
  const on = { ...s, phase: goOn(s.turns, sentAt + STOP_AFTER_MS), signedOut: 0 };
  // Not taken. Any answer spends the id; a tap says nothing about the words in the box. That they
  // were not sent is said as soon as there is a box with them in it (ChatLog.tsx).
  const refused: ChatState = {
    ...on,
    attempt: typed && s.attempt ? { ...s.attempt, id: null } : s.attempt,
    notice: typed ? 'sendFailed' : null,
  };
  switch (a.outcome) {
    case 'started':
    case 'replay': {
      const key = { day: a.day, turn: a.turn };
      const taken = typed ? { ...on, text: '', attempt: null } : on;
      if (s.turns.some((t) => same(key)(t) && isClosed(t))) {
        return { ...taken, refresh: s.refresh + 1 };
      }
      const mine: Turn = {
        ...key,
        question: sent.question,
        questionDir: 'auto',
        state: 'pending',
        answer: null,
        answerDir: 'auto',
        answerCode: null,
        beforeCorrection: false,
      };
      return {
        ...taken,
        turns: [...s.turns.filter((t) => !same(key)(t)), mine],
        phase: { at: 'writing', ...key, until: sentAt + STOP_AFTER_MS },
      };
    }
    case 'limited':
    case 'allowance':
      return { ...refused, left: 0 };
    case 'resting':
      return { ...refused, notice: 'rest' };
    case 'too_long':
      return { ...refused, notice: 'long' };
    case 'busy':
      return { ...refused, notice: 'busy', refresh: s.refresh + 1 };
    case 'empty':
      return { ...refused, notice: null };
    case 'not_ready': {
      const { status } = a;
      if (status === 'not_ready' || status === 'no_page_today' || status === 'ready') {
        // The day has turned under an open page: what it calls today is read again.
        const now = status === 'ready' ? 'not_ready' : status;
        return { ...refused, status: now, refresh: s.refresh + 1 };
      }
      return { ...refused, screen: status };
    }
  }
}

export function chat(s: ChatState, e: ChatEvent): ChatState {
  switch (e.type) {
    case 'page': {
      const { page } = e;
      if (page.state !== 'answered') return s.screen === 'shown' ? s : { ...s, screen: page.state };
      const { body } = page;
      return 'messages' in body
        ? withPage(s, body, e.now)
        : { ...s, screen: body.status, old: null, signedOut: 0 };
    }
    case 'not_read':
      return s.old === null ? s : { ...s, old: 'unread' };
    case 'again':
      return {
        ...s,
        old: 'reading',
        today: e.turned ? '' : s.today,
        // A document the browser had kept, brought back after it was left: the answer decides anew.
        leave: false,
        refresh: s.refresh + 1,
      };
    case 'reread':
      return s.old === 'reading' ? s : { ...s, refresh: s.refresh + 1 };
    case 'turned_away':
      return turnedAway(s, e.why, e.his);
    case 'typed':
      return { ...s, text: e.text };
    case 'send': {
      const question = s.text.trim();
      if (!boxShown(s) || boxOff(s) || question === '') return s;
      const last = s.turns.at(-1);
      const after = last ? { day: last.day, turn: last.turn } : null;
      return {
        ...s,
        // The same id: the same words once more, and they count from the first time.
        attempt: s.attempt?.id === e.id ? s.attempt : { id: e.id, text: question, after },
        phase: { at: 'sending', how: 'box', question },
        notice: null,
      };
    }
    case 'tap':
      if (!boxShown(s) || boxOff(s)) return s;
      return { ...s, phase: { at: 'sending', how: 'tap', question: e.question }, notice: null };
    case 'asked':
      if (s.phase.at !== 'sending') return s;
      return e.reply.kind === 'answered'
        ? answered(s, s.phase, e.reply.body, e.sentAt)
        : unanswered(s, s.phase, e.reply.kind, e.sentAt);
    case 'closed':
      return close(s, e.turn);
    case 'time_up': {
      if (s.phase.at !== 'writing') return s;
      const { day, turn } = s.phase;
      return { ...s, phase: { at: 'stalled', day, turn, checking: false } };
    }
    case 'check':
      return s.phase.at === 'stalled' ? { ...s, phase: { ...s.phase, checking: true } } : s;
    case 'checked':
      if (e.turn && isClosed(e.turn)) return close(s, e.turn);
      if (s.phase.at !== 'stalled') return s;
      return { ...s, phase: { ...s.phase, checking: false }, refresh: s.refresh + 1 };
    case 'earlier':
      return { ...s, earlier: 'loading' };
    case 'earlier_came': {
      if (!e.page) return { ...s, earlier: 'failed' };
      const first = s.turns[0];
      const { messages, nextBefore } = e.page;
      const older = first ? messages.filter((t) => before(t, first)) : messages;
      return { ...s, earlier: 'idle', turns: [...older.map(letGo), ...s.turns], nextBefore };
    }
    case 'language':
      return { ...s, refresh: s.refresh + 1, signedOut: 0 };
    case 'unheard': {
      const { attempt } = e;
      if (s.turns.some((t) => isTurnOf(attempt, t))) return s; // it did arrive
      // What he has begun to write stays, under them. Words the engine had put back after an older
      // failure give way: that question stands in the chat.
      const begun = s.filledFor?.endsWith(`|${s.text}`) ? '' : s.text;
      return {
        ...s,
        text: begun === '' ? attempt.text : `${attempt.text}\n${begun}`,
        attempt,
        notice: 'sendFailed',
      };
    }
  }
}

/** `old`: a copy the browser kept (./browser.ts isOldChat), or a page of another day. */
export function startChat(
  page: QareenResult<ChatAnswer>,
  now: number,
  old: 'kept' | 'turned' | null = null
): ChatState {
  const s = chat(EMPTY, { type: 'page', page, now });
  if (old === null) return s;
  // Words an old page puts back after a failure may have been sent again since, and answered.
  return chat({ ...s, text: '', filledFor: null }, { type: 'again', turned: old === 'turned' });
}

/** The box and the one-tap questions. Gone while an answer is written (the contract). */
export const boxShown = (s: ChatState): boolean =>
  s.screen === 'shown' &&
  s.status === 'ready' &&
  s.available &&
  s.left !== 0 &&
  (s.phase.at === 'open' || s.phase.at === 'sending');

/** Shown, but nothing can be sent: a send is under way, or the page has to be read again first. */
export const boxOff = (s: ChatState): boolean => s.old !== null || s.phase.at !== 'open';

/** His bubble while the send is under way, unless a page that came meanwhile already shows it. */
export function onItsWay(s: ChatState): string | null {
  if (s.phase.at !== 'sending') return null;
  const { question } = s.phase;
  return s.turns.some((t) => !isClosed(t) && t.question === question) ? null : question;
}

/** Why there is no box, said once under the history. Not from a page that may be out of date. */
export function closedLine(
  s: ChatState
): 'chat.closedNotReady' | 'chat.closedDayOff' | 'notice.limit' | 'notice.rest' | null {
  if (s.screen !== 'shown' || s.old !== null || s.phase.at !== 'open' || boxShown(s)) return null;
  if (s.status === 'not_ready') return 'chat.closedNotReady';
  if (s.status === 'no_page_today') return 'chat.closedDayOff';
  return s.left === 0 ? 'notice.limit' : 'notice.rest';
}

/** The id these words go out under: the same one while they are those of an unanswered send. */
export const idToSend = (s: ChatState, mint: () => string): string =>
  (s.attempt?.text === s.text.trim() ? s.attempt.id : null) ?? mint();
