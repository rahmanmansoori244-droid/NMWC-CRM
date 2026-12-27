/**
 * QAREEN IN A REAL BROWSER — the salesman's companion (2026-12): his day, his chat, Arabic, and the
 * card about his location. Its engine is another system; here a stand-in on this machine plays it
 * (support/fake-qareen.ts). It checks every signature, refuses a browser, answers each salesman by
 * his id and counts what it was asked. Every name, code and figure on these pages is invented.
 *
 *   @qareen — a step of its own, run alone: the only one whose server knows an engine, and so the
 *             only one in which a salesman has a fifth tab;
 *   @phone  — one story in the main step, whose server knows none: there nothing has changed.
 *
 * What needs no browser is held by the unit tests (tests/unit/qareen-*). Here is what only a browser
 * and a built app can show: the pages the router keeps, Back, a page that is not alive yet, the
 * phone's clock and its signal, the browser's own rule about the location, both scripts on a phone.
 *
 * Each story has a salesman of its own, so none meets what another one left behind. Four things to
 * keep in a new one:
 *   - a page needs a moment until it is alive. Before that it posts its plain forms and hears nothing
 *     else: wait for alive() before you tap, move the clock or send the page away;
 *   - let the engine have a question before the clock jumps: the send has a time limit of its own;
 *   - back() gives the page its real visibility again. A fixed "visible" would make it take its own
 *     end, when a document is loaded, for a return;
 *   - while a call is held, do not wait for a quiet network: the page gives that call up first.
 *
 *   RUN_LAUNCH_E2E=1 node scripts/qa/run-with-env.mjs playwright test -c playwright.launch.config.ts --project=qareen
 */
import { AxeBuilder } from '@axe-core/playwright';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  BASE_URL,
  OMAN_TODAY,
  PORT,
  RUN_OMAN_DATE,
  clearSecretFields,
  contextAs,
  createWorld,
  db,
  expectNoSideScroll,
  fillSecret,
  hitTest,
  installLaunchHooks,
  mintSessionCookie,
  notRunHere,
  planQareen,
  requireLaunchEnv,
  seedPhotoRows,
  seenByQareen,
  type FixtureUser,
  type World,
} from './support';
import { WCAG_TAGS, settle } from './support/a11y-helpers';
import {
  R2_HOST,
  photoSlot,
  pickFile,
  pngFile,
  retakeOf,
  settled,
  tabBar,
} from './support/salesman-phone-helpers';
import { runOutSignIn } from './support/sign-in-limit-helpers';
import { temixCodeFor } from './support/temix-codes';
import {
  branchSection,
  gpsButton,
  gpsChip,
  submitButton,
  submittedEditOn,
  waitHydrated,
} from './support/update-flow-helpers';

const DAY_URL = /\/qareen$/;
const CHAT_URL = /\/qareen\/chat$/;
const LOGIN_URL = /\/login(\?|$)/;

// ── the stand-in's words ─────────────────────────────────────────────────────

const HELLO = { en: 'Hello, Salim.', ar: 'أهلاً يا سالم.' };
/** The first of the three one-tap questions, on his day and over the box of the chat. */
const TAP = { en: 'Fixture tap one', ar: 'سؤال أول' };
const NOTE = 'Bring the rack key.';
const ARABIC_NOTE = 'يريد عرض سعر للثلاجة.';
const ROUTE_SHOPS = 'Fixture shops of the route';
const NEAR_SHOPS = 'Fixture shops nearby';
const ANSWER = 'Fixture answer.';
/** Any figure and two of the cards: none of it may stand on a page that is no longer today's. */
const A_DAY = /OMR|Fixture standing|Fixture plan/;

// ── the app's words (lib/qareen/i18n.ts), as he reads them ───────────────────

const ARABIC = 'العربية';
const WRITING = 'Qareen is writing…';
const GETTING = 'Getting your day ready…';
const UNREACHABLE = 'Qareen cannot be reached just now';
const NOT_READY = 'Your page for today is not ready yet';
const NOT_SENT = 'Could not send. Your words are still in the box — try again.';
const LAST_NOT_SENT = 'Your last question was not sent.';
const SIGN_IN_ENDED = 'Your sign-in has ended. Sign in again.';
const NO_SIGNAL = 'No signal. Try again when you have signal.';
const USE_LOCATION = 'Use my location';
const LOCATION_NOTICE =
  'Qareen uses your location to find shops near you. Your positions today are kept for 90 days and BI can see them.';
const LOCATION_OFF = 'Location is off — showing the shops suggested for your route.';
const TO_UPDATE_TODAY = "Customer data to update on today's plan";
const TO_UPDATE_NEAR = 'Customer data to update near you';
const ALL_FOR_TODAY = 'That is all for today — I am back with your next page.';

const QUESTION = 'How much does Blue Door owe?';
/** The engine goes on writing until the story says so: more polls than a story can wait for. */
const NO_ANSWER_YET = { pendingPolls: 1_000_000 };
const ANSWER_NOW = { pendingPolls: 0 };

/** Ten in the morning in Oman, today: a story that moves the clock never meets midnight by chance. */
const TEN = Date.parse(`${RUN_OMAN_DATE}T10:00:00+04:00`);
const ONE_DAY = 24 * 60 * 60 * 1000;

// ── his phone ────────────────────────────────────────────────────────────────

type Phone = {
  ctx: BrowserContext;
  page: Page;
  /**
   * What the page asked this app's server for, in order: "load /qareen" (a whole document), "draw
   * /qareen" (the router), "action /qareen", "call /api/qareen/done". Without files, and without
   * what Next fetches ahead for a link.
   */
  asked: string[];
};
/** Addresses outside this app that a browser of these stories asked for; the engine's is one. */
const strangers: string[] = [];
function watchStrangers(ctx: BrowserContext): BrowserContext {
  return ctx.on('request', (r) => {
    const { protocol, origin } = new URL(r.url());
    if (/^https?:$/.test(protocol) && origin !== BASE_URL) strangers.push(origin);
  });
}

/**
 * `location`: allowed for the CRM's own forms, as on every phone here, unless a story says otherwise.
 * `moves`: cards rise and the page glides to a card. Off unless a story is about it: a picture and a
 * colour are taken from what stands, not from a card half in.
 */
async function phone(
  browser: Browser,
  user: FixtureUser,
  o: {
    width?: number;
    clock?: number;
    location?: 'refused' | 'never asked';
    /** What this app's server says: is it between six in the morning and eight in the evening? */
    locationHour?: boolean;
    moves?: boolean;
  } = {}
): Promise<Phone> {
  const ctx = await contextAs(browser, user, {
    device: 'phone',
    geolocation: o.location === 'refused' ? null : undefined,
    extra: {
      viewport: { width: o.width ?? 390, height: 844 },
      reducedMotion: o.moves ? 'no-preference' : 'reduce',
      // Nothing named: the browser says "prompt". An empty list would refuse.
      ...(o.location === 'never asked' ? { permissions: undefined } : {}),
    },
  });
  watchStrangers(ctx);
  const page = await ctx.newPage();
  const asked: string[] = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    const h = r.headers();
    if (h['next-router-prefetch'] || h['next-router-segment-prefetch']) return;
    if (r.resourceType() === 'document') asked.push(`load ${pathname}`);
    else if (h['next-action']) asked.push(`action ${pathname}`);
    else if (h['rsc']) asked.push(`draw ${pathname}`);
    else if (pathname.startsWith('/api/')) asked.push(`call ${pathname}`);
  });
  if (o.clock !== undefined) await page.clock.install({ time: o.clock });
  // The server goes by its own clock, and these stories run at any hour.
  await page.route('**/api/qareen/here', async (route) => {
    // Asked from here it would get through without a signal too.
    const signal = await page.evaluate(() => navigator.onLine).catch(() => false);
    const response = signal ? await route.fetch().catch(() => null) : null;
    if (!response) return route.abort().catch(() => undefined);
    const said = (await response.json()) as { data?: { body?: { locationHour?: boolean } } };
    if (said.data?.body) said.data.body.locationHour = o.locationHour ?? true;
    await route.fulfill({ response, json: said }).catch(() => undefined);
  });
  return { ctx, page, asked };
}
const loads = (asked: string[]) => asked.filter((a) => a.startsWith('load '));
const times = (asked: string[], what: string) => asked.filter((a) => a === what).length;

const button = (page: Page, name: string): Locator =>
  page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string): Locator => page.getByRole('link', { name, exact: true });
const words = (page: Page, text: string): Locator => page.getByText(text, { exact: true });
const title = (page: Page, name: string): Locator =>
  page.getByRole('heading', { level: 2, name, exact: true });
/** A card of his day, by its title. */
const card = (page: Page, name: string): Locator =>
  page.locator('main section').filter({ has: title(page, name) });
const note = (page: Page, text: string): Locator =>
  page.getByRole('main').getByRole('listitem').filter({ hasText: text });
const log = (page: Page): Locator => page.getByRole('log');
/** The box of the chat: the only field on either page. */
const box = (page: Page): Locator => page.getByRole('main').getByRole('textbox');

/** The page is alive: its one-tap questions can be tapped. They stand on his day and in the chat. */
const alive = (page: Page, lang: 'en' | 'ar' = 'en') =>
  expect(button(page, TAP[lang]), 'the page is alive').toBeEnabled();
async function openDay(page: Page): Promise<void> {
  await page.goto('/qareen');
  await alive(page);
}
async function openChat(page: Page): Promise<void> {
  await page.goto('/qareen/chat');
  await alive(page);
}
/** From his day by the link, as he goes: the router draws the chat, no document is loaded. */
async function goToChat(page: Page): Promise<void> {
  await link(page, 'Ask Qareen').first().click();
  await expect(page).toHaveURL(CHAT_URL);
}
async function goBackToDay(page: Page): Promise<void> {
  await link(page, 'Back to my day').click();
  await expect(words(page, HELLO.en)).toBeVisible();
}
async function send(page: Page, text: string): Promise<void> {
  await box(page).fill(text);
  await button(page, 'Send').click();
}

/** Another app comes to the front, or the phone goes into his pocket. */
const away = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
const back = (page: Page) =>
  page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
  });
/** The phone's own clock jumps ahead, as while the phone sleeps: no timer runs meanwhile. */
async function later(page: Page, ms: number): Promise<void> {
  const now = await page.evaluate(() => Date.now());
  await page.clock.setSystemTime(now + ms);
}

/** Calls of this kind wait in the phone, as on a weak signal, until the story lets them go. */
async function hold(page: Page, op: string): Promise<() => void> {
  let letGo = () => {};
  const go = new Promise<void>((resolve) => (letGo = resolve));
  await page.route(`**/api/qareen/${op}`, async (route) => {
    await go;
    // The page may have given up on it meanwhile.
    await route.fallback().catch(() => undefined);
  });
  return letGo;
}

