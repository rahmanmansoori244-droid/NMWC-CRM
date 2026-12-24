/**
 * Qareen (2026-12): the day's page left open, and brought back.
 *
 * Yesterday's figures never stand as today's (owner, 2026-12-19). A phone lies on a table over
 * night with the page open; the browser and Next hand out pages they have kept; a sign-in ends
 * after eight hours; a signal is missing; a phone's clock is wrong by days. What components/qareen/
 * FreshDay.tsx is held to:
 *
 *   - when the phone says that the day has turned, the figures go off the screen first, and only
 *     then is this server asked;
 *   - nothing is loaded or drawn anew before that small question has its answer: without a signal
 *     both would end in the browser's own error page, so he reads a card with "Try again";
 *   - one question at a time; a phone with a wrong clock asks a little more and never loads in a
 *     circle;
 *   - the answer may be that somebody else is signed in: then the page is left;
 *   - a day he can read is not drawn anew for nothing: on a weak line that would hold back his next
 *     tap, or put an error page in the place of his day;
 *   - an answer that comes after he has gone on takes him nowhere.
 *
 * Which case calls for what is decided in lib/qareen/fresh.ts and tested there. Here the component
 * runs, with the phone's clock, its sight and its network in the test's hand, and the router and
 * the document's load as stand-ins. Every figure is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import Link from 'next/link';
import { useEffect, type AnchorHTMLAttributes, type MouseEvent, type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';

const h = vi.hoisted(() => ({
  router: { push: vi.fn(), refresh: vi.fn() },
  load: vi.fn(),
  engine: null as unknown,
}));
vi.mock('next/navigation', () => ({ useRouter: () => h.router, redirect: vi.fn() }));
vi.mock('next/link', () => ({
  default: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />,
}));
vi.mock('@/lib/navigate', () => ({
  hardReplace: (...[url, ...because]: string[]) => (because[0] === 'shut' ? h.load(url) : h.load(url, ...because)),
}));
vi.mock('@/services/qareen-actions', () => ({
  closeQareenNoteAction: vi.fn(),
  setQareenLanguageAction: vi.fn(),
}));
// For the two whole pages, drawn on a server.
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/qareen/client', () => ({
  getQareenDay: async () => h.engine,
  getQareenChat: async () => h.engine,
}));
vi.mock('@/lib/auth', () => ({
  auth: async () => ({ user: { id: 'cqareenfixture0000000001', role: 'SALESMAN', username: 'e2x-9' } }),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    user: {
      findUnique: async () => ({
        username: 'e2x-9',
        fullName: 'Salim Fixture',
        role: 'SALESMAN',
        isActive: true,
        isTest: true,
        ownedRoute: null,
      }),
    },
  },
}));

import { FreshDay } from '@/components/qareen/FreshDay';
import { useFreshDay } from '@/components/qareen/use-fresh-day';
import { askServer } from '@/lib/qareen/browser';
import { omanDateISO } from '@/lib/tz';
import {
  ACCOUNT,
  TODAY,
  anotherMan,
  answered,
  asAnswer,
  fullDay,
  noSignal,
  onItsWay,
  phoneSays,
  signedOut,
  standInRoute,
  type Say,
} from '../support/qareen-day';

// The last test loads both whole pages: under a second alone, several in the full suite.
vi.setConfig({ testTimeout: 30_000 });

const TOMORROW = '2031-03-05';
const FIGURE = 'OMR 1,250';
const SECOND = 1_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let route: ReturnType<typeof standInRoute>;
/** Told each time the page's own figures are drawn: for yesterday's, once would be too often. */
const figuresDrawn = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  clockSays('2031-03-04 08:00');
  route = standInRoute();
  for (const f of [figuresDrawn, h.router.push, h.router.refresh, h.load]) f.mockReset();
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, 'visibilityState');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  // Nothing was asked for that the test did not know of.
  expect(route.unplanned).toEqual([]);
});

/** The phone's clock, as he reads it in Oman. */
function clockSays(oman: string): void {
  vi.setSystemTime(new Date(`${oman.replace(' ', 'T')}:00+04:00`));
}
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** What has been answered is on the screen. */
const settled = () => pass(0);

