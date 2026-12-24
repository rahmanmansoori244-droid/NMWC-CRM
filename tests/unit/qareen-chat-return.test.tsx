/**
 * Qareen (2026-12): the chat before its page is alive, when he leaves it and comes back, on the
 * next morning, in the other language, and when his sign-in is over (components/qareen/ChatView.tsx).
 *
 * Next keeps a page and hands out the very same copy again, for half a minute on a link and at any
 * age on Back; a phone keeps a tab open over night. What this file holds the chat to:
 *
 *   - from such a page nothing can be sent before the chat has been read again, so a question that
 *     is being answered is never asked a second time;
 *   - yesterday is never called today, and "that is all for today" is not said the next morning;
 *   - what he wrote stays for as long as he can still send it, and goes at once with the page when
 *     another man is signed in on the phone;
 *   - a question that was on its way when he left, and was not taken, is not lost without a word:
 *     his words are in the box when he opens the chat again, or as soon as it has a box again.
 *
 * The screen itself, asking and waiting: qareen-chat.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { renderToString } from 'react-dom/server';
import type { QareenOp } from '@/lib/qareen/browser';
import { announceSignOut } from '@/lib/device-drafts';
import type { QareenLang } from '@/lib/qareen/lang';
import type { ChatPage as RawPage, Turn as RawTurn } from '@/lib/qareen/schema';

const h = vi.hoisted(() => ({
  hardReplace: vi.fn(),
  useRouter: vi.fn(),
  languageAction: vi.fn(),
  /** For the server's side of the page: who opened it, and what the engine says. */
  visitor: vi.fn(),
  engineChat: vi.fn(),
}));
vi.mock('@/lib/navigate', () => ({
  hardReplace: (...[url, ...because]: string[]) => (because[0] === 'shut' ? h.hardReplace(url) : h.hardReplace(url, ...because)),
}));
vi.mock('next/navigation', () => ({ useRouter: h.useRouter }));
vi.mock('next/link', () => ({ default: (props: ComponentProps<'a'>) => <a {...props} /> }));
vi.mock('@/services/qareen-actions', () => ({ setQareenLanguageAction: h.languageAction }));
vi.mock('@/lib/qareen/page', () => ({ qareenVisitor: h.visitor }));
vi.mock('@/lib/qareen/client', () => ({ getQareenChat: h.engineChat }));

import {
  HOUR,
  ME,
  MINUTE,
  NINE,
  SECOND,
  TODAY,
  WORDS,
  alerts,
  anotherMan,
  answered,
  awayFor,
  bodies,
  box,
  button,
  calls,
  chat,
  chatPage,
  chatView,
  closeTab,
  drawn,
  engineDown,
  held,
  listen,
  noBox,
  noSignal,
  on,
  openTab,
  ops,
  pass,
  pending,
  polled,
  send,
  sent,
  settle,
  show,
  signedOut,
  tap,
  turn,
  under,
  write,
} from '../support/qareen-chat';
import { phoneSays } from '../support/qareen-day';

beforeEach(openTab);
afterEach(closeTab);

const CANNOT_BE_REACHED = 'Qareen cannot be reached just now';
const COULD_NOT_SEND = 'Could not send. Your words are still in the box — try again.';
const SIGN_IN_ENDED = 'Your sign-in has ended. Sign in again.';
const NOT_CHANGED = 'The language was not changed. Try again.';
const LAST_NOT_SENT = 'Your last question was not sent.';
const RESTS = "Qareen's chat is resting just now. Your page still works.";
const ALL_FOR_TODAY = "That is all for today — I am back with tomorrow's page.";
const WRITING = 'Qareen: Qareen is writing…';
/** The chat of a page with turn(1) only. */
const ONE = ['Today', 'You: Question 1', 'Qareen: Answer 1'];
const ARABIC = 'العربية';

const started = (n = 2) => answered({ outcome: 'started', day: TODAY, turn: n });
/** His question while it is being answered, and the page that holds it. */
const asked = pending(2, { question: WORDS });
const withHisQuestion = () =>
  answered(chatPage([turn(1), asked], { pending: { day: TODAY, turn: 2, ageMs: 5 * SECOND } }));
const nothingCanBeSent = () => {
  expect(box()).toBeDisabled();
  for (const name of ['Send', 'Tap one', 'Tap two']) expect(button(name), name).toBeDisabled();
};
/** To the sign-in, or to the other man's page. Nothing of his chat stays in sight meanwhile. */
const toTheSignIn = () => {
  expect(h.hardReplace.mock.calls).toEqual([['/qareen/chat']]);
  const main = screen.getByRole('main');
  expect(main.children).toHaveLength(1); // the top alone, with the way back and the language
  expect(screen.queryByRole('alert')).toBeNull();
  expect(main).not.toHaveTextContent(/Question 1|Your figures/);
};
/** He taps "Back to my day". On a weak line that page comes seconds later; here it never does. */
function onHisWay(): void {
  window.history.replaceState(null, '', '/qareen/chat');
  const link = screen.getByRole('link', { name: 'Back to my day' });
  link.addEventListener('click', (e) => e.preventDefault(), { once: true });
  fireEvent.click(link);
}
/** It came as a document of its own, and he goes Back to this one, which the browser had kept. */
async function backHere(): Promise<void> {
  fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));
  await settle();
}

describe('before the page is alive', () => {
  type Page = Parameters<typeof chatView>;
  /** The page as the server sends it: in the document, its script not there yet. */
  function sentByServer(...page: Page): HTMLElement {
    const container = document.createElement('div');
    // A server has no window: a page that asks for one while it is drawn must fail here.
    const { window: win, document: doc } = globalThis;
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('document', undefined);
    try {
      container.innerHTML = renderToString(chatView(...page));
    } finally {
      vi.stubGlobal('window', win);
      vi.stubGlobal('document', doc);
    }
    document.body.append(container);
    return container;
  }
  /** Its script has come. Whatever React had to put right is in `putRight`. */
  function comesAlive(container: HTMLElement, ...page: Page) {
    const putRight: unknown[] = [];
    const { unmount } = render(chatView(...page), {
      container,
      hydrate: true,
      onRecoverableError: (e) => putRight.push(e),
    });
    return { putRight, unmount };
  }

  it.each([
    ['en', 'Your figures run to Sun 2 Mar.'],
    ['ar', 'أرقامك حتى الأحد 2 مارس.'],
  ] as const)('%s: the phone draws the very text the server sent', (lang, line) => {
    // 02:30 in Oman, when it is still yesterday on a server in UTC.
    vi.setSystemTime(Date.UTC(2031, 2, 3, 22, 30));
    const complaints = vi.spyOn(console, 'error').mockImplementation(() => {});
    on.poll = held().answer;
    const turns = [
      turn(4, { day: '2031-03-01', beforeCorrection: true }),
      turn(1, { day: '2031-03-03', answer: 'OMR 1,250\n✓ Noted', answerDir: 'rtl' }),
      turn(1, { state: 'failed', answer: null, answerCode: 'unfinished' }),
    ];
    const top = { dataTo: '2031-03-02', nextBefore: '2031-03-01.4', left: 3 };
    const pages = [
      drawn(turns, { ...top, retry: 'Question 1' }),
      drawn([...turns, pending(2)], { ...top, pending: { day: TODAY, turn: 2, ageMs: SECOND } }),
      drawn(turns, { ...top, status: 'not_ready' }),
      { state: 'unreachable' } as const,
    ];
    for (const page of pages) {
      vi.stubEnv('TZ', 'UTC');
      expect(new Date().getDate()).toBe(3); // the server really is in UTC
      const container = sentByServer(page, { lang });
      const text = container.textContent!;
      if (page.state === 'answered') expect(text).toContain(line);
      vi.stubEnv('TZ', 'Asia/Muscat');
      expect(new Date().getDate()).toBe(4);
      const { putRight, unmount } = comesAlive(container, page, { lang });
      expect(putRight).toEqual([]);
      expect(complaints).not.toHaveBeenCalled();
      expect(container.textContent).toBe(text);
      unmount();
    }
  });

  it('he can write already but not send; what he wrote stays, and goes out once he can', async () => {
    const page = drawn([turn(1)]);
    const container = sentByServer(page);
    const early = box();
    expect(early).toBeEnabled();
    for (const name of ['Send', 'Tap one', 'Tap two']) expect(button(name), name).toBeDisabled();
    early.value = WORDS;

    comesAlive(container, page);
    expect(box()).toBe(early);
    expect(early).toHaveValue(WORDS);
    on.ask = () => answered({ outcome: 'resting' });
    await tap('Send');
    expect(bodies('ask')).toMatchObject([{ text: WORDS }]);
  });
});

