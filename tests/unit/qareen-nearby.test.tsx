/**
 * Qareen (2026-12): the card "shops near him" on the salesman's day, and when his phone is asked
 * where he is.
 *
 * His position is the most private thing this app touches, so most of this file is about what does
 * NOT happen (owner, 2026-12-22):
 *
 *   - the first position leaves only after he pressed "Use my location" on this very card, even
 *     where the browser already allows it for the CRM's own forms;
 *   - then one position for each opening or "Refresh": never on a timer, never from the background,
 *     never for a redraw or for another language;
 *   - on a page of another day nothing is asked and nothing is sent; and by itself nothing is before
 *     this server has said that the page is his and today's, and that it is between six in the
 *     morning and eight in the evening (owner, 2026-12-23);
 *   - a no of his browser takes his yes back;
 *   - the notice stands in every state, and a refusal is a list for his route, not an error.
 *
 * And of the CRM's own card under it, his customers whose data lacks something: those near him take
 * the place of those of today's plan, and what he has just sent is not asked of him again.
 *
 * The real card runs inside the real page parts (FreshDay, DayBody). The phone, the browser's
 * permission, the clock and the network are in the test's hand. Every shop and place is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ router: { push: vi.fn(), refresh: vi.fn() }, load: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => h.router }));
vi.mock('@/lib/navigate', () => ({
  hardReplace: (...[url, ...because]: string[]) => (because[0] === 'shut' ? h.load(url) : h.load(url, ...because)),
}));
vi.mock('@/services/qareen-actions', () => ({ setQareenLanguageAction: vi.fn() }));

import { DayBody } from '@/components/qareen/DayBody';
import { FreshDay } from '@/components/qareen/FreshDay';
import { QareenRoot } from '@/components/qareen/parts';
import { noteRefusal } from '@/lib/qareen/browser';
import { t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import { ownCard, type OwnCard } from '@/lib/qareen/own-shops';
import { forgetPhoto, notePhoto, savedSinceLoad } from '@/lib/saved-since-load';
import type { Gap } from '@/lib/shop-gaps';
import { foundShop, namedShop } from '../support/his-customers';
import {
  ACCOUNT,
  TODAY,
  anotherMan,
  answered,
  asAnswer,
  engineIs,
  fullDay,
  hereIs,
  mapsLink,
  nearbySection,
  noSignal,
  onItsWay,
  refused,
  shops,
  signedOut,
  standInRoute,
  translated,
  type RawItem,
  type RawSection,
} from '../support/qareen-day';

const MINUTE = 60_000;
const NOTICE = t('en', 'nearby.notice');
/** Only where his browser or his phone refuses it. */
const OFF = 'Location is off — showing the shops suggested for your route.';
const NOT_FOUND = 'Your position was not found. These are the shops suggested for your route.';

let route: ReturnType<typeof standInRoute>;
type Question = { found: PositionCallback; lost: PositionErrorCallback; how?: PositionOptions };
/** Each time the page has asked the phone where it is. */
let questions: Question[];
/** What the browser says when it is asked whether this site may know. */
let browser: () => Promise<{ state: PermissionState }>;
const allows = (state: PermissionState) => {
  browser = async () => ({ state });
};

beforeEach(() => {
  vi.useFakeTimers();
  clockSays('2031-03-04 08:00');
  route = standInRoute();
  questions = [];
  allows('prompt');
  noteRefusal(true); // a new tab: it remembers no press of his,
  noteRefusal(false); // and no refusal
  for (const f of [h.router.push, h.router.refresh, h.load]) f.mockReset();
  Object.defineProperties(navigator, {
    permissions: { configurable: true, value: { query: () => browser() } },
    geolocation: {
      configurable: true,
      value: {
        getCurrentPosition: (found: PositionCallback, lost: PositionErrorCallback, how?: PositionOptions) =>
          void questions.push({ found, lost, how }),
      },
    },
  });
});
afterEach(() => {
  cleanup();
  for (const own of ['permissions', 'geolocation']) Reflect.deleteProperty(navigator, own);
  Reflect.deleteProperty(document, 'visibilityState');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  // Nothing was asked for that the test did not know of.
  expect(route.unplanned).toEqual([]);
});

/** The clock of the phone, and of this server, as one reads it in Oman. */
function clockSays(oman: string): void {
  vi.setSystemTime(new Date(`${oman.replace(' ', 'T')}+04:00`));
}
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** What has been answered is on the screen. */
const settled = () => pass(0);
function sight(state: 'hidden' | 'visible'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  fireEvent(document, new Event('visibilitychange'));
}

type Shown = {
  lang?: QareenLang;
  /** Whose page it is; the one man's of these tests, if nothing else is said. */
  account?: string;
  /** He pressed the button here before. */
  agreed?: boolean;
  /** The engine's own card of the morning, or none. */
  morning?: RawSection | null;
  /** Another card before it, as on another day. */
  first?: string[];
  /** The CRM's own card, for the shops of today's plan. */
  toUpdate?: OwnCard | null;
};
/** His day: what he is to collect, the shops near him, the tip. Made anew for each drawing. */
function day({
  lang = 'en',
  account = ACCOUNT,
  agreed = false,
  morning,
  first = [],
  toUpdate = null,
}: Shown = {}) {
  const all = fullDay(lang);
  const part = (id: string) => all.sections.find((s) => s.id === id)!;
  const near = morning === undefined ? nearbySection(lang, 'of the morning') : morning;
  const sections = [...first.map(part), part('collect'), ...(near ? [near] : []), part('coach')];
  const answer = asAnswer({ ...all, sections });
  if (answer.state !== 'answered' || !('sections' in answer.body)) throw new Error('not a day');
  const who = { account, lang };
  return (
    <QareenRoot lang={lang}>
      <FreshDay {...who} drawn={{ day: TODAY, waiting: false }}>
        <DayBody
          {...who}
          day={TODAY}
          agreed={agreed}
          sections={answer.body.sections}
          boardBars={null}
          toUpdate={toUpdate}
          opens={null}
          footer={null}
          hero={null}
        >
          {null}
        </DayBody>
      </FreshDay>
    </QareenRoot>
  );
}
async function open(shown?: Shown) {
  const view = render(day(shown));
  await settled();
  return view;
}