function Figures() {
  figuresDrawn();
  return <p>{FIGURE}</p>;
}
/** Made anew by the server for each drawing; Next hands a kept page out with the very same object. */
const drawnOn = (day: string, waiting = false) => ({ day, waiting });
const Page = ({ drawn }: { drawn: ReturnType<typeof drawnOn> }) => (
  <FreshDay account={ACCOUNT} lang="en" drawn={drawn}>
    <Figures />
  </FreshDay>
);
async function open(drawn: ReturnType<typeof drawnOn>) {
  const view = render(<Page drawn={drawn} />);
  await settled();
  return view;
}
/** He puts the phone away, or takes it up again. */
function sight(state: 'hidden' | 'visible'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  fireEvent(document, new Event('visibilitychange'));
}
async function away(ms: number): Promise<void> {
  sight('hidden');
  vi.setSystemTime(Date.now() + ms);
  sight('visible');
  await settled();
}

const figure = () => screen.queryByText(FIGURE);
/** What the card says that stands where the figures were. */
const heading = () => document.querySelector('h2')?.textContent ?? null;
const GETTING = 'Getting your day ready…';
const LOST = 'Qareen cannot be reached just now';
const NO_SIGNAL = 'No signal. Try again when you have signal.';
const tryAgain = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await settled();
};
/** What has been asked, drawn anew and loaded so far. */
const soFar = () => ({
  asked: route.ops(),
  drawnAnew: h.router.refresh.mock.calls.length,
  loaded: h.load.mock.calls.map(([where]) => where),
});
const NOTHING = { asked: [], drawnAnew: 0, loaded: [] };

