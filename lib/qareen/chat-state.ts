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
 * the screen when they first did: a later turn with those very words is theirs. `tapped`: he has
 * tapped a question since he last sent them. A later turn is then that one, and they are not his
 * last question any more.
 */
export type Attempt = { id: string | null; text: string; after: Key | null; tapped?: boolean };
export type Phase =
  /** He may write (when the box is shown at all: boxShown). */
  | { at: 'open' }
  | { at: 'sending'; how: 'box' | 'tap'; question: string }
  | ({ at: 'writing'; until: number } & Key)
  | ({ at: 'stalled'; checking: boolean } & Key);
/**
 * Why something of his had no answer, where he can be told more than "cannot be reached": his phone
 * said that it has no signal, or his sign-in has ended. As it was when it failed, not later.
 */
type Why = 'noSignal' | 'signedOut';
export type Notice =
  | 'busy'
  | 'rest'
  | 'others'
  | 'long'
  | 'sendFailed'
  | 'tapFailed'
  | 'notConnected'
  | Why;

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
  earlier: 'idle' | 'loading' | 'failed' | Why;
  /**
   * What stands here may be out of date: it is being read again, or that failed. 'told': it failed,
   * and he reads why where he tapped something else. Else null.
   */
  old: 'reading' | 'unread' | Why | 'told' | null;
  /** How often in a row something he did was turned away because his sign-in had ended. */
  signedOut: number;
  /** The document has to be loaded anew: to the sign-in, or to the page of whoever is signed in. */
  leave: boolean;
  /** Goes up by one whenever the chat must be read again (op `page` of app/api/qareen/[op]). */
  refresh: number;
};

/** `noSignal`: what his phone said of its signal when it failed. Only the words depend on it. */
export type ChatEvent =
  | { type: 'page'; page: QareenResult<ChatAnswer>; now: number }
  /** The chat was asked for again and did not come. */
  | { type: 'not_read'; noSignal?: boolean }
  /** Read the chat again before anything is sent from here. `turned`: it may be another day. */
  | { type: 'again'; turned: boolean }
  /** Read the chat again when it suits: nothing on the screen is in doubt. */
  | { type: 'reread' }
  /**
   * `his`: an answer to something he did; false: to a poll or to a reading of our own. `place`:
   * where he reads it, under the chat or at "Show earlier messages". Without one it is said where
   * the chat is held shut (`old`), or beside the language (components/qareen/LanguageSwitch.tsx).
   */
  | {
      type: 'turned_away';
      why: 'signed_out' | 'other_account';
      his: boolean;
      place?: 'notice' | 'earlier';
    }
  | { type: 'typed'; text: string }
  | { type: 'send'; id: string }
  | { type: 'tap'; question: string }
  | { type: 'asked'; reply: Reply<AskAnswer>; sentAt: number; noSignal?: boolean }
  | { type: 'closed'; turn: PolledTurn }
  | { type: 'time_up' }
  | { type: 'check' }
  | { type: 'checked'; turn: PolledTurn | null }
  | { type: 'earlier' }
  | { type: 'earlier_came'; page: ChatPage | null; noSignal?: boolean }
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
const isLater = (a: Attempt, t: Turn) => a.after === null || before(a.after, t);
const isTurnOf = (a: Attempt, t: Turn) => t.question === a.text && isLater(a, t);
/** The last thing to say of words that were not taken and still stand in the box. */
const unsent = ({ text, attempt }: Pick<ChatState, 'text' | 'attempt'>): Notice | null =>
  attempt !== null && text.includes(attempt.text) ? 'sendFailed' : null;
/** `over`: lines that are not true any more. That words of his were not sent is then said again. */
const without = (
  s: Pick<ChatState, 'text' | 'attempt' | 'notice'>,
  ...over: Notice[]
): Notice | null => (s.notice !== null && over.includes(s.notice) ? unsent(s) : s.notice);

/** Why something he tapped had no answer, as it is said under the chat. */
const OF_A_TAP: Notice[] = ['tapFailed', 'noSignal', 'signedOut'];
/** He reads that somewhere: under the chat, or at "Show earlier messages". */
const isTold = ({ notice, earlier }: ChatState): boolean =>
  (notice !== null && OF_A_TAP.includes(notice)) || (earlier !== 'idle' && earlier !== 'loading');
/**
 * He taps something: what he was told of an older tap goes. It goes from the state, for a line that
 * is only not drawn comes back by itself, and is read out to him once more.
 */
