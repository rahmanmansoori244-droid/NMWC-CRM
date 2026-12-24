/**
 * Qareen (2026-12): the chat as the salesman sees it (components/qareen/ChatView.tsx, ChatLog.tsx),
 * drawn for real; only the answers of /api/qareen/[op] are made up.
 *
 * Its rules are tested without React in qareen-chat-state.test.ts. Here they are held to the
 * screen and to what goes out:
 *
 *   - a question goes out once and under one id; the same words after a lost answer go out under
 *     the same id, so it is never asked twice;
 *   - what he wrote is never taken from him, and an answer on the screen is never taken back;
 *   - an answer is waited for until 40 seconds after the send, and then he is asked to look again;
 *   - all of it goes through that one address: no server action, and no redraw of the page, which
 *     without a signal would load the document and take his words with it.
 *
 * Leaving the page and coming back, another day, another sign-in: qareen-chat-return.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createEvent, fireEvent, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import type { ChatPage, Turn } from '@/lib/qareen/schema';

const h = vi.hoisted(() => ({ hardReplace: vi.fn(), useRouter: vi.fn(), languageAction: vi.fn() }));
vi.mock('@/lib/navigate', () => ({
  hardReplace: (...[url, ...because]: string[]) => (because[0] === 'shut' ? h.hardReplace(url) : h.hardReplace(url, ...because)),
}));
vi.mock('next/navigation', () => ({ useRouter: h.useRouter }));
vi.mock('next/link', () => ({ default: (props: ComponentProps<'a'>) => <a {...props} /> }));
vi.mock('@/services/qareen-actions', () => ({ setQareenLanguageAction: h.languageAction }));

import {
  ME,
  MINUTE,
  NINE,
  SECOND,
  TODAY,
  WORDS,
  after,
  answered,
  awayFor,
  bodies,
  box,
  bubbles,
  button,
  calls,
  chat,
  chatPage,
  closeTab,
  drawn,
  engineDown,
  held,
  noBox,
  noSignal,
  notConnected,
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
  tap,
  turn,
  under,
  write,
} from '../support/qareen-chat';

beforeEach(openTab);
afterEach(closeTab);

/** An id as a browser makes it. */
const AN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COULD_NOT_SEND = 'Could not send. Your words are still in the box — try again.';
const CANNOT_BE_REACHED = 'Qareen cannot be reached just now';
const LIMIT = "That is all for today — I am back with tomorrow's page.";
const RESTING = "Qareen's chat is resting just now. Your page still works.";
const NOT_YET = "You can ask again once today's page is ready.";
const WRITING = 'Qareen: Qareen is writing…';
/** The chat of a page with turn(1) only. */
const ONE = ['Today', 'You: Question 1', 'Qareen: Answer 1'];

const started = (n = 2) => answered({ outcome: 'started', day: TODAY, turn: n });
const buttons = () => screen.getAllByRole('button').map((b) => b.textContent);
const LANGUAGES = ['English', 'العربية'];