const button = () => within(card()).getByRole<HTMLButtonElement>('button');
/** The card itself: it is where the notice stands. */
const card = (lang: QareenLang = 'en') => screen.getByText(t(lang, 'nearby.notice')).closest('section')!;
const press = async () => {
  fireEvent.click(button());
  await settled();
};
async function phoneFinds(latitude = 20.5, longitude = 57.5, accuracy = 9): Promise<void> {
  act(() => questions.at(-1)!.found({ coords: { latitude, longitude, accuracy } } as GeolocationPosition));
  await settled();
}
/** 1: he refused. 2: the phone does not know. 3: it did not know in time. */
async function phoneFails(code: number): Promise<void> {
  act(() => questions.at(-1)!.lost({ code } as GeolocationPositionError));
  await settled();
}
const titles = () => [...document.querySelectorAll('h2')].map((x) => x.textContent);
const chips = () => [...document.querySelectorAll('.sticky a')].map((x) => x.textContent);
const says = (words: string) => screen.queryAllByText(words).length;
const sent = () => route.calls.map((c) => [c.op, c.body]);
const NEAR_HIM = ['Fixture dues', 'Fixture shops near him', 'Fixture tip'];
const OF_THE_MORNING = ['Fixture dues', 'Fixture shops of the morning', 'Fixture tip'];
const OF_THE_ROUTE = ['Fixture dues', 'Fixture shops of the route', 'Fixture tip'];

describe('before he has pressed the button here', () => {
  it('he reads the notice beside it, and neither his phone nor this server is asked for anything', async () => {
    // A browser that asks him anew each time: what he once agreed to here is not enough.
    await open({ agreed: true });
    expect(says(NOTICE)).toBe(1);
    expect([button().textContent, button().disabled]).toEqual(['Use my location', false]);
    expect(titles()).toEqual(OF_THE_MORNING);
    await pass(10 * MINUTE);
    expect([questions, sent()]).toEqual([[], []]);
  });

  it('the same where the browser already allows it, as it does for the CRM’s own forms', async () => {
    allows('granted');
    await open({ agreed: false });
    await pass(10 * MINUTE);
    expect([questions, sent()]).toEqual([[], []]);
    expect(says(NOTICE)).toBe(1);
    route.says.location = shops('en', 'near him');
    await press();
    await phoneFinds();
    expect(route.ops()).toEqual(['location']);
  });
});

describe('once he has pressed it here, and the browser allows it', () => {
  beforeEach(() => {
    // By itself the page asks this server first whose it is.
    route.says.here = hereIs(TODAY);
  });

  it('opening the page asks the phone once and sends one position, and nothing more comes by itself', async () => {
    allows('granted');
    route.says.location = shops('en', 'near him');
    await open({ agreed: true });
    // Fine, but not for long, and one of the last minute will do.
    expect(questions.map((q) => q.how)).toEqual([
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    ]);
    expect(route.ops()).toEqual(['here']);
    await phoneFinds(20.123456, 57.654321, 12.4);
    const position = { day: TODAY, lat: 20.123456, lon: 57.654321, accuracyM: 12 };
    expect(sent().slice(1)).toEqual([['location', { ...position, account: ACCOUNT }]]);
    expect(titles()).toEqual(NEAR_HIM);
    await pass(60 * MINUTE);
    // Nor when he looks at another app for a while.
    sight('hidden');
    await pass(10 * MINUTE);
    sight('visible');
    await settled();
    expect([questions.length, route.ops()]).toEqual([1, ['here', 'location']]);
  });

  it('the list near him stands in the place of the morning’s, never both, and its chip says so', async () => {
    route.says.location = shops('en', 'near him');
    await open();
    expect(titles()).toEqual(OF_THE_MORNING);
    await press();
    // It turns without a word while the phone looks and this server is asked.
    expect([button().disabled, button().getAttribute('aria-busy')]).toEqual([true, 'true']);
    expect(button().querySelector('svg')!.classList).toContain('lucide-loader-circle');
    await phoneFinds();
    expect(titles()).toEqual(NEAR_HIM);
    expect(chips()).toEqual(NEAR_HIM);
    expect(card().id).toBe('q-s1');
    expect(within(card()).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Near Teapota grocery, 2 kmOpen in Maps',
      'متجر Nearbread and cakes',
      'a kiosk by the schoolOpen in Maps',
    ]);
    expect(document.body.textContent).not.toContain('Morning');
    expect([button().textContent, button().disabled]).toEqual(['Refresh', false]);
  });

  it('"Refresh" asks the phone and sends its position once more', async () => {
    route.says.location = shops('en', 'near him');
    await open();
    await press();
    await phoneFinds(20.5);
    await press();
    expect(questions).toHaveLength(2);
    await phoneFinds(20.6);
    expect(route.calls.map((c) => [c.op, c.body.lat])).toEqual([
      ['location', 20.5],
      ['location', 20.6],
    ]);
  });

  it('two taps at once ask the phone once', async () => {
    await open();
    await act(async () => {
      const b = button();
      fireEvent.click(b);
      fireEvent.click(b);
    });
    expect(questions).toHaveLength(1);
  });

  it.each([
    ['the engine has no list for him', shops('en', 'none')],
    ['the engine does not answer', engineIs('unreachable')],
    ['this server does not answer', noSignal],
  ])('%s: the morning’s list stays, without an error, and the button is free again', async (_what, answer) => {
    route.says.location = answer;
    await open();
    await press();
    await phoneFinds();
    expect(route.ops()).toEqual(['location']);
    expect(titles()).toEqual(OF_THE_MORNING);
    expect(screen.queryByRole('alert')).toBeNull();
    expect([button().textContent, button().disabled]).toEqual(['Use my location', false]);
    expect(says(OFF)).toBe(0);
  });

  it.each(['switched_off', 'no_page_today'])('the engine has nothing for him any more (%s): the page is read again, once', async (status) => {
    route.says.location = answered({ status });
    route.says.here = hereIs(TODAY);
    const { rerender } = await open();
    await press();
    await phoneFinds();
    expect(route.ops()).toEqual(['location', 'here']);
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
    // Drawn anew it is the screen without this card. If it is not, nothing goes round in a circle.
    rerender(day());
    await settled();
    await pass(10 * MINUTE);
    expect([questions.length, route.ops()]).toEqual([1, ['location', 'here']]);
  });

  it('a day off that is found out by itself, at an opening: the same, and no second position', async () => {
    allows('granted');
    route.says.location = answered({ status: 'no_page_today' });
    route.says.here = hereIs(TODAY);
    const { rerender } = await open({ agreed: true });
    await phoneFinds();
    rerender(day({ agreed: true }));
    await settled();
    expect([questions.length, route.ops()]).toEqual([1, ['here', 'location', 'here']]);
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
  });

  it('no position in time, he presses again and the phone finds it: it is sent, and the list near him stands there', async () => {
    route.says.nearby = shops('en', 'of the route');
    route.says.location = shops('en', 'near him');
    await open();
    await press();
    await phoneFails(3);
    expect(says(NOT_FOUND)).toBe(1);
    await press();
    await phoneFinds();
    expect(route.ops()).toEqual(['nearby', 'location']);
    expect([titles(), says(NOT_FOUND)]).toEqual([NEAR_HIM, 0]);
  });

  it('on a phone whose date is three days wrong the day that goes along is the page’s', async () => {
    clockSays('2031-03-07 08:00');
    route.says.here = hereIs(TODAY);
    route.says.location = shops('en', 'near him');
    route.says.nearby = shops('en', 'of the route');
    await open();
    await press();
    await phoneFinds();
    await press();
    await phoneFails(2);
    expect(route.calls.map((c) => [c.op, c.body.day])).toEqual([
      ['here', undefined],
      ['location', TODAY],
      ['nearby', TODAY],
    ]);
  });
});