describe('left open over night', () => {
  it('and his sign-in has ended: the figures go before anything is answered, then the document is loaded', async () => {
    await open(drawnOn(TODAY));
    expect(figure()).not.toBeNull();
    const answer = onItsWay();
    route.says.here = answer.say;
    sight('hidden');
    clockSays('2031-03-05 07:30');
    sight('visible');
    // At once: before the question could have been answered at all.
    expect(figure()).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(GETTING);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: [] });
    expect(route.calls[0]!.body).toEqual({ account: ACCOUNT });
    answer.comes(signedOut);
    await settled();
    // One load of the page's own address: the sign-in stands before it.
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: ['/qareen'] });
    expect(figure()).toBeNull();
  });

  it('and the load is stopped, or never comes: he is not left with "getting your day ready", he can try again', async () => {
    await open(drawnOn(TODAY));
    route.says.here = signedOut;
    await away(23 * HOUR);
    expect(soFar().loaded).toEqual(['/qareen']);
    await pass(39 * SECOND);
    expect(heading()).toBe(GETTING);
    await pass(2 * SECOND);
    expect([figure(), heading()]).toEqual([null, LOST]);
    await tryAgain();
    expect(soFar().loaded).toEqual(['/qareen', '/qareen']);
  });

  it('and he is still signed in: the same, and the load brings today’s page', async () => {
    await open(drawnOn(TODAY));
    route.says.here = answered({ day: TOMORROW });
    await away(23 * HOUR);
    expect([figure(), heading()]).toEqual([null, GETTING]);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: ['/qareen'] });
    // The top stands meanwhile, with Qareen's own name and the way to the other language.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Qareen');
    expect(screen.getByRole('button', { name: 'العربية' })).toBeTruthy();
  });

  it('without a signal: a card with "Try again" and no figure, as often as he tries; then his day', async () => {
    await open(drawnOn(TODAY));
    route.says.here = noSignal;
    await away(23 * HOUR);
    expect([figure(), heading()]).toEqual([null, LOST]);
    await tryAgain();
    expect([figure(), heading()]).toEqual([null, LOST]);
    // Nothing was loaded into the browser's own error page.
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 0, loaded: [] });
    route.says.here = answered({ day: TOMORROW });
    await tryAgain();
    expect(heading()).toBe(GETTING);
    expect(soFar()).toEqual({ asked: ['here', 'here', 'here'], drawnAnew: 0, loaded: ['/qareen'] });
  });

  describe('and today’s page does not come: the card says why, as his phone sees it then', () => {
    const FAILS: Array<[how: string, says: Say, ms: number]> = [
      ['the small question has no answer', noSignal, 0],
      ['it hangs, and is given up', onItsWay().say, 10 * SECOND],
      ['the page that is loaded then never comes', signedOut, 40 * SECOND],
    ];
    it.each(FAILS)('%s', async (_how, says, ms) => {
      for (const [signal, words] of [
        ['no signal', NO_SIGNAL],
        ['a signal', LOST],
      ] as const) {
        phoneSays(signal);
        clockSays('2031-03-04 08:00');
        const { unmount } = await open(drawnOn(TODAY));
        route.says.here = says;
        await away(23 * HOUR);
        await pass(ms);
        expect([figure(), heading()]).toEqual([null, words]);
        expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
        unmount();
      }
    });

    it('without a signal that is all it says: not that his other work goes on, nor when to try again', async () => {
      phoneSays('no signal');
      await open(drawnOn(TODAY));
      route.says.here = noSignal;
      await away(23 * HOUR);
      expect(document.querySelector('section')!.textContent).toBe(`${NO_SIGNAL}Try again`);
    });

    it('it does not change while he reads it, whatever the signal does; his next try is a new one', async () => {
      phoneSays('no signal');
      await open(drawnOn(TODAY));
      route.says.here = noSignal;
      await away(23 * HOUR);
      phoneSays('a signal');
      fireEvent(window, new Event('online'));
      await pass(5 * MINUTE);
      expect(heading()).toBe(NO_SIGNAL);
      await tryAgain();
      expect(heading()).toBe(LOST);
    });
  });

  it('and he turns the language on that card: today’s page comes with it, and is shown', async () => {
    const { rerender } = await open(drawnOn(TODAY));
    route.says.here = noSignal;
    await away(23 * HOUR);
    expect([figure(), heading()]).toEqual([null, LOST]);
    // The signal is back.
    route.says.lang = answered(null);
    fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
    await settled();
    expect(soFar()).toEqual({ asked: ['here', 'lang'], drawnAnew: 1, loaded: [] });
    rerender(<Page drawn={drawnOn(TOMORROW)} />);
    await settled();
    expect(figure()).not.toBeNull();
    expect(heading()).toBeNull();
  });

  it('and the clock was only put wrong: "Try again" loads the page, for there is none to be drawn anew', async () => {
    await open(drawnOn(TODAY));
    route.says.here = noSignal;
    await away(23 * HOUR);
    // It is still the page's day, says this server.
    route.says.here = answered({ day: TODAY });
    await tryAgain();
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 0, loaded: ['/qareen'] });
  });

  it('and the question hangs: after ten seconds it is given up, and he reads the same card', async () => {
    await open(drawnOn(TODAY));
    const never = onItsWay();
    route.says.here = never.say;
    await away(23 * HOUR);
    await pass(10 * SECOND - 1);
    expect(heading()).toBe(GETTING);
    await pass(1);
    expect([figure(), heading()]).toEqual([null, LOST]);
    expect(route.calls[0]!.signal.aborted).toBe(true);
    expect(soFar().loaded).toEqual([]);
  });
});