describe('he leaves the chat', () => {
  it('while Qareen writes: the running request is stopped, and no other goes out', async () => {
    on.ask = () => started();
    on.poll = held().answer;
    const page = show(drawn([turn(1)]));
    await send(WORDS);
    expect(ops()).toEqual(['ask', 'poll']);
    expect(calls[1]!.signal.aborted).toBe(false);
    page.unmount();
    expect(calls[1]!.signal.aborted).toBe(true);
    await pass(MINUTE);
    expect(ops()).toEqual(['ask', 'poll']);
  });

  it('while the chat is being read again: that is stopped too', async () => {
    on.page = held().answer;
    const page = show(drawn([turn(1)]));
    await awayFor(2 * MINUTE);
    expect(ops()).toEqual(['page']);
    expect(calls[0]!.signal.aborted).toBe(false);
    page.unmount();
    expect(calls[0]!.signal.aborted).toBe(true);
  });

  it('while his question is on its way: that is not stopped, it may have arrived', async () => {
    const asking = held();
    on.ask = asking.answer;
    const page = show(drawn([turn(1)]));
    await send(WORDS);
    page.unmount();
    await pass(10 * SECOND);
    expect(calls[0]!.signal.aborted).toBe(false);
    // Its late answer starts nothing: he is on another page.
    await asking.give(started());
    await pass(10 * SECOND);
    expect(ops()).toEqual(['ask']);
  });
});