const newTap = (s: ChatState): ChatState => ({
  ...s,
  notice: without(s, ...OF_A_TAP),
  earlier: s.earlier === 'loading' ? 'loading' : 'idle',
});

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
  const ofATap = notice === 'tapFailed' || notice === 'noSignal';
  const untrue = (notice === 'sendFailed' && came) || (ofATap && (came || p.messages.some(isNew)));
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
  const said = phase.at === 'sending' ? s : settled(s, p);
  const { text, attempt } = said;
  // His words after a failure go back into an empty box, once per failed turn.
  const last = p.messages.at(-1);
  const retryKey = p.retry === null ? null : `${last?.day}.${last?.turn}|${p.retry}`;
  const fill = p.retry !== null && retryKey !== s.filledFor && text === '';
  const next: ChatState = {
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
    // It came, so he is signed in.
    notice: without(said, 'rest', 'others', 'signedOut', ...(waits ? [] : (['busy'] as const))),
    earlier: s.earlier === 'signedOut' ? 'idle' : s.earlier,
    old: null,
    signedOut: 0,
  };
  // Closed, he reads only why. That a tap of his failed is not said again when it opens.
  return closedLine(next) === null ? next : { ...next, notice: without(next, ...OF_A_TAP) };
}

/**
 * The turn is closed: its answer takes the place of "writing", the box may come back, and the
 * chat is read again (how many are left, his words after a failure).
 */
function close(s: ChatState, t: PolledTurn): ChatState {
  const turns = s.turns.some(same(t)) ? s.turns.map((h) => (same(t)(h) ? t : h)) : [...s.turns, t];
  const w = waitingFor(s);
  if (!w || !same(w)(t)) return { ...s, turns };
  const notice = without(s, 'busy', 'signedOut');
  const phase = goOn(turns, s.phase.at === 'writing' ? s.phase.until : null);
  return { ...s, turns, phase, notice, signedOut: 0, refresh: s.refresh + 1 };
}

type TurnedAway = Omit<Extract<ChatEvent, { type: 'turned_away' }>, 'type'>;
/**
 * Turned away. The page of another man goes at once. An ended sign-in: with his words in the box
 * the first answer keeps them, and he reads why; the second, or an empty box, leads to the sign-in
 * page. A poll or a reading of our own says nothing new to him.
 */
function turnedAway(s: ChatState, { why, his, place }: TurnedAway): ChatState {
  const ended = why === 'signed_out' && his;
  const signedOut = s.signedOut + (ended ? 1 : 0);
  const leave = s.leave || why === 'other_account' || s.text.trim() === '' || signedOut > 1;
  const told = ended && !leave;
  // In a chat that is held shut it is said once: where he tapped, or else beside "Try again".
  const shut = place ? 'told' : 'signedOut';
  return {
    ...s,
    old: s.old === null ? null : told ? shut : s.old === 'reading' ? 'unread' : s.old,
    notice: told && place === 'notice' ? 'signedOut' : s.notice,
    // Led away, not left at "loading": the browser may hand him this very page once more.
    earlier: place !== 'earlier' ? s.earlier : told ? 'signedOut' : 'idle',
    signedOut,
    leave,
  };
}

type Sent = Extract<Phase, { at: 'sending' }>;
type Asked = Extract<ChatEvent, { type: 'asked' }>;

/**
 * A send that got no answer: it may have arrived. His words and their id stay, so the next tap
 * cannot ask twice, and the chat is read again: it tells whether the question is there.
 */