/** Each time a page here asks the phone where it is. The browser itself tells nobody. */
async function watchPlace(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.exposeFunction('__whereAmI', () => void asked.push(new URL(page.url()).pathname));
  await page.addInitScript(() => {
    const tell = window as unknown as { __whereAmI: () => void };
    const real = Geolocation.prototype.getCurrentPosition;
    Geolocation.prototype.getCurrentPosition = function (...how) {
      tell.__whereAmI();
      return real.apply(this, how);
    };
  });
  return asked;
}
/** Signs in on the sign-in page that stands there: no address is opened, so Back leads on from it. */
async function signInHere(page: Page, user: FixtureUser): Promise<void> {
  await page.locator('form[data-hydrated="1"]').waitFor();
  await page.getByLabel('Username').fill(user.username);
  await fillSecret(page.getByLabel('Password'), user.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(LOGIN_URL);
  await clearSecretFields(page);
}

// ── what the engine saw ──────────────────────────────────────────────────────

/** Whom the stand-in knows the morning job by: its three calls are about nobody. */
const MORNING = { id: '?' };
/** Everything the engine was asked for him, as "GET /me/day?lang=en". */
const callsFor = async (user: FixtureUser): Promise<string[]> =>
  (await seenByQareen(user)).seen.map((s) => `${s.method} ${s.path.replace('/api/v1/qareen', '')}`);
const aboutPlaces = (calls: string[]) => calls.filter((c) => /location|nearby/.test(c));
/** The questions that reached it, each as the app sent it. */
const questionsFrom = async (user: FixtureUser) =>
  (await seenByQareen(user)).seen
    .filter((s) => s.method === 'POST' && s.path.endsWith('/me/chat'))
    .map((s) => JSON.parse(s.body) as { requestId: string; text?: string; quick?: string });
async function expectAskedOnce(user: FixtureUser, question: string): Promise<void> {
  const sent = (await questionsFrom(user)).map((q) => q.text);
  const turns = (await seenByQareen(user)).turns.map((t) => t.question);
  expect(sent, 'sent once').toEqual([question]);
  expect(turns, 'one turn').toEqual([question]);
}

// ── the look ─────────────────────────────────────────────────────────────────

/**
 * What does not fit a phone: an element past an edge, something to tap under 44 px, a text under
 * 12 px. Both edges are looked at: in Arabic a page that is too wide is cut off at the left, and
 * every measure of a side scroll says 0. A strip he can move sideways may be longer than the screen.
 */
async function misfits(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const edge = document.documentElement.clientWidth;
    const inStrip = (e: Element) => {
      for (let p = e.parentElement; p; p = p.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(p).overflowX)) return true;
      }
      return false;
    };
    const out: string[] = [];
    for (const e of document.querySelectorAll('main, main *')) {
      if (e.closest('svg, .sr-only') || e.getClientRects().length === 0) continue;
      const { left, right, width, height } = e.getBoundingClientRect();
      const text = (e.textContent ?? '').trim();
      const say = (what: string) => out.push(`${e.tagName} "${text.slice(0, 40)}": ${what}`);
      if ((left < -0.6 || right > edge + 0.6) && !inStrip(e)) {
        say(`from ${Math.round(left)} to ${Math.round(right)} px of ${edge}`);
      }
      if (e.matches('a, button, summary, textarea') && Math.min(width, height) < 43.5) {
        say(`${Math.round(width)} x ${Math.round(height)} px to tap`);
      }
      const size = parseFloat(getComputedStyle(e).fontSize);
      const written = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
      if (written && size < 11.9) say(`written in ${size} px`);
    }
    return out;
  });
}
/** Nothing out of place, and a picture for the pull request: his whole day, or the chat as it stands. */
async function expectFits(page: Page, what: string): Promise<void> {
  await expectNoSideScroll(page);
  expect(await misfits(page), what).toEqual([]);
  const path = test.info().outputPath(`${what}.png`);
  // In a picture of a whole page the tab bar would lie across the middle of it.
  const style = 'nav { position: static !important; }';
  await page.screenshot({ path, ...(DAY_URL.test(page.url()) ? { fullPage: true, style } : {}) });
  await test.info().attach(what, { path, contentType: 'image/png' });
}
/** The rules of WCAG 2.1, A and AA, over the whole screen, the CRM's own bars included. */
async function expectAccessible(page: Page, heading: string, what: string): Promise<void> {
  await settle(page, { heading });
  const { violations } = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  const found = violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`
  );
  expect(found, what).toEqual([]);
}

/** How far an element is from each edge of the screen, in px. */
const toEdges = (el: Locator) =>
  el.evaluate((e) => {
    const { left, right } = e.getBoundingClientRect();
    return { left, right: document.documentElement.clientWidth - right };
  });
/** The same of the letters in it: a block is as wide as its line, wherever they stand on it. */
const lettersToEdges = (el: Locator) =>
  el.evaluate((e) => {
    const letters = document.createRange();
    letters.selectNodeContents(e);
    const { left, right } = letters.getBoundingClientRect();
    return { left, right: document.documentElement.clientWidth - right };
  });
/** The bubble around a text of the chat: the box with the round corners, not what lies in it. */
const bubbleOf = (text: Locator) =>
  text.locator('xpath=ancestor-or-self::div[contains(@class, "rounded-2xl")][1]');

// ═════════════════════════════════════════════════════════════════════════════

test.describe('Qareen, with an engine', { tag: ['@qareen'] }, () => {
  requireLaunchEnv();
  installLaunchHooks();
  // Independent stories (not serial): one failing does not skip the others.

  let world: World;

  test.beforeAll(async () => {
    test.setTimeout(300_000);
    world = await createWorld('qar', {
      regions: [{ key: 'R1' }],
      users: [{ key: 'M1', role: 'MANAGER', regions: ['R1'] }],
    });
  });
  // In every story: the browser talks to this app and to nobody else.
  test.afterEach(() => {
    expect(strangers.splice(0), 'addresses outside this app that a browser asked for').toEqual([]);
  });
  test.afterAll(async () => {
    test.setTimeout(300_000);
    await world?.cleanup();
  });

  /** A salesman with a route of his own, for one story: the stand-in knows him by his id. */
  async function salesman(key: string): Promise<FixtureUser> {
    await world.addRoute({ key, region: 'R1' });
    return world.addUser({ key, role: 'SALESMAN', route: key, supervisor: 'M1' });
  }

  // ── 1. His day ──────────────────────────────────────────────────────────────

  test('the app still opens on Today; Qareen is the first of five tabs and opens his day, and before that its engine is asked for nothing', async ({
    browser,
  }) => {
    const user = await salesman('TABS');
    const { page } = await phone(browser, user);
    await page.goto('/');
    await expect(page).toHaveURL(/\/today(\?|$)/);
    await settle(page, { heading: 'Good day, Salim' });
    const tabs = tabBar(page).getByRole('link');
    await expect(tabs).toHaveText(['Qareen', 'Today', 'Customers', 'Work', 'Me']);
    const tops = await tabs.evaluateAll((all) => all.map((a) => a.getBoundingClientRect().top));
    expect(new Set(tops).size, 'five tabs in one row').toBe(1);
    expect(await callsFor(user), 'the tab in sight asks the engine for nothing').toEqual([]);

    await tabs.first().click();
    await expect(page).toHaveURL(DAY_URL);
    await expect(words(page, HELLO.en)).toBeVisible();
    await expect(tabs.first(), 'the tab he is on is lit').toHaveClass(/text-brand-700/);
    await expect(tabs.nth(1), 'and no other').not.toHaveClass(/text-brand-700/);
  });

  test('his day stands as the engine sent it: each card in its order, an unknown one too, the bars of his class, a link only for a real map address, and nothing the cards leave out', async ({
    browser,
  }) => {
    const user = await salesman('DAY');
    const { page } = await phone(browser, user);
    const sent = await (await page.goto('/qareen'))!.text();
    await alive(page);
    await settled(page);
    expect(await callsFor(user), 'one call for all of it, and none for the links on it').toEqual([
      'GET /me/day?lang=en',
    ]);

    await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText([
      'Two steps',
      'Fixture standing',
      'Fixture class',
      'Fixture plan',
      'A new card',
      'Fixture dues',
      ROUTE_SHOPS,
    ]);
    await expect(card(page, 'A new card')).toContainText('Drawn like the others.');

    // Each bar is as long as the percentage printed beside it says.
    const colleagues = card(page, 'Fixture class').getByRole('listitem');
    await expect(colleagues).toContainText(['71%', '50%']);
    const lengths = await colleagues.locator('[aria-hidden="true"] > div').evaluateAll((bars) =>
      bars.map((bar) => {
        const whole = bar.parentElement!.getBoundingClientRect().width;
        return Math.round((100 * bar.getBoundingClientRect().width) / whole);
      })
    );
    expect(lengths).toEqual([71, 50]);

    // Three shops: two with a real address on the map, one with another site's.
    const shops = card(page, ROUTE_SHOPS);
    await expect(shops.getByRole('listitem')).toHaveCount(3);
    const links = await shops
      .getByRole('link')
      .evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute('href')]));
    expect(links).toEqual([
      ['Open in Maps', 'https://www.google.com/maps/search/?api=1&query=20.5,57.5'],
      ['Open in Maps', 'https://www.google.com/maps/search/?api=1&query=20.6,57.6'],
    ]);

    // Raw measures and colleagues' names lie beside the cards: not sent to him, not in the page.
    for (const html of [sent, await page.content()]) {
      expect(html).toContain('Fixture class');
      expect(html).not.toContain('RAW-');
    }
  });

  test('one label of his plan leaves the shops that carry it, those under "Show all" too; the same label again brings all of them back', async ({
    browser,
  }) => {
    const { page } = await phone(browser, await salesman('PLAN'));
    await openDay(page);
    const plan = card(page, 'Fixture plan');
    const shops = plan.getByRole('listitem');
    const showAll = plan.getByText('Show all 12', { exact: true });
    const labels = plan
      .getByRole('group', { name: 'Fixture plan', exact: true })
      .getByRole('button');
    await expect(labels).toHaveText([
      /^twelve shops$/,
      /^waiting\s*8$/,
      /^visited\s*4$/,
      /^ask the office\s*1$/,
    ]);
    await expect(shops).toHaveCount(10);

    const visited = labels.nth(2);
    await visited.click();
    await expect(visited).toHaveAttribute('aria-pressed', 'true');
    await expect(shops).toHaveCount(4);
    await expect(shops.filter({ hasText: 'visited' })).toHaveCount(4);
    await expect(plan.getByText('Fixture Shop 11', { exact: true })).toBeVisible();
    await expect(showAll).toBeHidden();

    await visited.click();
    await expect(shops).toHaveCount(10);
    await showAll.click();
    await expect(shops).toHaveCount(12);
  });

  test('Done takes its note away at once and the page is not drawn again; coming back from the chat, and after a reload, the note is still gone', async ({
    browser,
  }) => {
    const { page, asked } = await phone(browser, await salesman('NOTE'));
    await openDay(page);
    asked.length = 0;
    await note(page, NOTE).getByRole('button', { name: 'Done', exact: true }).click();
    await expect(note(page, NOTE)).toHaveCount(0);
    await expect(
      page.getByRole('heading', { level: 3, name: 'You told me:', exact: true }),
      'the focus is not lost with the button'
    ).toBeFocused();
    await goToChat(page);
    expect(
      asked.filter((a) => !a.endsWith(' /qareen/chat')),
      'one call; his day was not drawn again'
    ).toEqual(['call /api/qareen/done']);

    // The router still has the page as it came, with both notes. He is not left with that copy.
    await goBackToDay(page);
    await expect(note(page, ARABIC_NOTE)).toBeVisible();
    await expect(note(page, NOTE)).toHaveCount(0);
    await page.reload();
    await expect(note(page, ARABIC_NOTE)).toBeVisible();
    await expect(note(page, NOTE)).toHaveCount(0);
  });

  for (const [how, moves] of [
    ['the page glides there', true],
    ['on a phone told not to move things it jumps', false],
  ] as const) {
    test(`a chip brings its card up (${how}); then a round button stands over the tab bar, goes at the end of the page, and leads to the chat`, async ({
      browser,
    }) => {
      const { page } = await phone(browser, await salesman(moves ? 'GLIDES' : 'JUMPS'), { moves });
      await openDay(page);
      const ways = link(page, 'Ask Qareen');
      await expect(ways, 'the big button alone: he has not gone past it').toHaveCount(1);

      const chip = page.getByRole('link', { name: /^Fixture plan/ });
      await expect(title(page, 'Fixture plan')).not.toBeInViewport();
      await chip.click();
      await expect(card(page, 'Fixture plan')).toBeFocused();
      await expect(chip).toHaveAttribute('aria-current', 'true');
      await expect
        .poll(() => hitTest(page, title(page, 'Fixture plan')), {
          message: 'its title is in sight, not under the chips',
        })
        .toBe(true);

      await expect(ways).toHaveCount(2);
      expect(await hitTest(page, ways.last()), 'nothing lies over the round button').toBe(true);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect(ways, 'it does not lie over the last lines').toHaveCount(1);
      await chip.click();
      await expect(ways).toHaveCount(2);
      await ways.last().click();
      await expect(page).toHaveURL(CHAT_URL);
      await expect(box(page)).toBeVisible();
    });
  }

  // ── 2. Arabic, and a page that is not alive yet ─────────────────────────────

  test('Arabic reads from right to left, after a reload too; the CRM around it stays English', async ({
    browser,
  }) => {
    const { page } = await phone(browser, await salesman('AR'));
    await openDay(page);
    const main = page.getByRole('main');
    await expect(main).toHaveCSS('direction', 'ltr');
    await button(page, ARABIC).click();
    for (const when of ['after the tap', 'after a reload']) {
      if (when === 'after a reload') await page.reload();
      await expect(words(page, HELLO.ar), when).toBeVisible();
      await expect(main, when).toHaveAttribute('lang', 'ar');
      await expect(main, when).toHaveCSS('direction', 'rtl');
      await expect(button(page, ARABIC), when).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('html'), when).toHaveAttribute('lang', 'en');
      await expect(tabBar(page), when).toHaveCSS('direction', 'ltr');
      await expect(tabBar(page).getByRole('link').nth(1), when).toHaveText('Today');
    }
  });

  test('before the page is alive "Show all", Done and the language work already; what needs the script is switched off, not silent', async ({
    browser,
  }) => {
    const user = await salesman('EARLY');
    const { page } = await phone(browser, user);
    // The scripts never arrive. Not JavaScript off: the page comes hidden, and a line in it shows it.
    await page.route('**/_next/static/**', (route) =>
      route.request().resourceType() === 'script' ? route.abort() : route.continue()
    );
    await page.goto('/qareen');
    await expect(words(page, HELLO.en)).toBeVisible();
    const plan = card(page, 'Fixture plan');
    for (const name of ['Fixture tap one', 'Fixture tap two', 'Fixture tap three', USE_LOCATION]) {
      await expect(button(page, name)).toBeDisabled();
    }
    const labels = plan.getByRole('group').getByRole('button');
    await expect(labels).toHaveCount(4);
    for (const label of await labels.all()) await expect(label).toBeDisabled();

    await plan.getByText('Show all 12', { exact: true }).click();
    await expect(plan.getByRole('listitem')).toHaveCount(12);

    await note(page, NOTE).getByRole('button', { name: 'Done', exact: true }).click();
    // The page has come back from the server with the other note alone.
    await expect(button(page, 'Done')).toHaveCount(1);
    await expect(note(page, ARABIC_NOTE)).toBeVisible();
    expect(await callsFor(user)).toContain('POST /me/notes/71/done');

    await button(page, ARABIC).click();
    await expect(words(page, HELLO.ar)).toBeVisible();
    await expect(page.getByRole('main')).toHaveCSS('direction', 'rtl');
  });

  test('in the chat the language changes in its place: his words stay in the box, the one-tap questions come in it, and his day is Arabic too', async ({
    browser,
  }) => {
    const { page, asked } = await phone(browser, await salesman('ARCHAT'));
    await openDay(page);
    await goToChat(page);
    await box(page).fill('my own words');
    await alive(page);
    await button(page, ARABIC).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'اسأل قرين', exact: true })
    ).toBeVisible();
    await alive(page, 'ar');
    await expect(box(page)).toHaveValue('my own words');

    // The router has kept his day in English. He is not left with that copy.
    await link(page, 'العودة إلى يومي').click();
    await expect(words(page, HELLO.ar)).toBeVisible();
    expect(loads(asked), 'no document was loaded for any of it').toEqual(['load /qareen']);
  });

  // ── 3. The look ─────────────────────────────────────────────────────────────

  test('his day and the chat keep the accessibility rules, in English and in Arabic', async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    const { page } = await phone(browser, await salesman('AXE'));
    await openChat(page);
    await send(page, QUESTION);
    await expect(words(page, ANSWER)).toBeVisible();
    await alive(page);
    await expectAccessible(page, 'Ask Qareen', 'the chat in English');
    await button(page, ARABIC).click();
    await alive(page, 'ar');
    await expectAccessible(page, 'اسأل قرين', 'the chat in Arabic');
    await page.goto('/qareen');
    await alive(page, 'ar');
    await expectAccessible(page, 'Qareen · قرين', 'his day in Arabic');
    await button(page, 'English').click();
    await alive(page);
    await expectAccessible(page, 'Qareen · قرين', 'his day in English');
  });

  for (const width of [360, 390, 430]) {
    test(`at ${width} px nothing passes an edge and nothing is too small to tap or to read: his day and the chat, English and Arabic`, async ({
      browser,
    }) => {
      test.setTimeout(240_000);
      const { page } = await phone(browser, await salesman(`W${width}`), { width });
      await openChat(page);
      // A word without a place to break it, and a question that reads from the right.
      const questions = [`Where is ${'xyz'.repeat(30)}?`, 'كم بعت هذا الأسبوع؟'];
      for (const [i, question] of questions.entries()) {
        await send(page, question);
        await expect(words(page, ANSWER)).toHaveCount(i + 1);
        await alive(page);
      }
      await expectFits(page, `chat-en-${width}`);
      await button(page, ARABIC).click();
      await alive(page, 'ar');
      await expectFits(page, `chat-ar-${width}`);
      await page.goto('/qareen');
      await alive(page, 'ar');
      await expectFits(page, `day-ar-${width}`);
      await button(page, 'English').click();
      await alive(page);
      await expectFits(page, `day-en-${width}`);
    });
  }

  // ── 4. The chat ─────────────────────────────────────────────────────────────

  test('he asks: his words stand there while Qareen writes, then the answer with its green line, and the box is empty and free', async ({
    browser,
  }) => {
    const user = await salesman('ASK');
    await planQareen(user, NO_ANSWER_YET);
    const { page } = await phone(browser, user);
    await openChat(page);
    await send(page, QUESTION);
    await expect(log(page).getByText(QUESTION)).toBeVisible();
    await expect(log(page).getByText(WRITING)).toBeVisible();
    await expect(box(page), 'no box while he waits').toHaveCount(0);

    await planQareen(user, ANSWER_NOW);
    await expect(log(page).getByText(ANSWER, { exact: true })).toBeVisible();
    await expect(log(page).getByText(WRITING)).toHaveCount(0);
    const saved = log(page).getByText('✓ Saved: a fixture note', { exact: true });
    await expect(saved).toHaveClass(/bg-emerald-50/);
    await expect(box(page)).toHaveValue('');
    await expect(box(page)).toBeEnabled();
    await expectAskedOnce(user, QUESTION);
  });

  test('the reply to his send is lost, but his question had arrived: its answer comes all the same, and nothing asks him to send it again', async ({
    browser,
  }) => {
    const user = await salesman('LOST');
    await planQareen(user, { loseNextReply: true });
    const { page } = await phone(browser, user);
    await openChat(page);
    await send(page, QUESTION);
    await expect(words(page, ANSWER)).toBeVisible();
    await expect(words(page, NOT_SENT)).toHaveCount(0);
    await expect(box(page)).toHaveValue('');
    await expectAskedOnce(user, QUESTION);
  });

  test('after 40 seconds the chat stops waiting and says so; one tap looks again and brings the answer', async ({
    browser,
  }) => {
    const user = await salesman('SLOW');
    await planQareen(user, NO_ANSWER_YET);
    const { page, asked } = await phone(browser, user, { clock: TEN });
    const polls = () => times(asked, 'call /api/qareen/poll');
    await openChat(page);
    await send(page, QUESTION);
    // The engine has it and the chat waits for it. Only now may the clock jump.
    await expect.poll(polls).toBeGreaterThan(0);
    await page.clock.fastForward(41_000);
    const lookAgain = button(page, 'Tap to check again');
    await expect(lookAgain).toBeVisible();
    await expect(box(page)).toHaveCount(0);

    const before = polls();
    await page.clock.fastForward(30_000);
    await planQareen(user, ANSWER_NOW);
    await lookAgain.click();
    await expect(words(page, ANSWER)).toBeVisible();
    await expect(box(page)).toBeVisible();
    expect(polls() - before, 'his tap looked, and nothing went on by itself').toBe(1);
    await expectAskedOnce(user, QUESTION);
  });

  test('a one-tap question on his day opens the chat with its answer; while an earlier one is being answered he stays on his day and is told', async ({
    browser,
  }) => {
    const user = await salesman('TAP');
    const { page } = await phone(browser, user);
    await openDay(page);
    await button(page, TAP.en).click();
    await expect(page).toHaveURL(CHAT_URL);
    await expect(log(page).getByText(TAP.en)).toBeVisible();
    await expect(words(page, ANSWER)).toBeVisible();
    // Asked by its id: what is written on the button stays on the phone.
    const [sent] = await questionsFrom(user);
    expect(sent).toMatchObject({ quick: 'what_first' });
    expect(JSON.stringify(sent)).not.toContain(TAP.en);

    await goBackToDay(page);
    await planQareen(user, { outcomes: ['busy'] });
    await alive(page);
    await button(page, TAP.en).click();
    await expect(
      words(page, 'I am still answering your last question — a moment, please.')
    ).toBeVisible();
    await expect(page).toHaveURL(DAY_URL);
    expect((await seenByQareen(user)).turns, 'the second one was not asked').toHaveLength(1);
  });

  test('when his questions of today are used up the chat says so, and the box is gone', async ({
    browser,
  }) => {
    const user = await salesman('LIMIT');
    await planQareen(user, { outcomes: ['limited'] });
    const { page } = await phone(browser, user);
    await openChat(page);
    await send(page, QUESTION);
    await expect(words(page, ALL_FOR_TODAY)).toBeVisible();
    await expect(words(page, LAST_NOT_SENT)).toBeVisible();
    await expect(box(page)).toHaveCount(0);
    await expect(button(page, TAP.en)).toHaveCount(0);
  });

  test('he leaves the chat while Qareen writes and comes back, with Back and by the link: his question stands there each time, asked once, and then its answer', async ({
    browser,
  }) => {
    const user = await salesman('AWAY');
    await planQareen(user, NO_ANSWER_YET);
    const { page } = await phone(browser, user);
    const stillThere = async (how: string) => {
      await expect(log(page).getByText(QUESTION), how).toBeVisible();
      await expect(log(page).getByText(WRITING), how).toBeVisible();
      await expect(box(page), `${how}: he cannot ask it a second time`).toHaveCount(0);
    };
    await openDay(page);
    await goToChat(page);
    await expect(box(page)).toBeVisible();
    await alive(page);
    await send(page, QUESTION);
    await expect.poll(async () => (await seenByQareen(user)).turns.length).toBe(1);
    await stillThere('before he leaves');

    // Both ways the router hands him the chat as it kept it: from before his question.
    await link(page, 'Today').click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Good day, Salim', exact: true })
    ).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(CHAT_URL);
    await stillThere('with Back');
    // By the link for 30 seconds, unless his day is drawn anew in between: here it has to wait.
    const letGo = await hold(page, 'here');
    await goBackToDay(page);
    await goToChat(page);
    await stillThere('by the link');
    letGo();

    await planQareen(user, ANSWER_NOW);
    await expect(words(page, ANSWER)).toBeVisible();
    await expect(box(page)).toBeEnabled();
    await expectAskedOnce(user, QUESTION);
  });

  test('he leaves before his question has even gone out, and comes back: nothing can be sent until the chat knows what became of it', async ({
    browser,
  }) => {
    const user = await salesman('ATONCE');
    await planQareen(user, NO_ANSWER_YET);
    const { page } = await phone(browser, user);
    await openDay(page);
    await goToChat(page);
    await expect(box(page)).toBeVisible();
    await alive(page);
    const letGo = await hold(page, 'ask');
    await send(page, QUESTION);
    await goBackToDay(page);
    await goToChat(page);
    await expect(box(page)).toBeDisabled();
    await expect(button(page, 'Send')).toBeDisabled();

    letGo();
    await expect(log(page).getByText(QUESTION)).toBeVisible();
    await expect(log(page).getByText(WRITING)).toBeVisible();
    await expectAskedOnce(user, QUESTION);
  });

  test('while the engine is slow each page says its own line, in both languages: his day is being got ready, the chat is not', async ({
    browser,
  }) => {
    const user = await salesman('LOAD');
    await planQareen(user, { delayMs: 3_000 });
    const { page } = await phone(browser, user);
    await page.goto('/today');
    await settle(page, { heading: 'Good day, Salim' });
    await link(page, 'Qareen').click();
    const says = page.getByRole('main').getByRole('status');
    await expect(says).toContainText(GETTING);
    await expect(says).toContainText('جارٍ تجهيز يومك…');
    await alive(page);

    await goToChat(page);
    await expect(says).toContainText('Ask Qareen');
    await expect(says).toContainText('اسأل قرين');
    await expect(page.getByText(GETTING)).toHaveCount(0);
    await expect(box(page)).toBeVisible();
  });

  // ── 5. When there is no day ─────────────────────────────────────────────────

  test('his page is not ready: he reads why, has his notes and no figure, and can read the chat but not write; back after a minute, the page has come', async ({
    browser,
  }) => {
    const user = await salesman('NOTYET');
    await planQareen(user, { status: 'not_ready' });
    const { page, asked } = await phone(browser, user, { clock: TEN });
    await page.goto('/qareen/chat');
    await expect(words(page, "You can ask again once today's page is ready.")).toBeVisible();
    await expect(words(page, 'Your chats of the last 30 days are shown here.')).toBeVisible();
    await expect(box(page)).toHaveCount(0);

    asked.length = 0;
    await page.goto('/qareen');
    await expect(title(page, NOT_READY)).toBeVisible();
    await expect(note(page, NOTE)).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(A_DAY);
    // Here this button waits for the script: enabled, the page is alive.
    await expect(button(page, USE_LOCATION)).toBeEnabled();

    await away(page);
    await later(page, 30_000);
    await back(page);
    await planQareen(user, { status: 'ready' });
    await away(page);
    await later(page, 65_000);
    await back(page);
    await expect(words(page, HELLO.en)).toBeVisible();
    expect(times(asked, 'call /api/qareen/here'), 'after 30 seconds nobody looked').toBe(1);
    expect(loads(asked), 'the page came in its place').toEqual(['load /qareen']);
  });

  test('the engine is down: Qareen says so, Today and Customers do not notice and never ask it, and "Try again" brings his day once it is back', async ({
    browser,
  }) => {
    const user = await salesman('DOWN');
    const shop = await world.addCustomer({
      key: 'DUE',
      phone: true,
      branches: [{ key: 'S', route: 'DOWN', day: 'TODAY' }],
    });
    await planQareen(user, { down: true });
    const { page, asked } = await phone(browser, user);
    const again = button(page, 'Try again');
    await page.goto('/qareen');
    await expect(title(page, UNREACHABLE)).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(A_DAY);

    const before = await callsFor(user);
    for (const [path, heading] of [
      ['/today', 'Good day, Salim'],
      ['/customers', 'Customers'],
    ] as const) {
      await page.goto(path);
      await settle(page, { heading });
      await expect(page.getByText(shop.legalName).first(), path).toBeVisible();
    }
    expect(await callsFor(user), 'neither of them asked the engine').toEqual(before);

    await link(page, 'Qareen').click();
    await expect(title(page, UNREACHABLE)).toBeVisible();
    const looked = (await callsFor(user)).length;
    await again.click();
    await expect.poll(async () => (await callsFor(user)).length).toBe(looked + 1);
    await expect(again, 'still down: he may try once more').toBeEnabled();
    await expect(title(page, UNREACHABLE)).toBeVisible();
    asked.length = 0;
    await planQareen(user, { down: false });
    await again.click();
    await expect(words(page, HELLO.en)).toBeVisible();
    expect(loads(asked), 'in its place').toEqual([]);
  });

  // ── 6. Where he is ──────────────────────────────────────────────────────────

  test('his phone allows the location for the CRM’s forms, but Qareen gets it only after he pressed its own button: once then, once at each opening after, and not for another language', async ({
    browser,
  }) => {
    const user = await salesman('NEAR');
    const { page } = await phone(browser, user);
    const positions = async () => (await seenByQareen(user)).positions;
    await openDay(page);
    await settled(page);
    expect(aboutPlaces(await callsFor(user)), 'opening the page sends nothing').toEqual([]);
    const shops = card(page, ROUTE_SHOPS);
    await expect(shops.getByText(LOCATION_NOTICE, { exact: true })).toBeVisible();

    await shops.getByRole('button', { name: USE_LOCATION, exact: true }).click();
    await expect(title(page, NEAR_SHOPS)).toBeVisible();
    await expect(title(page, ROUTE_SHOPS), 'in the place of the morning’s list').toHaveCount(0);
    await expect(link(page, NEAR_SHOPS), 'and its chip says so').toBeVisible();
    expect(await positions()).toBe(1);

    await page.reload();
    await expect(title(page, NEAR_SHOPS)).toBeVisible();
    await expect(words(page, LOCATION_NOTICE), 'he can still read what it is for').toBeVisible();
    expect(await positions()).toBe(2);

    await button(page, ARABIC).click();
    await expect(title(page, 'محلات تجريبية على الخط')).toBeVisible();
    await expect.poll(() => callsFor(user)).toContain('GET /me/nearby?lang=ar');
    expect(await positions(), 'the list again, no new position').toBe(2);
  });

  test('late in the evening he opens his day: his phone is not asked by itself, though he agreed; when he presses the button it is. The Data Steward reads on /audit that he agreed, once, and nowhere where he was', async ({
    browser,
  }) => {
    const user = await salesman('EVENING');
    const { page } = await phone(browser, user, { locationHour: false });
    const whereAsked = await watchPlace(page);
    const near = async () => {
      await button(page, USE_LOCATION).click();
      await expect(title(page, NEAR_SHOPS)).toBeVisible();
    };
    await openDay(page);
    await near();
    await page.reload();
    await alive(page);
    await settled(page);
    await expect(title(page, ROUTE_SHOPS)).toBeVisible();
    expect([whereAsked.length, (await seenByQareen(user)).positions]).toEqual([1, 1]);
    await near();
    expect([whereAsked.length, (await seenByQareen(user)).positions]).toEqual([2, 2]);

    const rows = await db.auditLog.findMany({
      where: { entityType: 'User', entityId: user.id, action: 'UPDATE' },
      select: { actorId: true, reason: true, before: true, after: true },
    });
    expect(rows).toEqual([
      {
        actorId: user.id,
        reason: 'agreed to share the location of this phone with Qareen',
        before: { qareenLocation: false },
        after: { qareenLocation: true },
      },
    ]);
  });

  test('his phone was never asked for the location: nothing is asked for until he presses the button; he refuses, and reads that these are the shops of his route', async ({
    browser,
  }) => {
    const user = await salesman('NEVER');
    const { page } = await phone(browser, user, { location: 'never asked' });
    await openDay(page);
    await settled(page);
    const shops = card(page, ROUTE_SHOPS);
    const press = shops.getByRole('button', { name: USE_LOCATION, exact: true });
    await expect(shops.getByText(LOCATION_NOTICE, { exact: true })).toBeVisible();
    await expect(shops.getByText(LOCATION_OFF, { exact: true })).toHaveCount(0);
    expect(aboutPlaces(await callsFor(user))).toEqual([]);

    // Nobody answers the browser's question here, which this browser takes for a no.
    await press.click();
    await expect(shops.getByText(LOCATION_OFF, { exact: true })).toBeVisible();
    await expect(press, 'he may think better of it').toBeEnabled();
    expect(aboutPlaces(await callsFor(user))).toEqual(['GET /me/nearby?lang=en']);
  });

  test('his phone refuses the location: the shops of his route stand there with the reason, and no position is sent', async ({
    browser,
  }) => {
    const user = await salesman('NOGPS');
    const { page } = await phone(browser, user, { location: 'refused' });
    await openDay(page);
    const shops = card(page, ROUTE_SHOPS);
    await expect(shops.getByText(LOCATION_OFF, { exact: true })).toBeVisible();
    await expect(shops.getByText(LOCATION_NOTICE, { exact: true })).toBeVisible();
    await expect(shops.getByText('Blue Door Shop', { exact: true })).toBeVisible();
    await expect(shops.getByRole('button', { name: USE_LOCATION, exact: true })).toBeEnabled();
    await expect
      .poll(async () => aboutPlaces(await callsFor(user)))
      .toEqual(['GET /me/nearby?lang=en']);
  });

  test('he agreed, blocks the location later and allows it again for the CRM’s forms: Qareen gets no position until he presses its button once more', async ({
    browser,
  }) => {
    const user = await salesman('BLOCKS');
    const { ctx, page } = await phone(browser, user);
    const whereAsked = await watchPlace(page);
    const positions = async () => (await seenByQareen(user)).positions;
    const agreed = async () =>
      (await ctx.cookies()).some((c) => c.name === 'nmwc_qareen_loc' && c.value === user.id);
    await openDay(page);
    await button(page, USE_LOCATION).click();
    await expect(title(page, NEAR_SHOPS)).toBeVisible();
    expect(await agreed()).toBe(true);

    // An empty list refuses everything.
    await ctx.clearPermissions();
    await ctx.grantPermissions([]);
    await page.reload();
    await expect(words(page, LOCATION_OFF)).toBeVisible();
    await expect.poll(agreed, { message: 'his yes is taken back' }).toBe(false);

    await ctx.grantPermissions(['geolocation']);
    await openDay(page);
    await settled(page);
    await expect(title(page, ROUTE_SHOPS)).toBeVisible();
    expect([whereAsked.length, await positions()], 'nothing by itself').toEqual([1, 1]);
    await button(page, USE_LOCATION).click();
    await expect(title(page, NEAR_SHOPS)).toBeVisible();
    await page.reload();
    await expect(title(page, NEAR_SHOPS)).toBeVisible();
    expect([whereAsked.length, await positions()], 'he agreed again').toEqual([3, 3]);
  });

  test('on his day off there is no card about his location and nothing is asked for, though he pressed its button on a working day', async ({
    browser,
  }) => {
    const user = await salesman('OFF');
    const { page } = await phone(browser, user);
    await openDay(page);
    await button(page, USE_LOCATION).click();
    await expect(title(page, NEAR_SHOPS)).toBeVisible();

    await planQareen(user, { status: 'no_page_today' });
    const before = await callsFor(user);
    await page.goto('/qareen');
    await expect(title(page, 'No page today')).toBeVisible();
    await expect(words(page, 'Your next page is for Sun 10 Jan.')).toBeVisible();
    await settled(page);
    await expect(button(page, USE_LOCATION)).toHaveCount(0);
    await expect(words(page, LOCATION_NOTICE)).toHaveCount(0);
    expect((await callsFor(user)).slice(before.length)).toEqual(['GET /me/day?lang=en']);
  });

  // ── 7. Over night ───────────────────────────────────────────────────────────

  for (const [whose, days] of [
    ['the phone knows the date', 0],
    ['the phone is three days ahead', 3],
  ] as const) {
    test(`a page left open over night (${whose}): in the morning yesterday’s figures go before the server is even asked, then his day is loaded, once`, async ({
      browser,
    }) => {
      const { page, asked } = await phone(browser, await salesman(`NIGHT${days}`), {
        clock: TEN + days * ONE_DAY,
      });
      const looks = () => times(asked, 'call /api/qareen/here');
      await openDay(page);
      // A wrong date on the phone is a reason to ask which day it is, never one to load.
      const atOpening = days === 0 ? 0 : 1;
      await expect.poll(looks).toBe(atOpening);
      await away(page);
      await later(page, 5_000);
      await back(page);

      await away(page);
      await later(page, ONE_DAY);
      const letGo = await hold(page, 'here');
      await back(page);
      await expect(words(page, GETTING)).toBeVisible();
      await expect(page.getByRole('main')).not.toContainText(A_DAY);
      expect(loads(asked), 'nothing is loaded before there is an answer').toEqual(['load /qareen']);

      letGo();
      await alive(page);
      // Only the phone's clock was moved, so the new page asks once which day it is, and stays.
      await expect.poll(looks).toBeGreaterThanOrEqual(atOpening + 2);
      await away(page);
      await back(page);
      await settled(page);
      await card(page, 'Fixture plan').getByText('Show all 12', { exact: true }).click();
      await expect(card(page, 'Fixture plan').getByRole('listitem')).toHaveCount(12);
      expect(loads(asked).length, 'loaded once more, not in a circle').toBe(2);
      expect(looks(), 'once for the night, once by the new page').toBe(atOpening + 2);
    });
  }

  test('his day stays in front of him over midnight: a minute later yesterday’s figures go by themselves before the server is even asked, then his day is loaded, once, and no position goes out with it', async ({
    browser,
  }) => {
    const user = await salesman('MIDNIGHT');
    const { page, asked } = await phone(browser, user, {
      clock: Date.parse(`${RUN_OMAN_DATE}T23:58:00+04:00`),
      locationHour: false,
    });
    const whereAsked = await watchPlace(page);
    await openDay(page);
    await button(page, USE_LOCATION).click();
    await expect(title(page, NEAR_SHOPS)).toBeVisible();
    const letGo = await hold(page, 'here');
    await page.clock.fastForward(60_000);
    await expect(words(page, HELLO.en), 'a minute before midnight').toBeVisible();
    await page.clock.fastForward(150_000);
    await expect(words(page, GETTING)).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(A_DAY);
    expect(loads(asked)).toEqual(['load /qareen']);
    letGo();
    await alive(page);
    // Only the phone's clock was moved: the new page asks once which day it is, and stays.
    await expect.poll(() => times(asked, 'call /api/qareen/here')).toBe(2);
    await page.clock.fastForward(60 * 60_000);
    await settled(page);
    await expect(words(page, HELLO.en)).toBeVisible();
    expect(loads(asked), 'loaded once more, not in a circle').toHaveLength(2);
    // He agreed, but he did not open this page: it opened itself, and at midnight that is no hour
    // for his location.
    await expect(title(page, ROUTE_SHOPS)).toBeVisible();
    await expect(button(page, USE_LOCATION)).toBeEnabled();
    expect([whereAsked.length, (await seenByQareen(user)).positions]).toEqual([1, 1]);
  });

  test('he puts the phone away while his day is still being looked at again: in the morning yesterday’s figures go at once all the same, and his day is loaded, once', async ({
    browser,
  }) => {
    const { page, asked } = await phone(browser, await salesman('NIGHTHELD'), { clock: TEN });
    await openDay(page);
    // Back from the chat his day is a copy the router kept: the server is asked, and does not answer.
    await goToChat(page);
    const letGo = await hold(page, 'here');
    await goBackToDay(page);
    await expect.poll(() => times(asked, 'call /api/qareen/here')).toBe(1);
    await away(page);
    await later(page, ONE_DAY);
    await back(page);
    await expect(words(page, GETTING)).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(A_DAY);

    asked.length = 0;
    letGo();
    await alive(page);
    await settled(page);
    expect(loads(asked)).toEqual(['load /qareen']);
    expect(times(asked, 'draw /qareen'), 'the older answer draws nothing any more').toBe(0);
  });

  test('in the morning he taps Today before his day has been looked at again, and that page needs its time: he gets there, and his day is not loaded over it', async ({
    browser,
  }) => {
    const { page, asked } = await phone(browser, await salesman('NIGHTGONE'), { clock: TEN });
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    // Nothing of that page is there when he taps, not even what the router fetches ahead.
    await page.route(/\/today(\?|$)/, async (route) => {
      await arrived;
      await route.continue().catch(() => undefined);
    });
    await openDay(page);
    const letGo = await hold(page, 'here');
    await away(page);
    await later(page, ONE_DAY);
    await back(page);
    await expect(words(page, GETTING)).toBeVisible();
    await link(page, 'Today').click();
    const answer = page.waitForResponse('**/api/qareen/here');
    letGo();
    await (await answer).finished();
    arrive();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Good day, Salim', exact: true })
    ).toBeVisible();
    await settled(page);
    await expect(page).toHaveURL(/\/today$/);
    expect(loads(asked)).toEqual(['load /qareen']);
  });

  test('a page left open over night, and his sign-in has ended: the figures go, and he is at the sign-in page', async ({
    browser,
  }) => {
    const user = await salesman('NIGHTOUT');
    const { ctx, page } = await phone(browser, user, { clock: TEN });
    await openDay(page);
    await away(page);
    await runOutSignIn(ctx, user);
    await later(page, ONE_DAY);
    const letGo = await hold(page, 'here');
    await back(page);
    await expect(words(page, GETTING)).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(A_DAY);
    letGo();
    await expect(page).toHaveURL(LOGIN_URL);
  });

  test('a page left open over night, and no signal in the morning: no figure and no error page of the browser, but that there is no signal, and "Try again"', async ({
    browser,
  }) => {
    const { ctx, page, asked } = await phone(browser, await salesman('NOSIGNAL'), { clock: TEN });
    const looks = () => times(asked, 'call /api/qareen/here');
    await openDay(page);
    await away(page);
    await later(page, ONE_DAY);
    await ctx.setOffline(true);
    asked.length = 0;
    await back(page);
    await expect(title(page, NO_SIGNAL)).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(A_DAY);

    await button(page, 'Try again').click();
    await expect.poll(looks).toBe(2);
    await expect(title(page, NO_SIGNAL)).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(A_DAY);
    expect(loads(asked), 'nothing is loaded without a signal').toEqual([]);

    await ctx.setOffline(false);
    await button(page, 'Try again').click();
    await expect(words(page, HELLO.en)).toBeVisible();
    expect(loads(asked)).toEqual(['load /qareen']);
  });

  test('a chat left open over night, and his sign-in has ended: words in the box stay until he has seen why; with an empty box he is at the sign-in page at once', async ({
    browser,
  }) => {
    const user = await salesman('NIGHTCHAT');
    for (const text of ['half a question', '']) {
      const { ctx, page } = await phone(browser, user, { clock: TEN });
      await openChat(page);
      await box(page).fill(text);
      await away(page);
      await runOutSignIn(ctx, user);
      await later(page, ONE_DAY);
      await back(page);
      if (text !== '') {
        await expect(words(page, SIGN_IN_ENDED)).toBeVisible();
        await expect(box(page)).toHaveValue(text);
        await expect(page).toHaveURL(CHAT_URL);
        await button(page, 'Try again').click();
      }
      await expect(page, text || 'an empty box').toHaveURL(LOGIN_URL);
    }
  });

  test('drawn on one day and alive only on the next: his day and the chat look again once, nothing is loaded, and what he typed meanwhile stays and can be sent', async ({
    browser,
  }) => {
    const user = await salesman('LATE');
    for (const path of ['/qareen', '/qareen/chat']) {
      const inChat = path === '/qareen/chat';
      const { page, asked } = await phone(browser, user, { clock: TEN });
      let arrive = () => {};
      const arrived = new Promise<void>((resolve) => (arrive = resolve));
      await page.route('**/_next/static/**', async (route) => {
        if (route.request().resourceType() === 'script') await arrived;
        await route.continue();
      });
      await page.goto(path, { waitUntil: 'commit' });
      if (inChat) await box(page).fill(QUESTION);
      else await expect(words(page, HELLO.en)).toBeVisible();
      await later(page, ONE_DAY);
      arrive();
      await alive(page);
      await settled(page);
      const look = `call /api/qareen/${inChat ? 'page' : 'here'}`;
      expect(times(asked, look), `${path} is looked at again, once`).toBe(1);
      if (inChat) {
        await expect(box(page)).toHaveValue(QUESTION);
        await button(page, 'Send').click();
        await expect(words(page, ANSWER)).toBeVisible();
        await expectAskedOnce(user, QUESTION);
      }
      expect(loads(asked), path).toEqual([`load ${path}`]);
    }
  });

  // ── 8. Whose page it is ─────────────────────────────────────────────────────

  test('another man has signed in on this phone: Send on the first man’s chat asks nothing for either, and the second man’s chat stands there without the first one’s words', async ({
    browser,
  }) => {
    const first = await salesman('FIRSTC');
    const second = await salesman('SECONDC');
    // Only the second man's chat says how many are left.
    await planQareen(second, { left: 3 });
    const { ctx, page } = await phone(browser, first);
    await openChat(page);
    await box(page).fill('words of the first man');
    await ctx.addCookies([await mintSessionCookie(second)]);
    await button(page, 'Send').click();
    await expect(words(page, '3 questions left today')).toBeVisible();
    await alive(page);
    await expect(box(page)).toHaveValue('');
    for (const man of [first, second]) expect(await questionsFrom(man)).toEqual([]);
  });

  test('another man has signed in on this phone: Done on the first man’s day closes no note of either, and the second man’s page stands there', async ({
    browser,
  }) => {
    const first = await salesman('FIRSTD');
    const second = await salesman('SECONDD');
    // The second man's page is not ready. He has two notes of his own, under the same numbers.
    await planQareen(second, { status: 'not_ready' });
    const { ctx, page } = await phone(browser, first);
    await openDay(page);
    await ctx.addCookies([await mintSessionCookie(second)]);
    await note(page, NOTE).getByRole('button', { name: 'Done', exact: true }).click();
    await expect(title(page, NOT_READY)).toBeVisible();
    await expect(button(page, 'Done')).toHaveCount(2);
    for (const man of [first, second]) {
      expect((await callsFor(man)).filter((c) => c.endsWith('/done'))).toEqual([]);
    }
  });

  for (const [key, what, tap] of [
    ['ENDDONE', 'Done', (page: Page) => note(page, NOTE).getByRole('button').click()],
    ['ENDTAP', 'a one-tap question', (page: Page) => button(page, TAP.en).click()],
    ['ENDLANG', 'the other language', (page: Page) => button(page, ARABIC).click()],
    ['ENDPLACE', 'the location button', (page: Page) => button(page, USE_LOCATION).click()],
  ] as const) {
    test(`his sign-in has ended and he taps ${what} on his day: he is at the sign-in page at the first tap, and nothing went to the engine`, async ({
      browser,
    }) => {
      const user = await salesman(key);
      const { ctx, page } = await phone(browser, user);
      await openDay(page);
      const before = await callsFor(user);
      await runOutSignIn(ctx, user);
      await tap(page);
      await expect(page).toHaveURL(LOGIN_URL);
      expect(await callsFor(user)).toEqual(before);
    });
  }

  test('his sign-in has ended and he taps Send: the first time his words stay and he is told, the second time he is at the sign-in page', async ({
    browser,
  }) => {
    const user = await salesman('ENDCHAT');
    const { ctx, page } = await phone(browser, user);
    await openChat(page);
    await runOutSignIn(ctx, user);
    await send(page, QUESTION);
    await expect(words(page, SIGN_IN_ENDED)).toBeVisible();
    await expect(words(page, NOT_SENT), 'one line, not two').toHaveCount(0);
    await expect(box(page)).toHaveValue(QUESTION);
    await expect(page).toHaveURL(CHAT_URL);
    await button(page, 'Send').click();
    await expect(page).toHaveURL(LOGIN_URL);
    expect(await questionsFrom(user)).toEqual([]);
  });

  test('two calls of his page hang, and Sign out goes through all the same', async ({
    browser,
  }) => {
    // Sign out ends every session of his: this salesman is used here only.
    const { page, asked } = await phone(browser, await salesman('OUT'));
    await openDay(page);
    asked.length = 0;
    // Never answered: the page itself gives up on each of them after 15 seconds.
    await page.route('**/api/qareen/*', () => {});
    await note(page, NOTE).getByRole('button', { name: 'Done', exact: true }).click();
    await button(page, TAP.en).click();
    await expect.poll(() => asked).toEqual(['call /api/qareen/done', 'call /api/qareen/ask']);
    await button(page, 'Sign out').click();
    await expect(page, 'well before those 15 seconds').toHaveURL(LOGIN_URL, { timeout: 10_000 });
  });

  test('a Manager has no Qareen in his menu, and both of its addresses lead to his dashboard without a call to the engine', async ({
    browser,
  }) => {
    const manager = world.user('M1');
    const ctx = watchStrangers(await contextAs(browser, manager, { device: 'desktop' }));
    const page = await ctx.newPage();
    for (const path of ['/qareen', '/qareen/chat']) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/dashboard(\?|$)/);
      await settle(page, { heading: 'Dashboard' });
    }
    await expect(link(page, 'Change password'), 'his menu is there').toBeVisible();
    await expect(page.getByRole('link', { name: /Qareen/ })).toHaveCount(0);
    expect(await callsFor(manager)).toEqual([]);
  });

  // ── 9. What the first man leaves behind ─────────────────────────────────────

  test('he writes a question and does not send it, opens the CRM anew and signs out; the next man signs in on this phone and goes Back three times: his own chat, and the box is empty', async ({
    browser,
  }) => {
    const first = await salesman('UNSENTA');
    const second = await salesman('UNSENTB');
    await planQareen(second, { left: 3 });
    const { page } = await phone(browser, first);
    await openChat(page);
    await box(page).fill('words of the first man');
    // From the icon on the phone: a document of its own, in the same tab.
    await page.goto('/today');
    await button(page, 'Sign out').click();
    await expect(page).toHaveURL(LOGIN_URL);
    await signInHere(page, second);
    for (let i = 0; i < 3; i++) await page.goBack();
    await expect(page).toHaveURL(CHAT_URL);
    await expect(words(page, '3 questions left today')).toBeVisible();
    await alive(page);
    await expect(box(page)).toHaveValue('');
    await expect(page.getByRole('main')).not.toContainText('words of the first man');
  });

  test('the first man agreed to send his location, and another man has signed in since: he goes Back to the first man’s day, and his phone is not asked and nothing is sent', async ({
    browser,
  }) => {
    const first = await salesman('PLACEA');
    const second = await salesman('PLACEB');
    // The second man's page is not ready: another screen, with the same card about his location.
    await planQareen(second, { status: 'not_ready' });
    const { ctx, page, asked } = await phone(browser, first);
    const whereAsked = await watchPlace(page);
    await openDay(page);
    await button(page, USE_LOCATION).click();
    await expect(title(page, NEAR_SHOPS)).toBeVisible();
    // From now on the page itself says that he agreed.
    await page.reload();
    await expect(title(page, NEAR_SHOPS)).toBeVisible();
    expect(whereAsked, 'an opening asks').toHaveLength(2);
    await goToChat(page);
    await expect(box(page)).toBeVisible();

    await ctx.addCookies([await mintSessionCookie(second)]);
    asked.length = 0;
    const letGo = await hold(page, 'here');
    await page.goBack();
    // For a moment the first man's page stands there: nobody knows yet whose phone this is.
    await expect(words(page, HELLO.en)).toBeVisible();
    await expect.poll(() => times(asked, 'call /api/qareen/here')).toBe(1);
    // It is alive, and the browser has said by now that this site may know where he is.
    await alive(page);
    await page.evaluate(() => navigator.permissions.query({ name: 'geolocation' }));
    expect(whereAsked, 'while it is not certain').toHaveLength(2);
    letGo();
    await expect(title(page, NOT_READY)).toBeVisible();
    await expect(button(page, USE_LOCATION)).toBeEnabled();
    await settled(page);
    expect(whereAsked, 'he has not pressed anything').toHaveLength(2);
    expect(times(asked, 'call /api/qareen/location')).toBe(0);
    expect((await seenByQareen(second)).positions).toBe(0);
    expect((await seenByQareen(first)).positions).toBe(2);
  });

  // ── 10. He goes on before there is an answer ────────────────────────────────

  for (const [key, what, plan, arrived] of [
    ['GONENOT', 'it does not get through', { delayMs: 1_500, http: 503 }, false],
    [
      'GONEYES',
      'it arrives, only the reply is lost',
      { delayMs: 1_500, loseNextReply: true },
      true,
    ],
  ] as const) {
    test(`he sends a question and goes on to Today at once; ${what}: ${
      arrived
        ? 'back in the chat it stands there with its answer, and nothing is said'
        : 'back in the chat his words are in the box and he is told, and Send asks it once, under the same id'
    }`, async ({ browser }) => {
      const user = await salesman(key);
      const { page } = await phone(browser, user);
      await openDay(page);
      await goToChat(page);
      await alive(page);
      await planQareen(user, plan);
      const answered = page.waitForResponse('**/api/qareen/ask');
      await send(page, QUESTION);
      await expect(log(page).getByText(WRITING)).toBeVisible();
      await link(page, 'Today').click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'Good day, Salim', exact: true })
      ).toBeVisible();
      await answered;

      await planQareen(user, { delayMs: 0, http: 0, ...ANSWER_NOW });
      await link(page, 'Qareen').click();
      await expect(words(page, HELLO.en)).toBeVisible();
      await goToChat(page);
      await alive(page);
      if (!arrived) {
        await expect(words(page, NOT_SENT)).toBeVisible();
        await expect(box(page)).toHaveValue(QUESTION);
        await button(page, 'Send').click();
      }
      await expect(log(page).getByText(QUESTION)).toHaveCount(1);
      await expect(words(page, ANSWER)).toBeVisible();
      await expect(words(page, NOT_SENT)).toHaveCount(0);
      await expect(box(page)).toHaveValue('');
      const ids = (await questionsFrom(user)).map((q) => q.requestId);
      expect(ids).toHaveLength(arrived ? 1 : 2);
      expect(new Set(ids).size, 'one question, however often it was sent').toBe(1);
      expect((await seenByQareen(user)).turns).toHaveLength(1);
    });
  }

  test('he sends a question and goes on to Today at once; it is not taken, and the chat is closed when he opens it: he reads that it was not sent, and once the chat is open again his words are in the box', async ({
    browser,
  }) => {
    const user = await salesman('GONESHUT');
    const { page } = await phone(browser, user);
    await openDay(page);
    await goToChat(page);
    await alive(page);
    await planQareen(user, { delayMs: 1_500, outcomes: ['limited'], left: 0 });
    const answered = page.waitForResponse('**/api/qareen/ask');
    await send(page, QUESTION);
    await link(page, 'Today').click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Good day, Salim', exact: true })
    ).toBeVisible();
    await answered;

    await planQareen(user, { delayMs: 0, ...ANSWER_NOW });
    await link(page, 'Qareen').click();
    await expect(words(page, HELLO.en)).toBeVisible();
    await goToChat(page);
    await expect(words(page, ALL_FOR_TODAY)).toBeVisible();
    await expect(words(page, LAST_NOT_SENT)).toBeVisible();
    await expect(box(page)).toHaveCount(0);
    await goBackToDay(page);

    await planQareen(user, { left: 9 });
    await goToChat(page);
    await alive(page);
    await expect(words(page, LAST_NOT_SENT)).toHaveCount(0);
    await expect(words(page, NOT_SENT)).toBeVisible();
    await expect(box(page)).toHaveValue(QUESTION);
    await button(page, 'Send').click();
    await expect(words(page, ANSWER)).toBeVisible();
    await expect(box(page)).toHaveValue('');
    const ids = (await questionsFrom(user)).map((q) => q.requestId);
    expect([ids.length, new Set(ids).size], 'an answer spends the id').toEqual([2, 2]);
    expect((await seenByQareen(user)).turns).toHaveLength(1);
  });

  test('he taps a one-tap question and goes on to a new customer; its answer comes while a photo is on its way: he stays in the form, and so does the photo', async ({
    browser,
  }) => {
    const user = await salesman('FORM');
    const { page } = await phone(browser, user);
    let uploads = 0;
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    await page.route(R2_HOST, async (route) => {
      if (route.request().method() === 'PUT') {
        uploads += 1;
        await arrived;
      }
      await route.continue();
    });
    await openDay(page);
    const letGo = await hold(page, 'ask');
    const answered = page.waitForResponse('**/api/qareen/ask');
    await button(page, TAP.en).click();
    await link(page, 'Today').click();
    await page.getByRole('link', { name: 'New customer', exact: true }).last().click();
    const name = page.getByLabel('Legal name *', { exact: true });
    await expect(name).toBeEnabled();
    await name.fill('Fixture Trading');
    const front = photoSlot(page.getByRole('main'), 'Shop front');
    await pickFile(front, pngFile('front'));
    await expect.poll(() => uploads, { message: 'the photo is on its way' }).toBe(1);

    letGo();
    await answered;
    await settled(page).catch(() => undefined);
    await expect(page).toHaveURL(/\/customers\/new$/);
    await expect(name).toHaveValue('Fixture Trading');
    arrive();
    await expect(retakeOf(front), 'the photo is in').toBeVisible();
    await expect(page).toHaveURL(/\/customers\/new$/);
    // Never submitted, so it hangs on no request: the clean-up has to be told of it.
    const photos = await db.attachment.findMany({ where: { capturedById: user.id } });
    expect(photos).toHaveLength(1);
    world.adopt.attachment(photos[0]!.id);
    // The one address outside this app that a browser of these stories may ask for.
    expect(new Set(strangers.splice(0)).size, 'the store of the photos').toBe(1);
    expect((await seenByQareen(user)).turns, 'his question was asked').toHaveLength(1);
  });

  test('the engine is down when he comes back from the chat a moment later: his day stays there, and only this app’s server is asked', async ({
    browser,
  }) => {
    const user = await salesman('QUICK');
    const { page, asked } = await phone(browser, user);
    await openDay(page);
    await goToChat(page);
    await expect(box(page)).toBeVisible();
    await planQareen(user, { down: true });
    const before = await callsFor(user);
    asked.length = 0;
    await goBackToDay(page);
    await expect.poll(() => times(asked, 'call /api/qareen/here')).toBe(1);
    await settled(page);
    await expect(title(page, UNREACHABLE)).toHaveCount(0);
    await expect(title(page, 'Fixture plan')).toBeVisible();
    expect(asked, 'nothing was drawn anew').toEqual(['call /api/qareen/here']);
    expect(await callsFor(user)).toEqual(before);
  });

  // ── 11. On which side it stands ─────────────────────────────────────────────

  test('what he asks stands on his side of the chat and the answers on Qareen’s, whichever language he writes and whichever the screen is in', async ({
    browser,
  }) => {
    const user = await salesman('SIDES');
    await planQareen(user, ANSWER_NOW);
    const { page } = await phone(browser, user, { width: 360 });
    await openChat(page);
    const questions = ['How much did I sell?', 'كم بعت هذا الأسبوع؟'];
    for (const [i, question] of questions.entries()) {
      await send(page, question);
      await expect(words(page, ANSWER)).toHaveCount(i + 1);
      await alive(page);
    }
    for (const [lang, his, theirs] of [
      ['en', 'right', 'left'],
      ['ar', 'left', 'right'],
    ] as const) {
      if (lang === 'ar') await button(page, ARABIC).click();
      await alive(page, lang);
      // The one small corner of a bubble points to whoever is speaking.
      const points = (bubble: Locator, to: 'left' | 'right') =>
        expect(bubble).toHaveCSS(`border-bottom-${to}-radius`, '6px');
      for (const question of questions) {
        const bubble = bubbleOf(log(page).getByText(question));
        const at = await toEdges(bubble);
        expect(at[his], `${lang}: "${question}" at his edge`).toBeLessThan(20);
        expect(at[theirs], `${lang}: "${question}" away from Qareen's`).toBeGreaterThan(50);
        await points(bubble, his);
      }
      for (const answer of await words(page, ANSWER).all()) {
        await points(bubbleOf(answer), theirs);
        const at = await toEdges(bubbleOf(answer));
        expect(at[theirs], `${lang}: the answer at Qareen's edge, beside its face`).toBeLessThan(
          60
        );
        expect(at[theirs]).toBeLessThan(at[his]);
      }
    }
  });

  test('the big amounts stand under their label, from the left in English and from the right in Arabic', async ({
    browser,
  }) => {
    const { page } = await phone(browser, await salesman('AMOUNTS'));
    await openDay(page);
    for (const [lang, start, standing] of [
      ['en', 'left', 'Fixture standing'],
      ['ar', 'right', 'وضعي التجريبي'],
    ] as const) {
      if (lang === 'ar') await button(page, ARABIC).click();
      await alive(page, lang);
      const top = page.locator('main header').getByRole('link').first();
      const tiles = card(page, standing).locator('.grid > div');
      await expect(tiles).toHaveCount(2);
      const amounts = [
        {
          what: 'the month at the top',
          under: await lettersToEdges(top.getByText(standing, { exact: true })),
          amount: top.getByText('OMR 1,250', { exact: true }).first(),
        },
      ];
      for (const [i, value] of ['OMR 125', 'OMR 140'].entries()) {
        // The label of a tile begins with its picture.
        const picture = tiles.nth(i).locator('[aria-hidden="true"]').first();
        const amount = tiles.nth(i).getByText(value, { exact: true });
        amounts.push({ what: `tile ${i + 1}`, under: await toEdges(picture), amount });
      }
      for (const { what, under, amount } of amounts) {
        const at = await lettersToEdges(amount);
        expect(Math.abs(at[start] - under[start]), `${lang}, ${what}`).toBeLessThan(3);
      }
    }
  });

  test('with the letters of the phone twice as large nothing at the top of the chat lies outside it, and the amounts of his day stay in their boxes; on a phone on its side the chat can still be read', async ({
    browser,
  }) => {
    const user = await salesman('LARGE');
    await planQareen(user, ANSWER_NOW);
    const { page } = await phone(browser, user, { width: 360 });
    /** The letters alone, as a phone enlarges them: no box grows by itself. */
    const letters = (size: string) =>
      page.evaluate((v) => {
        document.documentElement.style.setProperty('text-size-adjust', v);
        document.documentElement.style.setProperty('-webkit-text-size-adjust', v);
      }, size);
    /** How far the outermost of these reach over the edges of `box`, in px: 0 when all are inside. */
    const outside = (box: Locator, inside: string) =>
      box.evaluate((b, what) => {
        const own = b.getBoundingClientRect();
        const all = [...b.querySelectorAll(what)].map((e) => e.getBoundingClientRect());
        const over = all.flatMap((r) => [
          own.top - r.top,
          r.bottom - own.bottom,
          own.left - r.left,
          r.right - own.right,
        ]);
        return Math.round(Math.max(0, ...over));
      }, inside);

    await openChat(page);
    await send(page, QUESTION);
    await expect(words(page, ANSWER)).toBeVisible();
    await alive(page);
    const top = page.locator('main header');
    for (const size of ['150%', '200%']) {
      await letters(size);
      await expect(top.getByRole('heading')).toHaveCSS(
        'font-size',
        size === '150%' ? '24px' : '32px'
      );
      expect(await outside(top, 'a, h1, p, button'), `the chat's top at ${size}`).toBe(0);
      await expectNoSideScroll(page);
    }

    await letters('100%');
    await page.setViewportSize({ width: 640, height: 360 });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const room = await box(page).evaluate((field) => {
      const above = [...document.querySelectorAll('header')].map(
        (h) => h.getBoundingClientRect().bottom
      );
      return field.closest('form')!.getBoundingClientRect().top - Math.max(...above);
    });
    expect(room, 'px between the bars and the box').toBeGreaterThan(90);
    const { y } = (await log(page).getByRole('heading', { name: 'Today' }).boundingBox())!;
    expect(y, 'the day of what he reads, right under the bar of the CRM').toBeLessThan(60);
    await page.setViewportSize({ width: 360, height: 844 });

    await openDay(page);
    const standing = card(page, 'Fixture standing');
    for (const size of ['150%', '200%']) {
      await letters(size);
      await expect(title(page, 'Fixture standing')).toHaveCSS(
        'font-size',
        size === '150%' ? '24px' : '32px'
      );
      await expectNoSideScroll(page);
      expect(await outside(top.getByRole('link').first(), 'bdi'), `the month at ${size}`).toBe(0);
      // What is still to go stands in its own yellow pill, not beside it: on a small phone too.
      const pill = top.locator('span[class*="from-amber-200"]');
      for (const width of [320, 360]) {
        await page.setViewportSize({ width, height: 844 });
        expect(await outside(pill, 'bdi'), `what is to go at ${size} on ${width} px`).toBe(0);
      }
      for (const tile of await standing.locator('.grid > div').all()) {
        expect(await outside(tile, 'bdi'), `a tile at ${size}`).toBe(0);
      }
      // Two letters a line would be no name.
      const name = await toEdges(top.getByRole('heading').locator('..'));
      expect(360 - name.left - name.right, `the name at ${size}`).toBeGreaterThan(120);
    }
  });

  // ── 12. What the CRM lacks about his customers ──────────────────────────────

  test('a customer of today’s plan has no location in the CRM: his day says so, and near him how far it is; "Update" opens its form, he sends the location, and it is gone from his day. A shop of another man is never named', async ({
    browser,
  }) => {
    const user = await salesman('DATA');
    await world.addRoute({ key: 'DATB', region: 'R1' });
    // Complete under both submit gates but for the location: this story is about nothing else.
    const whole = { phone: true, contact: 'Fixture Person', crNumber: true, subChannel: true };
    const [his, another] = [
      await world.addCustomer({
        key: 'DOOR',
        ...whole,
        temixCode: temixCodeFor(world),
        branches: [{ key: 'S', route: 'DATA', day: 'TODAY' }],
      }),
      await world.addCustomer({
        key: 'GATE',
        temixCode: temixCodeFor(world),
        branches: [{ key: 'S', route: 'DATB', day: 'TODAY' }],
      }),
    ];
    const photos = await seedPhotoRows(world, [
      { kind: 'SHOP', wire: 'SHOP', capturedBy: 'DATA', branchId: his.branch.id },
      { kind: 'SIGNBOARD', wire: 'SIGNBOARD', capturedBy: 'DATA', branchId: his.branch.id },
      { kind: 'CR', wire: 'CR', capturedBy: 'DATA', customerId: his.id },
    ]);
    const codes = await db.customer.findMany({
      where: { id: { in: [his.id, another.id] } },
      select: { temixCode: true },
    });
    const named = codes.map((c) => ({ customerNo: c.temixCode!, branchCode: null }));
    await planQareen(user, {
      planShops: named,
      yourShops: named.map((shop) => ({ ...shop, distanceM: 120, area: null })),
    });

    const { ctx, page } = await phone(browser, user);
    // The rows of those photos are there, their files are not: this suite may run without a store.
    await page.route('**/api/photos/**', (route) =>
      route.fulfill({ contentType: 'image/jpeg', body: photos[0]!.bytes })
    );
    const sent = await (await page.goto('/qareen'))!.text();
    await alive(page);
    const today = card(page, TO_UPDATE_TODAY);
    await expect(today.getByRole('listitem')).toHaveCount(1);
    await expect(today).toContainText('Shops with something missing: 1');
    await expect(today.getByRole('listitem')).toHaveText(
      new RegExp(`^${his.branch.name}${his.code}Location\\s*Update$`)
    );
    for (const html of [sent, await page.content()]) {
      expect(html).toContain(his.legalName);
      for (const { customerNo } of named) expect(html).not.toContain(customerNo);
      expect(html).not.toContain(another.legalName);
    }

    // Without a signal a tap leaves him on his day, and he reads why where he tapped. The words go
    // when the signal is back.
    const why = today.getByText('No signal. Try again when you have signal.');
    await ctx.setOffline(true);
    for (const [i, name] of [his.branch.name, 'Update'].entries()) {
      await today.getByRole('link', { name, exact: true }).click();
      await expect(why, name).toHaveCount(i + 1);
    }
    await expect(page).toHaveURL(/\/qareen$/);
    await expect(words(page, HELLO.en)).toBeVisible();
    await ctx.setOffline(false);
    await expect(why).toHaveCount(0);

    // His name opens him in the CRM; Back brings his day.
    await today.getByRole('link', { name: his.branch.name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/customers/${his.id}$`));
    await expect(page.getByRole('heading', { name: his.legalName }).first()).toBeVisible();
    await page.goBack();
    await alive(page);

    await button(page, USE_LOCATION).click();
    const near = card(page, TO_UPDATE_NEAR);
    await expect(near.getByRole('listitem')).toHaveCount(1);
    await expect(near.getByRole('listitem')).toContainText('120 m away');
    await expect(title(page, TO_UPDATE_TODAY), 'one card, not two').toHaveCount(0);
    await expect(words(page, another.legalName)).toHaveCount(0);

    await near.getByRole('link', { name: 'Update', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/customers/${his.id}/edit$`));
    await waitHydrated(page);
    const { section } = await branchSection(page, his.branch.name);
    await gpsButton(section).click();
    await expect(gpsChip(section)).toHaveAttribute('data-accuracy-band', 'good');
    await submitButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/customers/${his.id}$`), { timeout: 30_000 });
    world.adopt.edit((await submittedEditOn(his.id)).id);

    // At once, from the page the phone still has; and after a reload, as the server draws it.
    await tabBar(page).getByRole('link', { name: 'Qareen' }).click();
    for (const how of ['by the tab', 'after a reload']) {
      if (how === 'after a reload') await page.reload();
      await alive(page);
      await expect(title(page, NEAR_SHOPS), how).toBeVisible();
      await settled(page);
      for (const name of [TO_UPDATE_NEAR, TO_UPDATE_TODAY]) {
        await expect(title(page, name), how).toHaveCount(0);
      }
    }
  });

  // ── 13. The day of a visit is RoutePro's ────────────────────────────────────

  test('the morning job brings RoutePro’s plan: Today lists the shops of the plan and says so, not those of the CRM’s own day, and a parked one is on neither list; with the engine down the next morning it still does', async ({
    browser,
  }) => {
    const secret = process.env.CRON_SECRET;
    notRunHere(!secret, 'CRON_SECRET is not set here: the morning job cannot be called');
    // The job puts one plan in the place of all that is kept, and here that may be nobody's.
    notRunHere((await db.routePlan.count()) > 0, 'this database keeps a plan of visits already');

    const user = await salesman('RPPLAN');
    const route = world.route('RPPLAN').code;
    const code = temixCodeFor(world);
    const planned = await world.addCustomer({
      key: 'PLANNED',
      temixCode: code,
      branches: [{ key: 'S', route: 'RPPLAN', day: null }],
    });
    const ownDay = await world.addCustomer({
      key: 'OWNDAY',
      branches: [{ key: 'S', route: 'RPPLAN', day: 'TODAY' }],
    });
    const closedCode = temixCodeFor(world);
    const parked = await world.addCustomer({
      key: 'PARKED',
      temixCode: closedCode,
      branches: [{ key: 'S', route: 'RPPLAN', day: 'TODAY' }],
    });
    const routePlan = {
      version: '0123456789abcdef',
      loadedAt: '2026-09-03T05:00:00.000Z',
      planDate: '2026-09-03',
      routes: [route],
      columns: ['route', 'customerNo', 'branchCode', 'days'],
      rows: [[route, code, null, 'SAT,SUN,MON,TUE,WED,THU']],
      noVisit: [[route, closedCode, null, 'FRI']],
    };
    /** The counts of one run. Node's fetch: its key must not become a step of the report. */
    const morning = async () => {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/cron/qareen-morning`, {
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, unknown>;
    };

    const { page } = await phone(browser, user, { width: 320 });
    const main = page.getByRole('main');
    const today = async () => {
      await page.goto('/today');
      await settle(page, { heading: 'Good day, Salim' });
    };
    await today();
    await expect(title(page, "Today's visits (2)")).toBeVisible();
    await expect(main).toContainText(ownDay.legalName);
    await expect(main).toContainText(parked.legalName);
    await expect(main).not.toContainText('RoutePro');

    await planQareen(MORNING, { routePlan });
    const counts = { planShops: 1, planParked: 1, planNotFound: 0, planUnchanged: 0 };
    expect(await morning()).toMatchObject(counts);
    for (const when of ['the engine is up', 'the engine is down']) {
      if (when === 'the engine is down') {
        await planQareen(MORNING, { down: true });
        await planQareen(user, { down: true });
        const none = { unreachable: 1, planShops: null, planParked: null, dbErrors: 0 };
        expect(await morning()).toMatchObject(none);
      }
      await today();
      await expect(
        words(page, 'Visit days from RoutePro, plan of 3 Sep 2026.'),
        when
      ).toBeVisible();
      await expect(main, when).not.toContainText(ownDay.legalName);
      await expect(main, when).not.toContainText(parked.legalName);
      if (OMAN_TODAY === 'FRI') {
        // This run is on a Friday, and the plan has none.
        await expect(title(page, "Today's visits (0)"), when).toBeVisible();
        await expect(words(page, 'No visits today'), when).toBeVisible();
      } else {
        await expect(title(page, "Today's visits (1)"), when).toBeVisible();
        await expect(main, when).toContainText(planned.legalName);
      }
      await expectNoSideScroll(page);

      await link(page, 'Branches with no visit day (1)').click();
      await expect(title(page, 'Branches with no visit day (1)'), when).toBeVisible();
      await expect(main, when).toContainText('tell your supervisor which day you visit them');
      await expect(main, when).toContainText(ownDay.legalName);
      await expect(main, when).not.toContainText(planned.legalName);
      await expect(main, when).not.toContainText(parked.legalName);
      await expect(
        words(
          page,
          'RoutePro has 1 more branch of your route parked as closed. It has no visit day and is not listed here. If it is open, tell your supervisor.'
        ),
        when
      ).toBeVisible();
      await expectNoSideScroll(page);
    }
    expect(await callsFor(user), 'Today asked the engine for nothing').toEqual([]);
  });

  // The last one: it speaks for every story above.
  test('every call to the engine came from this server, signed, and none from a browser', async ({
    browser,
  }) => {
    const user = await salesman('ALL');
    const { page } = await phone(browser, user);
    await openDay(page);
    await openChat(page);
    await send(page, QUESTION);
    await expect(words(page, ANSWER)).toBeVisible();
    const { seen, browserCalls, unsigned } = await seenByQareen(user);
    expect(seen.length, 'the engine was asked').toBeGreaterThan(3);
    // Of all salesmen since this run began.
    expect({ browserCalls, unsigned }).toEqual({ browserCalls: 0, unsigned: 0 });
  });
});