describe('he goes on before he knows what becomes of his question', () => {
  /** He sends, and is on another page while it is on its way. */
  async function sendAndGoOn() {
    const asking = held();
    on.ask = asking.answer;
    const first = show(drawn([turn(1)]));
    await send(WORDS);
    first.unmount();
    return asking;
  }
  /** Later, by a page that the server has just drawn. */
  const openAgain = async (page = drawn([turn(1)])) => {
    const view = show(page);
    await settle();
    return view;
  };

  /** He sends what stands in the box, and it is taken. Did it go out under the id of the first time? */
  async function sendsAgain(): Promise<boolean> {
    on.ask = () => started();
    on.poll = held().answer;
    await tap('Send');
    expect(chat()).toEqual([...ONE, `You: ${WORDS}`, WRITING]);
    const [first, second] = bodies('ask').slice(-2);
    expect({ ...second, requestId: '' }).toEqual({ ...first, requestId: '' });
    return first!.requestId === second!.requestId;
  }

  // Without an answer it may have arrived: the same id, so it is one question. Any answer spends it.
  it.each([
    ['no signal', () => new Response('', { status: 502 }), true],
    ['the engine is down', engineDown, true],
    ['his sign-in had ended', signedOut, true],
    ['the engine is busy', () => answered({ outcome: 'busy' }), false],
    ['the chat rests', () => answered({ outcome: 'resting' }), false],
  ])(
    'and it is not taken (%s): the next chat says so, his words are in the box, and Send asks once, under the right id',
    async (_why, reply, sameId) => {
      const asking = await sendAndGoOn();
      await asking.give(reply());
      await openAgain();
      expect(chat()).toEqual(ONE);
      expect(box()).toHaveValue(WORDS);
      expect(under()).toEqual([COULD_NOT_SEND]);
      expect(await sendsAgain()).toBe(sameId);
    }
  );

  describe('and the chat is closed when he opens it', () => {
    type Closed = [what: string, page: Partial<RawPage>, reply: () => Response, line: string];
    const CLOSED: Closed[] = [
      ['it rests', { available: false }, () => answered({ outcome: 'resting' }), RESTS],
      [
        'no question is left for today',
        { left: 0 },
        () => answered({ outcome: 'limited' }),
        ALL_FOR_TODAY,
      ],
      [
        'his page is not ready any more',
        { status: 'not_ready', available: false },
        () => answered({ outcome: 'not_ready', status: 'not_ready' }),
        "You can ask again once today's page is ready.",
      ],
      [
        'it is his day off by now',
        { status: 'no_page_today', available: false },
        engineDown,
        'You can ask again on your next working day.',
      ],
    ];
    it.each(CLOSED)(
      '(%s): he reads that it was not sent, and his words wait for a box, also if he goes on once more before there is one',
      async (_what, page, reply, line) => {
        const asking = await sendAndGoOn();
        await asking.give(reply());
        for (let i = 0; i < 2; i++) {
          const closed = await openAgain(drawn([turn(1)], page));
          noBox();
          expect(under()).toEqual([line, LAST_NOT_SENT]);
          closed.unmount();
        }
        await openAgain();
        expect(box()).toHaveValue(WORDS);
        expect(under()).toEqual([COULD_NOT_SEND]);
      }
    );

    it('and it did arrive, only the reply was lost: the closed chat says why it is closed, and no more', async () => {
      const asking = await sendAndGoOn();
      await asking.give(new Response('', { status: 502 }));
      await openAgain(drawn([turn(1), turn(2, { question: WORDS })], { left: 0 }));
      expect(under()).toEqual([ALL_FOR_TODAY]);
    });

    it('while it is still on its way: nothing is said before that is known', async () => {
      const asking = await sendAndGoOn();
      on.page = () => answered(chatPage([turn(1)], { left: 0 }));
      await openAgain(drawn([turn(1)], { left: 0 }));
      expect(under()).toEqual([]);
      await asking.give(answered({ outcome: 'limited' }));
      expect(under()).toEqual([ALL_FOR_TODAY, LAST_NOT_SENT]);
    });

    it('and another man opens it: he reads nothing of it', async () => {
      const { ChatView } = await import('@/components/qareen/ChatView');
      const asking = await sendAndGoOn();
      await asking.give(engineDown());
      const page = drawn([], { left: 0 });
      render(<ChatView account="cqareenfixture0000000002" lang="en" day={TODAY} page={page} />);
      await settle();
      expect(under()).toEqual([ALL_FOR_TODAY]);
    });

    it('a one-tap question that was not taken is no question in his words: only why it is closed', async () => {
      on.ask = () => answered({ outcome: 'limited' });
      show(drawn([turn(1)]));
      await tap('Tap one');
      expect(under()).toEqual([ALL_FOR_TODAY]);
    });

    describe('and he had tapped a question after it: that was his last one, if it was taken', () => {
      const done = turn(2, { question: 'Tap one' });
      const closedAfter = (...turns: RawTurn[]) => drawn([turn(1), ...turns], { left: 0 });

      it.each([
        ['he has its answer', () => started()],
        ['only its reply was lost', noSignal],
      ])(
        'in the chat (%s): nothing is said of his words, before he goes or after he has come back; they wait for a box all the same',
        async (_how, reply) => {
          on.ask = engineDown;
          on.page = () => answered(chatPage([turn(1)]));
          const first = show(drawn([turn(1)]));
          await send(WORDS);
          expect(under()).toEqual([COULD_NOT_SEND]);
          on.ask = reply;
          on.poll = () => answered(polled(done));
          on.page = () => answered(chatPage([turn(1), done], { left: 0 }));
          await tap('Tap one');
          expect(chat().at(-1)).toBe('Qareen: Answer 2');
          expect(under()).toEqual([ALL_FOR_TODAY]);
          first.unmount();
          const closed = await openAgain(closedAfter(done));
          expect(under()).toEqual([ALL_FOR_TODAY]);
          closed.unmount();
          await openAgain(drawn([turn(1), done]));
          expect(box()).toHaveValue(WORDS);
          expect(under()).toEqual([COULD_NOT_SEND]);
        }
      );

      it.each<[how: string, reply: () => Response, after: RawTurn[], lines: string[]]>([
        ['it was taken: no word of his', () => started(), [done], [ALL_FOR_TODAY]],
        [
          'the same, but its reply was lost',
          () => new Response('', { status: 502 }),
          [done],
          [ALL_FOR_TODAY],
        ],
        [
          'it was not taken either: he reads that his was not sent',
          () => answered({ outcome: 'limited' }),
          [],
          [ALL_FOR_TODAY, LAST_NOT_SENT],
        ],
      ])('on his day; %s', async (_how, reply, after, lines) => {
        const { askQuestion } = await import('@/lib/qareen/browser');
        const asking = await sendAndGoOn();
        await asking.give(engineDown());
        on.ask = reply;
        await askQuestion(ME, { requestId: 'made-up', quick: 'who_owes' });
        await openAgain(closedAfter(...after));
        expect(under()).toEqual(lines);
      });

      it('on his way out, before the page he goes to was there: nothing is said of his words', async () => {
        const asking = held();
        on.ask = asking.answer;
        on.page = () => answered(chatPage([turn(1)]));
        const first = show(drawn([turn(1)]));
        await send(WORDS);
        onHisWay();
        await asking.give(engineDown());
        on.ask = () => started();
        on.poll = held().answer;
        await tap('Tap one');
        first.unmount();
        await openAgain(closedAfter(done));
        expect(under()).toEqual([ALL_FOR_TODAY]);
      });

      it('and then he sent the same words once more: they are his last question again', async () => {
        on.ask = engineDown;
        on.page = () => answered(chatPage([turn(1)]));
        const first = show(drawn([turn(1)]));
        await send(WORDS);
        on.ask = () => started();
        on.poll = () => answered(polled(done));
        on.page = () => answered(chatPage([turn(1), done]));
        await tap('Tap one');
        on.ask = () => answered({ outcome: 'limited' });
        await tap('Send');
        expect(under()).toEqual([ALL_FOR_TODAY, LAST_NOT_SENT]);
        first.unmount();
        await openAgain(closedAfter(done));
        expect(under()).toEqual([ALL_FOR_TODAY, LAST_NOT_SENT]);
      });
    });

    it('and opens again while he looks on: there they are', async () => {
      const asking = await sendAndGoOn();
      await asking.give(engineDown());
      await openAgain(drawn([turn(1)], { available: false }));
      noBox();
      expect(under()).toEqual([RESTS, LAST_NOT_SENT]);
      on.page = () => answered(chatPage([turn(1)]));
      await awayFor(MINUTE);
      expect(box()).toHaveValue(WORDS);
      expect(under()).toEqual([COULD_NOT_SEND]);
    });

    it('and he had stayed: he read that it failed, then the chat closed over his words, and he went on. They are not lost either', async () => {
      const reading = held();
      on.ask = engineDown;
      on.page = reading.answer;
      const first = show(drawn([turn(1)]));
      await send(WORDS);
      expect(under()).toEqual([COULD_NOT_SEND]);
      await reading.give(answered(chatPage([turn(1)], { available: false })));
      noBox();
      expect(under()).toEqual([RESTS, LAST_NOT_SENT]);
      first.unmount();
      await openAgain();
      expect(box()).toHaveValue(WORDS);
      expect(under()).toEqual([COULD_NOT_SEND]);
      expect(await sendsAgain()).toBe(true);
    });

    it.each<[string, () => Response, Partial<RawPage>, string]>([
      ['no question is left for today', () => answered({ outcome: 'limited' }), { left: 0 }, ALL_FOR_TODAY],
      ['it rests', () => answered({ outcome: 'resting' }), { available: false }, RESTS],
      [
        'his page is not ready any more',
        () => answered({ outcome: 'not_ready', status: 'not_ready' }),
        { status: 'not_ready', available: false },
        "You can ask again once today's page is ready.",
      ],
    ])(
      'and he had stayed and read why (%s): his words wait for a box all the same',
      async (_why, reply, closed, line) => {
        on.ask = reply;
        on.page = () => answered(chatPage([turn(1)], closed));
        const first = show(drawn([turn(1)]));
        await send(WORDS);
        await awayFor(MINUTE);
        noBox();
        expect(under()).toEqual([line, LAST_NOT_SENT]);
        first.unmount();
        await openAgain();
        expect(box()).toHaveValue(WORDS);
        expect(under()).toEqual([COULD_NOT_SEND]);
        // That answer has spent the id.
        expect(await sendsAgain()).toBe(false);
      }
    );

    it('and he had stayed, was told “a moment, please”, and went on before the answer to the other one: the same', async () => {
      const other = pending(2, { question: 'Asked on his other phone' });
      on.ask = () => answered({ outcome: 'busy' });
      on.poll = held().answer;
      on.page = () =>
        answered(chatPage([turn(1), other], { pending: { day: TODAY, turn: 2, ageMs: SECOND } }));
      const first = show(drawn([turn(1)]));
      await send(WORDS);
      noBox();
      first.unmount();
      await openAgain(drawn([turn(1), turn(2, { question: other.question })]));
      expect(box()).toHaveValue(WORDS);
      expect(under()).toEqual([COULD_NOT_SEND]);
    });

    it('but words he had taken out of the box himself do not come back', async () => {
      const reading = held();
      on.ask = engineDown;
      on.page = reading.answer;
      const first = show(drawn([turn(1)]));
      await send(WORDS);
      write('');
      await reading.give(answered(chatPage([turn(1)], { available: false })));
      noBox();
      expect(under()).toEqual([RESTS]);
      first.unmount();
      await openAgain();
      expect(box()).toHaveValue('');
      expect(under()).toEqual([]);
    });
  });

  it('and another question is being answered when he opens the chat: his words wait for the box, also if he goes on before that', async () => {
    const asking = await sendAndGoOn();
    await asking.give(engineDown());
    const other = pending(2, { question: 'Tap one' });
    const answering = { pending: { day: TODAY, turn: 2, ageMs: SECOND } };
    on.poll = held().answer;
    const busy = await openAgain(drawn([turn(1), other], answering));
    noBox();
    busy.unmount();

    const done = turn(2, { question: 'Tap one' });
    on.poll = () => answered(polled(done));
    on.page = () => answered(chatPage([turn(1), done]));
    await openAgain(drawn([turn(1), other], answering));
    expect(chat().at(-1)).toBe('Qareen: Answer 2');
    expect(box()).toHaveValue(WORDS);
    expect(under()).toEqual([COULD_NOT_SEND]);
  });

  it('and he taps a question on his day, which is answered first: the chat waits for both before it says anything', async () => {
    const { askQuestion } = await import('@/lib/qareen/browser');
    const asking = await sendAndGoOn(); // on a slow line
    on.ask = () => started(2);
    await askQuestion(ME, { requestId: 'made-up', quick: 'explain' });
    const turns = [turn(1), turn(2, { question: 'Tap two' }), turn(3, { question: WORDS })];
    on.page = () => answered(chatPage(turns));
    await openAgain(drawn(turns.slice(0, 2)));
    nothingCanBeSent();
    expect([ops(), under()]).toEqual([['ask', 'ask'], []]);
    await asking.give(started(3));
    expect(ops()).toEqual(['ask', 'ask', 'page']);
    expect(chat().at(-2)).toBe(`You: ${WORDS}`);
    expect(box()).toHaveValue('');
    expect(under()).toEqual([]);
  });

  it('and it did arrive, only the reply was lost: nothing is said and nothing is put back', async () => {
    const asking = await sendAndGoOn();
    await asking.give(new Response('', { status: 502 }));
    await openAgain(drawn([turn(1), turn(2, { question: WORDS })]));
    expect(chat()).toEqual([...ONE, `You: ${WORDS}`, 'Qareen: Answer 2']);
    expect(box()).toHaveValue('');
    expect(under()).toEqual([]);
  });

  it('and it is taken: nothing of it is remembered', async () => {
    const asking = await sendAndGoOn();
    await asking.give(started());
    on.page = () => answered(chatPage([turn(1)])); // a page from before it
    await openAgain();
    expect(box()).toHaveValue('');
    expect(under()).toEqual([]);
  });

  it.each([
    ['without an answer', engineDown, true],
    ['with one', () => answered({ outcome: 'busy' }), false],
  ])(
    'and it fails before the page he goes to is there (%s): the next chat says so all the same',
    async (_how, reply, sameId) => {
      const asking = held();
      on.ask = asking.answer;
      on.page = () => answered(chatPage([turn(1)]));
      const first = show(drawn([turn(1)]));
      await send(WORDS);
      onHisWay();
      await asking.give(reply());
      first.unmount();
      await openAgain();
      expect(box()).toHaveValue(WORDS);
      expect(under()).toEqual([COULD_NOT_SEND]);
      expect(await sendsAgain()).toBe(sameId);
    }
  );

  it('and it fails on his way out, he sends other words, and those are taken before that page is there: the first ones do not come back', async () => {
    const asking = held();
    on.ask = asking.answer;
    on.page = () => answered(chatPage([turn(1)]));
    const first = show(drawn([turn(1)]));
    await send(WORDS);
    onHisWay();
    await asking.give(engineDown());
    on.ask = () => started();
    on.poll = held().answer;
    await send('What do I sell most?');
    first.unmount();
    await openAgain(drawn([turn(1), turn(2, { question: 'What do I sell most?' })]));
    expect(box()).toHaveValue('');
    expect(under()).toEqual([]);
  });

  it('and he is on his way out again when his words come back into the box: the next chat has them too', async () => {
    const asking = await sendAndGoOn(); // on a slow line
    on.page = () => answered(chatPage([turn(1)]));
    const second = await openAgain();
    onHisWay();
    await asking.give(engineDown());
    expect(box()).toHaveValue(WORDS);
    second.unmount();
    await openAgain();
    expect(box()).toHaveValue(WORDS);
    expect(under()).toEqual([COULD_NOT_SEND]);
  });

  it('and he had read that it failed, tapped a question instead and went on while that was on its way: the older words are not put back', async () => {
    on.ask = engineDown;
    on.page = () => answered(chatPage([turn(1)]));
    const first = show(drawn([turn(1)]));
    await send(WORDS);
    expect(under()).toEqual([COULD_NOT_SEND]);
    const asking = held();
    on.ask = asking.answer;
    await tap('Tap one');
    first.unmount();
    await asking.give(engineDown());
    await openAgain();
    expect(box()).toHaveValue('');
    expect(under()).toEqual([]);
  });

  it.each([
    ['he read that before he left', async () => {}, onHisWay],
    ['he was on his way, and stayed after all to read it', onHisWay, backHere],
  ])('and %s: what he leaves in the box is not remembered', async (_what, before, after) => {
    const asking = held();
    on.ask = asking.answer;
    on.page = () => answered(chatPage([turn(1)]));
    const first = show(drawn([turn(1)]));
    await send(WORDS);
    await before();
    await asking.give(engineDown());
    expect(under()).toEqual([COULD_NOT_SEND]);
    await after();
    first.unmount();
    await openAgain();
    expect(box()).toHaveValue('');
    expect(under()).toEqual([]);
  });

  it('and he is back before it has failed: the chat waits for it, and says so then', async () => {
    const asking = await sendAndGoOn();
    on.page = () => answered(chatPage([turn(1)]));
    await openAgain();
    nothingCanBeSent();
    expect(box()).toHaveValue('');
    await asking.give(new Response('', { status: 502 }));
    expect(ops()).toEqual(['ask', 'page']);
    expect(box()).toBeEnabled();
    expect(box()).toHaveValue(WORDS);
    expect(under()).toEqual([COULD_NOT_SEND]);
  });

  it('and the chat cannot be read when he comes back: it is said once that has worked', async () => {
    const asking = await sendAndGoOn();
    await asking.give(new Response('', { status: 502 }));
    const kept = await openAgain({ state: 'unreachable' });
    kept.unmount();
    on.page = noSignal;
    await openAgain({ state: 'unreachable' });
    await tap('Try again');
    noBox();
    on.page = () => answered(chatPage([turn(1)]));
    await tap('Try again');
    expect(box()).toHaveValue(WORDS);
    expect(under()).toEqual([COULD_NOT_SEND]);
  });

  it('it is said once: what he does with his words then is his affair', async () => {
    const asking = await sendAndGoOn();
    await asking.give(engineDown());
    (await openAgain()).unmount();
    await openAgain();
    expect(box()).toHaveValue('');
    expect(under()).toEqual([]);
  });

  it('a one-tap question, or words he had not sent, are not remembered', async () => {
    const asking = held();
    on.ask = asking.answer;
    const first = show(drawn([turn(1)]));
    write('half a question');
    await tap('Tap one');
    first.unmount();
    await asking.give(engineDown());
    await openAgain();
    expect(box()).toHaveValue('');
    expect(under()).toEqual([]);
  });

  it('another man opens the chat: he sees nothing of it, and it is gone', async () => {
    const { ChatView } = await import('@/components/qareen/ChatView');
    const asking = await sendAndGoOn();
    await asking.give(engineDown());
    const his = render(
      <ChatView account="cqareenfixture0000000002" lang="en" day={TODAY} page={drawn([])} />
    );
    await settle();
    expect(box()).toHaveValue('');
    expect(document.body.textContent).not.toContain(WORDS);
    his.unmount();
    await openAgain();
    expect(box()).toHaveValue('');
    expect(under()).toEqual([]);
  });

  it.each([
    ['on the page he went to', true],
    ['in the chat itself', false],
  ])(
    'he signs out %s before it has even failed: nothing of it is remembered',
    async (_where, elsewhere) => {
      const asking = held();
      on.ask = asking.answer;
      const first = show(drawn([turn(1)]));
      await send(WORDS);
      if (elsewhere) first.unmount();
      announceSignOut();
      first.unmount();
      await asking.give(signedOut());
      await openAgain();
      expect(box()).toHaveValue('');
      expect(under()).toEqual([]);
    }
  );
});

