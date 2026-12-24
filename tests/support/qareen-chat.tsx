/**
 * Qareen's chat page on a phone (jsdom), for tests/unit/qareen-chat.test.tsx and
 * qareen-chat-return.test.tsx: made-up pages of a chat, a stand-in for the one address the page
 * talks to (/api/qareen/[op]), and what he does with the phone.
 *
 * Every test has a tab of its own (openTab): lib/qareen/browser.ts remembers a few things for as
 * long as a tab lives. Time passes only when the test says so, from 09:00 in Oman on TODAY, so
 * neither the clock of this machine nor its speed decides anything.
 *
 * Every name, shop and figure here is invented.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { expect, vi } from 'vitest';
import type { ChatView as ChatViewType } from '@/components/qareen/ChatView';
import type { QareenOp } from '@/lib/qareen/browser';
import type { QareenLang } from '@/lib/qareen/lang';
import type {
  AskAnswer,
  ChatAnswer,
  ChatPage,
  PollAnswer,
  PolledTurn,
  QareenResult,
  QuickQuestion,
  Turn,
} from '@/lib/qareen/schema';

/** The account the pages are drawn for. */
export const ME = 'cqareenfixture0000000001';
/** A Tuesday. */
export const TODAY = '2031-03-04';
/** 09:00 in Oman on that day. */
export const NINE = Date.UTC(2031, 2, 4, 5);
export const SECOND = 1_000;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export const WORDS = 'How much does Blue Door Shop owe?';
export const QUICK: QuickQuestion[] = [
  { id: 'who_owes', label: 'Tap one' },
  { id: 'explain', label: 'Tap two' },
];

// ── what the engine says, as the browser gets it ────────────────────────────
export const turn = (n: number, change: Partial<Turn> = {}): Turn => ({
  day: TODAY,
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
export const pending = (n: number, change: Partial<Turn> = {}): Turn =>
  turn(n, { state: 'pending', answer: null, ...change });
export const polled = (t: Turn, pollAfterMs: number | null = null): PolledTurn => ({
  ...t,
  pollAfterMs,
});
export const chatPage = (messages: Turn[], change: Partial<ChatPage> = {}): ChatPage => ({
  status: 'ready',
  today: TODAY,
  messages,
  nextBefore: null,
  available: true,
  left: 9,
  maxChars: 500,
  pending: null,
  retry: null,
  quickQuestions: QUICK,
  dataTo: null,
  ...change,
});
/** What the server drew the page with. */
export const drawn = (
  messages: Turn[],
  change: Partial<ChatPage> = {}
): QareenResult<ChatAnswer> => ({ state: 'answered', body: chatPage(messages, change) });

// ── the stand-in for /api/qareen/[op] ───────────────────────────────────────
type Answer = () => Response | Promise<Response>;
export type Call = {
  op: string;
  body: Record<string, unknown>;
  /** The phone's clock when the request went out. */
  at: number;
  signal: AbortSignal;
};
/** Everything the page has asked for, in order. */
export const calls: Call[] = [];
/** What each op answers. One that is asked for without an answer here fails the test. */
export const on: Partial<Record<QareenOp, Answer>> = {};
const unplanned: string[] = [];

export const ops = (): string[] => calls.map((c) => c.op);
export const sent = (op: QareenOp): Call[] => calls.filter((c) => c.op === op);
export const bodies = (op: QareenOp): Array<Record<string, unknown>> => sent(op).map((c) => c.body);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
export const answered = (body: AskAnswer | PollAnswer | ChatAnswer | null) =>
  json({ ok: true, data: { state: 'answered', body } });
export const engineDown = () => json({ ok: true, data: { state: 'unreachable' } });
export const notConnected = () => json({ ok: true, data: { state: 'not_connected' } });
/** His sign-in has ended. */
export const signedOut = () => json({ ok: false, code: 'SIGNED_OUT', message: '-' }, 401);
/** Somebody else is signed in on this phone now. */
export const anotherMan = () => json({ ok: false, code: 'OTHER_ACCOUNT', message: '-' }, 409);
export const noSignal = (): Response => {
  throw new TypeError('Failed to fetch');
};

/** An answer that comes when the test gives it. */
export function held() {
  let give!: (r: Response) => void;
  const coming = new Promise<Response>((resolve) => (give = resolve));
  return {
    answer: () => coming,
    give: async (r: Response) => {
      give(r);
      await settle();
    },
  };
}

/** The same answer, once so much time has passed. */
export const after = (ms: number, answer: () => Response) => () =>
  new Promise<Response>((resolve) => setTimeout(() => resolve(answer()), ms));

function fetchStandIn(url: string, init: RequestInit): Promise<Response> {
  const op = url.replace(/^\/api\/qareen\//, '');
  const signal = init.signal!;
  calls.push({ op, body: JSON.parse(String(init.body)), at: Date.now(), signal });
  const answer = Object.hasOwn(on, op) ? on[op as QareenOp] : undefined;
  if (!answer) unplanned.push(url);
  return new Promise<Response>((resolve, reject) => {
    // As in a browser: a request that is stopped ends at once, whatever the server does.
    const stopped = () => reject(new DOMException('stopped', 'AbortError'));
    if (signal.aborted) return stopped();
    signal.addEventListener('abort', stopped);
    void Promise.resolve((answer ?? noSignal)()).then(resolve, reject);
  });
}

// ── the tab, the clock, the phone in his pocket ─────────────────────────────
let ChatView: typeof ChatViewType;

export async function openTab(): Promise<void> {
  vi.resetModules();
  ({ ChatView } = await import('@/components/qareen/ChatView'));
  calls.length = 0;
  unplanned.length = 0;
  for (const op of Object.keys(on)) delete on[op as QareenOp];
  vi.stubGlobal('fetch', fetchStandIn);
  // jsdom only complains about these two.
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
  vi.useFakeTimers({ now: NINE });
}
export function closeTab(): void {
  ear?.disconnect();
  cleanup();
  document.body.innerHTML = ''; // a page whose script never came
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  expect(unplanned, 'asked for, and no answer was planned').toEqual([]);
}

/** Everything happens that needs no time: answers arrive, and the page is drawn again. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
  }
}
/** Time passes while he looks on: second by second, so that the page is drawn in between. */
export async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= SECOND) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(left, SECOND))));
  }
  await settle();
}
/** The phone is locked or in another app for so long, and he comes back. */
export async function awayFor(ms: number): Promise<void> {
  const looks = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  // The clock goes on; a sleeping phone's timers do not.
  vi.setSystemTime(Date.now() + ms);
  looks.mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  await settle();
}