describe('by itself, only on a page that is certainly his and today’s', () => {
  /** His page once more, as the browser kept it: he was in the chat, or in another tab. */
  async function keptPage() {
    allows('granted');
    route.says.here = hereIs(TODAY);
    route.says.location = shops('en', 'near him');
    const kept = day({ agreed: true });
    const view = render(kept);
    await settled();
    await phoneFinds();
    view.unmount();
    questions = [];
    route.calls.length = 0;
    const answer = onItsWay();
    route.says.here = answer.say;
    render(kept);
    await settled();
    return answer;
  }
  const pageHasGone = () => {
    expect(h.load.mock.calls).toEqual([['/qareen']]);
    expect(says(NOTICE), 'nothing of it is in sight while the other one is on its way').toBe(0);
  };

  it('also on a page that was never shown: Next may hand out one that came long ago, while he had gone on', async () => {
    allows('granted');
    const answer = onItsWay();
    route.says.here = answer.say;
    await open({ agreed: true });
    expect([questions, route.ops()]).toEqual([[], ['here']]);
    answer.comes(anotherMan);
    await settled();
    expect([questions, route.ops()]).toEqual([[], ['here']]);
    pageHasGone();
  });

  it.each([
    ['from six in the morning to eight in the evening his phone is asked', true, 1],
    ['at any other hour it is not, also when the page renews itself at midnight, until he presses', false, 0],
  ])('%s (the hour is this server’s to say)', async (_what, locationHour, asked) => {
    allows('granted');
    route.says.here = hereIs(TODAY, locationHour);
    await open({ agreed: true });
    await pass(MINUTE);
    expect([questions.length, route.ops()]).toEqual([asked, ['here']]);
    if (asked > 0) return;
    expect([button().textContent, button().disabled]).toEqual(['Use my location', false]);
    await press();
    expect([questions.length, route.ops()]).toEqual([1, ['here']]);
  });

  it('another man has signed in on this phone and goes Back to this page: his phone is not asked, and nothing is sent', async () => {
    const answer = await keptPage();
    expect([questions, route.ops()]).toEqual([[], ['here']]);
    answer.comes(anotherMan);
    await settled();
    expect([questions, route.ops()]).toEqual([[], ['here']]);
    pageHasGone();
  });

  it('it is his: then his phone is asked, once', async () => {
    const answer = await keptPage();
    expect(questions).toEqual([]);
    answer.comes(hereIs(TODAY));
    await settled();
    expect(questions).toHaveLength(1);
    await phoneFinds();
    expect(route.ops()).toEqual(['here', 'location']);
    expect(titles()).toEqual(NEAR_HIM);
  });

  it('his sign-in has ended: his phone is not asked, and the page goes', async () => {
    const answer = await keptPage();
    answer.comes(signedOut);
    await settled();
    expect([questions, route.ops()]).toEqual([[], ['here']]);
    pageHasGone();
  });

  it('no word that it is his: his phone is not asked, and the button waits for him', async () => {
    const answer = await keptPage();
    answer.comes(noSignal);
    await settled();
    await pass(MINUTE);
    expect([questions, route.ops()]).toEqual([[], ['here']]);
    expect([button().textContent, button().disabled]).toEqual(['Use my location', false]);
  });

  it.each([
    ['a minute after midnight', '2031-03-05 00:01'],
    ['the next morning', '2031-03-05 07:30'],
  ])('drawn on one day and alive only on the next (%s): which day it is comes first', async (_when, clock) => {
    clockSays(clock);
    allows('granted');
    const answer = onItsWay();
    route.says.here = answer.say;
    await open({ agreed: true });
    expect([questions, route.ops()]).toEqual([[], ['here']]);
    answer.comes(hereIs('2031-03-05'));
    await settled();
    expect([questions, route.ops()]).toEqual([[], ['here']]);
    pageHasGone();
  });

  it('only his phone has the wrong date: it is the page’s day, says this server, and it goes on', async () => {
    clockSays('2031-03-07 08:00');
    allows('granted');
    route.says.here = hereIs(TODAY);
    route.says.location = shops('en', 'near him');
    await open({ agreed: true });
    await phoneFinds();
    expect(route.ops()).toEqual(['here', 'location']);
  });
});