describe('he comes back to the chat', () => {
  it('while Qareen writes, to the copy Next kept: nothing can be sent, and then his one question stands there', async () => {
    on.ask = () => started();
    on.poll = () => answered(polled(asked));
    const kept = drawn([turn(1)]);
    const first = show(kept);
    await send(WORDS);
    first.unmount();

    const reading = held();
    on.page = reading.answer;
    show(kept);
    await settle();
    expect(chat()).toEqual(ONE); // the copy knows nothing of his question
    nothingCanBeSent();
    expect(screen.getByRole('log')).toHaveAttribute('aria-busy', 'true');
    expect(sent('page')).toHaveLength(1);

    await reading.give(withHisQuestion());
    expect(chat()).toEqual([...ONE, `You: ${WORDS}`, WRITING]);
    noBox();

    const done = turn(2, { question: WORDS });
    on.poll = () => answered(polled(done));
    on.page = () => answered(chatPage([turn(1), done]));
    await pass(3 * SECOND);
    expect(chat()).toEqual([...ONE, `You: ${WORDS}`, 'Qareen: Answer 2']);
    expect(box()).toBeEnabled();
    expect(sent('ask')).toHaveLength(1);
  });

  it.each([
    ['the copy Next kept', true],
    ['a page the server has just drawn', false],
  ])(
    'while his question is still on its way, to %s: the chat is read only after it, so it is there',
    async (_name, same) => {
      const asking = held();
      on.ask = asking.answer;
      on.poll = held().answer;
      on.page = withHisQuestion;
      const kept = drawn([turn(1)]);
      const first = show(kept);
      await send(WORDS);
      first.unmount();
      show(same ? kept : drawn([turn(1)]));
      await pass(5 * SECOND);
      expect(ops()).toEqual(['ask']);
      nothingCanBeSent();

      await asking.give(started());
      expect(ops()).toEqual(['ask', 'page', 'poll']);
      expect(chat()).toEqual([...ONE, `You: ${WORDS}`, WRITING]);
    }
  );

  it('to a page the server drew just before his question arrived: that one is read again as well', async () => {
    on.ask = () => started();
    on.poll = held().answer;
    on.page = withHisQuestion;
    const first = show(drawn([turn(1)]));
    await send(WORDS);
    first.unmount();
    show(drawn([turn(1)])); // not the same copy, and without his question
    expect(chat()).toEqual(ONE);
    nothingCanBeSent();
    await settle();
    expect(sent('page')).toHaveLength(1);
    expect(chat()).toEqual([...ONE, `You: ${WORDS}`, WRITING]);
  });

  it('though he had asked nothing: the copy Next kept is read again before anything can be sent from it', async () => {
    const reading = held();
    on.page = reading.answer;
    const kept = drawn([turn(1)]);
    show(kept).unmount();
    show(kept);
    nothingCanBeSent();
    await reading.give(answered(chatPage([turn(1), turn(2)])));
    expect(chat()).toEqual([...ONE, 'You: Question 2', 'Qareen: Answer 2']);
    expect(box()).toBeEnabled();
    expect(ops()).toEqual(['page']);
  });

  it('words that an old copy puts back after a failure are not offered again: he has sent them since', async () => {
    const failed = turn(1, {
      question: WORDS,
      state: 'failed',
      answer: null,
      answerCode: 'failed',
    });
    const turns = [failed, turn(2, { question: WORDS })];
    on.ask = () => started();
    on.poll = () => answered(polled(turns[1]!));
    on.page = () => answered(chatPage(turns));
    const kept = drawn([failed], { retry: WORDS });
    const first = show(kept);
    expect(box()).toHaveValue(WORDS);
    await tap('Send');
    expect(box()).toHaveValue('');
    first.unmount();
    show(kept);
    await settle();
    expect(chat().at(-1)).toBe('Qareen: Answer 2');
    expect(box()).toBeEnabled();
    expect(box()).toHaveValue('');
  });

  it('to a new page with his question on it: it is taken as it is', async () => {
    on.ask = () => started();
    on.poll = held().answer;
    const first = show(drawn([turn(1)]));
    await send(WORDS);
    first.unmount();
    show(drawn([turn(1), turn(2, { question: WORDS })]));
    await settle();
    expect(sent('page')).toEqual([]);
    expect(box()).toBeEnabled();
  });

  it('a page the server draws anew under him: its turns come in, and his words stay', async () => {
    const { rerender } = show(drawn([turn(1)]));
    write(WORDS);
    rerender(chatView(drawn([turn(1), turn(2)])));
    expect(chat()).toEqual([...ONE, 'You: Question 2', 'Qareen: Answer 2']);
    expect(box()).toBeEnabled();
    expect(box()).toHaveValue(WORDS);
  });
});

