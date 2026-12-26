/**
 * Qareen (2026-12): the salesman's day, /qareen, as he sees it and as he uses it.
 *
 *   - Everything on it is the engine's, word for word and in the engine's order, or one of the
 *     CRM's own fixed strings. The CRM makes no sentence and no figure, and of the raw measures
 *     that come beside the cards it shows nothing but the widths of one card's thin bars.
 *   - A text is a text: markup in a shop's name is printed, never run.
 *   - Without a day he reads why, and never an older figure.
 *   - What he taps goes to this app's own route, never through a server action, once per tap. A
 *     call that gets no answer says so and leaves the button free. An answer that comes after he
 *     has gone on takes him nowhere.
 *   - A page drawn for somebody whose sign-in has ended, or who is not the one signed in now, is
 *     left at the first tap.
 *   - One card is the CRM's own: his customers of today's plan whose data lacks something. Without
 *     an answer of the CRM's database the page is, letter for letter, the one without that card.
 *   - It stands complete before its script runs, in both languages.
 *
 * The real page, its components and the reader of the engine's answers run here. The session, the
 * database, the cookies, the router, the engine and the phone's network are stand-ins. The clock
 * stands still. Every person, shop, code and figure is made up (tests/support/qareen-day.ts).
 *
 * How yesterday's page is kept from standing as today's: qareen-fresh-day.test.tsx. The card about
 * his location: qareen-nearby.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Role } from '@prisma/client';
import {
  startTransition,
  use,
  useEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ReactElement,
} from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToReadableStream } from 'react-dom/server';
import Link from 'next/link';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import palette from 'tailwindcss/colors';

const h = vi.hoisted(() => ({
  session: null as null | { user: Record<string, unknown> },
  user: null as null | Record<string, unknown>,
  dbDown: false,
  /** The customers of the CRM, how often they were read, and what stands before that answer. */
  customers: [] as Array<Record<string, unknown>>,
  customersRead: 0,
  beforeCustomers: null as null | (() => Promise<unknown>),
  cookies: {} as Record<string, string>,
  cookiesRead: 0,
  /** What the engine answers; 'the real client' lets lib/qareen/client.ts itself answer. */
  engine: null as unknown,
  /** Every question put to the engine. */
  asked: [] as unknown[][],
  /** Every server action that a live page called: none ever should be. */
  actions: [] as unknown[][],
  router: { push: vi.fn(), refresh: vi.fn() },
  load: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ auth: async () => h.session }));
vi.mock('@/lib/db', async () => {
  const { HIS_SCOPE, findCustomers, inOneTransaction } = await import('../support/his-customers');
  return {
    prisma: {
      ...inOneTransaction,
      user: {
        findUnique: async () => {
          if (h.dbDown) throw new Error("Can't reach database server");
          return h.user;
        },
        findUniqueOrThrow: async () => HIS_SCOPE,
      },
      customer: {
        findMany: async (question: FindCustomers) => {
          h.customersRead += 1;
          await h.beforeCustomers?.();
          return findCustomers(h.customers, question);
        },
      },
    },
  };
});
vi.mock('next/headers', () => ({
  cookies: async () => {
    h.cookiesRead += 1;
    return { get: (name: string) => (name in h.cookies ? { name, value: h.cookies[name] } : undefined) };
  },
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  useRouter: () => h.router,
}));
vi.mock('next/link', () => ({
  default: ({
    prefetch: _never,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) => <a {...props} />,
}));
vi.mock('@/lib/navigate', () => ({
  hardReplace: (...[url, ...because]: string[]) => (because[0] === 'shut' ? h.load(url) : h.load(url, ...because)),
}));
vi.mock('@/lib/qareen/client', async (original) => {
  const real = await original<typeof import('@/lib/qareen/client')>();
  const ask = async (...who: Parameters<typeof real.getQareenDay>) => {
    h.asked.push(who);
    return h.engine === 'the real client' ? real.getQareenDay(...who) : h.engine;
  };
  return { ...real, getQareenDay: ask, getQareenChat: ask };
});
// The two actions a form may post to, as the browser's bundle holds them: known by an id.
vi.mock('@/services/qareen-actions', async () => {
  type Action = (...input: unknown[]) => Promise<unknown>;
  const { registerServerReference } = await vi.importActual<{
    registerServerReference: (run: Action, id: string) => Action;
  }>('next/dist/compiled/react-server-dom-webpack/client.edge');
  const action = (name: string) =>
    registerServerReference(async (...input) => void h.actions.push([name, ...input]), name);
  return {
    closeQareenNoteAction: action('close-a-note'),
    setQareenLanguageAction: action('set-the-language'),
  };
});

import QareenPage from '@/app/(app)/qareen/(day)/page';
import DayLoading from '@/app/(app)/qareen/(day)/loading';
import QareenChatPage from '@/app/(app)/qareen/chat/page';
import ChatLoading from '@/app/(app)/qareen/chat/loading';
import { DayLanguageSwitch } from '@/components/qareen/LanguageSwitch';
import { FreshDayContext, type FreshDayHands } from '@/components/qareen/use-fresh-day';
import { logger } from '@/lib/logger';
import { noteRefusal } from '@/lib/qareen/browser';
import { t, type StringKey } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import type { DayAnswer, QareenResult } from '@/lib/qareen/schema';
import tailwindConfig from '@/tailwind.config';
import {
  madeUpCustomer,
  madeUpShop,
  type FindCustomers,
} from '../support/his-customers';
import {
  ACCOUNT,
  EIGHT,
  PLANTED_WORDS,
  SOMEBODY_ELSE,
  TODAY,
  anotherMan,
  answered,
  asAnswer,
  engineIs,
  fullDay,
  hereIs,
  mapsLink,
  noSignal,
  onItsWay,
  phoneSays,
  refused,
  shops,
  signedOut,
  standInRoute,
  translated,
  type RawBlock,
  type RawDay,
  type RawItem,
  type RawSection,
  type RouteCall,
} from '../support/qareen-day';

// Whole pages, a style sheet and a server's copy of the code are made here: half a second each on a
// PC with nothing else to do, and several in the full suite.
vi.setConfig({ testTimeout: 30_000 });

const LANGS: QareenLang[] = ['en', 'ar'];
let route: ReturnType<typeof standInRoute>;
/** What the browser says about this site and his location; and the phone, which knows where it is. */
let phone: { allows: PermissionState; where: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: EIGHT });
  h.session = { user: { id: ACCOUNT, role: 'SALESMAN', username: 'e2x-9' } };
  h.user = {
    username: 'e2x-9',
    fullName: 'Salim Fixture',
    role: 'SALESMAN',
    isActive: true,
    isTest: true,
    ownedRoute: { code: 'ZZ-9' },
  };
  h.dbDown = false;
  h.customers = [];
  h.customersRead = 0;
  h.beforeCustomers = null;
  h.cookies = {};
  noteRefusal(true); // a new tab: it remembers no press of his,
  noteRefusal(false); // and no refusal
  h.cookiesRead = 0;
  h.asked = [];
  h.actions = [];
  for (const f of [h.router.push, h.router.refresh, h.load]) f.mockReset();
  route = standInRoute();
  const here = { coords: { latitude: 20.5, longitude: 57.5, accuracy: 9 } } as GeolocationPosition;
  phone = { allows: 'prompt', where: vi.fn((found: PositionCallback) => found(here)) };
  Object.defineProperties(navigator, {
    permissions: { configurable: true, value: { query: async () => ({ state: phone.allows }) } },
    geolocation: { configurable: true, value: { getCurrentPosition: phone.where } },
  });
});
afterEach(() => {
  cleanup();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  Reflect.deleteProperty(navigator, 'permissions');
  Reflect.deleteProperty(navigator, 'geolocation');
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  // Nothing was asked for that the test did not know of.
  expect(route.unplanned).toEqual([]);
});

type Changes = Partial<RawDay>;
/** His day as the made-up engine sends it, with these parts of it changed. */
const his = (changes: Changes = {}, lang: QareenLang = 'en') => asAnswer({ ...fullDay(lang), ...changes });
/** The same without a card, for what stands above them. */
const above = (changes: Changes = {}, lang: QareenLang = 'en') => his({ sections: [], ...changes }, lang);

async function pageFor(answer: unknown, lang: QareenLang, page = QareenPage): Promise<ReactElement> {
  h.engine = answer;
  h.cookies.nmwc_qareen_lang = lang;
  return page();
}
/** Everything that has been answered is on the screen. */
const settled = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
let view: ReturnType<typeof render>;
const mainOf = () => view.container.querySelector('main')!;
/** He opens /qareen, and the engine answers this. */
async function open(answer: QareenResult<DayAnswer> | 'the real client', lang: QareenLang = 'en') {
  view = render(await pageFor(answer, lang));
  await settled();
  return mainOf();
}
/** The router has drawn the page anew, in its place. */
async function redraw(answer: QareenResult<DayAnswer>, lang: QareenLang = 'en') {
  view.rerender(await pageFor(answer, lang));
  await settled();
}
const cardAt = (page: ParentNode, i: number) => page.querySelector<HTMLElement>(`#q-s${i}`)!;
/** A day with this one card, and the card. The one about his location always follows it. */
const openCard = async (section: RawSection, changes: Changes = {}, lang: QareenLang = 'en') =>
  cardAt(await open(his({ sections: [section], ...changes }, lang), lang), 0);

const partOf = (id: string, lang: QareenLang = 'en') =>
  fullDay(lang).sections.find((s) => s.id === id)!;
const cardOf = (...blocks: RawBlock[]): RawSection => ({ id: 'yesterday', title: 'A card', blocks });
const listIn = (id: string, items: RawItem[], showFirst?: number): RawSection => ({
  id,
  title: 'A list',
  blocks: [{ t: 'list', items, showFirst }],
});

const titles = (page: ParentNode) => [...page.querySelectorAll('h2')].map((x) => x.textContent);
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const tap = async (el: Element) => {
  fireEvent.click(el);
  await settled();
};
/** Which of these classes an element does not wear. */
const lacks = (el: Element | null | undefined, ...classes: string[]) =>
  classes.filter((c) => !el?.classList.contains(c));
const pictureIn = (el: Element | null | undefined) =>
  [...(el?.querySelector('svg')?.classList ?? [])].find((c) => /^lucide-/.test(c));

/** `el` says exactly these texts, one after the other: nothing between them, nothing after them. */
function expectReads(el: Element | null | undefined, wanted: Array<string | null | undefined>): void {
  let rest = el?.textContent ?? 'nothing there';
  let before = 'the start';
  for (const words of wanted) {
    if (!words) continue;
    expect(rest.slice(0, words.length), `after ${before}`).toBe(words);
    rest = rest.slice(words.length);
    before = JSON.stringify(words);
  }
  expect(rest, `after ${before}`).toBe('');
}

/** Puts the rules of the real style sheet on the page, for the classes that stand in it. */
async function dressed(page: Element): Promise<void> {
  const utilities = tailwindcss({
    ...tailwindConfig,
    content: [{ raw: page.outerHTML, extension: 'html' }],
    corePlugins: { preflight: false },
  });
  const { css } = await postcss([utilities]).process('@tailwind utilities;', { from: undefined });
  const sheet = document.createElement('style');
  sheet.textContent = css;
  document.head.append(sheet);
}

/** The server's own copy of the code: what it remembers is not what the phone remembers. */
let server: Promise<{ default: typeof QareenPage }> | null = null;
/** What he has on the screen before the script runs: the page as the server draws it. */
async function beforeItIsAlive(answer: QareenResult<DayAnswer>, lang: QareenLang = 'en') {
  if (!server) {
    vi.resetModules();
    server = import('@/app/(app)/qareen/(day)/page');
  }
  const stream = await renderToReadableStream(await pageFor(answer, lang, (await server).default));
  await stream.allReady;
  const box = document.createElement('div');
  box.innerHTML = await new Response(stream).text();
  document.body.append(box);
  return box;
}
/** What the server is asked to run when a button posts its form: the action, and what it is given. */
function postedBy(b: HTMLButtonElement): unknown[] {
  const fields = new FormData(b.form!, b);
  const NAME = '$ACTION_REF_';
  const n = [...fields.keys()].find((k) => k.startsWith(NAME))!.slice(NAME.length);
  const part = (i: number) => JSON.parse(String(fields.get(`$ACTION_${n}:${i}`)));
  return [part(0).id, ...part(1)];
}

/** The two notes of the made-up day, from top to bottom. */
const NOTES_READ = [
  'Wooden Spoon',
  'Take the spare handle along.',
  'for Wed 5 Mar',
  'Done',
  'يسأل عن رف أطول.',
  'from Sun 2 Mar',
  'Done',
];

describe('the whole day', () => {
  type Texts = Array<string | null | undefined>;
  /** A card from top to bottom, written here once more: not taken from the components. */
  function readingOf(lang: QareenLang, { id, title, badge, blocks }: RawSection): Texts {
    const row = ({ name, sub = [], amount, chips = [], mapsUrl }: RawItem, i: number): Texts => {
      const labels = chips.map((c) => c.label);
      if (id === 'board') return [name, ...labels, ...sub, amount];
      if (id === 'collect') return [name, amount, ...sub, ...labels];
      const place = id === 'recover' || id === 'nearby' ? null : String(i + 1);
      return [place, name, ...sub, ...labels, mapsUrl && t(lang, 'nearby.openMaps'), amount];
    };
    const read = (b: RawBlock): Texts => {
      if (b.t === 'text') return [b.text];
      if (b.t === 'figure') return [b.label, b.value, b.pct, b.sub];
      if (b.t !== 'list') return [];
      const rows = b.items.map(row);
      const cut = b.showFirst ?? rows.length;
      const more = [t(lang, 'day.showAll', { n: rows.length }), t(lang, 'day.showFewer')];
      return [...rows.slice(0, cut), cut < rows.length ? more : [], ...rows.slice(cut)].flat();
    };
    // The plan's buttons: its badge, then each label with the number of shops that carry it.
    const LABELS = {
      en: ['waits', '7', 'been there', '4', 'phone first', '2'],
      ar: ['ينتظر', '7', 'تمت', '4', 'اتصل أولًا', '2'],
    };
    const ours: Record<string, Texts> = {
      plan: [badge?.label, ...LABELS[lang]],
      nearby: [t(lang, 'nearby.notice'), t(lang, 'nearby.allow')],
    };
    return [title, badge?.label, ...(ours[id] ?? []), ...blocks.flatMap(read)];
  }

  it.each(LANGS)(
    'nine cards in the engine’s order, and every word on the page is the engine’s or one of our strings (%s)',
    async (lang) => {
      const { header, guide, sections, notes, banner, chat, footer } = fullDay(lang);
      const main = await open(his({}, lang), lang);
      const [figure, target, , missing] = sections[0]!.blocks as Array<Record<string, string>>;
      const COUNTS: Record<string, string> = { board: '3', plan: '12' };
      expectReads(main, [
        header.brand,
        header.tagline,
        'English',
        'العربية',
        guide.greeting,
        guide.line,
        'Salim Fixture',
        header.asOfLabel,
        figure!.pct,
        sections[0]!.title,
        figure!.value,
        target!.text,
        missing!.text,
        ...sections.flatMap((s) => [s.title, COUNTS[s.id]]),
        guide.stepsTitle,
        ...guide.steps.flatMap((s, i) => [String(i + 1), s.label, s.text]),
        guide.tail,
        t(lang, 'day.notes'),
        '2',
        'Wooden Spoon',
        'Take the spare handle along.',
        t(lang, 'day.noteOn', { date: String(notes[0]!.on) }),
        t(lang, 'day.noteDone'),
        'يسأل عن رف أطول.',
        t(lang, 'day.noteFrom', { date: String(notes[1]!.from) }),
        t(lang, 'day.noteDone'),
        t(lang, 'day.ask'),
        ...chat.quickQuestions.map((q) => q.label),
        banner!.title,
        ...banner!.lines,
        banner!.dates,
        ...sections.flatMap((s) => readingOf(lang, s)),
        footer,
      ]);
      expect(sections).toHaveLength(9);
      expect(titles(main)).toEqual([guide.stepsTitle, ...sections.map((s) => s.title)]);
      // One question to the engine, for him, in the language of his cookie. None from the phone.
      expect(h.asked).toEqual([[expect.objectContaining({ id: ACCOUNT, role: 'SALESMAN' }), lang]]);
      expect(route.calls).toEqual([]);
    }
  );

  it('no name of a shop, of a colleague or of his stands in a label that only a machine reads', async () => {
    const main = await open(his());
    const said = [...main.querySelectorAll('[aria-label], [title], [alt]')].flatMap((el) =>
      ['aria-label', 'title', 'alt'].map((n) => el.getAttribute(n)).filter(Boolean)
    );
    expect(said).toEqual(['Language']);
  });
});