describe('he presses while the server is still asked whose page this is', () => {
  /** Alive only the next morning, and he has not agreed to anything yet. */
  async function pressedInDoubt() {
    clockSays('2031-03-05 07:30');
    const answer = onItsWay();
    route.says.here = answer.say;
    const view = await open();
    await press();
    // He sees that something happens, and his phone is not asked yet.
    expect([button().disabled, button().getAttribute('aria-busy'), questions]).toEqual([true, 'true', []]);
    return { answer, ...view };
  }

  it('it is another day: nothing is asked and nothing is sent', async () => {
    const { answer } = await pressedInDoubt();
    answer.comes(hereIs('2031-03-05'));
    await settled();
    expect([questions, route.ops()]).toEqual([[], ['here']]);
    expect(h.load.mock.calls).toEqual([['/qareen']]);
  });

  it('it is his and today’s: his phone is asked then', async () => {
    const { answer } = await pressedInDoubt();
    answer.comes(hereIs(TODAY));
    await settled();
    expect(questions).toHaveLength(1);
  });

  it('there is no answer: he pressed himself, so it goes on, and the server refuses what is wrong', async () => {
    const { answer } = await pressedInDoubt();
    answer.comes(noSignal);
    await settled();
    expect(questions).toHaveLength(1);
    route.says.location = refused('ANOTHER_DAY');
    route.says.here = hereIs('2031-03-05');
    await phoneFinds();
    expect(route.ops()).toEqual(['here', 'location', 'here']);
    expect(h.load.mock.calls).toEqual([['/qareen']]);
  });

  it('there was no answer, and he presses after that: his phone is asked at once', async () => {
    clockSays('2031-03-05 07:30');
    route.says.here = noSignal;
    await open();
    await press();
    expect([questions.length, route.ops()]).toEqual([1, ['here']]);
  });

  it('a new page has come: he need not wait for the question about the older one', async () => {
    const never = onItsWay();
    allows('granted');
    route.says.here = never.say;
    clockSays('2031-03-05 07:30');
    const { rerender } = await open();
    // Today's page, drawn a moment ago; the phone has its date.
    clockSays('2031-03-04 08:00');
    rerender(day());
    await settled();
    await press();
    expect([questions.length, route.ops()]).toEqual([1, ['here']]);
  });

  it('he puts the phone away meanwhile: his phone is not asked, and the button is free when he is back', async () => {
    const { answer } = await pressedInDoubt();
    sight('hidden');
    answer.comes(noSignal);
    await settled();
    sight('visible');
    await settled();
    expect(questions).toEqual([]);
    expect(button().disabled).toBe(false);
  });
});