describe('what stands on the page', () => {
  it('its top, the notice, the 30 days, and his turns under the day the engine gave each of them', () => {
    show(
      drawn(
        [
          turn(3, { day: '2031-03-01' }),
          turn(1, { day: '2031-03-04' }),
          turn(2, { day: '2031-03-04' }),
          turn(1, { day: '2031-03-05' }),
        ],
        // The engine's today. The phone says 4 March, and nobody asks it.
        { today: '2031-03-05', dataTo: '2031-03-03' }
      )
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Ask Qareen');
    expect(screen.getByRole('link', { name: 'Back to my day' })).toHaveAttribute('href', '/qareen');
    expect(screen.getByText('Your figures run to Mon 3 Mar.')).toBeVisible();
    expect(
      screen.getByText(/Everything you write here is saved and the BI team can read it\./)
    ).toBeVisible();
    expect(screen.getByText('Your chats of the last 30 days are kept here.')).toBeVisible();
    expect(chat()).toEqual([
      'Sat 1 Mar',
      'You: Question 3',
      'Qareen: Answer 3',
      'Yesterday',
      'You: Question 1',
      'Qareen: Answer 1',
      'You: Question 2',
      'Qareen: Answer 2',
      'Today',
      'You: Question 1',
      'Qareen: Answer 1',
    ]);
  });

  it('each bubble has its side in the page, and its words the direction and the voice the engine gave them', () => {
    show(
      drawn([
        turn(1, {
          question: 'كم بعت اليوم؟',
          questionDir: 'rtl',
          answer: 'بعت 5 Crates 1L اليوم',
          answerDir: 'rtl',
        }),
        turn(2, { answer: 'Blue Door Shop took 5 Crates 1L' }),
        turn(3, { question: '5?', questionDir: 'auto', answer: '5', answerDir: 'auto' }),
      ])
    );
    const side = (b: HTMLElement) => (b.classList.contains('ms-auto') ? 'end' : 'start');
    // The bubble itself has no direction: with one of its own his would stand on Qareen's side, and
    // Qareen's would point away from its face. Where they stand is measured in
    // tests/e2e/launch/qareen.spec.ts.
    const words = (b: HTMLElement) => b.querySelector<HTMLElement>('[dir]')!;
    expect(bubbles().map((b) => [side(b), words(b).dir, words(b).lang])).toEqual([
      ['end', 'rtl', 'ar'],
      ['start', 'rtl', 'ar'],
      ['end', 'ltr', 'en'],
      ['start', 'ltr', 'en'],
      ['end', 'auto', ''],
      ['start', 'auto', ''],
    ]);
    for (const b of bubbles()) {
      expect([b.dir, b.lang]).toEqual(['', '']);
      // The name before them is said in the screen's language, and is no part of them.
      expect(words(b).textContent).toBe(b.textContent!.replace(/^(You|Qareen): /, ''));
    }
    // It is the answer's direction, not the screen's language, that says which run keeps its order.
    expect(bubbles()[1]!.querySelector('bdi')).toHaveTextContent('5 Crates 1L');
    expect(bubbles()[3]!.querySelector('bdi')).toBeNull();
  });

  it('a line that begins with ✓ stands in a box of its own, letter for letter', () => {
    const note = '✓ Noted for Wed 5 Mar: 5 Crates 1L to Blue Door Shop, OMR 12.500';
    const answer = ['سأذكّرك بذلك.', note, 'هل من شيء آخر؟ (✓ يعني: تم)'].join('\n');
    show(drawn([turn(1, { answer, answerDir: 'rtl' })]));
    const lines = [...bubbles()[1]!.querySelectorAll('p')];
    expect(lines.map((p) => p.textContent)).toEqual(answer.split('\n'));
    expect(lines.map((p) => p.classList.contains('bg-emerald-50'))).toEqual([false, true, false]);
    // The engine's own line, in English whatever he wrote in, and not cut into pieces.
    expect(lines[1]!.innerHTML).toBe(note);
    expect(lines[1]).toHaveAttribute('dir', 'auto');
    expect(lines[1]).toHaveAttribute('lang', 'en');
  });

  it('a turn without an answer says why, in red when it failed and not when it was refused', () => {
    const none = (n: number, state: Turn['state'], answerCode: Turn['answerCode']) =>
      turn(n, { state, answer: null, answerCode });
    show(
      drawn([
        none(1, 'failed', 'failed'),
        none(2, 'failed', 'unfinished'),
        none(3, 'refused', 'refused'),
        // A code this release does not know (lib/qareen/schema.ts).
        none(4, 'failed', 'unknown'),
      ])
    );
    const answers = bubbles().filter((b) => b.textContent!.startsWith('Qareen: '));
    expect(answers.map((b) => [b.textContent, b.classList.contains('text-red-700')])).toEqual([
      [
        "Qareen: Sorry — I could not answer this time. It does not count against today's questions. Please try again.",
        true,
      ],
      ['Qareen: I could not finish looking that up. Please ask again in a simpler way.', true],
      [
        'Qareen: I cannot help with that one. Ask me about your sales, your customers, your plan or what to collect.',
        false,
      ],
      [`Qareen: ${CANNOT_BE_REACHED}`, true],
    ]);
  });

  it('the line about a correction stands once above each run of such turns', () => {
    const YESTERDAY = '2031-03-03';
    const LINE = "Before today's correction of your page:";
    const old = { beforeCorrection: true };
    show(
      drawn([
        turn(8, { day: YESTERDAY, ...old }),
        turn(9, { day: YESTERDAY, ...old }),
        turn(1, old),
        turn(2),
        turn(3, old),
      ])
    );
    expect(chat().filter((line) => !line.startsWith('Qareen: '))).toEqual([
      'Yesterday',
      LINE,
      'You: Question 8',
      'You: Question 9',
      'Today',
      LINE,
      'You: Question 1',
      'You: Question 2',
      LINE,
      'You: Question 3',
    ]);
  });

  it('an empty chat says what he may ask, and his first question takes its place', async () => {
    on.ask = held().answer;
    show(drawn([]));
    expect(chat()).toEqual([
      'Ask about your sales, a shop, your plan or who to collect from — or tell me something to remember.',
    ]);
    await send(WORDS);
    expect(chat()).toEqual(['Today', `You: ${WORDS}`, WRITING]);
  });

  it('the first question of the day stands under “Today”, not under the chat of yesterday', async () => {
    on.ask = held().answer;
    show(drawn([turn(5, { day: '2031-03-03' })]));
    await send(WORDS);
    expect(chat()).toEqual([
      'Yesterday',
      'You: Question 5',
      'Qareen: Answer 5',
      'Today',
      `You: ${WORDS}`,
      WRITING,
    ]);
  });

  it.each([
    ['six questions are left', [], 6],
    ['five are left', ['5 questions left today'], 5],
    ['one is left', ['1 question left today'], 1],
    ['the engine does not say how many are left', [], null],
  ] as const)('%s: under the box stands %j', (_name, line, left) => {
    show(drawn([turn(1)], { left }));
    expect(box()).toBeEnabled();
    expect(screen.queryAllByText(/left today/).map((p) => p.textContent)).toEqual(line);
  });

  it.each([
    ['no question is left', { left: 0 }, LIMIT],
    ['today’s page is not ready', { status: 'not_ready' }, NOT_YET],
    ['his day off', { status: 'no_page_today' }, 'You can ask again on your next working day.'],
    ['the chat is closed for now', { available: false }, RESTING],
  ] as const)('%s: his chats stand there, no box, and why', (_name, change, line) => {
    show(drawn([turn(1)], change));
    expect(chat()).toEqual(ONE);
    noBox();
    expect(buttons()).toEqual(LANGUAGES);
    expect(under()).toEqual([line]);
    expect(screen.queryByText(/left today/)).toBeNull();
  });

  it('while they are being sent his words already run their own way, whatever the screen’s language', async () => {
    on.ask = held().answer;
    show(drawn([]), { lang: 'ar' });
    write(WORDS);
    await tap('إرسال');
    const his = bubbles()[0]!.querySelector('[dir]')!;
    expect([his.getAttribute('dir'), his.textContent]).toEqual(['auto', WORDS]);
  });

  it('why there is no box is said to a screen reader too', () => {
    show(drawn([turn(1)], { left: 0 }));
    expect(screen.getByRole('status')).toHaveTextContent(LIMIT);
  });

  it('the browser is told to put nothing back into the box: it would, for the next man on this phone', () => {
    show(drawn([turn(1)]));
    expect(box().form).toHaveAttribute('autocomplete', 'off');
    // Nothing on the box itself: that would switch the keyboard's own help off.
    expect(box()).not.toHaveAttribute('autocomplete');
    expect(box()).not.toHaveAttribute('name');
  });

  it('the box turns with what he writes', () => {
    show(drawn([turn(1)]));
    expect(box()).toHaveAttribute('dir', 'auto');
  });

  it('each new turn is read out, and who speaks; what only decorates is not', () => {
    on.poll = held().answer;
    show(drawn([turn(1), pending(2)], { pending: { day: TODAY, turn: 2, ageMs: SECOND } }));
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'polite');
    // For the ear only: on the screen the sides say it.
    const names = [...screen.getAllByText('You:'), ...screen.getAllByText('Qareen:')];
    expect(names).toHaveLength(4);
    for (const name of names) expect(name).toHaveClass('sr-only');
    // The face beside an answer, and the three dots.
    for (const b of bubbles().filter((_, i) => i % 2 === 1)) {
      expect(b.previousElementSibling).toHaveAttribute('aria-hidden', 'true');
    }
    expect(
      bubbles()[3]!.querySelector('.motion-safe\\:animate-bounce')!.parentElement
    ).toHaveAttribute('aria-hidden', 'true');
  });

  it('the box has its name, and everything he can tap is 44 px high, in every state of the page', async () => {
    const seen: string[] = [];
    const check = () => {
      for (const el of document.querySelectorAll('main :is(a, button, textarea)')) {
        const name = el.textContent || el.getAttribute('placeholder')!;
        seen.push(name);
        expect(el, name).toHaveClass('min-h-11');
      }
    };
    on.page = noSignal;
    const open = show(drawn([turn(1)], { nextBefore: '2031-03-02.7' }));
    expect(screen.getByLabelText('Ask me, or tell me something…')).toBe(box());
    check();
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
    await settle();
    check();
    open.unmount();
    show(drawn([pending(1)], { pending: { day: TODAY, turn: 1, ageMs: MINUTE } }));
    check();
    expect([...new Set(seen)].sort()).toEqual(
      [
        ...LANGUAGES,
        'Back to my day',
        'Show earlier messages',
        'Tap one',
        'Tap two',
        'Ask me, or tell me something…',
        'Send',
        'Try again',
        'Tap to check again',
      ].sort()
    );
  });
});