describe('the page stays in front of him over midnight', () => {
  /** From five to twelve to just before the page looks, and then to just after it. */
  async function aMinuteAfterMidnight() {
    await pass(6 * MINUTE - SECOND);
    expect([figure() !== null, soFar().loaded]).toEqual([true, []]);
    await pass(2 * SECOND);
    expect([figure(), heading()]).toEqual([null, GETTING]);
    expect(soFar().loaded).toEqual(['/qareen']);
  }

  it('a minute after midnight in Oman yesterday’s figures go by themselves, and today’s page is loaded, once', async () => {
    clockSays('2031-03-04 23:55');
    await open(drawnOn(TODAY));
    route.says.here = answered({ day: TOMORROW });
    await aMinuteAfterMidnight();
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: ['/qareen'] });
  });

  it('that minute is for a phone some seconds ahead: by then it is another day on this server as well', async () => {
    clockSays('2031-03-04 23:55');
    await open(drawnOn(TODAY));
    const told: string[] = [];
    route.says.here = () => {
      told.push(omanDateISO(new Date(Date.now() - 50 * SECOND)));
      return answered({ day: told.at(-1) })();
    };
    await pass(20 * MINUTE);
    // Told that it is still the old day, it would have loaded that one once more, and left it there.
    expect(told).toEqual([TOMORROW]);
    expect(soFar().loaded).toEqual(['/qareen']);
  });

  it('the second midnight is noticed like the first', async () => {
    clockSays('2031-03-04 23:55');
    await open(drawnOn(TODAY));
    route.says.here = noSignal;
    await pass(20 * MINUTE);
    expect([heading(), soFar().asked]).toEqual([LOST, ['here']]);
    await pass(24 * HOUR);
    expect(soFar().asked).toEqual(['here', 'here']);
  });

  it('out of his sight nothing is done at midnight: his return does it', async () => {
    clockSays('2031-03-04 23:55');
    await open(drawnOn(TODAY));
    sight('hidden');
    await pass(10 * MINUTE);
    expect(soFar()).toEqual(NOTHING);
    route.says.here = answered({ day: TOMORROW });
    sight('visible');
    await settled();
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: ['/qareen'] });
  });

  it('the phone slept for a while before, and its timers with it: midnight is midnight all the same', async () => {
    clockSays('2031-03-04 23:50');
    await open(drawnOn(TODAY));
    route.says.here = answered({ day: TOMORROW });
    sight('hidden');
    clockSays('2031-03-04 23:55'); // and no timer has come any nearer
    sight('visible');
    await aMinuteAfterMidnight();
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: ['/qareen'] });
  });

  it('the browser had kept the whole document for a while, and its timers with it: the same', async () => {
    clockSays('2031-03-04 23:50');
    await open(drawnOn(TODAY));
    route.says.here = answered({ day: TODAY });
    clockSays('2031-03-04 23:55');
    fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));
    await settled();
    route.says.here = answered({ day: TOMORROW });
    await aMinuteAfterMidnight();
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 1, loaded: ['/qareen'] });
  });

  it('on a phone three hours ahead its own midnight is asked about once, not in a circle', async () => {
    // 21:00 in truth. The document that is loaded is today's still, and this server says so.
    clockSays('2031-03-04 23:59');
    const { rerender } = await open(drawnOn(TODAY));
    route.says.here = answered({ day: TODAY });
    await pass(3 * MINUTE);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: ['/qareen'] });
    rerender(<Page drawn={drawnOn(TODAY)} />); // what the load brings
    await settled();
    await pass(HOUR);
    expect(figure()).not.toBeNull();
    // The phone's date is another than the page's: one question more at the opening, and no load.
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 0, loaded: ['/qareen'] });
  });

  it('nothing goes on once he has left the page', async () => {
    clockSays('2031-03-04 23:59');
    const { unmount } = await open(drawnOn(TODAY));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a page that was kept', () => {
  it('by the browser itself, with the whole document: it is read again in its place', async () => {
    await open(drawnOn(TODAY));
    route.says.here = answered({ day: TODAY });
    const shown = (persisted: boolean) => fireEvent(window, Object.assign(new Event('pageshow'), { persisted }));
    shown(false); // an ordinary load
    await settled();
    expect(soFar()).toEqual(NOTHING);
    shown(true);
    await settled();
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 1, loaded: [] });
    expect(figure()).not.toBeNull();
  });

  it.each([
    ['he has signed in again: his day is loaded', () => answered({ day: TODAY }), GETTING, 2],
    ['there is no signal: he can try again', () => noSignal, LOST, 1],
  ])('by the browser itself, after it had led him to the sign-in; %s', async (_what, says, words, loads) => {
    await open(drawnOn(TODAY));
    route.says.here = signedOut;
    await away(5 * HOUR);
    expect([figure(), heading(), soFar().loaded]).toEqual([null, GETTING, ['/qareen']]);
    route.says.here = says();
    fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));
    await settled();
    expect([figure(), heading()]).toEqual([null, words]);
    expect(soFar().loaded).toHaveLength(loads);
  });

  it('by Next for a moment, and shown a second time: one question and nothing more, for nothing has changed', async () => {
    const kept = drawnOn(TODAY);
    const { unmount } = await open(kept);
    expect(soFar()).toEqual(NOTHING);
    unmount();
    // He was in the chat, asked nothing, and comes back by the link: Next hands out the very same page.
    vi.setSystemTime(Date.now() + 20 * SECOND);
    route.says.here = answered({ day: TODAY });
    const second = await open(kept);
    expect(figure()).not.toBeNull();
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: [] });
    second.unmount();
    // The signal is gone when he comes back once more: his day stays there.
    route.says.here = noSignal;
    await open(kept);
    expect(figure()).not.toBeNull();
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 0, loaded: [] });
  });

  it.each([
    ['but he has changed something meanwhile', TODAY, false, 20 * SECOND, true],
    ['by the Back button, after five minutes', TODAY, false, 5 * MINUTE, false],
    ['while it waited for his page: that may have come', TODAY, true, 20 * SECOND, false],
  ])('%s: one question, one new drawing, and the page stays meanwhile', async (_what, date, waiting, ms, changed) => {
    const kept = drawnOn(date, waiting);
    (await open(kept)).unmount();
    if (changed) {
      route.says.done = answered({ ok: true });
      await askServer('done', ACCOUNT, { id: '71' });
      route.calls.length = 0;
    }
    vi.setSystemTime(Date.now() + ms);
    const answer = onItsWay();
    route.says.here = answer.say;
    const view = await open(kept);
    expect(figure()).not.toBeNull();
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: [] });
    answer.comes(answered({ day: TODAY }));
    await settled();
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 1, loaded: [] });
    // The new drawing is not a kept one: it asks for nothing.
    view.rerender(<Page drawn={drawnOn(TODAY)} />);
    await settled();
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 1, loaded: [] });
    expect(figure()).not.toBeNull();
  });

  it('from yesterday is not shown even for a moment', async () => {
    const kept = drawnOn(TODAY);
    (await open(kept)).unmount();
    clockSays('2031-03-05 07:30');
    route.says.here = answered({ day: TOMORROW });
    figuresDrawn.mockReset();
    await open(kept);
    expect(figuresDrawn).not.toHaveBeenCalled();
    expect(heading()).toBe(GETTING);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: ['/qareen'] });
  });

  it('while another man has signed in: the document is loaded for him, and the first man’s day is out of his sight at once', async () => {
    const kept = drawnOn(TODAY);
    (await open(kept)).unmount();
    route.says.here = anotherMan;
    await open(kept);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: ['/qareen'] });
    // On a weak line that load needs seconds.
    expect([figure(), heading()]).toEqual([null, GETTING]);
  });
});