describe('he comes back to the phone', () => {
  it('within a minute nothing is read; after a minute the chat is, and he can go on writing meanwhile', async () => {
    const reading = held();
    on.page = reading.answer;
    show(drawn([turn(1)]));
    await awayFor(MINUTE - 1);
    expect(calls).toEqual([]);
    await awayFor(MINUTE);
    expect(bodies('page')).toEqual([{ account: ME }]);
    expect(box()).toBeEnabled();
    write('typed meanwhile');
    await reading.give(answered(chatPage([turn(1), turn(2)], { left: 3 })));
    expect(chat()).toEqual([...ONE, 'You: Question 2', 'Qareen: Answer 2']);
    expect(screen.getByText('3 questions left today')).toBeVisible();
    expect(box()).toHaveValue('typed meanwhile');
  });

  it.each([10, 45, 59, 120])(
    'while Qareen was writing, after %i s: the answer that has come since is there at once',
    async (s) => {
      const done = turn(2, { question: WORDS });
      on.ask = () => started();
      on.poll = held().answer;
      on.page = () => answered(chatPage([turn(1), done]));
      show(drawn([turn(1)]));
      await send(WORDS);
      await awayFor(s * SECOND);
      expect(ops()).toEqual(['ask', 'poll', 'page']);
      expect(chat()).toEqual([...ONE, `You: ${WORDS}`, 'Qareen: Answer 2']);
      expect(box()).toBeEnabled();
      expect(box()).toHaveValue('');
    }
  );

  it('while Qareen was writing, in the very moment its answer was being finished: the page still lists it as open and names none, and the answer comes by itself', async () => {
    const answering = held();
    on.ask = () => started();
    on.poll = answering.answer;
    on.page = () => answered(chatPage([turn(1), asked]));
    show(drawn([turn(1)]));
    await send(WORDS);
    await awayFor(5 * SECOND);
    expect(ops()).toEqual(['ask', 'poll', 'page']);
    expect(chat().at(-1)).toBe(WRITING);
    noBox();
    const done = turn(2, { question: WORDS });
    on.page = () => answered(chatPage([turn(1), done]));
    await answering.give(answered(polled(done)));
    expect(chat().at(-1)).toBe('Qareen: Answer 2');
    expect(box()).toBeEnabled();
  });

  it('while Qareen was writing, and there is no signal: after his 40 seconds nothing goes on "writing"', async () => {
    on.ask = () => started();
    on.poll = held().answer;
    on.page = noSignal;
    show(drawn([turn(1)]));
    await send(WORDS);
    await awayFor(39 * SECOND);
    expect(chat().at(-1)).toBe(WRITING);
    // The timers of the page slept with the phone.
    await awayFor(SECOND);
    expect(chat().at(-1)).toBe('Tap to check again');
  });

  it('once he has been asked to tap: each return looks as well, once', async () => {
    const waiting = { pending: { day: TODAY, turn: 2, ageMs: 45 * SECOND } };
    on.page = () => answered(chatPage([turn(1), asked], waiting));
    show(drawn([turn(1), asked], waiting));
    await awayFor(5 * SECOND);
    expect(ops()).toEqual(['page']);
    expect(chat().at(-1)).toBe('Tap to check again');
    on.page = () => answered(chatPage([turn(1), turn(2, { question: WORDS })]));
    await awayFor(5 * SECOND);
    expect(chat().at(-1)).toBe('Qareen: Answer 2');
    // Nothing is waited for any more.
    await awayFor(5 * SECOND);
    expect(ops()).toEqual(['page', 'page']);
  });

  it('his page was corrected meanwhile: the older answers are marked the next time the chat is read', async () => {
    on.page = () => answered(chatPage([turn(1, { beforeCorrection: true })]));
    show(drawn([turn(1)]));
    expect(chat()).toEqual(ONE);
    await awayFor(2 * MINUTE);
    expect(chat()).toEqual(['Today', "Before today's correction of your page:", ...ONE.slice(1)]);
  });

  it('to a document the browser had kept whole: nothing can be sent before the chat has been read', async () => {
    const reading = held();
    on.page = reading.answer;
    show(drawn([turn(1)]));
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: false }));
    await settle();
    expect(calls).toEqual([]);
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
    await settle();
    expect(ops()).toEqual(['page']);
    nothingCanBeSent();
    expect(chat()).toEqual(ONE); // still the same day
    await reading.give(answered(chatPage([turn(1)])));
    expect(box()).toBeEnabled();
  });
});