describe('when there is no chat for him', () => {
  it.each([
    ['not_linked', 'Qareen is not set up for you yet'],
    ['not_salesman', 'Qareen is not set up for you yet'],
    ['not_in_pilot', 'Qareen is not open for you yet'],
    ['not_covered', 'Qareen does not cover your work yet'],
    ['switched_off', 'Qareen is switched off for you'],
  ] as const)('%s: one card, “%s”, and nothing to tap but the language', (status, title) => {
    show({ state: 'answered', body: { status } });
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(title);
    expect(screen.queryByRole('log')).toBeNull();
    noBox();
    expect(buttons()).toEqual(LANGUAGES);
  });

  it('a copy of the CRM without Qareen says that it is not connected', () => {
    show({ state: 'not_connected' });
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'Qareen is not connected on this copy of the CRM.'
    );
    expect(buttons()).toEqual(LANGUAGES);
  });

  it('cannot be reached when he opens it: “Try again” asks once for each tap, and then the chat is there', async () => {
    on.page = engineDown;
    show({ state: 'unreachable' });
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(CANNOT_BE_REACHED);
    await tap('Try again');
    expect(ops()).toEqual(['page']);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(CANNOT_BE_REACHED);

    const reading = held();
    on.page = reading.answer;
    await tap('Try again');
    expect(button('Try again')).toBeDisabled();
    expect(button('Try again')).toHaveAttribute('aria-busy', 'true');
    await reading.give(answered(chatPage([turn(1)])));
    expect(ops()).toEqual(['page', 'page']);
    expect(chat()).toEqual(ONE);
    expect(box()).toBeEnabled();
  });

  it('cannot be reached later: nothing on the screen changes', async () => {
    on.page = engineDown;
    const { container } = show(drawn([turn(1)]));
    write('half a question');
    const before = container.innerHTML;
    await awayFor(2 * MINUTE);
    expect(ops()).toEqual(['page']);
    expect(container.innerHTML).toBe(before);
    expect(box()).toHaveValue('half a question');
  });

  it('switched off while his question is being answered: the card says so, and no figure is spoken of', async () => {
    on.ask = () => started();
    on.poll = () => answered({ status: 'switched_off' });
    show(drawn([turn(1)], { dataTo: '2031-03-03' }));
    await send(WORDS);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'Qareen is switched off for you'
    );
    expect(screen.queryByRole('log')).toBeNull();
    expect(screen.queryByText(/Your figures run to/)).toBeNull();
  });
});