describe('a new drawing comes while an older question has no answer yet', () => {
  it('the older one says nothing about it: today’s page stays there when that one is given up', async () => {
    const { rerender } = await open(drawnOn(TODAY));
    const never = onItsWay();
    route.says.here = never.say;
    await away(23 * HOUR);
    expect([figure(), heading()]).toEqual([null, GETTING]);
    // He turns the language on that screen, and today's page comes with it.
    rerender(<Page drawn={drawnOn(TOMORROW)} />);
    await settled();
    expect(figure()).not.toBeNull();
    await pass(11 * SECOND);
    expect(figure()).not.toBeNull();
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: [] });
  });

  it('and it can ask for itself at once', async () => {
    const { rerender } = await open(drawnOn(TODAY));
    const never = onItsWay();
    route.says.here = never.say;
    await away(5 * HOUR);
    rerender(<Page drawn={drawnOn(TODAY)} />);
    await settled();
    route.says.here = answered({ day: TODAY });
    await away(5 * HOUR);
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 1, loaded: [] });
  });
});

describe('on the same day', () => {
  it('a return within four hours changes nothing; after four hours the page is read again in its place', async () => {
    await open(drawnOn(TODAY));
    await away(4 * HOUR - 1);
    expect(soFar()).toEqual(NOTHING);
    route.says.here = answered({ day: TODAY });
    await away(4 * HOUR);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 1, loaded: [] });
    // Without a signal his plan of today stays.
    route.says.here = noSignal;
    await away(5 * HOUR);
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 1, loaded: [] });
    expect(figure()).not.toBeNull();
  });

  it('a screen that waits for its page is read again at a return, at most once a minute', async () => {
    await open(drawnOn(TODAY, true));
    route.says.here = answered({ day: TODAY });
    await away(40 * SECOND);
    expect(soFar()).toEqual(NOTHING);
    await away(20 * SECOND);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 1, loaded: [] });
    await away(30 * SECOND);
    await away(29 * SECOND);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 1, loaded: [] });
    // It stays on the screen all the time.
    expect(figure()).not.toBeNull();
  });
});