function unanswered(s: ChatState, sent: Sent, kind: Lost, { sentAt, noSignal }: Asked): ChatState {
  const ofATap: Notice = noSignal ? 'noSignal' : 'tapFailed';
  const failed: Notice =
    kind === 'not_connected' ? 'notConnected' : sent.how === 'tap' ? ofATap : 'sendFailed';
  // A page that came meanwhile may hold a question the engine is still answering: the box is gone
  // then, and that turn is polled. If it is this very question, it did arrive.
  const phase = goOn(s.turns, sentAt + STOP_AFTER_MS);
  const p = s.turns.find((t) => !isClosed(t));
  if (sent.how === 'box' && p?.question === sent.question) {
    return { ...s, text: '', attempt: null, phase, signedOut: 0 };
  }
  if (kind === 'signed_out' || kind === 'other_account') {
    return turnedAway({ ...s, phase, notice: failed }, { why: kind, his: true, place: 'notice' });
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
      return { ...refused, notice: a.soon ? 'others' : 'rest' };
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
      // Only of a reading that he waits for. The reason he reads already does not change by itself.
      if (s.old !== 'reading') return s;
      return { ...s, old: isTold(s) ? 'told' : e.noSignal ? 'noSignal' : 'unread' };
    case 'again':
      return {
        ...newTap(s),
        old: 'reading',
        today: e.turned ? '' : s.today,
        // A document the browser had kept, brought back after it was left: the answer decides anew.
        leave: false,
        refresh: s.refresh + 1,
      };
    case 'reread':
      return s.old === 'reading' ? s : { ...s, refresh: s.refresh + 1 };
    case 'turned_away':
      return turnedAway(s, e);
    case 'typed':
      return { ...s, text: e.text };
    case 'send': {
      const question = s.text.trim();
      if (!boxShown(s) || boxOff(s) || question === '') return s;
      const last = s.turns.at(-1);
      const after = last ? { day: last.day, turn: last.turn } : null;
      const again = s.attempt?.id === e.id ? s.attempt : null;
      return {
        ...newTap(s),
        // The same id: the same words once more, and they count from the first time.
        attempt: again ? { ...again, tapped: false } : { id: e.id, text: question, after },
        phase: { at: 'sending', how: 'box', question },
        notice: null,
      };
    }
    case 'tap':
      if (!boxShown(s) || boxOff(s)) return s;
      return {
        ...newTap(s),
        attempt: s.attempt && { ...s.attempt, tapped: true },
        phase: { at: 'sending', how: 'tap', question: e.question },
        notice: null,
      };
    case 'asked':
      if (s.phase.at !== 'sending') return s;
      if (e.reply.kind === 'answered') return answered(s, s.phase, e.reply.body, e.sentAt);
      // Older messages may have failed meanwhile. Of two taps the newer one is told.
      return unanswered(newTap(s), s.phase, e.reply.kind, e);
    case 'closed':
      return close(s, e.turn);
    case 'time_up': {
      if (s.phase.at !== 'writing') return s;
      const { day, turn } = s.phase;
      return { ...s, phase: { at: 'stalled', day, turn, checking: false } };
    }
    case 'check':
      if (s.phase.at !== 'stalled') return s;
      return { ...newTap(s), phase: { ...s.phase, checking: true } };
    case 'checked':
      if (e.turn && isClosed(e.turn)) return close(s, e.turn);
      if (s.phase.at !== 'stalled') return s;
      return { ...s, phase: { ...s.phase, checking: false }, refresh: s.refresh + 1 };
    case 'earlier':
      return { ...newTap(s), earlier: 'loading' };
    case 'earlier_came': {
      if (!e.page) {
        const earlier = isTold(s) ? 'idle' : e.noSignal ? 'noSignal' : 'failed';
        // A chat that is held shut says so at its end, many screens further down: no more, now.
        return { ...s, earlier, old: s.old === null || s.old === 'reading' ? s.old : 'told' };
      }
      const first = s.turns[0];
      const { messages, nextBefore } = e.page;
      const older = first ? messages.filter((t) => before(t, first)) : messages;
      const turns = [...older.map(letGo), ...s.turns];
      // They came, so he is signed in.
      const old = s.old === 'signedOut' ? 'told' : s.old;
      return { ...s, earlier: 'idle', turns, nextBefore, old };
    }
    case 'language':
      // It could be reached, so a chat that is held shut may come now: he waits for it once more.
      return { ...newTap(s), old: s.old && 'reading', refresh: s.refresh + 1, signedOut: 0 };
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

/**
 * Under that line, or on the card that stands where the chat was: words of his were not taken, and
 * there is no box to tell him in. `waits`: those of the chat before this one (./browser.ts
 * unheardOf).
 */
export function notSent(s: ChatState, waits: Attempt | null): boolean {
  const his = waits ?? (unsent(s) ? s.attempt : null);
  if (his === null) return false;
  if (closedLine(s) !== null) {
    // Not if they did arrive, nor if he tapped a question after them and that one was taken.
    return !s.turns.some((t) => isTurnOf(his, t) || (his.tapped === true && isLater(his, t)));
  }
  // The card shows no turns: there it is known only of words that an answer has refused.
  const card = !['shown', 'unreachable', 'not_connected'].includes(s.screen);
  return card && s.old === null && his.id === null && !his.tapped;
}

/** The id these words go out under: the same one while they are those of an unanswered send. */
export const idToSend = (s: ChatState, mint: () => string): string =>
  (s.attempt?.text === s.text.trim() ? s.attempt.id : null) ?? mint();