describe('when there is no position to be had', () => {
  it('he refused it before: the phone is not asked, and he reads that these are the shops of his route', async () => {
    allows('denied');
    route.says.nearby = shops('en', 'of the route');
    await open({ agreed: true });
    expect(questions).toEqual([]);
    // The server is told, and forgets that he once agreed.
    expect(sent()).toEqual([['nearby', { day: TODAY, refused: true, account: ACCOUNT }]]);
    expect(titles()).toEqual(OF_THE_ROUTE);
    expect([says(OFF), says(NOTICE)]).toEqual([1, 1]);
    // The button stays, for the day he changes his mind.
    expect([button().textContent, button().disabled]).toEqual(['Use my location', false]);
  });

  it.each([
    [1, 'he refuses now', OFF],
    [2, 'the phone does not know', NOT_FOUND],
    [3, 'the phone does not know in time', NOT_FOUND],
  ])('code %i, %s: the shops of his route once, and why, and he is not asked again', async (code, _what, why) => {
    route.says.nearby = shops('en', 'of the route');
    await open();
    await press();
    await phoneFails(code);
    // Only a refusal is one: a phone that knows no place does not take his yes back.
    const word = code === 1 ? { refused: true } : {};
    expect(sent()).toEqual([['nearby', { day: TODAY, ...word, account: ACCOUNT }]]);
    expect(titles()).toEqual(OF_THE_ROUTE);
    expect([says(OFF) + says(NOT_FOUND), says(why), button().disabled]).toEqual([1, 1, false]);
    await pass(10 * MINUTE);
    expect([questions.length, route.ops()]).toEqual([1, ['nearby']]);
  });

  it('he presses for the first time, opens a customer and goes Back: the page from before asks his phone by itself, for him only', async () => {
    route.says.location = shops('en', 'near him');
    route.says.here = hereIs(TODAY);
    const before = day({ agreed: false });
    const first = render(before);
    await settled();
    allows('granted'); // his answer to the browser's own question
    await press();
    await phoneFinds();
    expect(titles()).toEqual(NEAR_HIM);
    first.unmount();
    questions = [];
    route.calls.length = 0;
    // Next hands out the very page of before, which says that he never agreed.
    const back = render(before);
    await settled();
    await phoneFinds();
    expect([questions.length, route.ops()]).toEqual([1, ['here', 'location']]);
    expect(titles()).toEqual(NEAR_HIM);
    back.unmount();

    // Another man signs in on this phone, in the same document: his phone is not asked before he presses.
    const other = render(day({ account: 'another-account', agreed: false }));
    await settled();
    await pass(MINUTE);
    expect([questions.length, button().textContent]).toEqual([1, 'Use my location']);
    other.unmount();
    // The first man blocks the location for the CRM and allows it again: that yes is gone.
    noteRefusal(true);
    noteRefusal(false);
    render(day({ agreed: false }));
    await settled();
    await pass(MINUTE);
    expect([questions.length, button().textContent]).toEqual([1, 'Use my location']);
  });

  it('he blocks it, and allows it again for the CRM’s own forms: also a page from before does not send by itself, until he presses', async () => {
    route.says.location = shops('en', 'near him');
    route.says.nearby = shops('en', 'of the route');
    route.says.here = hereIs(TODAY);
    allows('granted');
    const before = day({ agreed: true });
    const first = render(before);
    await settled();
    await phoneFinds();
    first.unmount();
    allows('denied');
    (await open({ agreed: true })).unmount();
    expect(route.calls.at(-1)!.body).toMatchObject({ refused: true });

    allows('granted');
    questions = [];
    route.calls.length = 0;
    // The Back button: that page was drawn when he had agreed.
    const back = render(before);
    await settled();
    expect([questions, route.ops()]).toEqual([[], ['here']]);
    expect(button().textContent).toBe('Use my location');
    await press();
    await phoneFinds();
    expect(route.ops()).toEqual(['here', 'location']);
    back.unmount();
    // He agrees again: from now on it goes by itself, as before.
    render(before);
    await settled();
    expect(questions).toHaveLength(2);
  });

  it.each(['he refused it before', 'he refuses now'])(
    'and no list either (%s): the morning’s stays, and is called what it is',
    async (when) => {
      if (when === 'he refused it before') allows('denied');
      route.says.nearby = noSignal;
      await open();
      if (when === 'he refuses now') {
        await press();
        await phoneFails(1);
      }
      expect(route.ops()).toEqual(['nearby']);
      expect(titles()).toEqual(OF_THE_MORNING);
      expect(says(OFF)).toBe(1);
    }
  );

  it('at a "Refresh": the shops near where he was give way to those of his route', async () => {
    route.says.location = shops('en', 'near him');
    const coming = onItsWay();
    route.says.nearby = coming.say;
    await open();
    await press();
    await phoneFinds();
    await press();
    await phoneFails(3);
    // Until those are here, nothing calls the others by their name.
    expect([titles(), says(NOT_FOUND)]).toEqual([NEAR_HIM, 0]);
    coming.comes(shops('en', 'of the route'));
    await settled();
    expect(titles()).toEqual(OF_THE_ROUTE);
    expect([says(NOT_FOUND), button().textContent]).toEqual([1, 'Use my location']);
  });

  /** What the phone, the browser and the engine do, and which of the two lines he reads: or none. */
  type Story = [what: string, happens: () => Promise<unknown>, line: string | null];
  const agreedAlready = async () => {
    allows('granted');
    route.says.here = hereIs(TODAY);
    await open({ agreed: true });
  };
  const pressedAnd = (then: () => Promise<unknown>) => async () => {
    await open();
    await press();
    await then();
  };
  it.each<Story>([
    [
      'his browser had refused it before he opened the page',
      async () => {
        allows('denied');
        await open({ agreed: true });
      },
      OFF,
    ],
    ['he refuses it now', pressedAnd(() => phoneFails(1)), OFF],
    ['the phone has no position', pressedAnd(() => phoneFails(2)), NOT_FOUND],
    ['it has none in time', pressedAnd(() => phoneFails(3)), NOT_FOUND],
    [
      'the same by itself, at an opening once he has agreed',
      async () => {
        await agreedAlready();
        await phoneFails(3);
      },
      NOT_FOUND,
    ],
    [
      'the phone has no such part at all',
      async () => {
        Reflect.deleteProperty(navigator, 'geolocation');
        await pressedAnd(settled)();
      },
      NOT_FOUND,
    ],
    [
      'his position was sent, and the engine answers with his route’s list',
      async () => {
        route.says.location = shops('en', 'of the route', 'route');
        await pressedAnd(() => phoneFinds())();
      },
      NOT_FOUND,
    ],
    ['the shops near him came', pressedAnd(() => phoneFinds()), null],
    ['nobody has asked him yet', () => open(), null],
    [
      // The list of his route stands there, but nothing was refused and nothing was looked for.
      'his browser cannot say what it allows, and he has not pressed',
      async () => {
        Reflect.deleteProperty(navigator, 'permissions');
        await open();
        expect(titles()).toEqual(OF_THE_ROUTE);
      },
      null,
    ],
    ['he leaves the browser’s own question open', pressedAnd(() => pass(2 * MINUTE)), null],
    [
      'his position was sent, and no list came',
      async () => {
        route.says.location = noSignal;
        await pressedAnd(() => phoneFinds())();
      },
      null,
    ],
    [
      'he had refused it, allows it now, and his position was sent, but no list came',
      async () => {
        await pressedAnd(() => phoneFails(1))();
        route.says.location = noSignal;
        await press();
        await phoneFinds();
        expect(titles()).toEqual(OF_THE_ROUTE);
      },
      null,
    ],
    [
      'it was not found, and at the next press he refuses it',
      async () => {
        await pressedAnd(() => phoneFails(3))();
        await press();
        await phoneFails(1);
      },
      OFF,
    ],
    [
      'he had refused it, and at the next press it is not found',
      async () => {
        await pressedAnd(() => phoneFails(1))();
        await press();
        await phoneFails(3);
      },
      NOT_FOUND,
    ],
    [
      'it was not found, and no list came: this morning’s stays, and that is his route’s',
      async () => {
        route.says.nearby = noSignal;
        await pressedAnd(() => phoneFails(3))();
        expect(titles()).toEqual(OF_THE_MORNING);
      },
      NOT_FOUND,
    ],
    // Shops near a position of his are not his route's, however the next try ends.
    ...(['it is not found', 'he refuses it'] as const).map((then): Story => [
      `shops near him stand there; at the next press ${then}, and no list comes`,
      async () => {
        await pressedAnd(() => phoneFinds())();
        route.says.nearby = noSignal;
        await press();
        await phoneFails(then === 'he refuses it' ? 1 : 3);
        expect(titles()).toEqual(NEAR_HIM);
      },
      null,
    ]),
    [
      'it was not found, and the engine answers with shops near where he was before',
      async () => {
        route.says.nearby = shops('en', 'near him');
        await pressedAnd(() => phoneFails(3))();
        expect(titles()).toEqual(NEAR_HIM);
      },
      null,
    ],
    [
      'shops near him stand there; he is found once more, and no list comes: the card stays as it is',
      async () => {
        await pressedAnd(() => phoneFinds())();
        route.says.location = noSignal;
        await press();
        await phoneFinds();
        expect([titles(), button().textContent]).toEqual([NEAR_HIM, 'Refresh']);
      },
      null,
    ],
  ])('why his route’s list stands there, and nothing under another: %s', async (_what, happens, line) => {
    route.says.nearby = shops('en', 'of the route');
    route.says.location = shops('en', 'near him');
    await happens();
    expect([says(OFF), says(NOT_FOUND)]).toEqual([OFF, NOT_FOUND].map((x) => (x === line ? 1 : 0)));
  });

  it.each<[string, () => void]>([
    ['cannot say what it allows', () => Reflect.deleteProperty(navigator, 'permissions')],
    [
      'fails at the question',
      () => {
        browser = () => {
          throw new TypeError('not a name of a permission');
        };
      },
    ],
    [
      'refuses the question',
      () => {
        browser = async () => {
          throw new TypeError('not a name of a permission');
        };
      },
    ],
  ])('a browser that %s: the shops of his route, and the phone only when he presses', async (_what, setUp) => {
    setUp();
    route.says.nearby = shops('en', 'of the route');
    await open({ agreed: true });
    expect([questions.length, route.ops()]).toEqual([0, ['nearby']]);
    expect(titles()).toEqual(OF_THE_ROUTE);
    expect([says(OFF), says(NOT_FOUND)]).toEqual([0, 0]);
    expect(button().textContent).toBe('Use my location');
    route.says.location = shops('en', 'near him');
    await press();
    await phoneFinds();
    expect(titles()).toEqual(NEAR_HIM);
  });

  it('a phone without any such part: the shops of his route', async () => {
    Reflect.deleteProperty(navigator, 'geolocation');
    route.says.nearby = shops('en', 'of the route');
    await open();
    await press();
    expect(route.ops()).toEqual(['nearby']);
    expect(titles()).toEqual(OF_THE_ROUTE);
  });

  it('the browser’s own question left open: after two minutes the button is free, and nothing was sent', async () => {
    await open();
    await press();
    await pass(2 * MINUTE - 1);
    expect(button().disabled).toBe(true);
    await pass(1);
    expect([button().disabled, button().textContent]).toEqual([false, 'Use my location']);
    // He answers it after all, long after: that was not a press of the button.
    await phoneFinds();
    expect(sent()).toEqual([]);
    expect(titles()).toEqual(OF_THE_MORNING);
    expect(says(OFF)).toBe(0);
    await press();
    expect(questions).toHaveLength(2);
  });
});