describe('he asks', () => {
  it('Send: one question goes out, and the screen shows it before there is an answer', async () => {
    const asking = held();
    on.ask = asking.answer;
    on.poll = held().answer;
    show(drawn([turn(1)]));
    write(`  ${WORDS}\n`);
    // Three taps before the page has been drawn again.
    act(() => {
      button('Send').click();
      button('Send').click();
      button('Tap one').click();
    });
    expect(ops()).toEqual(['ask']);
    expect(bodies('ask')).toEqual([
      { requestId: expect.stringMatching(AN_ID), text: WORDS, account: ME },
    ]);
    const asked = [...ONE, `You: ${WORDS}`, WRITING];
    expect(chat()).toEqual(asked);
    expect(box()).toBeDisabled();
    for (const name of ['Send', 'Tap one', 'Tap two']) expect(button(name), name).toBeDisabled();

    await asking.give(started());
    expect(chat()).toEqual(asked); // still one bubble
    noBox();
  });

  it('Send does not post the form: the page would be loaded anew', () => {
    on.ask = held().answer;
    show(drawn([turn(1)]));
    write(WORDS);
    const { form } = box();
    const submitted = createEvent.submit(form!);
    fireEvent(form!, submitted);
    expect(submitted.defaultPrevented).toBe(true);
  });

  it('an empty box sends nothing, and Enter only makes a new line', async () => {
    show(drawn([turn(1)]));
    await send(' \n ');
    write(WORDS);
    fireEvent.keyDown(box(), { key: 'Enter' });
    fireEvent.keyUp(box(), { key: 'Enter' });
    await settle();
    expect(calls).toEqual([]);
    expect(box()).toHaveValue(WORDS);
  });

  it('no answer: his words stay, and the same words go out under the same id, others under another', async () => {
    on.ask = noSignal;
    on.page = () => answered(chatPage([turn(1)]));
    show(drawn([turn(1)]));
    await send(WORDS);
    expect(under()).toEqual([COULD_NOT_SEND]);
    expect(box()).toBeEnabled();
    expect(box()).toHaveValue(WORDS);
    expect(chat()).toEqual(ONE);

    await tap('Send');
    write('Other words');
    await send(` ${WORDS} `); // changed, and changed back
    await send('Other words');
    const [first, ...later] = bodies('ask');
    expect(later).toEqual([
      first,
      first,
      { requestId: expect.stringMatching(AN_ID), text: 'Other words', account: ME },
    ]);
    expect(later[2]!.requestId).not.toBe(first!.requestId);
    // Read again after each: the page tells whether it did arrive.
    expect(ops()).toEqual(['ask', 'page', 'ask', 'page', 'ask', 'page', 'ask', 'page']);
  });

  it('no answer, but it had arrived: his question stands there, the box is empty, and nothing says “could not send”', async () => {
    const polling = held();
    on.ask = noSignal;
    on.poll = polling.answer;
    on.page = () =>
      answered(
        chatPage([turn(1), pending(2, { question: WORDS })], {
          pending: { day: TODAY, turn: 2, ageMs: SECOND },
        })
      );
    show(drawn([turn(1)]));
    await send(WORDS);
    expect(chat()).toEqual([...ONE, `You: ${WORDS}`, WRITING]);
    expect(under()).toEqual([]);

    const done = turn(2, { question: WORDS });
    on.page = () => answered(chatPage([turn(1), done]));
    await polling.give(answered(polled(done)));
    expect(chat()).toEqual([...ONE, `You: ${WORDS}`, 'Qareen: Answer 2']);
    expect(box()).toHaveValue('');
    expect(sent('ask')).toHaveLength(1);
  });

  it('a one-tap question goes out as “who_owes”, not as the words on its button, each under an id of its own; his words in the box stay', async () => {
    const turns = [turn(1)];
    const asking = held();
    on.ask = asking.answer;
    on.poll = () => {
      turns.push(turn(turns.length + 1, { question: 'As the engine writes it' }));
      return answered(polled(turns.at(-1)!));
    };
    on.page = () => answered(chatPage(turns));
    show(drawn([turn(1)]));
    write('my own words');
    await tap('Tap one');
    expect(chat()).toEqual([...ONE, 'You: Tap one', WRITING]);
    await asking.give(started(2));
    expect(box()).toHaveValue('my own words');

    on.ask = () => started(3);
    await tap('Tap two');
    expect(bodies('ask')).toEqual([
      { requestId: expect.stringMatching(AN_ID), quick: 'who_owes', account: ME },
      { requestId: expect.stringMatching(AN_ID), quick: 'explain', account: ME },
    ]);
    expect(bodies('ask')[0]!.requestId).not.toBe(bodies('ask')[1]!.requestId);
    expect(box()).toHaveValue('my own words');
  });

  it('no answer, and then the chat is closed: one line says why, none speaks of words in a box that is not there; later they are in it', async () => {
    on.ask = noSignal;
    on.page = () => answered(chatPage([turn(1)], { status: 'no_page_today', available: false }));
    show(drawn([turn(1)]));
    await send(WORDS);
    noBox();
    expect(under()).toEqual(['You can ask again on your next working day.']);
    on.page = () => answered(chatPage([turn(1)]));
    await awayFor(2 * MINUTE);
    expect(box()).toHaveValue(WORDS);
    expect(under()).toEqual([COULD_NOT_SEND]);
  });

  it('and while a closed chat is being read again nothing speaks of words in a box either', async () => {
    on.ask = noSignal;
    on.page = () => answered(chatPage([turn(1)], { left: 0 }));
    show(drawn([turn(1)]));
    await send(WORDS);
    expect(under()).toEqual([LIMIT]);
    // The next morning, and still no signal: why there is no box is not known any more.
    on.page = noSignal;
    await awayFor(23 * 60 * MINUTE);
    noBox();
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([CANNOT_BE_REACHED]);
  });

  it('a one-tap question whose reply was lost, but whose answer is there: nothing says that Qareen cannot be reached', async () => {
    on.ask = noSignal;
    on.page = () => answered(chatPage([turn(1), turn(2, { question: 'In the engine’s words' })]));
    show(drawn([turn(1)]));
    await tap('Tap one');
    expect(chat()).toEqual([...ONE, 'You: In the engine’s words', 'Qareen: Answer 2']);
    expect(under()).toEqual([]);
  });

  it('a one-tap question without an answer: he reads that Qareen cannot be reached, not something about the box', async () => {
    on.ask = noSignal;
    on.page = () => answered(chatPage([turn(1)]));
    show(drawn([turn(1)]));
    await tap('Tap one');
    expect(under()).toEqual([CANNOT_BE_REACHED]);
    expect(chat()).toEqual(ONE);
    expect(button('Tap one')).toBeEnabled();
  });

  type Outcome = [
    name: string,
    lines: string[],
    box: 'gone' | 'there',
    reply: () => Response,
    page?: Partial<ChatPage>,
  ];
  it.each<Outcome>([
    ['limited', [LIMIT], 'gone', () => answered({ outcome: 'limited' })],
    ['allowance', [LIMIT], 'gone', () => answered({ outcome: 'allowance' })],
    ['resting', [RESTING], 'there', () => answered({ outcome: 'resting' })],
    [
      'too_long',
      ['That message is too long. Please send it in shorter parts.'],
      'there',
      () => answered({ outcome: 'too_long' }),
    ],
    ['empty', [], 'there', () => answered({ outcome: 'empty' })],
    [
      'not_ready',
      [NOT_YET],
      'gone',
      () => answered({ outcome: 'not_ready', status: 'not_ready' }),
      { status: 'not_ready' },
    ],
    [
      'not_ready, his day off',
      ['You can ask again on your next working day.'],
      'gone',
      () => answered({ outcome: 'not_ready', status: 'no_page_today' }),
      { status: 'no_page_today' },
    ],
    ['the engine is down', [COULD_NOT_SEND], 'there', engineDown],
    ['not connected', ['Qareen is not connected on this copy of the CRM.'], 'there', notConnected],
  ])(
    'the answer to his question is “%s”: under the chat he reads %j, the box is %s, no bubble is left, and his words are not lost',
    async (_name, lines, where, reply, change) => {
      on.ask = reply;
      on.page = () => answered(chatPage([turn(1)], change));
      show(drawn([turn(1)]));
      await send(WORDS);
      expect(under()).toEqual(lines);
      expect(chat()).toEqual(ONE);
      if (where === 'gone') noBox();
      else expect(box()).toBeEnabled();
      // Later, once he may ask again.
      on.page = () => answered(chatPage([turn(1)]));
      await awayFor(2 * MINUTE);
      expect(box()).toBeEnabled();
      expect(box()).toHaveValue(WORDS);
    }
  );

  it('switched off since he opened the page: the card says so', async () => {
    on.ask = () => answered({ outcome: 'not_ready', status: 'switched_off' });
    show(drawn([turn(1)]));
    await send(WORDS);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'Qareen is switched off for you'
    );
    noBox();
  });

  it('“busy”: he is told so until the question before it is answered, and then that his words were not sent: they are in the box', async () => {
    const before = { question: 'Asked on his other phone' };
    const polling = held();
    on.ask = () => answered({ outcome: 'busy' });
    on.poll = polling.answer;
    on.page = () =>
      answered(
        chatPage([turn(1), pending(2, before)], { pending: { day: TODAY, turn: 2, ageMs: 5_000 } })
      );
    show(drawn([turn(1)]));
    await send(WORDS);
    expect(ops()).toEqual(['ask', 'page', 'poll']);
    expect(bodies('poll')).toEqual([{ day: TODAY, turn: 2, account: ME }]);
    expect(chat()).toEqual([...ONE, 'You: Asked on his other phone', WRITING]);
    expect(under()).toEqual(['I am still answering your last question — a moment, please.']);
    noBox();

    on.page = () => answered(chatPage([turn(1), turn(2, before)]));
    await polling.give(answered(polled(turn(2, before))));
    expect(under()).toEqual([COULD_NOT_SEND]);
    expect(box()).toBeEnabled();
    expect(box()).toHaveValue(WORDS);
  });

  it('“busy”, but by now that question has its answer: the box is open and nothing says “a moment”', async () => {
    on.ask = () => answered({ outcome: 'busy' });
    on.page = () => answered(chatPage([turn(1), turn(2)]));
    show(drawn([turn(1)]));
    await send(WORDS);
    expect(ops()).toEqual(['ask', 'page']);
    expect(chat()).toEqual([...ONE, 'You: Question 2', 'Qareen: Answer 2']);
    expect(under()).toEqual([COULD_NOT_SEND]);
    expect(box()).toBeEnabled();
    expect(box()).toHaveValue(WORDS);
  });

  it('while the box holds words, pulling the page down does not load it again', () => {
    show(drawn([]));
    const html = document.documentElement;
    expect(html).not.toHaveClass('nmwc-no-pull-refresh');
    write('a');
    expect(html).toHaveClass('nmwc-no-pull-refresh');
    write('');
    expect(html).not.toHaveClass('nmwc-no-pull-refresh');
  });

  it('the box grows with what he writes, up to four lines, and takes no more than the engine reads', () => {
    let lines = 1;
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => 22 + 22 * lines);
    show(drawn([turn(1)], { maxChars: 400 }));
    const heights = [1, 2, 9].map((n) => {
      lines = n;
      write('words '.repeat(n));
      return box().style.height;
    });
    expect(heights).toEqual(['44px', '66px', '96px']);
    expect(box()).toHaveAttribute('maxlength', '400');
  });
});