describe('the chat was left open over night', () => {
  const TOMORROW = '2031-03-05';
  /** From 09:00 to 07:30 the next morning. */
  const NIGHT = 22.5 * HOUR;

  it('in the morning nothing is called today, and “that is all for today” is gone; then the new day is there', async () => {
    const reading = held();
    on.page = reading.answer;
    show(drawn([turn(30)], { left: 0 }));
    expect(chat()[0]).toBe('Today');
    expect(under()).toEqual(["That is all for today — I am back with tomorrow's page."]);
    await awayFor(NIGHT);
    expect(ops()).toEqual(['page']);
    expect(chat()[0]).toBe('Tue 4 Mar');
    expect(under()).toEqual([]);

    await reading.give(answered(chatPage([turn(30)], { today: TOMORROW, left: 30 })));
    expect(chat()[0]).toBe('Yesterday');
    expect(under()).toEqual([]);
    expect(box()).toBeEnabled();
    // And that was all: his next look is on the same day.
    await awayFor(5 * SECOND);
    expect(ops()).toEqual(['page']);
  });

  it('twenty seconds over midnight in Oman are enough: nothing can be sent, and his words stay', async () => {
    vi.setSystemTime(Date.UTC(2031, 2, 4, 19, 59, 50));
    on.page = held().answer;
    show(drawn([turn(1)]));
    write(WORDS);
    await awayFor(5 * SECOND);
    expect(calls).toEqual([]);
    await awayFor(20 * SECOND);
    expect(ops()).toEqual(['page']);
    expect(chat()[0]).toBe('Tue 4 Mar');
    nothingCanBeSent();
    expect(box()).toHaveValue(WORDS);
  });

  it('and it stays before his eyes: a minute after midnight in Oman nothing is called today any more, and the chat is read once', async () => {
    vi.setSystemTime(Date.UTC(2031, 2, 4, 19, 58));
    on.page = () => answered(chatPage([turn(1)], { today: TOMORROW }));
    show(drawn([turn(1)]));
    write(WORDS);
    await pass(2 * MINUTE);
    expect([ops(), chat()[0]]).toEqual([[], 'Today']);
    await pass(61 * SECOND);
    expect([ops(), chat()[0]]).toEqual([['page'], 'Yesterday']);
    expect(box()).toBeEnabled();
    expect(box()).toHaveValue(WORDS);
    await pass(10 * MINUTE);
    expect(ops()).toEqual(['page']);
  });

  it('without a signal he can still read his chat, but not send; “Try again” brings the new day', async () => {
    on.page = noSignal;
    show(drawn([turn(1)]));
    write(WORDS);
    await awayFor(NIGHT);
    expect(chat()).toEqual(['Tue 4 Mar', 'You: Question 1', 'Qareen: Answer 1']);
    expect(screen.getByRole('alert')).toHaveTextContent(CANNOT_BE_REACHED);
    nothingCanBeSent();
    expect(box()).toHaveValue(WORDS);

    on.page = () => answered(chatPage([turn(1)], { today: TOMORROW }));
    await tap('Try again');
    expect(ops()).toEqual(['page', 'page']);
    expect(chat()[0]).toBe('Yesterday');
    expect(under()).toEqual([]);
    expect(box()).toBeEnabled();
    expect(box()).toHaveValue(WORDS);
  });

  it('his sign-in has ended and the box holds words: they stay, and “Try again” leads to the sign-in', async () => {
    on.page = signedOut;
    show(drawn([turn(1)]));
    write(WORDS);
    await awayFor(NIGHT);
    expect(h.hardReplace).not.toHaveBeenCalled();
    expect(box()).toHaveValue(WORDS);
    expect(alerts()).toEqual([SIGN_IN_ENDED]);
    nothingCanBeSent();
    await tap('Try again');
    toTheSignIn();
  });

  it('his sign-in has ended and the box is empty: to the sign-in at once', async () => {
    on.page = signedOut;
    show(drawn([turn(1)]));
    await awayFor(NIGHT);
    toTheSignIn();
  });

  it('the copy Next kept of yesterday’s chat is not shown as today’s either', async () => {
    const kept = drawn([turn(1)]);
    show(kept).unmount();
    vi.setSystemTime(NINE + 24 * HOUR);
    on.page = held().answer;
    show(kept);
    expect(chat()[0]).toBe('Tue 4 Mar');
    nothingCanBeSent();
    await settle();
    expect(ops()).toEqual(['page']);
  });

  it('drawn on one day and alive only on the next: read once, and he can write meanwhile', async () => {
    const MONDAY = '2031-03-03';
    const reading = held();
    on.page = reading.answer;
    show(drawn([turn(1, { day: MONDAY })], { today: MONDAY }), { day: MONDAY });
    await settle();
    expect(ops()).toEqual(['page']);
    expect(box()).toBeEnabled();
    await reading.give(answered(chatPage([turn(1, { day: MONDAY })])));
    expect(chat()[0]).toBe('Yesterday');
    await awayFor(5 * SECOND);
    expect(ops()).toEqual(['page']);
  });

  it('a phone three days ahead is not taken for another day again and again', async () => {
    vi.setSystemTime(NINE + 72 * HOUR);
    on.page = () => answered(chatPage([turn(1)]));
    show(drawn([turn(1)]));
    for (let look = 0; look < 5; look++) await awayFor(5 * SECOND);
    expect(ops()).toEqual(['page']);
    expect(chat()).toEqual(ONE); // the engine's today, not the phone's
    expect(box()).toBeEnabled();
  });
});