describe('when the phone and this server do not have the same date', () => {
  it('a phone three days ahead: one question, however often he comes back within a minute, and no more', async () => {
    clockSays('2031-03-07 08:00');
    route.says.here = answered({ day: TODAY });
    await open(drawnOn(TODAY));
    for (let i = 0; i < 10; i++) await away(5 * SECOND);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: [] });
    // After a minute once more, and again nothing comes of it.
    await away(10 * SECOND);
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 0, loaded: [] });
    expect(figure()).not.toBeNull();
  });

  it('a page drawn just before midnight, alive just after it: this server is asked, then today’s is loaded', async () => {
    clockSays('2031-03-05 00:01');
    const answer = onItsWay();
    route.says.here = answer.say;
    await open(drawnOn(TODAY));
    // The phone's clock alone is no reason to take the page away: it may be wrong.
    expect(figure()).not.toBeNull();
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: [] });
    answer.comes(answered({ day: TOMORROW }));
    await settled();
    expect([figure(), heading()]).toEqual([null, GETTING]);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: ['/qareen'] });
  });

  it('alive only the next morning without a signal: it is asked again at a return a minute later', async () => {
    clockSays('2031-03-05 07:30');
    route.says.here = noSignal;
    await open(drawnOn(TODAY));
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: [] });
    route.says.here = signedOut;
    await away(MINUTE);
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 0, loaded: ['/qareen'] });
  });
});

describe('he is on his way to another page, which needs its time', () => {
  /** Two links of the CRM stand around the page. No tap on one brings a page here. */
  async function openBesideLinks(drawn: ReturnType<typeof drawnOn>) {
    window.history.replaceState(null, '', '/qareen');
    const still = (e: MouseEvent) => e.preventDefault();
    render(
      <>
        <Link href="/customers" onClick={still}>
          Customers
        </Link>
        <Link href="/qareen" onClick={still}>
          Qareen
        </Link>
        <Page drawn={drawn} />
      </>
    );
    await settled();
  }
  const follow = (name: string) => fireEvent.click(screen.getByRole('link', { name }));

  it('in the morning: yesterday’s figures go, but his day is not loaded over that way; it is if he stays after all', async () => {
    const kept = drawnOn(TODAY);
    (await open(kept)).unmount();
    clockSays('2031-03-05 07:00');
    const answer = onItsWay();
    route.says.here = answer.say;
    await openBesideLinks(kept);
    follow('Customers');
    answer.comes(answered({ day: TOMORROW }));
    await settled();
    expect([figure(), heading()]).toEqual([null, GETTING]);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: [] });

    route.says.here = answered({ day: TOMORROW });
    follow('Qareen');
    await settled();
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 0, loaded: ['/qareen'] });
  });

  it('by Back, to a page that Next has not kept: a late answer does not hold him here either', async () => {
    await openBesideLinks(drawnOn(TODAY));
    window.history.replaceState(null, '', '/today'); // the browser does this first
    fireEvent(window, new PopStateEvent('popstate'));
    route.says.here = signedOut;
    await away(5 * HOUR);
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 0, loaded: [] });
  });

  it('it came as a document of its own, and he goes Back to this one, which the browser had kept: it is read again', async () => {
    await openBesideLinks(drawnOn(TODAY));
    follow('Customers');
    route.says.here = answered({ day: TODAY });
    fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));
    await settled();
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 1, loaded: [] });
  });
});