describe('the notice', () => {
  it('stands once in every state of the card', async () => {
    const seen: Array<[state: string, notices: number]> = [];
    const look = (state: string) => seen.push([state, says(NOTICE)]);
    route.says.location = shops('en', 'near him');
    route.says.nearby = shops('en', 'of the route');
    const { unmount } = await open();
    look('not asked');
    await press();
    look('looking');
    await phoneFinds();
    look('near him');
    await press();
    await phoneFails(1);
    look('refused');
    unmount();
    // A morning without a list has no title for the card: the notice and the button stand alone.
    route.says.nearby = shops('en', 'none');
    await open({ morning: null });
    look('no list, not asked');
    expect(titles()).toEqual(['Fixture dues', 'Fixture tip']);
    await press();
    await phoneFails(1);
    look('no list, refused');
    expect(card().textContent).toBe(`${NOTICE}Use my location`);
    expect(seen).toEqual([
      ['not asked', 1],
      ['looking', 1],
      ['near him', 1],
      ['refused', 1],
      ['no list, not asked', 1],
      ['no list, refused', 1],
    ]);
  });

  it('beside a list near his position he is told when it is his route’s after all', async () => {
    route.says.location = shops('en', 'of the route', 'route');
    await open();
    await press();
    await phoneFinds();
    expect(titles()).toEqual(OF_THE_ROUTE);
    expect([says(NOT_FOUND), button().textContent]).toEqual([1, 'Refresh']);
    // And near him, not.
    route.says.location = shops('en', 'near him', 'phone');
    await press();
    await phoneFinds();
    expect([titles(), says(NOT_FOUND)]).toEqual([NEAR_HIM, 0]);
  });

  it('without any list there is none to be told about', async () => {
    route.says.location = shops('en', 'none', 'route');
    await open({ morning: null });
    await press();
    await phoneFinds();
    expect([says(OFF), says(NOT_FOUND), says(NOTICE)]).toEqual([0, 0, 1]);
    route.says.nearby = shops('en', 'none');
    for (const code of [1, 3]) {
      await press();
      await phoneFails(code);
      expect([says(OFF), says(NOT_FOUND), says(NOTICE)]).toEqual([0, 0, 1]);
    }
  });
});