describe('his sign-in has ended', () => {
  it('his words stay the first time; the second time in a row he is led to the sign-in', async () => {
    on.ask = signedOut;
    show(drawn([turn(1)]));
    await send(WORDS);
    expect(under()).toEqual([SIGN_IN_ENDED]);
    expect(box()).toHaveValue(WORDS);
    expect(h.hardReplace).not.toHaveBeenCalled();
    await tap('Send');
    toTheSignIn();
    expect(bodies('ask')[1]).toEqual(bodies('ask')[0]); // still the same question, under its id
  });

  describe('while there are words of his in the box', () => {
    type Did = [what: string, acts: () => Promise<void>, beneath: () => Element];
    const theChat = () => screen.getByRole('log');
    // “Tap to check again” has a story of its own below: there is no box beside it.
    it.each<Did>([
      ['he taps Send', () => tap('Send'), theChat],
      ['he taps a one-tap question', () => tap('Tap one'), theChat],
      [
        'he taps “Show earlier messages”',
        () => tap('Show earlier messages'),
        () => button('Show earlier messages'),
      ],
      ['he taps the other language', () => tap(ARABIC), () => button(ARABIC).parentElement!],
      ['the chat has to be read first, as after a night', () => awayFor(24 * HOUR), theChat],
    ])('%s: he reads it there, once, and stays', async (_what, acts, beneath) => {
      // His phone is wrong about its signal as well: this server did answer.
      phoneSays('no signal');
      for (const op of ['ask', 'page', 'earlier', 'lang'] as const) on[op] = signedOut;
      show(drawn([turn(1)], { nextBefore: '2031-03-02.7' }));
      write(WORDS);
      await acts();
      expect(alerts()).toEqual([SIGN_IN_ENDED]);
      const line = screen.getByRole('alert');
      expect(beneath().parentElement).toContainElement(line);
      const follows = beneath().compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING;
      expect(follows).toBeTruthy();
      expect(box()).toHaveValue(WORDS);
      expect(h.hardReplace).not.toHaveBeenCalled();
    });

    it('he signs in again in another tab and comes back: the line goes, and what was not sent is said', async () => {
      on.ask = signedOut;
      show(drawn([turn(1)]));
      await send(WORDS);
      expect(under()).toEqual([SIGN_IN_ENDED]);
      on.page = () => answered(chatPage([turn(1)]));
      await awayFor(MINUTE);
      expect(under()).toEqual([COULD_NOT_SEND]);
      expect(box()).toHaveValue(WORDS);
      // Had he only tapped, there is nothing left to say.
      on.ask = signedOut;
      write('half a question');
      await tap('Tap one');
      expect(under()).toEqual([SIGN_IN_ENDED]);
      await awayFor(MINUTE);
      expect(alerts()).toEqual([]);
    });

    it('he signs in again in another tab, and asks: at “Show earlier messages” the line goes with that tap', async () => {
      on.earlier = signedOut;
      show(drawn([turn(1)], { nextBefore: '2031-03-02.7' }));
      write(WORDS);
      await tap('Show earlier messages');
      expect(alerts()).toEqual([SIGN_IN_ENDED]);
      on.ask = () => started();
      on.poll = () => answered(polled(asked));
      await tap('Send');
      expect(chat().at(-1)).toBe(WRITING);
      expect(alerts()).toEqual([]);
    });

    it.each<[what: string, happens: () => Promise<void>]>([
      [
        'with whatever he taps next',
        async () => {
          fireEvent.click(box());
          await settle();
        },
      ],
      ['when the chat has been read: he is signed in again', () => awayFor(MINUTE)],
    ])('beside the language it goes %s', async (_what, happens) => {
      on.lang = signedOut;
      on.page = () => answered(chatPage([turn(1)]));
      show(drawn([turn(1)]));
      write(WORDS);
      await tap(ARABIC);
      expect(alerts()).toEqual([SIGN_IN_ENDED]);
      await happens();
      expect(alerts()).toEqual([]);
      expect(box()).toHaveValue(WORDS);
    });

    it('under the chat it goes when the chat has been read, though Qareen is still at work on his question', async () => {
      on.ask = () => started();
      on.poll = signedOut;
      on.page = signedOut;
      show(drawn([turn(1)]));
      write('half a question');
      await tap('Tap one');
      await pass(40 * SECOND);
      await tap('Tap to check again');
      expect(alerts()).toEqual([SIGN_IN_ENDED]);
      const waiting = { pending: { day: TODAY, turn: 2, ageMs: 45 * SECOND } };
      on.page = () => answered(chatPage([turn(1), asked], waiting));
      await awayFor(5 * SECOND);
      expect(chat().at(-1)).toBe('Tap to check again');
      expect(alerts()).toEqual([]);
    });

    it('a reading of our own says nothing, and changes nothing that he reads', async () => {
      on.page = signedOut;
      show(drawn([turn(1)]));
      write(WORDS);
      await awayFor(2 * MINUTE);
      expect(alerts()).toEqual([]);
      // The browser had kept the document, and the chat could not be read: that he reads already.
      on.page = noSignal;
      await backHere();
      expect(alerts()).toEqual([CANNOT_BE_REACHED]);
      on.page = signedOut;
      await awayFor(2 * MINUTE);
      expect(ops()).toEqual(['page', 'page', 'page']);
      expect(alerts()).toEqual([CANNOT_BE_REACHED]);
    });

    it('he taps the other language while the chat is being read again: it is said once, where “Try again” is', async () => {
      on.page = held().answer;
      on.lang = signedOut;
      show(drawn([turn(1)]));
      write(WORDS);
      await awayFor(24 * HOUR);
      await tap(ARABIC);
      expect(alerts()).toEqual([SIGN_IN_ENDED]);
      expect(screen.getByRole('alert').nextElementSibling).toBe(button('Try again'));
      expect(button('English')).toHaveAttribute('aria-pressed', 'true');
    });
  });

  it.each([
    ['a one-tap question', 'ask', 'Tap one'],
    ['“Show earlier messages”', 'earlier', 'Show earlier messages'],
    ['the other language', 'lang', ARABIC],
  ] as const)('with an empty box, a tap on %s leads there at once', async (_name, op, what) => {
    on[op] = signedOut;
    show(drawn([turn(1)], { nextBefore: '2031-03-02.7' }));
    await tap(what);
    toTheSignIn();
  });

  it('he has tapped “Back to my day” before the chat learns it: he is not held here; if he comes back to this page, he is led there', async () => {
    const asking = held();
    on.lang = asking.answer;
    on.page = signedOut;
    show(drawn([turn(1)]));
    await tap(ARABIC);
    onHisWay();
    await asking.give(signedOut());
    expect(h.hardReplace).not.toHaveBeenCalled();
    await backHere();
    toTheSignIn();
  });

  it('the same, and he goes Back before the other page is there: he is led there at once', async () => {
    const asking = held();
    on.lang = asking.answer;
    show(drawn([turn(1)]));
    await tap(ARABIC);
    onHisWay();
    await asking.give(signedOut());
    expect(h.hardReplace).not.toHaveBeenCalled();
    fireEvent(window, new PopStateEvent('popstate')); // the address is this page's again
    await settle();
    toTheSignIn();
  });

  it.each([
    ['he has signed in again: his chat stands there again', () => answered(chatPage([turn(1)])), 1],
    ['he has not: he is led there once more', signedOut, 2],
    ['there is no signal: he can read his chat, and try again', noSignal, 1],
  ] as const)(
    'and the browser hands him that very page once more; %s',
    async (_what, says, loads) => {
      on.lang = signedOut;
      show(drawn([turn(1)]));
      await tap(ARABIC);
      toTheSignIn();
      on.page = says;
      await backHere();
      expect(h.hardReplace).toHaveBeenCalledTimes(loads);
      expect(screen.queryByRole('log') !== null).toBe(loads === 1);
      if (loads === 2) return;
      expect(chat()).toEqual(ONE);
      expect(screen.queryByRole('button', { name: 'Try again' }) !== null).toBe(says === noSignal);
    }
  );

  it('“Try again” on the card of a chat that could not be reached leads there too', async () => {
    on.page = signedOut;
    show({ state: 'unreachable' });
    await tap('Try again');
    toTheSignIn();
  });

  it('words in the box, and he taps the other language: the first tap says something and keeps them, the second leads there', async () => {
    on.lang = signedOut;
    show(drawn([turn(1)]));
    write('half a question');
    await tap(ARABIC);
    expect(alerts()).toEqual([SIGN_IN_ENDED]);
    expect(button('English')).toHaveAttribute('aria-pressed', 'true');
    expect(box()).toHaveValue('half a question');
    expect(h.hardReplace).not.toHaveBeenCalled();
    await tap(ARABIC);
    toTheSignIn();
  });

  it('what the page asks by itself never takes his words from him; what he taps does, the second time', async () => {
    on.ask = () => started();
    on.page = signedOut;
    on.poll = signedOut;
    show(drawn([turn(1)]));
    write(WORDS);
    await awayFor(2 * MINUTE);
    await awayFor(2 * MINUTE);
    expect(ops()).toEqual(['page', 'page']);
    expect(box()).toBeEnabled();
    expect(box()).toHaveValue(WORDS);
    await tap('Tap one');
    await pass(40 * SECOND);
    expect(sent('poll').length).toBeGreaterThan(10);
    expect(alerts()).toEqual([]);
    await tap('Tap to check again');
    expect(h.hardReplace).not.toHaveBeenCalled();
    expect(alerts()).toEqual([SIGN_IN_ENDED]);
    await tap('Tap to check again');
    toTheSignIn();
  });

  it('while he waits for an answer: at the next look for it', async () => {
    on.ask = () => started();
    on.poll = () => answered(polled(asked));
    show(drawn([turn(1)]));
    await send(WORDS);
    on.poll = signedOut;
    await pass(2 * SECOND);
    expect(h.hardReplace).not.toHaveBeenCalled();
    await pass(SECOND);
    toTheSignIn();
  });
});