describe('he waits for the answer', () => {
  /** When each poll went out, in whole seconds after the send. */
  const starts = () => sent('poll').map((c) => Math.floor((c.at - NINE) / SECOND));
  const still = (ms: number | null) => () => answered(polled(pending(2, { question: WORDS }), ms));

  it.each([
    ['5 s, as the engine asks', still(5 * SECOND), [0, 5, 10]],
    ['3 s when it names no time', still(null), [0, 3, 6, 9]],
    [
      '3 s from start to start: no pause after an answer that took 4',
      after(4 * SECOND, still(3 * SECOND)),
      [0, 4, 8],
    ],
  ])(
    'it is asked for by its day and number, not more often than every %s',
    async (_name, poll, wanted) => {
      // A question of yesterday that had arrived is waited for under its own day.
      on.ask = () => answered({ outcome: 'replay', day: '2031-03-03', turn: 7 });
      on.poll = poll;
      show(drawn([turn(1)]));
      await send(WORDS);
      await pass(11 * SECOND);
      expect(starts()).toEqual(wanted);
      expect(bodies('poll')).toEqual(
        wanted.map(() => ({ day: '2031-03-03', turn: 7, account: ME }))
      );
    }
  );

  it('40 seconds after the tap, and not a moment before: the running request is stopped, and he may check again', async () => {
    on.ask = after(2 * SECOND, () => started());
    on.poll = still(5 * SECOND);
    show(drawn([turn(1)]));
    await send(WORDS);
    await pass(36 * SECOND);
    on.poll = held().answer; // the one that goes out at 37 s hangs
    await pass(3_999);
    expect(starts()).toEqual([2, 7, 12, 17, 22, 27, 32, 37]);
    expect(sent('poll').at(-1)!.signal.aborted).toBe(false);
    expect(chat()).toEqual([...ONE, `You: ${WORDS}`, WRITING]);

    await pass(1);
    expect(sent('poll').at(-1)!.signal.aborted).toBe(true);
    expect(chat()).toEqual([...ONE, `You: ${WORDS}`, 'Tap to check again']);
    noBox();
    await pass(MINUTE);
    expect(starts()).toHaveLength(8);
  });

  it('a second question 20 seconds after the first is waited for as long as the first: 40 seconds of its own', async () => {
    const done = turn(2, { question: WORDS });
    on.ask = () => started();
    on.poll = () => answered(polled(done));
    on.page = () => answered(chatPage([turn(1), done]));
    show(drawn([turn(1)]));
    await send(WORDS);
    expect(chat().at(-1)).toBe('Qareen: Answer 2');
    await pass(20 * SECOND);
    on.ask = () => started(3);
    on.poll = () => answered(polled(pending(3, { question: 'Another one' })));
    await send('Another one');
    await pass(39 * SECOND); // 59 s after the first
    expect(chat().at(-1)).toBe(WRITING);
    await pass(2 * SECOND);
    expect(chat().at(-1)).toBe('Tap to check again');
  });

  it('“Tap to check again” asks once; still being written: the chat is read once, and he may tap again', async () => {
    const waiting = { pending: { day: TODAY, turn: 2, ageMs: 45 * SECOND } };
    const checking = held();
    on.poll = checking.answer;
    on.page = () => answered(chatPage([turn(1), pending(2)], waiting));
    show(drawn([turn(1), pending(2)], waiting));
    await tap('Tap to check again');
    expect(button('Tap to check again')).toBeDisabled();
    expect(button('Tap to check again')).toHaveAttribute('aria-busy', 'true');
    expect(bodies('poll')).toEqual([{ day: TODAY, turn: 2, account: ME }]);

    await checking.give(answered(polled(pending(2))));
    expect(ops()).toEqual(['poll', 'page']);
    expect(button('Tap to check again')).toBeEnabled();

    // No signal: the same.
    on.poll = noSignal;
    on.page = noSignal;
    await tap('Tap to check again');
    expect(ops()).toEqual(['poll', 'page', 'poll', 'page']);
    expect(button('Tap to check again')).toBeEnabled();

    on.poll = () => answered(polled(turn(2)));
    on.page = () => answered(chatPage([turn(1), turn(2)]));
    await tap('Tap to check again');
    expect(chat()).toEqual([...ONE, 'You: Question 2', 'Qareen: Answer 2']);
    expect(box()).toBeEnabled();
  });

  it('the answer takes the place of “writing”; the chat is read once, and says how many questions are left', async () => {
    const done = turn(2, { question: WORDS });
    on.ask = () => started();
    on.poll = () => answered(polled(done));
    on.page = () => answered(chatPage([turn(1), done], { left: 4 }));
    show(drawn([turn(1)], { left: 5 }));
    await send(WORDS);
    expect(ops()).toEqual(['ask', 'poll', 'page']);
    expect(chat()).toEqual([...ONE, `You: ${WORDS}`, 'Qareen: Answer 2']);
    expect(screen.getByText('4 questions left today')).toBeVisible();
    expect(box()).toBeEnabled();
    expect(box()).toHaveValue('');
    await pass(MINUTE);
    expect(ops()).toEqual(['ask', 'poll', 'page']);
    // Never by a redraw of the page, never by an action, never by loading the document.
    expect(h.useRouter).not.toHaveBeenCalled();
    expect(h.languageAction).not.toHaveBeenCalled();
    expect(h.hardReplace).not.toHaveBeenCalled();
  });

  it('the chat cannot be read after the answer: the answer stands, and he can go on asking', async () => {
    const done = turn(2, { question: WORDS });
    on.ask = () => started();
    on.poll = () => answered(polled(done));
    on.page = noSignal;
    show(drawn([turn(1)], { left: 5 }));
    await send(WORDS);
    expect(ops()).toEqual(['ask', 'poll', 'page']);
    expect(chat()).toEqual([...ONE, `You: ${WORDS}`, 'Qareen: Answer 2']);
    expect(under()).toEqual([]);
    expect(screen.getByText('5 questions left today')).toBeVisible();
    expect(box()).toBeEnabled();
  });

  it('an answer that failed: his words are back in the box', async () => {
    const failed = turn(2, {
      question: WORDS,
      state: 'failed',
      answer: null,
      answerCode: 'failed',
    });
    on.ask = () => started();
    on.poll = () => answered(polled(failed));
    on.page = () => answered(chatPage([turn(1), failed], { retry: WORDS }));
    show(drawn([turn(1)]));
    await send(WORDS);
    expect(chat().at(-1)).toMatch(/^Qareen: Sorry — I could not answer this time\./);
    expect(box()).toHaveValue(WORDS);
  });

  it('the box goes while Qareen writes and takes his focus to the chat; the answer does not open the keyboard', async () => {
    const polling = held();
    on.ask = () => started();
    on.poll = polling.answer;
    on.page = noSignal;
    show(drawn([turn(1)]));
    box().focus();
    await send(WORDS);
    noBox();
    expect(document.activeElement).toBe(screen.getByRole('log'));
    await polling.give(answered(polled(turn(2, { question: WORDS }))));
    expect(box()).toBeEnabled();
    expect(document.activeElement).toBe(screen.getByRole('log'));
  });

  it('a focus that is not in the box stays where it is when the box goes', async () => {
    on.ask = () => started();
    on.poll = held().answer;
    show(drawn([turn(1)]));
    const back = screen.getByRole('link', { name: 'Back to my day' });
    write(WORDS);
    back.focus();
    await tap('Send');
    noBox();
    expect(document.activeElement).toBe(back);
  });
});