describe('what the engine sends is printed, never obeyed', () => {
  it('a card it has never heard of stands in its place like the others, with the grey chart', async () => {
    const strange = (id: string): RawSection => ({
      id,
      title: `Title of ${id}`,
      badge: { label: 'new', tone: 'info' },
      blocks: [
        { t: 'hologram' },
        { t: 'text', text: `Words of ${id}` },
        { t: 'figure', value: '7', label: 'Days' },
      ],
    });
    // The second is a name that every object has.
    const sections = [
      partOf('standing'),
      strange('futureCard'),
      strange('constructor'),
      partOf('collect'),
    ];
    const main = await open(his({ sections }));
    expect(titles(main)).toEqual(['Four steps', ...sections.map((s) => s.title)]);
    for (const i of [1, 2]) {
      const { id } = sections[i]!;
      const card = cardAt(main, i);
      expectReads(card, [`Title of ${id}`, 'new', `Words of ${id}`, 'Days', '7']);
      const tile = card.querySelector('span[aria-hidden]');
      expect(lacks(tile, 'bg-slate-100', 'text-slate-600')).toEqual([]);
      expect(pictureIn(tile)).toBe('lucide-chart-column');
      expect(pictureIn(main.querySelector(`a[href="#q-s${i}"]`))).toBe('lucide-chart-column');
    }
    // The engine's word for a card may be any text: nothing in the page is named by it.
    const named = [...main.querySelectorAll('*')].flatMap((el) => [...el.attributes].map((x) => x.value));
    expect(named.filter((v) => /futureCard|constructor/.test(v))).toEqual([]);
  });

  it.each([
    ['failedOrders', 'lucide-package-x', ['bg-amber-100', 'text-amber-700']],
    ['newShops', 'lucide-sprout', ['bg-emerald-100', 'text-emerald-700']],
  ])('the card "%s" has its own picture, on the card and on its chip', async (id, picture, look) => {
    const main = await open(his({ sections: [{ ...partOf('standing'), id }] }));
    const tile = cardAt(main, 0).querySelector('span[aria-hidden]');
    expect(pictureIn(tile)).toBe(picture);
    expect(lacks(tile, ...look)).toEqual([]);
    expect(pictureIn(main.querySelector('a[href="#q-s0"]'))).toBe(picture);
  });

  it.each(LANGS)(
    'markup in a name, a line or a note is printed as it was sent, and loads nothing (%s)',
    async (lang) => {
      const bad = '<img src=x onerror="alert(1)">';
      const item = { name: bad, sub: [bad], amount: bad, chips: [{ label: bad, tone: 'info' }] };
      const changes = {
        salesman: { displayName: bad },
        header: { brand: bad, tagline: bad, asOfLabel: bad },
        guide: {
          greeting: bad,
          line: bad,
          stepsTitle: bad,
          steps: [{ kind: 'visit', label: bad, text: bad }],
          tail: bad,
        },
        notes: [{ id: 71, text: bad, dir: 'ltr', customer: bad, from: bad }],
        banner: { tone: 'ok', title: bad, lines: [bad], dates: bad },
        sections: [
          { ...listIn('board', [item]), title: bad, badge: { label: bad, tone: 'info' } },
          listIn('yesterday', [item]),
          listIn('collect', [item]),
          cardOf({ t: 'text', text: bad }, { t: 'figure', value: bad, label: bad, sub: bad }),
        ],
        footer: bad,
        chat: { available: true, left: 9, quickQuestions: [{ id: 'explain', label: bad }] },
      };
      const main = await open(his(changes, lang), lang);
      expect(main.querySelectorAll('img, script, iframe')).toHaveLength(0);
      const sent = JSON.stringify(changes).split(JSON.stringify(bad)).length - 1;
      expect(sent).toBeGreaterThan(30);
      // Each as often as it was sent, and the one that is a card's title once more, on its chip.
      expect(main.textContent!.split(bad).length - 1).toBe(sent + 1);
    }
  );

  it('of the raw measures beside the cards three widths reach the phone, and nothing else', async () => {
    // What a component is handed goes to the phone too, whether it draws it or not.
    const handed: unknown[] = [];
    const collect = (x: unknown): void => {
      if (x === null || typeof x !== 'object') handed.push(x);
      else for (const [k, v] of Object.entries(x)) if (k !== '_owner' && k !== '_store') collect(v);
    };
    collect(await pageFor(his(), 'en'));
    expect(handed).toContain('OMR 1,250');
    expect(handed.filter((x) => PLANTED_WORDS.test(String(x)))).toEqual([]);
    const main = await open(his());
    expect(main.innerHTML).not.toMatch(PLANTED_WORDS);
    const widths = [...cardAt(main, 1).querySelectorAll('[style]')].map((el) => el.getAttribute('style'));
    expect(widths).toEqual(['width: 71%;', 'width: 50%;', 'width: 13%;']);
  });
});