describe('a shop in the list', () => {
  const nearest = (...items: RawItem[]): RawSection => ({
    ...nearbySection('en', 'of the morning'),
    blocks: [{ t: 'list', items }],
  });
  const links = () =>
    [...card().querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href'), a.target, a.rel]);

  it('has "Open in Maps" for a real address of Google Maps, in a tab of its own, and for nothing else', async () => {
    const good = mapsLink('20.5,57.5');
    const others = [
      good.replace('https:', 'http:'),
      'https://maps.example.test/maps/search/?api=1&query=1,2',
      'https://www.google.com.example.test/maps/search/',
      'https://somebody@www.google.com/maps/search/',
      'https://www.google.com/maps/../url?q=https://example.test/',
      'https://www.google.com/search?q=maps',
      'javascript:alert(1)',
      undefined,
    ];
    await open({ morning: nearest(...[good, ...others].map((mapsUrl, i) => ({ name: `Shop ${i}`, mapsUrl }))) });
    expect(within(card()).getAllByRole('listitem')).toHaveLength(others.length + 1);
    expect(links()).toEqual([['Open in Maps', good, '_blank', 'noopener noreferrer']]);
  });

  it('has no name of its own in the link: error reports keep the label of what was tapped', async () => {
    await open({ morning: nearest({ name: 'Wool Hat', mapsUrl: mapsLink('20.5,57.5') }) });
    const [link] = card().querySelectorAll('a');
    expect([link!.textContent, link!.getAttribute('aria-label'), link!.title]).toEqual(['Open in Maps', null, '']);
  });

  it('may have no name, or one in the other script; in Arabic the page is read from the right', async () => {
    route.says.location = shops('ar', 'near him');
    const { container } = await open({ lang: 'ar' });
    fireEvent.click(within(card('ar')).getByRole('button', { name: 'استخدم موقعي' }));
    await settled();
    await phoneFinds();
    expect(container.querySelector('main')!.dir).toBe('rtl');
    const rows = within(card('ar')).getAllByRole('listitem');
    expect(rows.map((li) => [...li.querySelectorAll('p')].map((p) => p.textContent))).toEqual([
      ['Near Teapot', 'بقالة، 2 km'],
      ['متجر Near', 'خبز وكعك'],
      ['كشك قرب المدرسة'],
    ]);
    // What is written from the left keeps its own order in the Arabic line.
    expect([...rows[0]!.querySelectorAll('bdi')].map((b) => b.textContent)).toEqual(['Near Teapot', '2 km']);
    expect(rows[0]!.querySelector('a')!.textContent).toBe('افتح في الخرائط');
    expect(within(card('ar')).getByRole('button', { name: 'تحديث' })).toBeTruthy();
  });
});

describe('the button', () => {
  it('goes to another place in the card when he has pressed it, and takes the focus along', async () => {
    route.says.location = shops('en', 'near him');
    const view = await open();
    const first = button();
    first.focus();
    await press();
    await phoneFinds();
    expect(first.isConnected).toBe(false);
    expect(button().textContent).toBe('Refresh');
    expect(document.activeElement).toBe(button());
    view.unmount();

    // There it is off for a moment, until the list has come: the focus waits for it.
    const answer = onItsWay();
    route.says.nearby = answer.say;
    await open();
    button().focus();
    await press();
    await phoneFails(3);
    expect(button().disabled).toBe(true);
    answer.comes(shops('en', 'of the route'));
    await settled();
    expect(document.activeElement).toBe(button());
  });

  it('but not when it did not have it: on a phone he is reading elsewhere', async () => {
    route.says.location = shops('en', 'near him');
    await open();
    await press();
    await phoneFinds();
    expect(document.activeElement).toBe(document.body);
  });

  it('still works when the browser has translated the page', async () => {
    route.says.location = shops('en', 'near him');
    const { container } = await open();
    translated(container);
    await press();
    await phoneFinds();
    expect(titles()).toEqual(NEAR_HIM);
    await press();
    await phoneFinds();
    expect(route.ops()).toEqual(['location', 'location']);
  });
});

describe('what does not send a second position', () => {
  beforeEach(() => {
    route.says.here = hereIs(TODAY);
  });

  it('another language: the same list is asked for once in it, from where he was', async () => {
    // Allowed and agreed to: an opening would ask the phone.
    allows('granted');
    route.says.location = shops('en', 'near him');
    const { rerender } = await open({ agreed: true });
    await phoneFinds();
    route.says.nearby = shops('ar', 'near him');
    rerender(day({ lang: 'ar', agreed: true }));
    await settled();
    expect(sent().slice(2)).toEqual([['nearby', { day: TODAY, account: ACCOUNT }]]);
    expect(questions).toHaveLength(1);
    expect([titles()[1], chips()[1]]).toEqual(['محلات تجريبية قريبة', 'محلات تجريبية قريبة']);
  });

  it('another language before there is a list of his own: nothing is asked for at all', async () => {
    const { rerender } = await open();
    rerender(day({ lang: 'ar' }));
    await settled();
    expect([questions, sent()]).toEqual([[], []]);
    expect(titles()[1]).toBe('محلات الصباح التجريبية');
  });

  it('a page drawn anew, on which the card stands elsewhere: his list stays, in its new place', async () => {
    allows('granted');
    route.says.location = shops('en', 'near him');
    const { rerender } = await open({ agreed: true });
    await phoneFinds();
    // One card more before it.
    rerender(day({ agreed: true, first: ['recover'] }));
    await settled();
    expect(titles()).toEqual(['Fixture quiet shops', ...NEAR_HIM]);
    expect(card().id).toBe('q-s2');
    // And a day on which the morning has no list for it.
    rerender(day({ agreed: true, morning: null }));
    await settled();
    expect(titles()).toEqual(NEAR_HIM);
    expect([questions.length, route.ops()]).toEqual([1, ['here', 'location']]);
  });
});

describe('his customers whose data lacks something, a card of the CRM’s own under this one', () => {
  /** The card of these shops, as the engine named them one after the other, and what each lacks. */
  const cardOf = (near: boolean, ...lacking: Array<[n: number, ...gaps: Gap[]]>) =>
    ownCard(
      near,
      lacking.map(([n]) => namedShop(n, near ? { distanceM: 120 } : {})),
      lacking.map(([n, ...gaps]) => foundShop(n, gaps))
    );
  const PLAN = cardOf(false, [1, 'location'], [2, 'location', 'phone']);
  const OF_THE_PLAN = t('en', 'update.planTitle');
  const NEAR = t('en', 'update.nearTitle');
  /** Whose form each "Update" on the page opens. */
  const updates = () =>
    [...document.querySelectorAll('a[href$="/edit"]')].map(
      (a) => /^\/customers\/customer-(\d+)\/edit$/.exec(a.getAttribute('href')!)?.[1]
    );
  const nearHim = (toUpdate: OwnCard | null) => shops('en', 'near him', 'phone', toUpdate);
  /** An update that went off, as the form of a customer notes it (lib/saved-since-load.ts). */
  const SENT = '11111111-1111-4111-8111-111111111111';
  afterEach(() => {
    savedSinceLoad.clear();
    forgetPhoto('shop:shop-4');
  });

  it('those of today’s plan come with the page, and nothing is asked for them', async () => {
    await open({ toUpdate: PLAN });
    const all = ['Fixture dues', 'Fixture shops of the morning', OF_THE_PLAN, 'Fixture tip'];
    expect([titles(), chips()]).toEqual([all, all]);
    expect(updates()).toEqual(['1', '2']);
    expect([questions, sent()]).toEqual([[], []]);
  });

  it('those near him take their place, the nearest first; without any, the plan’s are back', async () => {
    route.says.location = nearHim(cardOf(true, [3, 'shopPhoto'], [1, 'location']));
    await open({ toUpdate: PLAN });
    const his = card();
    await press();
    await phoneFinds();
    const near = ['Fixture dues', 'Fixture shops near him', NEAR, 'Fixture tip'];
    expect([titles(), chips()]).toEqual([near, near]);
    expect(updates()).toEqual(['3', '1']);
    // The card that asks for his location is the same one: made anew it would ask once more.
    expect([card() === his, button().textContent]).toEqual([true, 'Refresh']);
    expect(sent()).toHaveLength(1);

    route.says.location = nearHim(null);
    await press();
    await phoneFinds();
    expect(titles()).toEqual(['Fixture dues', 'Fixture shops near him', OF_THE_PLAN, 'Fixture tip']);
    expect(updates()).toEqual(['1', '2']);
  });

  it('they stand also where the engine has no list of shops for him', async () => {
    route.says.location = shops('en', 'none', 'phone', cardOf(true, [3, 'phone']));
    await open({ toUpdate: PLAN });
    await press();
    await phoneFinds();
    expect(titles()).toEqual(['Fixture dues', 'Fixture shops of the morning', NEAR, 'Fixture tip']);
    expect(updates()).toEqual(['3']);
  });

  it.each([
    ['on a morning with a list', undefined],
    ['on a morning without one', null],
  ])('it has a place of its own on the page, to which its chip leads (%s)', async (_what, morning) => {
    await open({ toUpdate: PLAN, morning });
    const ids = [...document.querySelectorAll('section[id^="q-s"]')].map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    const chip = [...document.querySelectorAll('.sticky a')].find((a) => a.textContent === OF_THE_PLAN)!;
    const own = document.querySelector(chip.getAttribute('href')!)!;
    expect(own.querySelector('h2')!.textContent).toBe(OF_THE_PLAN);
    fireEvent.click(chip);
    expect(document.activeElement).toBe(own);
  });

  it('back from the form he has sent: that customer is not on it, though the page is the one from before', async () => {
    savedSinceLoad.set('customer-1', SENT);
    savedSinceLoad.set('customer-2', 'a value saved since'); // taken over in a conflict, nothing sent
    await open({ toUpdate: PLAN });
    expect(updates()).toEqual(['2']);
    cleanup();
    savedSinceLoad.set('customer-2', SENT);
    await open({ toUpdate: PLAN });
    expect([titles(), chips()]).toEqual([OF_THE_MORNING, OF_THE_MORNING]);
  });

  it('back from the form where he only added the photo that was missing: that shop is not on it', async () => {
    notePhoto('shop:shop-4', null, 'photo-1');
    await open({ toUpdate: cardOf(false, [4, 'shopPhoto'], [5, 'shopPhoto']) });
    expect(updates()).toEqual(['5']);
  });

  it('in Arabic it is the same card, in his language', async () => {
    await open({ lang: 'ar', toUpdate: PLAN });
    expect(says(t('ar', 'update.planTitle'))).toBe(2); // the card and its chip
    expect(screen.getAllByRole('link', { name: t('ar', 'update.open') })).toHaveLength(2);
    expect(updates()).toEqual(['1', '2']);
  });
});

describe('out of his sight', () => {
  it('a page opened in the background waits until he looks at it', async () => {
    allows('granted');
    route.says.here = hereIs(TODAY);
    sight('hidden');
    await open({ agreed: true });
    await pass(MINUTE);
    expect([questions, sent()]).toEqual([[], []]);
    sight('visible');
    await settled();
    expect(questions).toHaveLength(1);
    // That was the opening: the next time he comes back is none.
    sight('hidden');
    sight('visible');
    await settled();
    expect(questions).toHaveLength(1);
  });

  it('a position that comes while he is away is not sent, and the button is free when he is back', async () => {
    await open();
    await press();
    sight('hidden');
    await phoneFinds();
    expect(sent()).toEqual([]);
    sight('visible');
    await settled();
    expect(sent()).toEqual([]);
    expect([button().disabled, button().textContent]).toEqual([false, 'Use my location']);
  });

  it('he puts the phone away while the browser is asked what it allows: his phone is not asked', async () => {
    let say!: (x: { state: PermissionState }) => void;
    browser = () => new Promise((resolve) => (say = resolve));
    route.says.here = hereIs(TODAY);
    await open({ agreed: true });
    sight('hidden');
    say({ state: 'granted' });
    await settled();
    expect([questions, route.ops()]).toEqual([[], ['here']]);
  });
});

describe('after he has left the page nothing that comes late does anything', () => {
  let complaints: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    complaints = vi.spyOn(console, 'error');
  });
  afterEach(() => {
    expect(h.load).not.toHaveBeenCalled();
    expect(h.router.refresh).not.toHaveBeenCalled();
    expect(complaints).not.toHaveBeenCalled();
  });

  it('the browser’s word that it allows it: his phone is not asked', async () => {
    let say!: (x: { state: PermissionState }) => void;
    browser = () => new Promise((resolve) => (say = resolve));
    const { unmount } = await open({ agreed: true });
    unmount();
    say({ state: 'granted' });
    await settled();
    expect(questions).toEqual([]);
  });

  it.each([
    ['his position: it is not sent', () => phoneFinds()],
    ['that there is none: no list is asked for', () => phoneFails(1)],
  ])('%s', async (_what, comes) => {
    const { unmount } = await open();
    await press();
    unmount();
    await comes();
    expect(sent()).toEqual([]);
  });

  it('this server’s answer: the page he is on now is left alone', async () => {
    const answer = onItsWay();
    route.says.location = answer.say;
    const { unmount } = await open();
    await press();
    await phoneFinds();
    unmount();
    answer.comes(signedOut);
    await settled();
    expect(route.ops()).toEqual(['location']);
  });
});