describe('a button that goes away after its tap does not take the focus with it', () => {
  /** With a keyboard or a screen reader: the button has the focus when it is pressed. */
  const press = async (name: string) => {
    button(name).focus();
    await tap(name);
  };
  const inTheChat = () => expect(document.activeElement).toBe(screen.getByRole('log'));
  const waiting = { pending: { day: TODAY, turn: 2, ageMs: 45 * SECOND } };

  it('“Tap to check again”, once the answer is there', async () => {
    on.poll = () => answered(polled(turn(2)));
    on.page = () => answered(chatPage([turn(1), turn(2)]));
    show(drawn([turn(1), pending(2)], waiting));
    await press('Tap to check again');
    expect(chat().at(-1)).toBe('Qareen: Answer 2');
    inTheChat();
  });

  it('the last “Show earlier messages”; one that stays keeps still', async () => {
    const older = (nextBefore: string | null) => () =>
      answered(chatPage([turn(5, { day: '2031-03-02' })], { nextBefore }));
    on.earlier = older('2031-02-20.3');
    show(drawn([turn(1)], { nextBefore: '2031-03-02.7' }));
    await press('Show earlier messages');
    expect(document.activeElement).not.toBe(screen.getByRole('log'));
    on.earlier = older(null);
    await press('Show earlier messages');
    inTheChat();
  });

  it('“Try again”, on the card of a chat that could not be reached and under a chat that could not be read', async () => {
    on.page = () => answered(chatPage([turn(1)]));
    const first = show({ state: 'unreachable' });
    await press('Try again');
    inTheChat();
    first.unmount();

    on.page = noSignal;
    show(drawn([turn(1)]));
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
    await settle();
    on.page = () => answered(chatPage([turn(1)]));
    await press('Try again');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    inTheChat();
  });

  it('but only if it had it, and he has not gone on with it meanwhile', async () => {
    const looking = held();
    on.poll = () => answered(polled(turn(2)));
    on.page = () => answered(chatPage([turn(1), turn(2)]));
    const first = show(drawn([turn(1), pending(2)], waiting));
    await tap('Tap to check again'); // with a finger, on a phone that gives a button no focus
    expect(document.activeElement).toBe(document.body);
    first.unmount();

    on.poll = looking.answer;
    show(drawn([turn(1), pending(2)], waiting));
    await press('Tap to check again');
    const back = screen.getByRole('link', { name: 'Back to my day' });
    back.focus();
    await looking.give(answered(polled(turn(2))));
    expect(document.activeElement).toBe(back);
  });
});