// ── the page, and what he does on it ────────────────────────────────────────
type Shown = { lang?: QareenLang; day?: string };
/** `day`: the day on which the server drew the page. */
export const chatView = (
  page: QareenResult<ChatAnswer>,
  { lang = 'en', day = TODAY }: Shown = {}
) => <ChatView account={ME} lang={lang} day={day} page={page} />;
export const show = (page: QareenResult<ChatAnswer>, how?: Shown) => render(chatView(page, how));

export const button = (name: string) => screen.getByRole('button', { name });
export async function tap(name: string): Promise<void> {
  fireEvent.click(button(name));
  await settle();
}
export const box = () => screen.getByRole<HTMLTextAreaElement>('textbox');
export const noBox = () => expect(screen.queryByRole('textbox')).toBeNull();
export const write = (text: string) => fireEvent.change(box(), { target: { value: text } });
/** He writes something and taps Send. */
export async function send(text: string): Promise<void> {
  write(text);
  await tap('Send');
}

/** The chat from top to bottom, one line for each heading, bubble and line between them. */
export const chat = (): string[] =>
  [...screen.getByRole('log').children]
    // Each day is a block of its own, its heading first.
    .flatMap((el) => (el.firstElementChild?.tagName === 'H2' ? [...el.children] : [el]))
    .map((el) => el.textContent!.trim());
/** The bubbles themselves, his and Qareen's, in order. */
export const bubbles = (): HTMLElement[] =>
  [...screen.getByRole('log').querySelectorAll<HTMLElement>('div > span.sr-only')].map(
    (who) => who.parentElement!
  );
/** Everything that is read out to him as a warning, from top to bottom, wherever it stands. */
export const alerts = (): string[] =>
  screen.queryAllByRole('alert').map((line) => line.textContent!);
let ear: MutationObserver | undefined;
/**
 * A screen reader, from now on: it says every warning aloud that is put into the page, and every one
 * whose words change. Each call hands out what it has said since the call before.
 */
export function listen(): () => string[] {
  const said: string[] = [];
  const hear = (changes: MutationRecord[]) => {
    for (const { type, target, addedNodes } of changes) {
      for (const node of type === 'characterData' ? [target] : addedNodes) {
        const el = node instanceof Element ? node : null;
        const around = (el ?? node.parentElement)?.closest('[role="alert"]');
        const lines = around ? [around] : (el?.querySelectorAll('[role="alert"]') ?? []);
        for (const line of lines) said.push(line.textContent!);
      }
    }
  };
  ear?.disconnect();
  const now = (ear = new MutationObserver(hear));
  now.observe(document.body, { childList: true, subtree: true, characterData: true });
  return () => {
    hear(now.takeRecords());
    return said.splice(0);
  };
}
/** What stands under the chat: why there is no box, a notice, a failure. */
export const under = (): string[] => {
  const all = [...screen.getByRole('log').parentElement!.children];
  return all.slice(all.indexOf(screen.getByRole('log')) + 1).map((el) => el.textContent!);
};