describe('on a page of another day', () => {
  /** The page goes off the screen, and today's is loaded once this server has said which day it is. */
  const pageHasGone = () => {
    expect(document.querySelector('h2')!.textContent).toBe('Getting your day ready…');
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(h.load.mock.calls).toEqual([['/qareen']]);
  };

  it('a press asks the phone for nothing and sends nothing: the page goes', async () => {
    await open();
    clockSays('2031-03-05 00:00:01');
    route.says.here = hereIs('2031-03-05');
    await press();
    expect([questions, route.ops()]).toEqual([[], ['here']]);
    pageHasGone();
  });

  it('a position that is found after midnight is not sent', async () => {
    clockSays('2031-03-04 23:59:58');
    await open();
    await press();
    expect(questions).toHaveLength(1);
    clockSays('2031-03-05 00:00:03');
    route.says.here = hereIs('2031-03-05');
    await phoneFinds();
    expect(route.ops()).toEqual(['here']);
    pageHasGone();
  });

  it.each([
    ['a position', 'location', 'prompt'],
    ['the shops of his route', 'nearby', 'denied'],
  ] as const)('this server says so when it is sent %s: the page goes', async (_what, op, state) => {
    allows(state);
    route.says[op] = refused('ANOTHER_DAY');
    route.says.here = hereIs('2031-03-05');
    await open();
    if (op === 'location') {
      await press();
      await phoneFinds();
    }
    expect(route.ops()).toEqual([op, 'here']);
    pageHasGone();
  });
});