describe('what a part of the page may ask of it', () => {
  function Part() {
    const day = useFreshDay();
    return (
      <button type="button" onClick={day.again}>
        {day.busy ? 'busy' : 'free'}
      </button>
    );
  }
  const part = () => screen.getByRole('button', { name: /busy|free/ });

  it('to be read again: one question at a time, and it knows that it is busy', async () => {
    render(
      <FreshDay account={ACCOUNT} lang="en" drawn={drawnOn(TODAY)}>
        <Part />
      </FreshDay>
    );
    const answer = onItsWay();
    route.says.here = answer.say;
    expect(part().textContent).toBe('free');
    fireEvent.click(part());
    expect(part().textContent).toBe('busy');
    fireEvent.click(part());
    fireEvent.click(part());
    expect(route.ops()).toEqual(['here']);
    answer.comes(answered({ day: TODAY }));
    await settled();
    expect(part().textContent).toBe('free');
    expect(soFar()).toEqual({ asked: ['here'], drawnAnew: 1, loaded: [] });
    // And the next tap is heard again.
    route.says.here = answered({ day: TODAY });
    fireEvent.click(part());
    await settled();
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 2, loaded: [] });
  });

  it('nothing, once he has left the page: a late answer neither loads nor draws', async () => {
    for (const late of [signedOut, answered({ day: TODAY })]) {
      const kept = drawnOn(TODAY);
      (await open(kept)).unmount();
      const answer = onItsWay();
      route.says.here = answer.say;
      (await open(kept)).unmount();
      answer.comes(late);
      await settled();
    }
    expect(soFar()).toEqual({ asked: ['here', 'here'], drawnAnew: 0, loaded: [] });
  });

  it.each([
    ['he has left the page', true, null, false],
    ['he has tapped a link to another page, which has not come yet', false, '/customers', false],
    ['he has tapped the tab of this very page', false, '/qareen', true],
    ['he has tapped a chip of this page', false, '#q-s1', true],
    ['he has looked at a shop on the map', false, 'https://maps.example.test/', true],
    ['he has opened another page in a tab of its own', false, '/customers in a tab', true],
  ])('a late answer: %s', async (_what, left, tapped, stays) => {
    window.history.replaceState(null, '', '/qareen');
    /** What a part of the page still holds when its answer comes. */
    let hands!: ReturnType<typeof useFreshDay>;
    function Part() {
      const day = useFreshDay();
      useEffect(() => void (hands = day));
      return null;
    }
    const [href, inTab] = (tapped ?? '').split(' in a ');
    const { unmount } = render(
      <>
        <a href={href} onClick={(e) => e.preventDefault()}>
          <b>a link</b>
        </a>
        <FreshDay account={ACCOUNT} lang="en" drawn={drawnOn(TODAY)}>
          <Part />
        </FreshDay>
      </>
    );
    await settled();
    if (tapped) fireEvent.click(screen.getByText('a link'), { ctrlKey: inTab !== undefined });
    if (left) unmount();
    // The language has changed at the server; his sign-in has ended.
    act(() => hands.redraw());
    act(() => hands.leave());
    expect(hands.stays()).toBe(stays);
    expect(soFar()).toEqual(stays ? { asked: [], drawnAnew: 1, loaded: ['/qareen'] } : NOTHING);
    // Nor does it ask the server for a page that is not there any more.
    if (left) act(() => hands.again());
    expect(route.ops()).toEqual([]);
  });

  it('a part that stands outside the page is a mistake, and says so', () => {
    const complaints = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Part />)).toThrow('Only inside FreshDay.');
    complaints.mockRestore();
  });
});

describe('the server draws for everybody, and the phone remembers for one', () => {
  type Drawn = ReactElement<{ children: ReactElement<{ drawn: object }>; page: object }>;

  it('neither page leaves anything behind when it is drawn on the server', async () => {
    vi.stubGlobal('scrollTo', () => {}); // the chat goes to its end; jsdom cannot
    route.says.nearby = noSignal; // the day asks for his route's shops: this browser cannot say more
    // Modules of their own: a server's.
    vi.resetModules();
    const { default: dayPage } = await import('@/app/(app)/qareen/(day)/page');
    const { default: chatPage } = await import('@/app/(app)/qareen/chat/page');
    const { isKeptCopy } = await import('@/lib/qareen/browser');
    const day = async () => {
      h.engine = asAnswer(fullDay('en'));
      const page = (await dayPage()) as Drawn;
      return { page, stamp: page.props.children.props.drawn };
    };
    const chat = async () => {
      h.engine = { state: 'answered', body: { status: 'not_linked' } };
      const page = (await chatPage()) as Drawn;
      return { page, stamp: page.props.page };
    };
    for (const draw of [day, chat]) {
      // The same object, once it has been on a phone's screen, is known.
      const onThePhone = await draw();
      render(onThePhone.page);
      await settled();
      expect(isKeptCopy(onThePhone.stamp)).toBe(true);
      cleanup();
      const onTheServer = await draw();
      expect(renderToString(onTheServer.page).length).toBeGreaterThan(500);
      expect(isKeptCopy(onTheServer.stamp)).toBe(false);
    }
  });
});