describe('where he is in the page', () => {
  /** The page is 100 px high for each bubble. */
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(
      () => 100 * bubbles().length
    );
  });
  const toEnd = () =>
    vi.mocked(window.scrollTo).mock.calls.map(([to]) => (to as ScrollToOptions).top);

  it('the page goes to its end at the opening, at his question and at the answer, not while he types', async () => {
    const [asking, polling] = [held(), held()];
    on.ask = asking.answer;
    on.poll = polling.answer;
    on.page = noSignal;
    show(drawn([turn(1)]));
    write(WORDS);
    expect(toEnd()).toEqual([200]);
    await tap('Send');
    expect(toEnd()).toEqual([200, 400]);
    await asking.give(started());
    vi.mocked(window.scrollTo).mockClear();
    await polling.give(answered(polled(turn(2, { question: WORDS }))));
    expect(toEnd()).toEqual([400]);
  });

  it('older messages come on top, from the place the engine named, and what he is reading does not move', async () => {
    const MARCH_2 = '2031-03-02';
    const older = held();
    on.earlier = older.answer;
    show(drawn([turn(1)], { nextBefore: `${MARCH_2}.7` }));
    vi.mocked(window.scrollTo).mockClear();
    await tap('Show earlier messages');
    expect(button('Show earlier messages')).toBeDisabled();
    expect(button('Show earlier messages')).toHaveAttribute('aria-busy', 'true');

    await older.give(
      answered(
        chatPage([turn(5, { day: MARCH_2 }), turn(6, { day: MARCH_2 })], {
          nextBefore: '2031-02-20.3',
        })
      )
    );
    expect(chat()).toEqual([
      'Sun 2 Mar',
      'You: Question 5',
      'Qareen: Answer 5',
      'You: Question 6',
      'Qareen: Answer 6',
      ...ONE,
    ]);
    // By the height of what came on top, and not to the end of the page.
    expect(vi.mocked(window.scrollBy).mock.calls).toEqual([[{ top: 400 }]]);
    expect(toEnd()).toEqual([]);

    on.earlier = () => answered(chatPage([turn(2, { day: '2031-02-20' })], { nextBefore: null }));
    await tap('Show earlier messages');
    expect(bodies('earlier')).toEqual([
      { before: '2031-03-02.7', account: ME },
      { before: '2031-02-20.3', account: ME },
    ]);
    expect(chat().slice(0, 4)).toEqual([
      'Thu 20 Feb',
      'You: Question 2',
      'Qareen: Answer 2',
      'Sun 2 Mar',
    ]);
    // There are none before those.
    expect(screen.queryByRole('button', { name: 'Show earlier messages' })).toBeNull();
  });

  it('older messages are there to be read: a screen reader does not read them out one by one, but his next answer', async () => {
    const older = held();
    on.earlier = older.answer;
    show(drawn([turn(1)], { nextBefore: '2031-03-02.7' }));
    const live = () => screen.getByRole('log').getAttribute('aria-live');
    expect(live()).toBe('polite');
    await tap('Show earlier messages');
    expect(live()).toBe('off');
    await older.give(answered(chatPage([turn(5, { day: '2031-03-02' })], { nextBefore: null })));
    expect(live()).toBe('off');
    on.ask = () => started();
    on.poll = held().answer;
    await send(WORDS);
    expect(live()).toBe('polite');
  });

  it('older messages that do not come: he is told under the button, and may tap it again', async () => {
    on.earlier = noSignal;
    show(drawn([turn(1)], { nextBefore: '2031-03-02.7' }));
    await tap('Show earlier messages');
    const line = screen.getByRole('alert');
    expect(line).toHaveTextContent(CANNOT_BE_REACHED);
    expect(line.previousElementSibling).toBe(button('Show earlier messages'));
    expect(chat()).toEqual(ONE);
    expect(box()).toBeEnabled();

    on.earlier = () => answered(chatPage([turn(5, { day: '2031-03-02' })], { nextBefore: null }));
    await tap('Show earlier messages');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(chat()).toEqual(['Sun 2 Mar', 'You: Question 5', 'Qareen: Answer 5', ...ONE]);
    expect(bodies('earlier')[1]).toEqual(bodies('earlier')[0]);
  });
});