describe('his language', () => {
  afterEach(() => document.documentElement.removeAttribute('lang'));

  it.each([
    ['en', 'ltr'],
    ['ar', 'rtl'],
  ] as const)(
    'is said on the page’s own main element, and the rest of the CRM stays as it is (%s, %s)',
    async (lang, dir) => {
      document.documentElement.lang = 'en';
      const main = await open(his({}, lang), lang);
      expect(view.container.firstElementChild).toBe(main);
      expect([main.lang, main.dir]).toEqual([lang, dir]);
      const { documentElement: html, body } = document;
      expect([html.lang, html.dir, body.lang, body.dir]).toEqual(['en', '', '', '']);
      // Inside it only what has a language of its own: the two buttons, and his notes.
      const inside = [...main.querySelectorAll('[lang], [dir]')];
      expect(
        inside.map((el) => [el.textContent, el.getAttribute('lang'), el.getAttribute('dir')])
      ).toEqual([
        ['English', 'en', null],
        ['العربية', 'ar', null],
        ['Take the spare handle along.', 'en', 'ltr'],
        ['يسأل عن رف أطول.', 'ar', 'rtl'],
      ]);
    }
  );

  const pressed = () => ['English', 'العربية'].map((n) => button(n).getAttribute('aria-pressed'));
  const busy = () => screen.getByRole('group', { name: /^(?:Language|اللغة)$/ }).getAttribute('aria-busy');

  it('a tap asks for the other language, and the page is drawn anew once', async () => {
    await open(above());
    expect(pressed()).toEqual(['true', 'false']);
    route.says.lang = answered(null);
    await tap(button('العربية'));
    expect(route.calls).toMatchObject([{ op: 'lang', body: { to: 'ar', account: ACCOUNT } }]);
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
    expect(h.load).not.toHaveBeenCalled();
    expect(h.actions).toEqual([]);
    // The server draws it in the language of the cookie which that call has set.
    await redraw(above({}, 'ar'), 'ar');
    expect(mainOf().lang).toBe('ar');
    expect(pressed()).toEqual(['false', 'true']);
    expect(route.calls).toHaveLength(1);
  });

  const NOT_CHANGED = 'The language was not changed. Try again.';

  it.each([
    ['there is no signal, and his phone says so', noSignal, 'no signal'],
    ['there is no signal, and his phone does not know it', noSignal, 'a signal'],
    ['this server has a fault', refused('INTERNAL', 500), 'a signal'],
  ] as const)('without an answer he is told so (%s), nothing is drawn anew, and he can tap again', async (_why, says, signal) => {
    phoneSays(signal);
    await open(above());
    route.says.lang = says;
    await tap(button('العربية'));
    // Whatever the reason was: what he wanted did not happen.
    expect(screen.getByRole('alert').textContent).toBe(NOT_CHANGED);
    expect(h.router.refresh).not.toHaveBeenCalled();
    expect(pressed()).toEqual(['true', 'false']);
    route.says.lang = answered(null);
    await tap(button('العربية'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
  });

  it('and that line goes with whatever he taps next', async () => {
    await open(above({ notes: [{ id: 71, text: 'x', dir: 'ltr' }] }));
    route.says.lang = noSignal;
    await tap(button('العربية'));
    expect(screen.getByRole('alert').textContent).toBe(NOT_CHANGED);
    route.says.done = answered({ ok: true });
    await tap(button('Done'));
    expect(screen.queryByText('x')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the tapped one lights up at once, and a second tap on it asks for nothing more', async () => {
    await open(above());
    const answer = onItsWay();
    route.says.lang = answer.say;
    await tap(button('العربية'));
    expect([busy(), pressed()]).toEqual(['true', ['false', 'true']]);
    await tap(button('العربية'));
    expect(route.ops()).toEqual(['lang']);
    answer.comes(answered(null));
    await settled();
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
    expect(busy()).toBe('false');
  });

  it('he changes his mind while the first tap is on its way: one after the other, and the last one decides', async () => {
    await open(above());
    const first = onItsWay();
    route.says.lang = first.say;
    await tap(button('العربية'));
    await tap(button('English'));
    expect(pressed()).toEqual(['true', 'false']);
    // Not beside the first: nobody knows which of two would arrive first.
    expect(route.ops()).toEqual(['lang']);
    route.says.lang = answered(null);
    first.comes(answered(null));
    await settled();
    expect(route.calls.map((c) => c.body.to)).toEqual(['ar', 'en']);
    expect([busy(), pressed()]).toEqual(['false', ['true', 'false']]);
    // There and back again: that is what is on its way already.
    const second = onItsWay();
    route.says.lang = second.say;
    await tap(button('العربية'));
    await tap(button('English'));
    await tap(button('العربية'));
    second.comes(answered(null));
    await settled();
    expect(route.calls.map((c) => c.body.to)).toEqual(['ar', 'en', 'ar']);
  });

  describe('while the page needs its time to come in it', () => {
    /** The page around the switch: each new beginning starts its three seconds again, as Next does. */
    function SlowPage() {
      const [lang, setLang] = useState<QareenLang>('en');
      const [drawing, setDrawing] = useState(0);
      const begun = useRef(0);
      const redraw = () => {
        const mine = ++begun.current;
        const to = route.calls.at(-1)!.body.to as QareenLang;
        setDrawing(mine);
        setTimeout(() => {
          if (mine !== begun.current) return;
          setLang(to);
          setDrawing(0);
        }, 3_000);
      };
      const nothing = () => {};
      const hands: FreshDayHands = {
        stillToday: () => true,
        certain: async () => 'yes',
        mayLocate: async () => true,
        again: nothing,
        redraw,
        turned: nothing,
        leave: nothing,
        stays: () => true,
        busy: drawing > 0,
      };
      return (
        <FreshDayContext.Provider value={hands}>
          <DayLanguageSwitch account={ACCOUNT} lang={lang} />
          <p>a page in {lang}</p>
        </FreshDayContext.Provider>
      );
    }
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const tapped = async (name: string) => {
      fireEvent.click(button(name));
      // The answer is read, and the page begins to be drawn, before any of its time passes.
      for (let i = 0; i < 3; i++) await pass(0);
    };
    beforeEach(() => {
      // Every timer, not only the date.
      vi.useRealTimers();
      vi.useFakeTimers({ now: EIGHT });
      route.says.lang = answered(null);
      render(<SlowPage />);
    });

    it('it stays lit, and further taps on it do not start that time again', async () => {
      for (let second = 0; second < 3; second++) {
        await tapped('العربية');
        expect(pressed()).toEqual(['false', 'true']);
        await pass(1_000);
      }
      expect(screen.getByText('a page in ar')).toBeTruthy();
      expect([busy(), pressed()]).toEqual(['false', ['false', 'true']]);
      expect(route.ops()).toEqual(['lang']);
    });

    it('a change of mind counts', async () => {
      await tapped('العربية');
      await pass(1_000);
      await tapped('English');
      expect([busy(), pressed()]).toEqual(['true', ['true', 'false']]);
      await pass(2_999);
      expect(busy()).toBe('true');
      await pass(1);
      expect(screen.getByText('a page in en')).toBeTruthy();
      expect([busy(), pressed()]).toEqual(['false', ['true', 'false']]);
      expect(route.ops()).toEqual(['lang', 'lang']);
    });
  });

  it('before the page is alive each of the two buttons posts a plain form, for its own language', async () => {
    const box = await beforeItIsAlive(above());
    for (const [name, to] of [
      ['English', 'en'],
      ['العربية', 'ar'],
    ]) {
      const b = within(box).getByRole<HTMLButtonElement>('button', { name });
      expect([b.type, b.getAttribute('formmethod'), b.disabled]).toEqual(['submit', 'POST', false]);
      expect(postedBy(b)).toEqual(['set-the-language', to]);
    }
  });
});

describe('the top of the page', () => {
  const top = (main: HTMLElement) => main.querySelector('header')!;
  const ring = (main: HTMLElement) => top(main).querySelectorAll('svg[viewBox="0 0 100 100"] circle');

  it('says each thing once: Qareen and its line, the greeting, his name and how old the figures are', async () => {
    const main = await open(his());
    expect([...main.querySelectorAll('h1')].map((x) => x.textContent)).toEqual(['Fixture brand']);
    for (const words of [
      'Fixture brand',
      'A made-up tagline',
      'Welcome to the fixture.',
      'A made-up line with OMR 12 in it.',
      'Salim Fixture',
      'up to Mon 3 Mar',
      'OMR 1,250 still missing',
    ]) {
      expect(top(main).textContent!.split(words), words).toHaveLength(2);
    }
    // The second quiet line of the month is the pill, with its flag.
    const pill = top(main).querySelector('svg.lucide-flag')!.parentElement;
    expectReads(pill, ['OMR 1,250 still missing']);
    expect(lacks(pill, 'from-amber-200', 'to-amber-400')).toEqual([]);
  });

  const month = (pct: number, ...more: RawBlock[]): RawSection => ({
    id: 'standing',
    title: 'Fixture month',
    blocks: [{ t: 'figure', value: 'OMR 10', pct: `${pct}%` }, ...more],
  });

  it.each([
    { pct: 0, left: null },
    { pct: 35, left: 0.65 },
    { pct: 100, left: 0 },
    // More than all: the ring is full, and he reads the engine's own figure.
    { pct: 104, left: 0 },
  ])('at $pct% the amber ring is drawn so far, and the percentage stands in it', async ({ pct, left }) => {
    const main = await open(his({ sections: [month(pct, { t: 'progress', pct })] }));
    const [ground, amber] = ring(main);
    if (left === null) expect(amber).toBeUndefined();
    else {
      const round = 2 * Math.PI * Number(amber!.getAttribute('r'));
      expect(Number(amber!.getAttribute('stroke-dasharray'))).toBeCloseTo(round, 3);
      expect(Number(amber!.getAttribute('stroke-dashoffset'))).toBeCloseTo(round * left, 3);
    }
    const figure = ground!.closest('svg')!.nextElementSibling!;
    expect(figure.textContent).toBe(`${pct}%`);
    // With larger letters it would else stand in two lines.
    expect(lacks(figure, 'whitespace-nowrap')).toEqual([]);
  });

  it('without a progress there is no ring: the percentage stands alone', async () => {
    const main = await open(his({ sections: [month(44)] }));
    expect(ring(main)).toHaveLength(0);
    expect(within(top(main)).getByText('44%')).toBeTruthy();
  });

  it('leads to "Where I stand", wherever that card is; without it his name and the date still stand', async () => {
    const main = await open(his({ sections: [partOf('collect'), partOf('standing')] }));
    expect(top(main).querySelector('a')!.getAttribute('href')).toBe('#q-s1');
    await redraw(his({ sections: [partOf('collect')] }));
    expect(top(main).querySelector('a')).toBeNull();
    expect(within(top(main)).getByText('Salim Fixture')).toBeTruthy();
    expect(within(top(main)).getByText('up to Mon 3 Mar')).toBeTruthy();
    expect(top(main).textContent).not.toContain('OMR 1,250');
  });
});

describe('the steps of the morning', () => {
  const guide = (main: HTMLElement) => main.querySelector('section')!;

  it('are numbered, each with its picture and colour, and the names the engine named are bold', async () => {
    const main = await open(above());
    const steps = [...guide(main).querySelectorAll('ol[role="list"] > li')];
    const looks = steps.map((li) => [
      li.querySelector('span span')!.textContent,
      pictureIn(li),
      [...li.classList].find((c) => /^border-s-[a-z]+-/.test(c)),
      [...li.querySelectorAll('b')].map((b) => b.textContent),
    ]);
    expect(looks).toEqual([
      ['1', 'lucide-map-pin', 'border-s-brand-600', ['Blue Door Shop']],
      ['2', 'lucide-wallet', 'border-s-emerald-600', ['Iron Spade']],
      ['3', 'lucide-rotate-ccw', 'border-s-violet-600', ['Brass Button']],
      ['4', 'lucide-check', 'border-s-slate-600', []],
    ]);
  });

  it('a kind of step that is a word every object has is drawn as any other', async () => {
    const steps = [{ kind: 'constructor', label: 'Odd', text: 'one' }];
    const main = await open(above({ guide: { ...fullDay('en').guide, steps } }));
    const li = guide(main).querySelector('li');
    expectReads(li, ['1', 'Odd', 'one']);
    expect(pictureIn(li)).toBe('lucide-check');
  });

  it('the last line leads to the plan; when there is no plan it is only a line', async () => {
    const main = await open(his({ sections: [partOf('standing'), partOf('plan')] }));
    const tail = () => within(guide(main)).getByText('Twelve shops stand below.');
    expect(tail().closest('a')!.getAttribute('href')).toBe('#q-s1');
    await redraw(his({ sections: [partOf('standing')] }));
    expect(tail().closest('a')).toBeNull();
    expect(tail().closest('p')).not.toBeNull();
  });

  it('what the engine leaves out leaves nothing behind: no empty line and no empty card', async () => {
    const main = await open(
      above({
        header: { brand: 'Fixture brand', tagline: null, asOfLabel: null },
        guide: { greeting: 'Only this.', line: null, stepsTitle: null, steps: [], tail: null },
        notes: [],
        banner: null,
        footer: null,
      })
    );
    await dressed(main);
    // The page's last line stays, empty or not: the round button looks for it.
    const parts = 'section, h1, h2, h3, p:not(#qareen-end), ol, li, a, button, b, bdi';
    const empty = [...main.querySelectorAll(parts)].filter((el) => el.textContent === '');
    const seen = empty.filter((el) => getComputedStyle(el).display !== 'none');
    expect(seen.map((el) => el.outerHTML)).toEqual([]);
  });
});

describe('what he told Qareen', () => {
  const note = (id: number, more: Record<string, unknown> = {}) => ({
    id,
    text: `Note ${id}`,
    dir: 'ltr',
    ...more,
  });
  const notes = () => [...mainOf().querySelectorAll<HTMLElement>('h3 + ul > li')];
  const heading = () => screen.getByRole('heading', { level: 3 });
  const done = (i = 0) => screen.getAllByRole<HTMLButtonElement>('button', { name: 'Done' })[i]!;
  const closed = answered({ ok: true, already: false });

  it('is counted, and a note says which day it is for, or since when it is due, or neither', async () => {
    await open(
      above({
        notes: [
          note(1, { on: 'Wed 5 Mar' }),
          note(2, { from: 'Sun 2 Mar', on: 'Sun 2 Mar' }),
          note(3, { customer: 'Wooden Spoon' }),
        ],
      })
    );
    expectReads(heading(), ['You told me:', '3']);
    const [one, two, three] = notes();
    expectReads(one, ['Note 1', 'for Wed 5 Mar', 'Done']);
    expectReads(two, ['Note 2', 'from Sun 2 Mar', 'Done']);
    expectReads(three, ['Wooden Spoon', 'Note 3', 'Done']);
    const customer = within(three!).getByText('Wooden Spoon');
    expect(lacks(customer.closest('p'), 'font-bold')).toEqual([]);
  });

  it('is printed in its own direction, and said in the language of that direction', async () => {
    const all = ['ltr', 'rtl', 'auto'].map((dir, i) => note(i, { dir }));
    await open(above({ notes: all }, 'ar'), 'ar');
    const said = [0, 1, 2].map((i) => screen.getByText(`Note ${i}`));
    expect(said.map((p) => [p.getAttribute('dir'), p.getAttribute('lang')])).toEqual([
      ['ltr', 'en'],
      ['rtl', 'ar'],
      ['auto', null],
    ]);
  });

  it('is never cut, however long it is', async () => {
    const text = 'a long note '.repeat(42).slice(0, 500);
    await open(above({ notes: [note(1, { text })] }));
    const p = notes()[0]!.querySelector('p')!;
    expect(p.textContent).toBe(text);
    const around: string[] = [];
    for (let el: Element = p; el !== mainOf(); el = el.parentElement!) around.push(...el.classList);
    expect(around.filter((c) => /truncate|line-clamp|ellipsis|max-h-|overflow-hidden/.test(c))).toEqual([]);
  });

  it('"Done" closes a note through the route: it goes, the count follows, and nothing is drawn anew', async () => {
    await open(above());
    route.says.done = closed;
    await tap(done());
    expect(route.calls.map((c) => [c.op, c.body])).toEqual([['done', { id: '71', account: ACCOUNT }]]);
    expect(notes()).toHaveLength(1);
    expectReads(notes()[0], ['يسأل عن رف أطول.', 'from Sun 2 Mar', 'Done']);
    expectReads(heading(), ['You told me:', '1']);
    // The button that had the focus is gone with its note.
    expect(document.activeElement).toBe(heading());
    expect(h.actions).toEqual([]);
    expect(h.router.refresh).not.toHaveBeenCalled();
    expect(h.load).not.toHaveBeenCalled();
  });

  it.each([
    ['on his day', () => above({ notes: [note(71)] })],
    ['while his page is not made yet', () => his({ status: 'not_ready', notes: [note(71)] })],
  ])('with the last note the heading goes too, and the card has the focus (%s)', async (_where, day) => {
    await open(day());
    const card = heading().closest('section');
    // Closed before, in the chat: that is the same to him.
    route.says.done = answered({ ok: true, already: true });
    await tap(done());
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull();
    expect(screen.queryByText('Note 71')).toBeNull();
    expect(document.activeElement).toBe(card);
  });

  it('two notes closed one right after the other: the focus is on the card, not lost with them', async () => {
    await open(above());
    const card = heading().closest('section');
    const answers = [onItsWay(), onItsWay()];
    let asked = 0;
    route.says.done = () => answers[asked++]!.say();
    await tap(done(0));
    await tap(done(1));
    for (const answer of answers) {
      answer.comes(closed);
      await settled();
    }
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull();
    expect(document.activeElement).toBe(card);
  });

  it('without an answer the note stays and says so, and its button is free: the next tap closes it', async () => {
    await open(above());
    route.says.done = noSignal;
    await tap(done());
    const [first, second] = notes();
    const told = within(first!).getByRole('alert').textContent;
    expect(told).toBe('That note could not be closed. Try again.');
    expect(within(second!).queryByRole('alert')).toBeNull();
    expect(done().disabled).toBe(false);
    expect(h.router.refresh).not.toHaveBeenCalled();
    route.says.done = closed;
    await tap(done());
    expect(notes()).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['knows no such note any more', engineIs('gone')],
    ['has nothing for him any more', answered({ status: 'switched_off' })],
  ])('when the engine %s, he is told, and the page is read again', async (_what, says) => {
    await open(above());
    route.says.done = says;
    route.says.here = answered({ day: TODAY });
    await tap(done());
    expect(screen.getByRole('alert').textContent).toBe('That note could not be closed. Try again.');
    expect(route.ops()).toEqual(['done', 'here']);
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
    expect(h.load).not.toHaveBeenCalled();
  });

  it('two taps at once close it once, and the other notes stay free', async () => {
    await open(above());
    const answer = onItsWay();
    route.says.done = answer.say;
    const { form } = done();
    // Both before anything is drawn anew.
    await act(async () => {
      fireEvent.submit(form!);
      fireEvent.submit(form!);
    });
    expect([done(0).disabled, done(1).disabled]).toEqual([true, false]);
    expect(route.ops()).toEqual(['done']);
    answer.comes(closed);
    await settled();
    expect(route.ops()).toEqual(['done']);
    expect(notes()).toHaveLength(1);
  });

  it('before the page is alive "Done" posts a plain form, with the number of its note', async () => {
    const box = await beforeItIsAlive(above());
    const buttons = within(box).getAllByRole<HTMLButtonElement>('button', { name: 'Done' });
    for (const b of buttons) {
      expect([b.type, b.disabled, b.form!.getAttribute('method')]).toEqual(['submit', false, 'POST']);
    }
    expect(buttons.map(postedBy)).toEqual([
      ['close-a-note', { id: '71' }],
      ['close-a-note', { id: '72' }],
    ]);
  });
});

describe('the way into the chat', () => {
  const ask = (page: ParentNode) => page.querySelector<HTMLElement>('#qareen-ask')!;
  const pills = (page: ParentNode) => [...ask(page).querySelectorAll('button')];
  const chat = (more: Partial<RawDay['chat']>) => ({ chat: { ...fullDay('en').chat, ...more } });
  const started = answered({ outcome: 'started', day: TODAY, turn: 1 });
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it.each([
    ['no question is left for today', chat({ left: 0 })],
    ['the chat is closed', chat({ available: false })],
  ])('when %s the one-tap questions go, and "Ask Qareen" stays', async (_why, changes) => {
    const main = await open(above(changes));
    expectReads(ask(main), ['Ask Qareen']);
    // The link, and nothing beside it: no empty row either.
    const [link, ...others] = ask(main).children;
    expect([link!.getAttribute('href'), others]).toEqual(['/qareen/chat', []]);
  });

  it('while the engine does not say how many are left, they are offered', async () => {
    const main = await open(above(chat({ left: null })));
    expectReads(ask(main), ['Ask Qareen', 'Pill one', 'Pill two', 'Pill three']);
  });

  it('a tap asks by the question’s id, never by its label, and then the chat opens', async () => {
    const main = await open(above());
    const answer = onItsWay();
    route.says.ask = answer.say;
    await tap(button('Pill two'));
    const requestId = expect.stringMatching(UUID_V4);
    expect(route.calls.map((c) => [c.op, c.body])).toEqual([
      ['ask', { requestId, quick: 'who_owes', account: ACCOUNT }],
    ]);
    // All three are off until there is an answer, and he is still on his day.
    expect(pills(main).map((b) => b.disabled)).toEqual([true, true, true]);
    expect(h.router.push).not.toHaveBeenCalled();
    answer.comes(started);
    await settled();
    expect(h.router.push.mock.calls).toEqual([['/qareen/chat']]);
    expect(h.actions).toEqual([]);
  });

  it.each([
    { outcome: 'replay', day: TODAY, turn: 1 },
    { outcome: 'limited' },
    { outcome: 'allowance' },
    { outcome: 'too_long' },
    { outcome: 'empty' },
    { outcome: 'not_ready', status: 'not_ready' },
  ])('what came of it is said in the chat, so it opens on "$outcome" too', async (body) => {
    await open(above());
    route.says.ask = answered(body);
    await tap(button('Pill one'));
    expect(h.router.push.mock.calls).toEqual([['/qareen/chat']]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    [
      'the chat rests',
      { outcome: 'resting' },
      'Qareen’s chat is resting just now. Your page still works.',
    ],
    [
      'too many are asking',
      { outcome: 'resting', soon: true },
      'Others are asking just now. Send it again in a few seconds.',
    ],
  ])('not taken because %s: he stays and reads that, and can tap again', async (_why, body, words) => {
    await open(above());
    route.says.ask = answered(body);
    await tap(button('Pill one'));
    expect(screen.getByRole('alert').textContent?.replace(/['’]/g, '’')).toBe(words);
    expect(h.router.push).not.toHaveBeenCalled();
    route.says.ask = started;
    await tap(button('Pill one'));
    expect(h.router.push.mock.calls).toEqual([['/qareen/chat']]);
  });

  it('while an earlier one is being answered he stays and reads that; the next tap is a new question', async () => {
    await open(above());
    route.says.ask = answered({ outcome: 'busy' });
    await tap(button('Pill one'));
    const told = screen.getByRole('alert').textContent;
    expect(told).toBe('I am still answering your last question — a moment, please.');
    expect(h.router.push).not.toHaveBeenCalled();
    route.says.ask = started;
    await tap(button('Pill one'));
    expect(h.router.push).toHaveBeenCalledTimes(1);
    const [first, second] = route.calls.map((c) => c.body.requestId);
    expect(first).not.toBe(second);
  });

  const CANNOT_BE_REACHED = 'Qareen cannot be reached just now';
  const NO_SIGNAL = 'No signal. Try again when you have signal.';

  it.each([
    ['his phone says that it has no signal', noSignal, 'no signal', NO_SIGNAL],
    ['no signal, and his phone does not know it', noSignal, 'a signal', CANNOT_BE_REACHED],
    ['the engine is down', engineIs('unreachable'), 'a signal', CANNOT_BE_REACHED],
  ] as const)('without an answer (%s) he stays, is told, and can tap again: a new question', async (_why, says, signal, line) => {
    phoneSays(signal);
    await open(above());
    route.says.ask = says;
    for (let i = 0; i < 2; i++) {
      await tap(button('Pill three'));
      expect(screen.getByRole('alert').textContent).toBe(line);
    }
    expect(h.router.push).not.toHaveBeenCalled();
    expect(new Set(route.calls.map((c) => c.body.requestId)).size).toBe(2);
  });

  it('what he reads is how it was when he tapped: it does not change with the signal, only with his next tap', async () => {
    phoneSays('no signal');
    await open(above());
    route.says.ask = noSignal;
    await tap(button('Pill one'));
    phoneSays('a signal');
    fireEvent(window, new Event('online'));
    await redraw(above());
    expect(screen.getByRole('alert').textContent).toBe(NO_SIGNAL);
    await tap(button('Pill one'));
    expect(screen.getByRole('alert').textContent).toBe(CANNOT_BE_REACHED);
  });

  it('that his phone has no signal is not said while an earlier question is being answered: that was an answer', async () => {
    phoneSays('no signal');
    await open(above());
    route.says.ask = answered({ outcome: 'busy' });
    await tap(button('Pill one'));
    expect(screen.getByRole('alert').textContent).toMatch(/^I am still answering your last question/);
  });

  it('once it is answered he is on his way into the chat, and the questions are off; he gives that way up, and they are there again', async () => {
    /** The router, as Next has it: a page that has not come yet leaves the old one on the screen. */
    let go!: (to: Promise<void> | null) => void;
    function Way() {
      const [coming, setComing] = useState<Promise<void> | null>(null);
      useEffect(() => {
        go = (to) => startTransition(() => setComing(to));
      }, []);
      if (coming) use(coming);
      return null;
    }
    h.router.push.mockImplementation(() => go(new Promise(() => {})));
    view = render(
      <>
        <Way />
        {await pageFor(above(), 'en')}
      </>
    );
    await settled();
    route.says.ask = started;
    await tap(button('Pill one'));
    expect(pills(mainOf()).map((b) => b.disabled)).toEqual([true, true, true]);
    expect(ask(mainOf()).querySelector('[aria-busy]')!.getAttribute('aria-busy')).toBe('true');
    // He taps the tab he is on: the router lets the chat go.
    await act(async () => go(null));
    expect(pills(mainOf()).map((b) => b.disabled)).toEqual([false, false, false]);
    await tap(button('Pill two'));
    expect(route.ops()).toEqual(['ask', 'ask']);
    await act(async () => go(null));
  });

  it('he taps a link to another page before the answer comes: he is not taken into the chat, can ask again, and is told if it did not work', async () => {
    window.history.replaceState(null, '', '/qareen');
    view = render(
      <>
        <Link href="/customers" onClick={(e) => e.preventDefault()}>
          Customers
        </Link>
        {await pageFor(above(), 'en')}
      </>
    );
    await settled();
    for (const late of [started, signedOut, noSignal]) {
      const answer = onItsWay();
      route.says.ask = answer.say;
      await tap(button('Pill one'));
      fireEvent.click(screen.getByText('Customers'));
      answer.comes(late);
      await settled();
      expect(pills(mainOf()).map((b) => b.disabled)).toEqual([false, false, false]);
      const told = screen.queryByRole('alert')?.textContent ?? null;
      expect(told).toBe(late === noSignal ? 'Qareen cannot be reached just now' : null);
    }
    expect([h.router.push, h.load].map((f) => f.mock.calls)).toEqual([[], []]);
  });

  it('two taps at once ask one question', async () => {
    const main = await open(above());
    const answer = onItsWay();
    route.says.ask = answer.say;
    const [one, two] = pills(main);
    // Both before anything is drawn anew.
    await act(async () => {
      fireEvent.click(one!);
      fireEvent.click(two!);
    });
    expect(route.calls.map((c) => c.body.quick)).toEqual(['what_first']);
    answer.comes(started);
    await settled();
    expect(h.router.push).toHaveBeenCalledTimes(1);
  });

  it('before the page is alive the questions are off, and "Ask Qareen" is a plain link', async () => {
    const box = await beforeItIsAlive(above());
    expect(pills(box).map((b) => [b.textContent, b.disabled])).toEqual([
      ['Pill one', true],
      ['Pill two', true],
      ['Pill three', true],
    ]);
    const link = within(ask(box)).getByRole('link', { name: 'Ask Qareen' });
    expect(link.getAttribute('href')).toBe('/qareen/chat');
  });

  /** WCAG's contrast between two colours of the palette, "#fff" or "#172554". */
  function contrast(...pair: [string, string]): number {
    const [light, dark] = pair
      .map((hex) => {
        const [r, g, b] = hex.match(hex.length === 4 ? /[0-9a-f]/gi : /[0-9a-f]{2}/gi)!.map((x) => {
          const c = parseInt(x.length === 1 ? x + x : x, 16) / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05;
      })
      .sort((x, y) => y - x);
    return light! / dark!;
  }
  /** The colour that a class like "text-blue-950" gives. */
  function colourIn(el: Element, use: 'text' | 'from' | 'to'): string {
    const [, name, shade] = el.className.match(new RegExp(`(?:^| )${use}-([a-z]+)(?:-(\\d+))?(?= |$)`))!;
    const colours = palette as unknown as Record<string, string | Record<string, string>>;
    const found = colours[name!]!;
    return typeof found === 'string' ? found : found[shade!]!;
  }

  it('the round button comes when "Ask Qareen" has gone off at the top, and goes near the end; its sign can be made out in the sun', async () => {
    type Entry = { target: Element; isIntersecting: boolean; boundingClientRect: { top: number } };
    let tell!: (entries: Entry[]) => void;
    const watched: Element[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(toTell: typeof tell) {
          tell = toTell;
        }
        observe = (el: Element) => void watched.push(el);
        disconnect = () => {};
      }
    );
    const main = await open(above());
    expect(watched).toEqual([ask(main), main.querySelector('#qareen-end')]);
    const round = () => main.querySelector('a.fixed');
    /** The browser says where the card and the end of the page are now. */
    const now = (card: 'in sight' | 'below' | 'gone off at the top', end: 'in sight' | 'below') =>
      act(async () => {
        const top = { 'in sight': 200, below: 900, 'gone off at the top': -300 };
        const at = (target: Element, where: keyof typeof top) => ({
          target,
          isIntersecting: where === 'in sight',
          boundingClientRect: { top: top[where] },
        });
        tell([at(watched[0]!, card), at(watched[1]!, end)]);
      });
    expect(round()).toBeNull();
    await now('in sight', 'below');
    expect(round()).toBeNull();
    await now('below', 'below');
    expect(round()).toBeNull();
    await now('gone off at the top', 'below');
    expect([round()!.getAttribute('href'), round()!.getAttribute('aria-label')]).toEqual([
      '/qareen/chat',
      'Ask Qareen',
    ]);
    // 56 px, on top of the bar at the bottom; and it rises only where motion is wanted.
    expect(lacks(round(), 'h-14', 'w-14', 'bottom-[var(--nmwc-tabbar-h,0px)]')).toEqual([]);
    expect([...round()!.classList].filter((c) => c.includes('animate-'))).toEqual([
      'motion-safe:animate-q-rise',
    ]);
    // A dark sign on amber (owner, 2026-12-24). White has 1.7 to 1 at one end and 2.8 at the other.
    expect(contrast('#ffffff', '#fbbf24')).toBeCloseTo(1.67, 2);
    for (const end of ['from', 'to'] as const) {
      const ratio = contrast(colourIn(round()!, 'text'), colourIn(round()!, end));
      expect(ratio, end).toBeGreaterThanOrEqual(4.5);
    }
    expect(round()!.querySelector('svg')!.getAttribute('stroke')).toBe('currentColor');
    await now('gone off at the top', 'in sight');
    expect(round()).toBeNull();
    await now('gone off at the top', 'below');
    expect(round()).not.toBeNull();
    await now('in sight', 'below');
    expect(round()).toBeNull();
  });
});

type Op = RouteCall['op'];
const TAPS: Array<[what: string, op: Op, name: string]> = [
  ['"Done"', 'done', 'Done'],
  ['a one-tap question', 'ask', 'Pill one'],
  ['the language', 'lang', 'العربية'],
  ['the location button', 'location', 'Use my location'],
  ['"Try again"', 'here', 'Try again'],
];

describe('he taps, goes on, and only then the answer comes: it takes him nowhere', () => {
  const GOOD: Partial<Record<Op, unknown>> = {
    done: { status: 'switched_off' }, // his page is out of date: it would be read again
    ask: { outcome: 'started', day: TODAY, turn: 1 },
    lang: null,
    location: { status: 'switched_off' },
    here: { day: TODAY },
  };
  describe.each<[string, (op: Op) => ReturnType<typeof answered>]>([
    ['his sign-in has ended', () => signedOut],
    ['another man is signed in on this phone now', () => anotherMan],
    ['it went well', (op) => answered(GOOD[op])],
  ])('%s', (_why, says) => {
    it.each(TAPS)('%s', async (_what, op, name) => {
      const oneNote = { notes: [{ id: 71, text: 'x', dir: 'ltr' }] };
      await open(op === 'here' ? { state: 'unreachable' } : above(oneNote));
      const answer = onItsWay();
      route.says[op] = answer.say;
      await tap(button(name));
      expect(route.ops()).toEqual([op]);
      view.unmount();
      answer.comes(says(op));
      await settled();
      expect(route.ops()).toEqual([op]);
      expect([h.router.push, h.router.refresh, h.load].map((f) => f.mock.calls)).toEqual([[], [], []]);
    });
  });
});

describe('a page that is not his any more is left at the first tap', () => {
  describe.each([
    ['his sign-in has ended', signedOut],
    ['another man is signed in on this phone now', anotherMan],
  ])('%s', (_why, says) => {
    it.each(TAPS)('%s', async (_what, op, name) => {
      const oneNote = { notes: [{ id: 71, text: 'x', dir: 'ltr' }] };
      await open(op === 'here' ? { state: 'unreachable' } : above(oneNote));
      route.says[op] = says;
      await tap(button(name));
      expect(route.ops()).toEqual([op]);
      expect(h.load.mock.calls).toEqual([['/qareen']]);
      expect(h.router.push).not.toHaveBeenCalled();
      expect(h.router.refresh).not.toHaveBeenCalled();
      expect(screen.queryByRole('alert')).toBeNull();
      // The other page may be seconds away: nothing of his stays in sight meanwhile.
      expectReads(mainOf(), ['Qareen', 'English', 'العربية', 'Getting your day ready…']);
    });
  });
});

describe('how fresh the figures are', () => {
  const banner = (main: HTMLElement) => main.querySelector('#qareen-ask')!.nextElementSibling!;

  it.each([
    ['ok', 'lucide-circle-check', 'bg-emerald-50', 'text-emerald-800'],
    ['behind', 'lucide-triangle-alert', 'bg-amber-50', 'text-amber-800'],
    ['stale', 'lucide-triangle-alert', 'bg-red-50', 'text-red-800'],
    ['a word we do not know', 'lucide-info', 'bg-slate-50', 'text-slate-700'],
  ])('"%s" has its own sign and colour', async (tone, sign, ...colours) => {
    const main = await open(above({ banner: { tone, title: 'T', lines: ['one', 'two'], dates: 'dates' } }));
    expectReads(banner(main), ['T', 'one', 'two', 'dates']);
    expect(pictureIn(banner(main))).toBe(sign);
    expect(lacks(banner(main), ...colours)).toEqual([]);
  });

  it('when the engine says nothing about it there is no banner', async () => {
    const main = await open(his({ sections: [partOf('collect')], banner: null }));
    expect(banner(main)).toBe(cardAt(main, 0));
  });
});

describe('a list', () => {
  const some = (n: number): RawItem[] => Array.from({ length: n }, (_, i) => ({ name: `Shop ${i + 1}` }));

  it('of 14 shops shows the ten the engine asks for, and the rest behind "Show all 14"', async () => {
    const card = await openCard(listIn('yesterday', some(14), 10));
    await dressed(card);
    const get = (words: string) => within(card).getByText(words);
    const [first, rest] = card.querySelectorAll('ul[role="list"]');
    expect([first!.children.length, rest!.children.length]).toEqual([10, 4]);
    expect(get('Shop 10')).toBeVisible();
    expect(get('Shop 11')).not.toBeVisible();
    expect(get('Show all 14')).toBeVisible();
    expect(get('Show fewer')).not.toBeVisible();
    await tap(card.querySelector('summary')!);
    expect(get('Shop 14')).toBeVisible();
    // The number before a shop goes on where the first ten ended.
    expectReads(get('Shop 11').closest('li'), ['11', 'Shop 11']);
    expect(get('Show all 14')).not.toBeVisible();
    expect(get('Show fewer')).toBeVisible();
    await tap(card.querySelector('summary')!);
    expect(get('Shop 14')).not.toBeVisible();
  });

  it.each([
    ['ten shops of which ten are to be shown', 10, 10],
    ['14 shops and no word about a cut', 14, undefined],
  ])('%s: all of them stand there, and there is nothing to open', async (_what, n, showFirst) => {
    const card = await openCard(listIn('yesterday', some(n), showFirst));
    expect(card.querySelectorAll('li')).toHaveLength(n);
    expect(card.querySelector('details')).toBeNull();
  });

  it('can be opened before the page is alive', async () => {
    const box = await beforeItIsAlive(his({ sections: [listIn('yesterday', some(14), 10)] }));
    expect(within(box).getByText('Shop 14')).not.toBeVisible();
    fireEvent.click(box.querySelector('summary')!);
    expect(within(box).getByText('Shop 14')).toBeVisible();
  });
});

describe('a shop in a list', () => {
  const lines = (el: Element) => [...el.querySelectorAll('p')].map((p) => p.textContent);
  const rows = (card: HTMLElement) => [...card.querySelectorAll<HTMLElement>('li > div')];

  it('has every line the engine sends under its name, in order, from none to three', async () => {
    const card = await openCard(
      listIn('extraVisits', [
        { name: 'Wool Hat' },
        { name: 'Garden Hose', sub: ['one'] },
        { name: 'Rubber Stamp', sub: ['one', 'two', 'three'] },
      ])
    );
    expect(rows(card).map(lines)).toEqual([
      ['Wool Hat'],
      ['Garden Hose', 'one'],
      ['Rubber Stamp', 'one', 'two', 'three'],
    ]);
  });

  it('in the plan, and only there, what follows its first line stands in the soft blue box', async () => {
    const item = { name: 'Wool Hat', sub: ['ZZ-4431 · seen', '3 Cases 1.5L', '2 Boxes 200ml'] };
    const main = await open(his({ sections: [listIn('plan', [item]), listIn('recover', [item])] }));
    const boxed = [0, 1].map((i) =>
      [...cardAt(main, i).querySelectorAll('p.bg-sky-50')].map((p) => p.textContent)
    );
    expect(boxed).toEqual([['3 Cases 1.5L', '2 Boxes 200ml'], []]);
    // Nothing is added to it: no price, no way to order.
    expectReads(rows(cardAt(main, 0))[0], ['1', 'Wool Hat', ...item.sub]);
    expect(cardAt(main, 0).querySelectorAll('a, button')).toHaveLength(0);
  });

  it('has its labels in the engine’s five colours, and its amount at the end', async () => {
    const tones = ['good', 'warn', 'info', 'neutral', 'bad', 'a new one'];
    const chips = tones.map((tone, i) => ({ label: `L${i}`, tone }));
    const card = await openCard(listIn('extraVisits', [{ name: 'Wool Hat', amount: 'OMR 38', chips }]));
    const chipOf = (label: string) => within(card).getByText(label).parentElement!;
    expect(chips.map(({ label }) => chipOf(label).className.match(/bg-\S+/)![0])).toEqual([
      'bg-emerald-50',
      'bg-amber-50',
      'bg-sky-50',
      'bg-slate-100',
      'bg-red-50',
      'bg-slate-100',
    ]);
    const amount = rows(card)[0]!.lastElementChild;
    expectReads(amount, ['OMR 38']);
    expect(lacks(amount, 'whitespace-nowrap')).toEqual([]);
  });

  it('is red when the engine says that something is wrong with it', async () => {
    const card = await openCard(
      listIn('extraVisits', [
        { name: 'Wool Hat', amount: 'OMR 1' },
        { name: 'Garden Hose', amount: 'OMR 2', tone: 'bad', chips: [{ label: 'x', tone: 'good' }] },
      ])
    );
    const red = rows(card).map((row) => [
      lacks(row, 'bg-red-50', 'border-s-red-600').length === 0,
      lacks(row.querySelector('p'), 'text-red-700').length === 0,
      lacks(row.lastElementChild, 'text-red-700').length === 0,
    ]);
    expect(red).toEqual([
      [false, false, false],
      [true, true, true],
    ]);
  });

  it('has the edge of its card, or else of its last label, or else a grey one', async () => {
    const chips = [
      { label: 'a', tone: 'good' },
      { label: 'b', tone: 'warn' },
    ];
    const sections = [
      listIn('plan', [{ name: 'x', chips }, { name: 'y' }]),
      listIn('recover', [{ name: 'x', chips }]),
      listIn('nearby', [{ name: 'x', chips }]),
    ];
    const main = await open(his({ sections }));
    const edge = (row: Element) => [...row.classList].find((c) => /^border-s-[a-z]+-\d/.test(c));
    expect([0, 1, 2].map((i) => rows(cardAt(main, i)).map(edge))).toEqual([
      ['border-s-amber-500', 'border-s-slate-400'],
      ['border-s-violet-500'],
      ['border-s-sky-500'],
    ]);
  });

  it('without a name leaves no empty line', async () => {
    const card = await openCard(listIn('extraVisits', [{ name: null, sub: ['by the school'] }]));
    expect(lines(rows(card)[0]!)).toEqual(['by the school']);
  });

  it('opens only his own customer, by his name; without the CRM’s answer the one link in it is a map address', async () => {
    const TWO = listIn('extraVisits', [
      { name: 'Wool Hat', customerNo: 'ZZ-4431', sub: ['ZZ-4431'] },
      { name: 'Garden Hose', customerNo: 'ZZ-4432', mapsUrl: mapsLink('20.5,57.5') },
    ]);
    const inThe = async () => {
      const card = await openCard(TWO);
      const links = [...card.querySelectorAll('a, button')];
      const opens = links.map((el) => [el.textContent, el.getAttribute('href')]);
      cleanup();
      return opens;
    };
    const map = ['Open in Maps', mapsLink('20.5,57.5')];
    expect(await inThe()).toEqual([map]); // neither is in the CRM
    h.customers = [
      madeUpCustomer('customer-1', 'ZZ-4431'),
      madeUpCustomer('customer-2', 'ZZ-4432', {}, [
        madeUpShop('shop-2', 'ZZ-4432-01', { routeId: 'route-of-another-man' }),
      ]),
    ];
    expect(await inThe()).toEqual([['Wool Hat', '/customers/customer-1'], map]);
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    h.beforeCustomers = async () => {
      throw new Error("Can't reach database server");
    };
    expect(await inThe()).toEqual([map]);
  });

  it('a shop that owes opens by its name too, and so does one of the CRM’s own card', async () => {
    h.customers = [
      madeUpCustomer('customer-1', 'ZZ-4431', {}, [
        madeUpShop('shop-1', 'ZZ-4431-01', { gpsLat: null }),
      ]),
    ];
    const plan = { available: true, items: [{ customer_no: 'ZZ-4431', branch_code: null }] };
    const owes = listIn('collect', [{ name: 'Wool Hat', customerNo: 'ZZ-4431', amount: 'OMR 9' }]);
    const main = await open(his({ sections: [owes], figures: { plan } }));
    const links = [...main.querySelectorAll('section a[href^="/customers/"]')];
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Wool Hat', '/customers/customer-1'],
      ['Fixture Customer customer-1', '/customers/customer-1'],
      [t('en', 'update.open'), '/customers/customer-1/edit'],
    ]);
    expect(h.customersRead).toBe(1); // one read for the card and for the names
  });

  it('a sentence that came without a translation is read from the left as a whole, its amounts unbroken', async () => {
    const line = 'Ten days of the fixture month: OMR 2,075 — 3% ahead.';
    const card = await openCard(cardOf({ t: 'text', text: line }, { t: 'text', text: `نوفمبر: ${line}` }), {}, 'ar');
    const [whole, mixed] = [...card.querySelectorAll('p')];
    const [around, ...beside] = whole!.children;
    expect([around!.tagName, around!.textContent, beside]).toEqual(['BDI', line, []]);
    const unbroken = [...around!.querySelectorAll('bdi')].filter((b) => lacks(b, 'whitespace-nowrap').length === 0);
    expect(unbroken.map((b) => b.textContent)).toEqual(['OMR 2,075', '3%']);
    // One Arabic word, and it is an Arabic sentence with pieces of another script in it.
    expect(mixed!.children.length).toBeGreaterThan(3);
  });

  it('keeps names, codes, products and amounts in their own order in an Arabic line', async () => {
    const item = {
      name: 'Wool Hat',
      amount: 'OMR 38',
      sub: ['ZZ4431 · آخر زيارة قبل 31-60 يومًا', 'ربما: 3 Cases 1.5L، 2 Boxes 200ml'],
    };
    const card = await openCard(listIn('plan', [item]), {}, 'ar');
    const own = [...card.querySelectorAll('li bdi')];
    // The second: an amount and a range never break across two lines.
    expect(own.map((b) => [b.textContent, lacks(b, 'whitespace-nowrap').length === 0])).toEqual([
      ['Wool Hat', false],
      ['ZZ4431', false],
      ['31-60', true],
      ['3 Cases 1.5L', false],
      ['2 Boxes 200ml', false],
      ['OMR 38', true],
    ]);
  });
});

describe('texts and figures', () => {
  it('each tone of a text has its look, and a text without one is plain', async () => {
    const LOOKS: Array<[tone: string | undefined, classes: string, picture?: string]> = [
      ['small', 'text-xs text-slate-600', 'lucide-info'],
      ['warn', 'bg-amber-50 font-semibold text-amber-800'],
      ['bad', 'font-bold text-red-700'],
      ['good', 'font-bold text-emerald-700'],
      ['muted', 'text-slate-700'],
      [undefined, 'text-slate-900'],
      ['a new one', 'text-slate-900'],
    ];
    const card = await openCard(cardOf(...LOOKS.map(([tone], i) => ({ t: 'text' as const, text: `Text ${i}`, tone }))));
    const found = LOOKS.map(([tone], i) => {
      const p = within(card).getByText(`Text ${i}`).closest('p')!;
      const look = [...p.classList].filter((c) => /^(?:text-(?!sm)|bg-|font-)/.test(c)).join(' ');
      return p.querySelector('svg') ? [tone, look, pictureIn(p)] : [tone, look];
    });
    expect(found).toEqual(LOOKS);
  });

  it('neighbouring figures with a label stand two in a row, each with its label, value and line', async () => {
    const figure = (label: string, value: string, more = {}) => ({ t: 'figure' as const, label, value, ...more });
    const card = await openCard(
      cardOf(
        figure('First', 'OMR 1', { sub: 'good news', subTone: 'good' }),
        figure('Second', 'OMR 2', { sub: 'bad news', subTone: 'bad' }),
        figure('Third', 'OMR 3', { pct: '9%', sub: 'no news' }),
        { t: 'text', text: 'A line between.' },
        figure('Alone', 'OMR 4')
      )
    );
    const grids = [...card.querySelectorAll('.grid.grid-cols-2')];
    expect(grids.map((g) => g.children.length)).toEqual([3, 1]);
    const [first, second, third] = grids[0]!.children;
    expectReads(first, ['First', 'OMR 1', 'good news']);
    expectReads(second, ['Second', 'OMR 2', 'bad news']);
    expectReads(third, ['Third', 'OMR 3', '9%', 'no news']);
    const ink = (words: string) => within(card).getByText(words).closest('p')!.className.match(/text-(?:emerald|red)-700/)?.[0];
    expect(['good news', 'bad news', 'no news'].map(ink)).toEqual(['text-emerald-700', 'text-red-700', undefined]);
    // Neighbours look different.
    expect(new Set([...grids[0]!.children].map((el) => el.className)).size).toBe(3);
  });

  it('the big amounts stand on the side of their label, and a larger text breaks them at their space, never in the number', async () => {
    const main = await open(his({}, 'ar'), 'ar');
    const box = cardAt(await openBoxed(), 0);
    const big = [
      main.querySelector('header .text-2xl bdi'), // the month's, in the navy top
      ...cardAt(main, 0).querySelectorAll('.text-3xl, .text-xl bdi'),
      box.querySelector('.text-3xl'),
    ];
    expect(big.map((b) => b?.textContent)).toEqual(['OMR 1,250', 'OMR 1,250', 'OMR 125', 'OMR 131', 'OMR 13,407']);
    for (const b of big) {
      // The figure's own direction must not be that of the line it stands on.
      expect([b!.tagName, b!.classList.contains('block')]).toEqual(['BDI', false]);
      const styled = b!.closest('.text-xl, .text-2xl, .text-3xl')!;
      expect(lacks(styled, '[overflow-wrap:normal]')).toEqual([]);
      expect(styled.classList.contains('whitespace-nowrap')).toBe(false);
    }
  });
  /** A card with one figure alone: in the green box. */
  async function openBoxed(): Promise<HTMLElement> {
    view.unmount();
    return open(his({ sections: [{ id: 'yesterday', title: 'x', blocks: [{ t: 'figure', value: 'OMR 13,407' }] }] }, 'ar'), 'ar');
  }

  it('a figure alone stands in the green box; beside a percentage, or in "Where I stand", it is plain', async () => {
    const figure = { t: 'figure' as const, value: '14', sub: 'crates' };
    const sections: RawSection[] = [
      { id: 'yesterday', title: 'x', blocks: [figure] },
      { id: 'yesterday', title: 'x', blocks: [{ ...figure, pct: '5%' }] },
      { id: 'standing', title: 'x', blocks: [figure] },
    ];
    const main = await open(his({ sections }));
    const [boxed, beside, standing] = [0, 1, 2].map((i) => cardAt(main, i));
    const box = (card?: HTMLElement) => within(card!).getByText('14').closest('.from-emerald-100');
    expect(pictureIn(box(boxed))).toBe('lucide-truck');
    expect([box(beside), box(standing)]).toEqual([null, null]);
    expectReads(boxed, ['x', '14', 'crates']);
    expectReads(beside, ['x', '14', '5%', 'crates']);
    expectReads(standing, ['x', '14', 'crates']);
  });

  it.each([
    ['good', 'from-emerald-400'],
    ['info', 'from-blue-400'],
    ['warn', 'from-amber-300'],
  ])('a progress fills as much of its bar as it says, in its colour (%s)', async (tone, colour) => {
    const card = await openCard(cardOf({ t: 'progress', pct: 35, tone }, { t: 'progress', pct: 131, tone }));
    const bars = [...card.querySelectorAll<HTMLElement>('[style]')];
    expect(bars.map((b) => b.style.width)).toEqual(['35%', '100%']);
    for (const b of bars) {
      expect(lacks(b, colour)).toEqual([]);
      // It says nothing itself: the figure beside it does.
      expect(b.closest('[aria-hidden="true"]')).not.toBeNull();
    }
  });

  it('a card the engine marks as a warning has an amber edge', async () => {
    const main = await open(his({ sections: [{ ...cardOf(), tone: 'warn' }, cardOf()] }));
    const missing = [0, 1].map((i) => lacks(cardAt(main, i), '!border-amber-300', 'ring-amber-300').length);
    expect(missing).toEqual([0, 2]);
  });
});

describe('what he is to collect', () => {
  it('has the amount large and red, a clock before each line, and no bar', async () => {
    const item = { name: 'Iron Spade', amount: 'OMR 64', sub: ['31-60 days', 'more later'] };
    const card = await openCard(listIn('collect', [item]));
    const row = card.querySelector('li > div')!;
    expectReads(row, ['Iron Spade', 'OMR 64', '31-60 days', 'more later']);
    const amount = within(card).getByText('OMR 64');
    expect(lacks(amount, 'text-xl', 'text-red-700', 'whitespace-nowrap')).toEqual([]);
    const [, age, later] = row.querySelectorAll('p');
    expect([age, later].map((p) => [p!.textContent, pictureIn(p)])).toEqual([
      ['31-60 days', 'lucide-clock'],
      ['more later', 'lucide-clock'],
    ]);
    expect(card.querySelectorAll('[style]')).toHaveLength(0);
  });

  it('shows a returned cheque with the red edge and the sign; one without an amount is a shop as any', async () => {
    const card = await openCard(
      listIn('collect', [
        { name: 'Iron Spade', amount: 'OMR 64' },
        { name: 'Cotton Bag', amount: 'OMR 40', tone: 'bad' },
        { name: 'Wool Hat' },
      ])
    );
    const rows = [...card.querySelectorAll('li > div')];
    expect(rows.map(pictureIn)).toEqual(['lucide-wallet', 'lucide-triangle-alert', undefined]);
    expect(rows.map((r) => lacks(r, 'border-s-red-600', 'border-s-[5px]').length)).toEqual([2, 0, 2]);
    expectReads(rows[2], ['3', 'Wool Hat']);
  });
});

describe('his class', () => {
  const person = (place: number, more: Partial<RawItem> = {}): RawItem => ({
    name: `Person ${place}`,
    customerNo: null,
    sub: [`place ${place}`],
    amount: `${90 - place}%`,
    ...more,
  });
  const him = (place: number) =>
    person(place, { name: 'Salim Fixture', chips: [{ label: 'that is you', tone: 'info' }] });
  const board = (...blocks: RawBlock[]): RawSection => ({ id: 'board', title: 'Fixture class', blocks });
  const numbers = (pcts: unknown[]) => ({
    figures: { board: { available: true, rows: pcts.map((pct) => ({ pct })) } },
  });
  const bars = (el: Element) =>
    [...el.querySelectorAll<HTMLElement>('.h-\\[5px\\] > div')].map((b) => b.style.width);

  it('a long one comes in two lists: its bars go on from one to the other, and none leaves its row', async () => {
    const card = await openCard(
      board(
        { t: 'list', items: Array.from({ length: 10 }, (_, i) => person(i + 1)) },
        { t: 'text', text: '… 4 more', tone: 'muted' },
        { t: 'list', items: [person(15), him(16), person(17)] },
        { t: 'text', text: '… 6 more', tone: 'muted' }
      ),
      numbers([131, 90, 80, 70, 60, 50, 40, 30, 20, 10, 9, 8, -4])
    );
    const TEN = ['100%', '90%', '80%', '70%', '60%', '50%', '40%', '30%', '20%', '10%'];
    expect(bars(card)).toEqual([...TEN, '9%', '8%', '0%']);
    // Each under its own man. A screen reader does not hear it: the percentage beside it is text.
    const own = within(card).getByText('Salim Fixture').closest('li')!;
    expectReads(own, ['Salim Fixture', 'that is you', 'place 16', '74%']);
    expect(bars(own)).toEqual(['8%']);
    expect(own.querySelector('[style]')!.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it.each([
    ['one number too few', numbers([71, 50])],
    ['one too many', numbers([71, 50, 40, 30])],
    ['one that is no number', numbers([71, null, 40])],
    ['none at all', { figures: undefined }],
  ])('when the numbers do not fit its rows (%s) there is no bar at all, and the rows stand', async (_what, changes) => {
    const card = await openCard(board({ t: 'list', items: [person(1), him(2), person(3)] }), changes);
    expect(bars(card)).toEqual([]);
    expect(card.querySelectorAll('li')).toHaveLength(3);
  });

  it('only his own row is tinted, the one the engine marks, and no row opens anything', async () => {
    const card = await openCard(
      board({ t: 'list', items: [person(1), him(2), person(3)] }),
      numbers([71, 50, 40])
    );
    const rows = [...card.querySelectorAll('li > div')];
    expect(rows.map((r) => lacks(r, 'bg-amber-50').length)).toEqual([1, 0, 1]);
    expect(rows.map((r) => lacks(r.querySelector('[style]'), 'bg-amber-600').length)).toEqual([1, 0, 1]);
    expect(card.querySelectorAll('a, button')).toHaveLength(0);
    // No number of ours before a colleague, and no mark but the engine's own.
    expectReads(rows[0], ['Person 1', 'place 1', '89%']);
    expect(within(card).getAllByText('that is you')).toHaveLength(1);
  });

  it('on a day when it is not shown, one quiet line says why', async () => {
    const why = 'Not today: the figures are not whole.';
    const card = await openCard(board({ t: 'text', text: why, tone: 'muted' }));
    expectReads(card, ['Fixture class', why]);
  });

  it('a month under nothing reads as the engine writes it, and how far under is nowhere in the page', async () => {
    const item = person(1, { amount: 'below 0%' });
    const card = await openCard(board({ t: 'list', items: [item] }), numbers([-12]));
    expectReads(card.querySelector('li'), ['Person 1', 'place 1', 'below 0%']);
    expect(bars(card)).toEqual(['0%']);
    expect(JSON.stringify(his(numbers([-12, 71.3846])))).not.toMatch(/-12|71\.3/);
  });

  it('in Arabic the percent sign stays with its number there as well', async () => {
    const item = person(1, { amount: 'دون 0%' });
    const card = await openCard(board({ t: 'list', items: [item] }), {}, 'ar');
    const amount = card.querySelector('li .text-base')!;
    expect(amount.textContent).toBe('دون 0%');
    expect([...amount.querySelectorAll('bdi')].map((b) => b.textContent)).toEqual(['0%']);
  });
});

describe('the filters of today’s plan', () => {
  const plan = partOf('plan');
  const [list] = plan.blocks as [Extract<RawBlock, { t: 'list' }>];
  const planWith = (items: RawItem[]): RawSection => ({ ...plan, blocks: [{ ...list, items }] });
  const group = (card: ParentNode) => card.querySelector('[role="group"]');
  const line = (card: ParentNode) => card.querySelector('.h-2');
  const buttons = (card: ParentNode) => [...group(card)!.querySelectorAll('button')];
  const on = (card: ParentNode) => buttons(card).map((b) => b.getAttribute('aria-pressed') === 'true');
  /** The numbers before the shops that are to be seen. */
  const seen = (card: ParentNode) =>
    [...card.querySelectorAll('li')]
      .filter((li) => getComputedStyle(li).display !== 'none' && !li.closest('details:not([open])'))
      .map((li) => li.querySelector('span')!.textContent);

  it('a coloured line shows the share of each label, and a button stands for each, with its count', async () => {
    const card = await openCard(plan);
    // A shop counts for its last label. The one without a label is the grey rest.
    const parts = [...line(card)!.children] as HTMLElement[];
    expect(parts.map((el) => [el.style.flexGrow, el.className.match(/bg-\S+/)?.[0]])).toEqual([
      ['5', 'bg-amber-500'],
      ['4', 'bg-emerald-500'],
      ['2', 'bg-slate-400'],
      ['1', undefined],
    ]);
    expect(line(card)!.getAttribute('aria-hidden')).toBe('true');
    const texts = buttons(card).map((b) => b.textContent);
    expect(texts).toEqual(['twelve shops', 'waits7', 'been there4', 'phone first2']);
    expect(on(card)).toEqual([true, false, false, false]);
    // The group is named by the card's own heading.
    const name = document.getElementById(group(card)!.getAttribute('aria-labelledby')!);
    expect([name!.tagName, name!.textContent]).toEqual(['H2', 'Fixture plan']);
  });

  it('one that is on shows every shop with that label, also those behind "Show all", which goes meanwhile', async () => {
    const card = await openCard(plan);
    await dressed(card);
    const [all, , there, phone] = buttons(card);
    const more = card.querySelector('summary');
    const FIRST_TEN = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];
    expect(seen(card)).toEqual(FIRST_TEN);
    await tap(there!);
    expect(seen(card)).toEqual(['3', '5', '8', '11']);
    expect(more).not.toBeVisible();
    expect(on(card)).toEqual([false, false, true, false]);
    await tap(phone!);
    expect(seen(card)).toEqual(['6', '12']);
    // The same again: all shops, as before.
    await tap(phone!);
    expect(seen(card)).toEqual(FIRST_TEN);
    expect(more).toBeVisible();
    expect(on(card)).toEqual([true, false, false, false]);
    // The first button does the same.
    await tap(there!);
    await tap(all!);
    expect(seen(card)).toEqual(FIRST_TEN);
  });

  it('a list he had opened is open again when the filter is off', async () => {
    const card = await openCard(plan);
    await dressed(card);
    await tap(card.querySelector('summary')!);
    expect(seen(card)).toHaveLength(12);
    const [, , there] = buttons(card);
    await tap(there!);
    await tap(there!);
    expect(seen(card)).toHaveLength(12);
    expect(within(card).getByText('Show fewer')).toBeVisible();
  });

  it('when the page is drawn anew without that label, all shops are there again', async () => {
    const card = await openCard(plan);
    await dressed(card);
    await tap(buttons(card)[3]!);
    expect(seen(card)).toEqual(['6', '12']);
    const without = list.items.map((i) => ({ ...i, chips: i.chips!.filter((c) => c.label !== 'phone first') }));
    await redraw(his({ sections: [planWith(without)] }));
    expect(buttons(card).map((b) => b.textContent)).toEqual(['twelve shops', 'waits7', 'been there4']);
    expect(seen(card)).toHaveLength(10);
    expect(on(card)).toEqual([true, false, false]);
  });

  it('a label may be any word, also one that every object has', async () => {
    const label = (i: number) => (i < 3 ? 'constructor' : 'toString');
    const items = list.items.map((x, i) => ({ ...x, chips: [{ label: label(i), tone: 'info' }] }));
    const card = await openCard(planWith(items));
    await dressed(card);
    expect(buttons(card).map((b) => b.textContent)).toEqual(['twelve shops', 'constructor3', 'toString9']);
    await tap(buttons(card)[1]!);
    expect(seen(card)).toEqual(['1', '2', '3']);
  });

  it.each([
    ['six shops', list.items.slice(0, 6)],
    ['one label for all', list.items.map((i) => ({ ...i, chips: [{ label: 'waits', tone: 'warn' }] }))],
  ])('with %s there is nothing to choose: no line and no buttons', async (_what, items) => {
    const card = await openCard(planWith(items));
    expect([group(card), line(card)]).toEqual([null, null]);
    expect(card.querySelectorAll('li')).toHaveLength(items.length);
  });

  it('no other card has them, however many shops it lists', async () => {
    const card = await openCard({ ...plan, id: 'extraVisits' });
    expect([group(card), line(card)]).toEqual([null, null]);
  });

  it('they are off until the page is alive', async () => {
    const box = await beforeItIsAlive(his({ sections: [plan] }));
    expect(buttons(cardAt(box, 0)).map((b) => b.disabled)).toEqual([true, true, true, true]);
    const card = await openCard(plan);
    expect(buttons(card).map((b) => b.disabled)).toEqual([false, false, false, false]);
  });
});

describe('the newer cards', () => {
  const quiet = (text: string): RawBlock => ({ t: 'text', text, tone: 'muted' });

  it('extra visits: the shops with one line each and the rule under them, or one quiet line', async () => {
    const extra = partOf('extraVisits');
    const card = await openCard(extra);
    expectReads(card, [
      'Fixture extra visits',
      ...['1', 'Wool Hat', 'ZZ-4431 · once in 9 days'],
      ...['2', 'Garden Hose', 'ZZ-4432 · once in 12 days'],
      'Only an idea.',
    ]);
    // Nothing to add, to approve or to send.
    expect(card.querySelectorAll('a, button')).toHaveLength(0);
    await redraw(his({ sections: [{ ...extra, blocks: [quiet('No other shop today.')] }] }));
    expectReads(card, ['Fixture extra visits', 'No other shop today.']);
  });

  const TIP: Array<[block: RawBlock, reads: string[]]> = [
    [{ t: 'text', text: 'His is 18, theirs is 24.' }, ['His is 18, theirs is 24.']],
    [quiet('Ask at these shops:'), ['Ask at these shops:']],
    [
      { t: 'list', items: [{ name: 'Rubber Stamp', customerNo: 'ZZ-4461', sub: ['ZZ-4461'] }] },
      ['1', 'Rubber Stamp', 'ZZ-4461'],
    ],
    [{ t: 'text', text: 'From his own invoices.', tone: 'small' }, ['From his own invoices.']],
  ];

  it.each([
    ['whole', null],
    ['without its figure', 0],
    ['without a next step', 1],
    ['without a shop', 2],
    ['without its last line', 3],
  ])('the selling tip %s: the other parts stand, and it stays the last card', async (_what, missing) => {
    const parts = TIP.filter((_, i) => i !== missing);
    const tip = { id: 'coach', title: 'Fixture tip', blocks: parts.map(([block]) => block) };
    const main = await open(his({ sections: [partOf('collect'), partOf('nearby'), tip] }));
    expectReads(cardAt(main, 2), ['Fixture tip', ...parts.flatMap(([, reads]) => reads)]);
    expect(titles(main).at(-1)).toBe('Fixture tip');
    expect(cardAt(main, 2).querySelectorAll('a, button')).toHaveLength(0);
  });

  const order = (main: HTMLElement) => [...main.querySelectorAll('section[id^="q-s"]')].map((el) => el.id);

  it('a day without any of them stands as it always did; the way to the shops near him follows it', async () => {
    const old = ['standing', 'yesterday', 'plan', 'recover', 'collect'].map((id) => partOf(id));
    const main = await open(his({ sections: old }));
    expect(titles(main)).toEqual(['Four steps', ...old.map((s) => s.title)]);
    expect(order(main)).toEqual(['q-s0', 'q-s1', 'q-s2', 'q-s3', 'q-s4', 'q-s5']);
    expectReads(cardAt(main, 5), [t('en', 'nearby.notice'), 'Use my location']);
    // It has no title yet, so it has no chip either.
    expect(main.querySelectorAll('.sticky a')).toHaveLength(5);
  });

  it('without a list of the morning, that way stands before the selling tip', async () => {
    const main = await open(his({ sections: [partOf('collect'), partOf('coach')] }));
    expect(order(main)).toEqual(['q-s0', 'q-s2', 'q-s1']);
    expect(titles(main)).toEqual(['Four steps', 'Fixture dues', 'Fixture tip']);
    expect(cardAt(main, 2).textContent).toContain('Use my location');
  });
});

describe('his customers of today’s plan whose data lacks something: the CRM’s own card', () => {
  /** The plan as the engine names it beside its cards, by the ERP's codes, which stand on no card. */
  const PLAN = {
    available: true,
    items: ['PLANTED-1', 'PLANTED-2', 'PLANTED-3', 'PLANTED-4', 'PLANTED-5'].map((customer_no) => ({
      customer_no,
      branch_code: null,
      name: 'PLANTEDSHOP',
    })),
  };
  const planned = (lang: QareenLang = 'en') =>
    his({ figures: { ...(fullDay(lang).figures as object), plan: PLAN } }, lang);
  /** Made in the CRM, with the ERP's code beside its own: so the two are told apart on the page. */
  const customer = (n: number, more: object = {}, shop: object = {}) =>
    madeUpCustomer(`customer-${n}`, `NMWC-2031-00000${n}`, { temixCode: `PLANTED-${n}`, ...more }, [
      madeUpShop(`shop-${n}`, `NMWC-2031-00000${n}-01`, { shopPhotoId: null, ...shop }),
    ]);
  /** Letter by letter, but for the numbers that React gives to a page's elements. */
  const letters = (main: HTMLElement) => main.outerHTML;
  const TITLE = { en: t('en', 'update.planTitle'), ar: t('ar', 'update.planTitle') };
  const cardTitled = (main: HTMLElement, title: string) =>
    within(main).getByRole('heading', { name: title }).closest('section')!;

  it.each(LANGS)('stands under the shops near him, and says whom, what is missing and what to do (%s)', async (lang) => {
    h.customers = [
      customer(1),
      customer(2, { legalName: 'متجر الباب', primaryPhone: null }, { gpsLat: null, shopPhotoId: 'p' }),
    ];
    const main = await open(planned(lang), lang);
    const own = cardTitled(main, TITLE[lang]);
    // The one without a location first, though the plan names it second.
    expectReads(own, [
      TITLE[lang],
      t(lang, 'update.count', { n: 2 }),
      ...['متجر الباب', 'NMWC-2031-000002', t(lang, 'gap.location'), t(lang, 'gap.phone'), t(lang, 'update.open')],
      ...['Fixture Customer customer-1', 'NMWC-2031-000001', t(lang, 'gap.shopPhoto'), t(lang, 'update.open')],
      t(lang, 'update.how'),
    ]);
    const links = [...own.querySelectorAll('a, button')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(
      [2, 1].flatMap((n) => [`/customers/customer-${n}`, `/customers/customer-${n}/edit`])
    );
    expect(titles(main).slice(-3)).toEqual([
      partOf('nearby', lang).title,
      TITLE[lang],
      partOf('coach', lang).title,
    ]);
    expect([h.customersRead, pictureIn(own)]).toEqual([1, 'lucide-clipboard-pen']);
  });

  it('nothing else on the page is another for it: without the card and its chip it is the page of before', async () => {
    const before = letters(await open(his()));
    cleanup();
    h.customers = [customer(1)];
    const main = await open(planned());
    expect(letters(main)).not.toBe(before);
    cardTitled(main, TITLE.en).remove();
    const chips = [...main.querySelectorAll('.sticky a')];
    chips.find((c) => c.textContent === TITLE.en)!.closest('li')!.remove();
    expect(letters(main)).toBe(before);
  });

  describe('without it the page is letter for letter the one of before', () => {
    /** The rows on his cards that name a customer: they are looked up with the plan's shops. */
    const rows = fullDay('en').sections.flatMap((s) =>
      s.blocks.flatMap((b) => (b.t === 'list' ? b.items.filter((i) => i.customerNo) : []))
    );
    const elsewhere = { routeId: 'route-of-another-man' };
    const waiting = { edits: [{ id: 'e', state: 'SUBMITTED' }] };
    it.each<[string, () => void]>([
      ['no customer of the plan is in the CRM', () => {}],
      ['each is another man’s, closed, waits for approval or lacks nothing', () => {
        h.customers = [
          customer(1, {}, elsewhere),
          customer(2, { status: 'CLOSED' }),
          customer(3, {}, { status: 'CLOSED' }),
          customer(4, waiting),
          customer(5, {}, { shopPhotoId: 'p' }),
        ];
      }],
      ['the database is down', () => {
        h.beforeCustomers = async () => {
          throw new Error("Can't reach database server; PLANTED-1");
        };
      }],
      ['the database is slow: it is not waited for', () => {
        h.beforeCustomers = () => new Promise(() => {});
      }],
    ])('%s', async (what, given) => {
      const warned = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      for (const lang of LANGS) {
        h.customers = [];
        h.beforeCustomers = null;
        const before = letters(await open(his({}, lang), lang));
        expect(h.customersRead).toBe(1); // for the names on his cards: none is his
        h.customersRead = 0;
        cleanup();
        given();
        expect(letters(await open(planned(lang), lang))).toBe(before);
        expect(h.customersRead).toBe(1);
        cleanup();
        h.customersRead = 0;
      }
      const code = /down/.test(what) ? 'failed' : /slow/.test(what) ? 'timeout' : null;
      const asked = 5 + rows.length;
      const line = { evt: 'his_shops', asked, ms: expect.any(Number), code };
      expect(warned.mock.calls).toEqual(code ? [[line, 'his_shops.none'], [line, 'his_shops.none']] : []);
      expect(JSON.stringify(warned.mock.calls)).not.toMatch(PLANTED_WORDS);
    });
  });

  it('of what the engine named, no code and no name goes to his phone: only what the CRM has of his own', async () => {
    h.customers = [customer(1), customer(2, {}, { routeId: 'route-of-another-man' })];
    const handed: string[] = [];
    const collect = (x: unknown): void => {
      if (x === null || typeof x !== 'object') handed.push(String(x));
      else for (const [k, v] of Object.entries(x)) if (k !== '_owner' && k !== '_store') collect(v);
    };
    collect(await pageFor(planned(), 'en'));
    expect(handed).toEqual(expect.arrayContaining(['customer-1', 'NMWC-2031-000001', 'shopPhoto']));
    expect(handed.filter((x) => PLANTED_WORDS.test(x) || /customer-2|-000002/.test(x))).toEqual([]);
    expect((await open(planned())).innerHTML).not.toMatch(PLANTED_WORDS);
  });

  it('on a day without a page nobody is looked for', async () => {
    h.customers = [customer(1)];
    await open(his({ status: 'not_ready', figures: { plan: PLAN } }));
    expect([h.customersRead, screen.queryByText(TITLE.en)]).toEqual([0, null]);
  });
});

describe('the strip of chips under the top', () => {
  const strip = () => mainOf().querySelector<HTMLElement>('.sticky ul')!;
  const chips = () => [...strip().querySelectorAll('a')];
  const lit = () => chips().filter((c) => c.getAttribute('aria-current') === 'true').map((c) => c.textContent);
  /** Where the page was sent: jsdom draws nothing and has no such function. */
  let went: Array<[id: string, how: unknown]>;

  beforeEach(() => {
    went = [];
    Element.prototype.scrollIntoView = function (this: Element, how?: unknown) {
      went.push([this.id, how]);
    };
    vi.stubGlobal('scrollY', 0);
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 9_000 });
  });
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    Reflect.deleteProperty(document.documentElement, 'scrollHeight');
  });

  /** The page has moved: the head of this card has just gone under the strip, the next one's has not. */
  async function pageStandsAt(card: number): Promise<void> {
    mainOf().querySelectorAll('section[id^="q-s"]').forEach((el, i) => {
      el.getBoundingClientRect = () => ({ top: i <= card ? 140 : 141 }) as DOMRect;
    });
    fireEvent.scroll(window);
    // It is looked at when the browser draws its next frame.
    await act(async () => void (await new Promise((r) => requestAnimationFrame(r))));
  }

  it('has one for each card, with its picture and title; a count only for one whole list with a badge', async () => {
    const main = await open(his());
    expect(chips().map((c) => [c.textContent, c.getAttribute('href'), pictureIn(c)])).toEqual([
      ['Fixture month', '#q-s0', 'lucide-chart-column'],
      ['Fixture class3', '#q-s1', 'lucide-trophy'],
      ['Fixture deliveries', '#q-s2', 'lucide-truck'],
      ['Fixture plan12', '#q-s3', 'lucide-map-pin'],
      ['Fixture extra visits', '#q-s4', 'lucide-calendar-plus'],
      ['Fixture quiet shops', '#q-s5', 'lucide-rotate-ccw'],
      ['Fixture dues', '#q-s6', 'lucide-wallet'],
      ['Fixture shops of the morning', '#q-s7', 'lucide-store'],
      ['Fixture tip', '#q-s8', 'lucide-lightbulb'],
    ]);
    // Each leads to the card of that name.
    for (const c of chips()) {
      const title = main.querySelector(`${c.getAttribute('href')} h2`)!.textContent!;
      expect(c.textContent!.replace(/\d+$/, '')).toBe(title);
    }
    expect(lit()).toEqual([]);
  });

  it('a class in two lists has no count: it would be the number of neither', async () => {
    const { blocks } = partOf('board');
    await open(his({ sections: [{ ...partOf('board'), blocks: [blocks[0]!, blocks[0]!] }] }));
    expect(chips()[0]!.textContent).toBe('Fixture class');
  });

  it('the count on the lit chip can be read: no brighter spot than white letters allow', async () => {
    await open(his());
    await tap(chips()[3]!);
    // 15% of white over the blue gives 4.9 to 1; at 25% it was under the 4.5 that is asked for.
    expect(chips()[3]!.querySelector('.bg-white\\/15')!.textContent).toBe('12');
    expect(chips()[1]!.querySelector('.bg-slate-100')!.textContent).toBe('3');
  });

  it('a tap goes to the card, takes the focus along and lights the chip, until he scrolls by hand', async () => {
    const main = await open(his());
    await tap(chips()[3]!);
    expect(went).toEqual([['q-s3', { block: 'start', behavior: 'smooth' }]]);
    expect(document.activeElement).toBe(cardAt(main, 3));
    expect(lit()).toEqual(['Fixture plan12']);
    // On the way there the page passes other cards by itself: the chip stays lit.
    await pageStandsAt(1);
    expect(lit()).toEqual(['Fixture plan12']);
    fireEvent.wheel(window);
    expect(lit()).toEqual(['Fixture class3']);
    await pageStandsAt(6);
    expect(lit()).toEqual(['Fixture dues']);
    await pageStandsAt(-1);
    expect(lit()).toEqual([]);
  });

  it.each([
    ['a finger on the page lets', () => fireEvent.touchMove(window), 'Fixture class3'],
    ['an arrow key lets', () => fireEvent.keyDown(window, { key: 'ArrowDown' }), 'Fixture class3'],
    ['a key that does not scroll does not let', () => fireEvent.keyDown(window, { key: 'Tab' }), 'Fixture plan12'],
  ])('after a tap %s the chip go', async (_what, move, then) => {
    await open(his());
    await tap(chips()[3]!);
    await pageStandsAt(1);
    move();
    expect(lit()).toEqual([then]);
  });

  it('at the end of the page the last chip is lit, though its card cannot reach the top', async () => {
    await open(his());
    vi.stubGlobal('scrollY', 9_000 - window.innerHeight);
    await pageStandsAt(6);
    expect(lit()).toEqual(['Fixture tip']);
  });

  it.each([
    ['the card of the month', 'header a', 0, 'Fixture month'],
    ['the last line of the steps', 'section a[href^="#q-s"]', 3, 'Fixture plan12'],
  ])('%s goes to its card in the same way', async (_what, link, card, chip) => {
    const main = await open(his());
    await tap(main.querySelector(link)!);
    expect(went).toEqual([[`q-s${card}`, { block: 'start', behavior: 'smooth' }]]);
    expect(document.activeElement).toBe(cardAt(main, card));
    expect(lit()).toEqual([chip]);
  });

  it('on a phone that is asked for less motion the page does not glide', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }));
    await open(his());
    await tap(chips()[8]!);
    expect(went).toEqual([['q-s8', { block: 'start', behavior: 'auto' }]]);
  });

  it('the strip brings the lit chip to its middle by itself, and moves nothing else', async () => {
    await open(his());
    const box = (left: number, width: number) => () => ({ left, width }) as DOMRect;
    strip().getBoundingClientRect = box(0, 400);
    chips()[6]!.getBoundingClientRect = box(700, 100);
    await tap(chips()[6]!);
    expect(strip().scrollLeft).toBe(550);
    expect(went.map(([id]) => id)).toEqual(['q-s6']);
  });

  it('once the shops near him are there, their chip carries that list’s title', async () => {
    const main = await open(his());
    route.says.location = shops('en', 'near him');
    await tap(button('Use my location'));
    expect(chips()[7]!.textContent).toBe('Fixture shops near him');
    expect(titles(cardAt(main, 7))).toEqual(['Fixture shops near him']);
    expect(main.textContent).not.toContain('Fixture shops of the morning');
  });
});

describe('without a day', () => {
  const says = (lang: QareenLang, ...keys: StringKey[]) => keys.map((k) => t(lang, k));
  const topOf = (lang: QareenLang) => says(lang, 'nav.qareen', 'lang.en', 'lang.ar');
  const only = (status: string) => asAnswer({ api: 'qareen.v1', status, lang: 'en' });
  /** He has pressed the button here before, and the browser allows it. */
  const agreed = () => {
    phone.allows = 'granted';
    h.cookies.nmwc_qareen_loc = ACCOUNT;
  };

  describe.each(LANGS)('(%s)', (lang) => {
    it.each<[string, QareenResult<DayAnswer>, StringKey[]]>([
      ['not linked', only('not_linked'), ['state.notLinked.title', 'state.notLinked.body']],
      ['no salesman to the engine', only('not_salesman'), ['state.notLinked.title', 'state.notLinked.body']],
      ['not in the pilot', only('not_in_pilot'), ['state.notInPilot.title', 'state.notInPilot.body']],
      ['not covered', only('not_covered'), ['state.notCovered.title', 'state.notCovered.body']],
      ['switched off', only('switched_off'), ['state.switchedOff.title', 'state.switchedOff.body']],
      [
        'cannot be reached',
        { state: 'unreachable' },
        ['state.unreachable.title', 'state.unreachable.body', 'common.retry'],
      ],
      ['not connected here', { state: 'not_connected' }, ['state.notConnected']],
    ])('%s: he reads that, and nothing else; nobody asks where he is', async (_what, answer, keys) => {
      agreed();
      const main = await open(answer, lang);
      expectReads(main, [...topOf(lang), ...says(lang, ...keys)]);
      expect(titles(main)).toEqual(says(lang, keys[0]!));
      expect(main.querySelector('h1')!.textContent).toBe(t(lang, 'nav.qareen'));
      expect(phone.where).not.toHaveBeenCalled();
      expect(route.calls).toEqual([]);
    });

    const notes =
      lang === 'en'
        ? ['You told me:', '2', ...NOTES_READ]
        : [
            'قلتَ لي:',
            '2',
            ...['Wooden Spoon', 'Take the spare handle along.', 'ليوم الأربعاء 5 مارس', 'تمّ'],
            ...['يسأل عن رف أطول.', 'منذ الأحد 2 مارس', 'تمّ'],
          ];

    // Both of these answers carry a whole ready day beside their status, which they must not show.
    it('not ready yet: his notes, his earlier chats and the shops near him, and no figure', async () => {
      const main = await open(his({ status: 'not_ready', nextDay: '2031-03-06' }, lang), lang);
      expectReads(main, [
        ...topOf(lang),
        ...says(lang, 'state.notReady.title', 'state.notReady.body'),
        ...notes,
        ...says(lang, 'day.earlierChats', 'nearby.notice', 'nearby.allow'),
      ]);
      const link = within(main).getByText(t(lang, 'day.earlierChats')).closest('a');
      expect(link!.getAttribute('href')).toBe('/qareen/chat');
    });

    const NEXT = { en: 'Your next page is for Thu 6 Mar.', ar: 'صفحتك القادمة ليوم الخميس 6 مارس.' };
    it.each([
      ['with his next day', '2031-03-06', NEXT[lang]],
      ['without a word about the next one', null, null],
    ])('his day off, %s: his notes and his chats, no figure; nobody asks where he is', async (_what, nextDay, line) => {
      agreed();
      const main = await open(his({ status: 'no_page_today', nextDay }, lang), lang);
      expectReads(main, [
        ...topOf(lang),
        ...says(lang, 'state.dayOff.title', 'state.dayOff.body'),
        line,
        ...notes,
        t(lang, 'day.earlierChats'),
      ]);
      expect(phone.where).not.toHaveBeenCalled();
      expect(route.calls).toEqual([]);
    });
  });

  it('a note can be closed there as well', async () => {
    await open(his({ status: 'not_ready' }));
    route.says.done = answered({ ok: true, already: false });
    await tap(screen.getAllByRole('button', { name: 'Done' })[0]!);
    expect(route.calls).toMatchObject([{ op: 'done', body: { id: '71', account: ACCOUNT } }]);
    expect(screen.queryByText('Take the spare handle along.')).toBeNull();
    expect(screen.getByText('يسأل عن رف أطول.')).toBeTruthy();
  });

  it('"Try again" asks this server first, turns meanwhile, and then has the page drawn anew', async () => {
    await open({ state: 'unreachable' });
    const answer = onItsWay();
    route.says.here = answer.say;
    const retry = button('Try again');
    await tap(retry);
    expect([retry.disabled, retry.getAttribute('aria-busy')]).toEqual([true, 'true']);
    expect(h.router.refresh).not.toHaveBeenCalled();
    answer.comes(answered({ day: TODAY }));
    await settled();
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
    expect([retry.disabled, retry.getAttribute('aria-busy')]).toEqual([false, 'false']);
    expect(h.load).not.toHaveBeenCalled();
    await redraw(his());
    expect(titles(mainOf())).toHaveLength(10);
  });

  it('with "Try again" the focus goes too: on to the first card of what has come, if that button had it', async () => {
    route.says.here = answered({ day: TODAY });
    for (const [comes, first] of [
      [his(), 'Four steps'],
      [his({ status: 'not_ready' }), 'Your page for today is not ready yet'],
    ] as const) {
      await open({ state: 'unreachable' });
      button('Try again').focus();
      await tap(button('Try again'));
      await redraw(comes);
      expect(document.activeElement!.tagName).toBe('SECTION'); // lost, it would be on the body
      expect(document.activeElement!.querySelector('h2')?.textContent).toBe(first);
      view.unmount();
    }
    await open({ state: 'unreachable' });
    await tap(button('Try again'));
    await redraw(his());
    expect(document.activeElement).toBe(document.body);
  });

  it('"Try again" is free on a page that comes while it is still asking: he has turned the language there', async () => {
    await open({ state: 'unreachable' });
    route.says.here = onItsWay().say;
    await tap(button('Try again'));
    expect(button('Try again').disabled).toBe(true);
    await redraw({ state: 'unreachable' });
    expect(button('Try again').disabled).toBe(false);
  });

  it.each(['a signal', 'no signal'] as const)('"Try again" without an answer: the card that came with the page stays, and the button is free again (his phone says: %s)', async (signal) => {
    phoneSays(signal);
    await open({ state: 'unreachable' });
    route.says.here = noSignal;
    await tap(button('Try again'));
    expect(titles(mainOf())).toEqual(['Qareen cannot be reached just now']);
    expect(button('Try again').disabled).toBe(false);
    expect(h.router.refresh).not.toHaveBeenCalled();
    expect(h.load).not.toHaveBeenCalled();
  });

  it('where the settings are missing he reads the one line, and nobody is asked for anything', async () => {
    for (const part of ['URL', 'KEY_ID', 'KEY']) vi.stubEnv(`NMWC_ENGINE_${part}`, '');
    const main = await open('the real client');
    expectReads(main, ['Qareen', 'English', 'العربية', 'Qareen is not connected on this copy of the CRM.']);
    expect(route.calls).toEqual([]);
  });
});

describe('at an opening his position is sent only if he pressed the button here himself', () => {
  describe.each([
    ['on his day', () => above()],
    ['while his page is not made yet', () => his({ status: 'not_ready' })],
  ])('%s', (_where, answer) => {
    beforeEach(() => {
      phone.allows = 'granted';
      route.says.location = shops('en', 'near him');
    });

    it('he did, on this phone: this server is asked whose page it is, and then it is sent, with the day of the page', async () => {
      h.cookies.nmwc_qareen_loc = ACCOUNT;
      route.says.here = hereIs(TODAY);
      await open(answer());
      const position = { day: TODAY, lat: 20.5, lon: 57.5, accuracyM: 9 };
      expect(route.calls.map((c) => [c.op, c.body])).toEqual([
        ['here', { account: ACCOUNT }],
        ['location', { ...position, account: ACCOUNT }],
      ]);
    });

    it('another man did, on this phone: this one is asked anew', async () => {
      h.cookies.nmwc_qareen_loc = SOMEBODY_ELSE;
      await open(answer());
      expect(phone.where).not.toHaveBeenCalled();
      expect(route.calls).toEqual([]);
      expect(button('Use my location').disabled).toBe(false);
    });
  });
});

describe('when he comes back to the page after a minute', () => {
  const comeBack = async () => {
    for (const state of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
      fireEvent(document, new Event('visibilitychange'));
      vi.setSystemTime(Date.now() + 60_000);
    }
    Reflect.deleteProperty(document, 'visibilityState');
    await settled();
  };

  it.each([
    ['a page that is not made yet', () => his({ status: 'not_ready' })],
    ['a page that could not be fetched', () => ({ state: 'unreachable' as const })],
  ])('%s is read again', async (_what, answer) => {
    route.says.here = answered({ day: TODAY });
    await open(answer());
    await comeBack();
    expect(route.ops()).toEqual(['here']);
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
  });

  it('his day stays as it is', async () => {
    await open(above());
    await comeBack();
    expect(route.calls).toEqual([]);
    expect(h.router.refresh).not.toHaveBeenCalled();
  });
});

describe('when another man’s page is drawn in the place of his', () => {
  it('nothing of the first man’s stays: not the note he closed, not the language he asked for', async () => {
    await open(above());
    route.says.done = answered({ ok: true, already: false });
    await tap(screen.getAllByRole('button', { name: 'Done' })[0]!);
    route.says.lang = noSignal;
    await tap(button('العربية'));
    expect(screen.queryByText('Take the spare handle along.')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
    // The second has a note of the same number.
    h.session!.user.id = SOMEBODY_ELSE;
    await redraw(above());
    expect(screen.getByText('Take the spare handle along.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    route.says.done = answered({ ok: true, already: false });
    await tap(screen.getAllByRole('button', { name: 'Done' })[0]!);
    expect(route.calls.at(-1)!.body).toEqual({ id: '71', account: SOMEBODY_ELSE });
  });
});

describe('who may open it', () => {
  describe.each([
    ['his day', QareenPage],
    ['his chat', QareenChatPage],
  ])('%s', (_name, page: () => Promise<ReactElement>) => {
    it('nobody signed in: to the sign-in', async () => {
      h.session = null;
      await expect(page()).rejects.toThrow(/^REDIRECT \/login$/);
      expect(h.asked).toEqual([]);
    });

    it.each(Object.values(Role).filter((r) => r !== 'SALESMAN'))('%s: to the page of that role', async (role) => {
      h.session!.user.role = role;
      await expect(page()).rejects.toThrow(/^REDIRECT \/home$/);
      expect(h.asked).toEqual([]);
    });

    it.each([
      ['switched off', { isActive: false }],
      ['moved to another role', { role: 'MANAGER' }],
    ])('%s since he signed in: he is sent away as well', async (_what, change) => {
      Object.assign(h.user!, change);
      await expect(page()).rejects.toThrow(/^REDIRECT \/home$/);
      expect(h.asked).toEqual([]);
    });

    it('a database that does not answer is an error, and not a man without the right', async () => {
      h.dbDown = true;
      await expect(page()).rejects.toThrow("Can't reach database server");
      expect(h.asked).toEqual([]);
    });
  });
});

describe('while a page is on its way', () => {
  it.each([
    ['the day', DayLoading, 'day.loading'],
    ['the chat', ChatLoading, 'chat.title'],
  ] as const)('%s says so in both languages, and nobody is asked for anything', (_what, Loading, key) => {
    render(<Loading />);
    const said = [...screen.getByRole('status').children];
    expect(said.map((p) => [p.textContent, p.getAttribute('lang'), p.getAttribute('dir')])).toEqual([
      [t('en', key), 'en', null],
      [t('ar', key), 'ar', 'rtl'],
    ]);
    expectReads(screen.getByRole('main'), [t('en', key), t('ar', key)]);
    expect([h.cookiesRead, h.asked, route.calls]).toEqual([0, [], []]);
    // The grey blocks stand still where less motion is asked for.
    const blocks = [...screen.getByRole('main').querySelectorAll('.animate-pulse')];
    expect(blocks.length).toBeGreaterThan(2);
    expect(blocks.filter((b) => lacks(b, 'motion-reduce:animate-none').length > 0)).toEqual([]);
  });
});

describe('a browser that has translated the page', () => {
  it.each<[string, () => QareenResult<DayAnswer>, QareenLang]>([
    ['in the other language', () => his({}, 'ar'), 'ar'],
    ['with other cards and other sentences', () => his({ sections: ['plan', 'collect', 'coach'].map((id) => partOf(id)), notes: [], footer: 'Another OMR 7 foot.' }), 'en'],
    ['as a screen that says why there is no day', () => ({ state: 'unreachable' }), 'en'],
  ])('and the server draws it anew %s: the page stands, with everything the engine says now', async (_what, comes, lang) => {
    const complaints = vi.spyOn(console, 'error').mockImplementation(() => {});
    /** The engine's own texts, from top to bottom. */
    const said = () => [...mainOf().querySelectorAll('h1, h2, header p, section p, section bdi, #qareen-end')].map((el) => el.textContent);
    await open(his());
    translated(view.container);
    await redraw(comes(), lang);
    const drawn = said();
    view.unmount();
    // As on a page that nobody has touched.
    await open(comes(), lang);
    expect(drawn).toEqual(said());
    expect(complaints).not.toHaveBeenCalled();
  });
});

describe('from the first moment', () => {
  it('every figure, the ring and the bars stand as they end, before a script has run', async () => {
    const box = await beforeItIsAlive(his());
    const top = box.querySelector('header')!;
    expect(within(top).getAllByText('OMR 1,250')[0]).toBeTruthy();
    const amber = top.querySelectorAll('svg[viewBox="0 0 100 100"] circle')[1]!;
    expect(Number(amber.getAttribute('stroke-dashoffset'))).toBeCloseTo(Math.PI * 42, 3);
    const bars = [...box.querySelectorAll<HTMLElement>('section [style*="width"]')];
    expect(bars.map((el) => el.style.width)).toEqual(['50%', '71%', '50%', '13%']);
  });

  const PAGES: Array<[string, (lang: QareenLang) => QareenResult<DayAnswer>]> = [
    ['his day', (lang) => his({}, lang)],
    ['a page that is not made yet', (lang) => his({ status: 'not_ready' }, lang)],
    ['his day off', (lang) => his({ status: 'no_page_today', nextDay: '2031-03-06' }, lang)],
    ['"cannot be reached"', () => ({ state: 'unreachable' })],
  ];
  it.each(PAGES.flatMap(([what, answer]) => LANGS.map((lang) => [what, lang, answer] as const)))(
    '%s: the phone takes it over as the server has drawn it (%s)',
    async (_what, lang, answer) => {
      const box = await beforeItIsAlive(answer(lang), lang);
      const text = box.textContent;
      const differs: unknown[] = [];
      const complaints = vi.spyOn(console, 'error').mockImplementation(() => {});
      const page = await pageFor(answer(lang), lang);
      let root!: Root;
      await act(async () => {
        root = hydrateRoot(box, page, { onRecoverableError: (e) => differs.push(e) });
      });
      await settled();
      expect(differs).toEqual([]);
      expect(complaints).not.toHaveBeenCalled();
      expect(box.textContent).toBe(text);
      act(() => root.unmount());
    }
  );

  it('the location button is off until the page is alive', async () => {
    const box = await beforeItIsAlive(above());
    const b = within(box).getByRole<HTMLButtonElement>('button', { name: 'Use my location' });
    expect(b.disabled).toBe(true);
  });

  it('whatever moves on the page keeps still on a phone that is asked for less motion', async () => {
    const found = new Set<string>();
    const look = () => {
      for (const el of mainOf().querySelectorAll('[class*="animate-"]')) {
        el.classList.forEach((c) => c.includes('animate-') && found.add(c));
      }
    };
    const never = onItsWay();
    route.says.location = never.say;
    route.says.here = never.say;
    await open(his());
    await tap(button('Use my location'));
    look();
    await redraw({ state: 'unreachable' });
    await tap(button('Try again'));
    look();
    expect([...found].sort()).toEqual([
      'motion-safe:animate-q-bar',
      'motion-safe:animate-q-ring',
      'motion-safe:animate-q-rise',
      'motion-safe:animate-spin',
    ]);
    never.comes(noSignal);
    await settled();
  });
});