// ═════════════════════════════════════════════════════════════════════════════

test.describe('Qareen, without an engine', { tag: ['@phone'] }, () => {
  requireLaunchEnv();
  installLaunchHooks();

  let world: World;

  test.beforeAll(async () => {
    test.setTimeout(300_000);
    world = await createWorld('qno', {
      regions: [{ key: 'R1' }],
      routes: [{ key: 'A', region: 'R1' }],
      users: [{ key: 'SA', role: 'SALESMAN', route: 'A' }],
    });
  });
  test.afterAll(async () => {
    test.setTimeout(300_000);
    await world?.cleanup();
  });

  test('a salesman has the four tabs he always had, without a hole for a fifth, and Qareen’s addresses say that it is not connected', async ({
    browser,
  }) => {
    const page = await (await contextAs(browser, world.user('SA'), { device: 'phone' })).newPage();
    await page.goto('/today');
    await settle(page, { heading: 'Good day, Salim' });
    const tabs = tabBar(page).getByRole('link');
    await expect(tabs).toHaveText(['Today', 'Customers', 'Work', 'Me']);
    const free = await tabBar(page).evaluate((bar) => {
      const last = bar.lastElementChild!.getBoundingClientRect();
      return Math.round(bar.getBoundingClientRect().right - last.right);
    });
    expect(free, 'px between the last tab and the edge').toBe(0);
    const reason = title(page, 'Qareen is not connected on this copy of the CRM.');
    for (const path of ['/qareen', '/qareen/chat']) {
      await page.goto(path);
      await expect(reason, path).toBeVisible();
      await expect(page.getByRole('main'), path).not.toContainText(A_DAY);
      await expect(tabs, path).toHaveCount(4);
    }
  });
});