describe('somebody else is signed in on this phone now', () => {
  type Case = [name: string, op: QareenOp, what: () => Promise<void>];
  it.each<Case>([
    ['he taps Send', 'ask', () => tap('Send')],
    ['he taps a one-tap question', 'ask', () => tap('Tap one')],
    ['the page looks for an answer', 'poll', () => tap('Tap one')],
    ['he comes back to the phone', 'page', () => awayFor(2 * MINUTE)],
    ['he taps “Show earlier messages”', 'earlier', () => tap('Show earlier messages')],
    ['he taps the other language', 'lang', () => tap(ARABIC)],
  ])('%s: the page goes at once, whatever stands in the box', async (_name, op, what) => {
    on.ask = () => started();
    on[op] = anotherMan;
    show(drawn([turn(1)], { nextBefore: '2031-03-02.7', dataTo: '2031-03-03' }));
    write(WORDS);
    await what();
    expect(sent(op)).toHaveLength(1);
    expect(sent(op)[0]!.body).toMatchObject({ account: ME }); // whom the page was drawn for
    toTheSignIn();
  });

  it('the page the server draws for him starts anew: nothing of the first man is left on it', async () => {
    const NEXT_MAN = 'cqareenfixture0000000002';
    const { default: ChatPage } = await import('@/app/(app)/qareen/chat/page');
    const pageOf = (id: string, lang: QareenLang, page: ReturnType<typeof drawn>) => {
      h.visitor.mockResolvedValue({ actor: { id }, lang, agreed: false, drawnOn: TODAY });
      h.engineChat.mockResolvedValue(page);
      return ChatPage();
    };
    const { rerender } = render(await pageOf(ME, 'en', drawn([turn(1)])));
    expect(chat()).toEqual(ONE);
    write(WORDS);
    rerender(await pageOf(NEXT_MAN, 'ar', drawn([turn(7)])));
    expect(chat()).toEqual(['اليوم', 'أنت: Question 7', 'قرين: Answer 7']);
    expect(box()).toHaveValue('');
    // The engine was asked for each of them, in his language, and so is the server from now on.
    expect(h.engineChat.mock.calls).toEqual([
      [{ id: ME }, 'en'],
      [{ id: NEXT_MAN }, 'ar'],
    ]);
    on.page = () => answered(chatPage([turn(7)]));
    await awayFor(2 * MINUTE);
    expect(bodies('page')).toEqual([{ account: NEXT_MAN }]);
  });
});

describe('the language', () => {
  const page = () => screen.getByRole('main');

  it('a tap turns the page to Arabic where it stands: his words stay, and the chat is read once', async () => {
    const reading = held();
    on.lang = () => answered(null);
    on.page = reading.answer;
    show(drawn([turn(1)], { left: 3, dataTo: '2031-03-03' }));
    write('my own words');
    await tap(ARABIC);
    expect(bodies('lang')).toEqual([{ to: 'ar', account: ME }]);
    expect([page().lang, page().dir]).toEqual(['ar', 'rtl']);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('اسأل قرين');
    expect(screen.getByText('أرقامك حتى الإثنين 3 مارس.')).toBeVisible();
    expect(screen.getByText('بقيت لك 3 أسئلة اليوم')).toBeVisible();
    expect(chat()).toEqual(['اليوم', 'أنت: Question 1', 'قرين: Answer 1']);
    expect(button(ARABIC)).toHaveAttribute('aria-pressed', 'true');
    expect(button('English')).toHaveAttribute('aria-pressed', 'false');
    expect(box()).toBeEnabled();

    await reading.give(
      answered(chatPage([turn(1)], { quickQuestions: [{ id: 'who_owes', label: 'سؤال أول' }] }))
    );
    expect(button('سؤال أول')).toBeEnabled();
    expect(box()).toHaveValue('my own words');
    expect(ops()).toEqual(['lang', 'page']);
    // Through the route: no action, no redraw of the page.
    expect(h.languageAction).not.toHaveBeenCalled();
    expect(h.useRouter).not.toHaveBeenCalled();
  });

  it('the empty box is as high as its hint in the new language', async () => {
    // At 360 px the English hint takes two lines, the Arabic one.
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() =>
      (box() as HTMLTextAreaElement).placeholder.startsWith('Ask me') ? 66 : 44
    );
    on.lang = () => answered(null);
    on.page = () => answered(chatPage([turn(1)]));
    show(drawn([turn(1)]));
    expect(box().style.height).toBe('66px');
    await tap(ARABIC);
    expect(box().style.height).toBe('44px');
  });

  it.each<[why: string, says: () => Response | Promise<Response>, passes?: number]>([
    ['there is no signal', noSignal],
    ['this server has a fault', () => new Response('', { status: 500 })],
    ['no answer comes in time', held().answer, 10 * SECOND],
  ])(
    'it could not be changed (%s): he reads that, once, and nothing about Qareen',
    async (_why, says, passes = 0) => {
      on.lang = says;
      show(drawn([turn(1)]));
      await tap(ARABIC);
      await pass(passes);
      expect(alerts()).toEqual([NOT_CHANGED]);
      expect(button(ARABIC).closest('header')).toContainElement(screen.getByRole('alert'));
      expect([page().lang, page().dir]).toEqual(['en', 'ltr']);
    }
  );

  it('no answer: he is told, and the page stays as it is; the next tap works', async () => {
    on.lang = noSignal;
    show(drawn([turn(1)]));
    await tap(ARABIC);
    expect(screen.getByRole('alert')).toHaveTextContent(NOT_CHANGED);
    expect([page().lang, page().dir]).toEqual(['en', 'ltr']);
    expect(ops()).toEqual(['lang']);

    on.lang = () => answered(null);
    on.page = () => answered(chatPage([turn(1)]));
    await tap(ARABIC);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(page()).toHaveAttribute('lang', 'ar');
  });

  it('it is changed while the chat is held shut: why the chat did not come is not said once more, now in the other language', async () => {
    phoneSays('no signal');
    on.page = noSignal;
    show(drawn([turn(1)]));
    await backHere();
    expect(alerts()).toEqual(['No signal. Try again when you have signal.']);
    const heard = listen();
    const reading = held();
    on.page = reading.answer;
    on.lang = () => answered(null);
    await tap(ARABIC);
    expect(page()).toHaveAttribute('lang', 'ar');
    expect([heard(), alerts()]).toEqual([[], []]);
    await reading.give(answered(chatPage([turn(1)])));
    expect([heard(), alerts()]).toEqual([[], []]);
    expect(box()).toBeEnabled();
  });

  it('that it was not changed stays true when an answer comes, or the chat is read: the line goes with his next tap', async () => {
    const answering = held();
    const done = turn(2, { question: WORDS });
    on.ask = () => started();
    on.poll = answering.answer;
    on.page = () => answered(chatPage([turn(1), done]));
    show(drawn([turn(1)]));
    await send(WORDS);
    on.lang = noSignal;
    await tap(ARABIC);
    await answering.give(answered(polled(done)));
    expect(chat().at(-1)).toBe('Qareen: Answer 2');
    expect([page().lang, alerts()]).toEqual(['en', [NOT_CHANGED]]);
    await awayFor(2 * MINUTE);
    expect([page().lang, alerts()]).toEqual(['en', [NOT_CHANGED]]);
    fireEvent.click(box());
    expect(alerts()).toEqual([]);
  });

  it('the copy Next kept opens in the language he has picked since; a new page in the one it was drawn in', async () => {
    on.lang = () => answered(null);
    on.page = () => answered(chatPage([turn(1)]));
    const kept = drawn([turn(1)]);
    const first = show(kept, { lang: 'en' });
    await tap(ARABIC);
    first.unmount();

    const second = show(kept, { lang: 'en' });
    expect(page()).toHaveAttribute('lang', 'ar');
    await settle();
    second.unmount();

    show(drawn([turn(1)]), { lang: 'en' });
    expect(page()).toHaveAttribute('lang', 'en');
  });
});
