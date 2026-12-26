/**
 * Qareen (2026-12), for the tests of the day's page: one full day as the engine would send it, in
 * both languages, and the CRM's own route as a live page finds it.
 *
 * Every person, shop, code, figure and sentence here is made up. The words are chosen to be found
 * once: what a test looks for on the screen is not there by accident.
 */
import { vi } from 'vitest';
import type { QareenOp } from '@/lib/qareen/browser';
import type { QareenLang } from '@/lib/qareen/lang';
import type { OwnCard } from '@/lib/qareen/own-shops';
import { parseDay, parseNearby, type DayAnswer, type QareenResult } from '@/lib/qareen/schema';

/** A Tuesday, and eight o'clock in Oman on that day. */
export const TODAY = '2031-03-04';
export const EIGHT = new Date('2031-03-04T04:00:00Z');
export const ACCOUNT = 'cqareenfixture0000000001';
export const SOMEBODY_ELSE = 'cqareenfixture0000000002';

type Raw = Record<string, unknown>;
export type RawChip = { label: string; tone: string };
export type RawItem = {
  name: string | null;
  customerNo?: string | null;
  sub?: string[];
  amount?: string;
  chips?: RawChip[];
  tone?: string;
  mapsUrl?: string;
};
export type RawBlock =
  | { t: 'text'; text: string; tone?: string }
  | { t: 'figure'; value: string; pct?: string; label?: string; sub?: string; subTone?: string }
  | { t: 'progress'; pct: number; tone?: string }
  | { t: 'list'; items: RawItem[]; showFirst?: number }
  /** One this app has never heard of. */
  | { t: 'hologram' };
export type RawSection = {
  id: string;
  title: string;
  badge?: RawChip;
  tone?: string;
  blocks: RawBlock[];
};

export const mapsLink = (at: string) => `https://www.google.com/maps/search/?api=1&query=${at}`;
const speak =
  (lang: QareenLang) =>
  (en: string, ar: string): string =>
    lang === 'ar' ? ar : en;

/** Raw measures the engine keeps beside its cards. Three percentages may reach a screen, no more. */
const FIGURES = {
  hidden: 'PLANTEDTOTAL',
  board: {
    available: true,
    class: 'PLANTEDCLASS',
    of: 987001,
    rows: [
      { rank: 987011, name: 'PLANTEDONE', pct: 71, you: false, omr: 987021 },
      { rank: 987012, name: 'PLANTEDTWO', pct: 50, you: true, omr: 987022 },
      { rank: 987013, name: 'PLANTEDTHREE', pct: 12.5, you: false, omr: 987023 },
    ],
  },
  collect: { amountTotal: 987031 },
  coach: { classMedian: 987041 },
  plan: { items: [{ name: 'PLANTEDSHOP', owesOverdue: 987051 }] },
};
export const PLANTED_WORDS = /PLANTED|9870\d\d/;

/** Twelve shops: seven wait, four are done, two are to be phoned first; the ninth has no label. */
function planOf(lang: QareenLang): RawItem[] {
  const T = speak(lang);
  const waits = { label: T('waits', 'ينتظر'), tone: 'warn' };
  const done = { label: T('been there', 'تمت'), tone: 'good' };
  const phone = { label: T('phone first', 'اتصل أولًا'), tone: 'neutral' };
  const labels = [
    [waits],
    [waits],
    [done],
    [waits],
    [done],
    [waits, phone],
    [waits],
    [done],
    [],
    [waits],
    [done],
    [waits, phone],
  ];
  const named = ['Blue Door Shop', 'Wooden Spoon', 'متجر الباب الأزرق'];
  const order = T('Perhaps: 3 Cases 1.5L, 2 Boxes 200ml', 'ربما: 3 Cases 1.5L، 2 Boxes 200ml');
  return labels.map((chips, i) => {
    const code = `ZZ-${4401 + i}`;
    return {
      name: named[i] ?? `Fixture Shop ${i + 1}`,
      customerNo: code,
      sub: [`${code} · ${T('seen this week', 'زيارة هذا الأسبوع')}`, ...(i === 0 ? [order] : [])],
      chips,
    };
  });
}

/**
 * Three shops, as the engine lists them for his route in the morning, near a position, or for his
 * route when there is no position: a name in each script, and one shop without a name.
 */
export type WhichShops = 'of the morning' | 'near him' | 'of the route';
export function nearbySection(lang: QareenLang, which: WhichShops): RawSection {
  const T = speak(lang);
  const NAMES: Record<WhichShops, [title: string, word: string]> = {
    'of the morning': [T('Fixture shops of the morning', 'محلات الصباح التجريبية'), 'Morning'],
    'near him': [T('Fixture shops near him', 'محلات تجريبية قريبة'), 'Near'],
    'of the route': [T('Fixture shops of the route', 'محلات الخط التجريبية'), 'Route'],
  };
  const [title, word] = NAMES[which];
  const items: RawItem[] = [
    { name: `${word} Teapot`, sub: [T('a grocery, 2 km', 'بقالة، 2 km')], mapsUrl: mapsLink('20.5,57.5') },
    { name: `متجر ${word}`, sub: [T('bread and cakes', 'خبز وكعك')] },
    { name: null, sub: [T('a kiosk by the school', 'كشك قرب المدرسة')], mapsUrl: mapsLink('20.6,57.6') },
  ];
  return { id: 'nearby', title, blocks: [{ t: 'list', items }] };
}

function sectionsOf(lang: QareenLang): RawSection[] {
  const T = speak(lang);
  return [
    {
      id: 'standing',
      title: T('Fixture month', 'شهر تجريبي'),
      badge: { label: T('third of eight', 'الثالث من ثمانية'), tone: 'info' },
      blocks: [
        { t: 'figure', value: 'OMR 1,250', pct: '50%' },
        { t: 'text', text: T('out of OMR 2,500', 'من أصل OMR 2,500'), tone: 'muted' },
        { t: 'progress', pct: 50, tone: 'warn' },
        { t: 'text', text: T('OMR 1,250 still missing', 'ينقص OMR 1,250'), tone: 'muted' },
        {
          t: 'figure',
          label: T('For each day', 'عن كل يوم'),
          value: 'OMR 125',
          sub: T('ten days remain', 'تبقى عشرة أيام'),
        },
        {
          t: 'figure',
          label: T('At this pace', 'بهذه الوتيرة'),
          value: 'OMR 131',
          sub: T('enough', 'يكفي'),
          subTone: 'good',
        },
      ],
    },
    {
      id: 'board',
      title: T('Fixture class', 'صف تجريبي'),
      badge: { label: 'CLASS Z', tone: 'info' },
      blocks: [
        {
          t: 'list',
          items: [
            { name: 'Person One', customerNo: null, sub: [T('place 1', 'الرتبة 1')], amount: '71%' },
            {
              name: 'Salim Fixture',
              customerNo: null,
              sub: [T('place 2', 'الرتبة 2')],
              amount: '50%',
              chips: [{ label: T('that is you', 'هذا أنت'), tone: 'info' }],
            },
            { name: 'Person Three', customerNo: null, sub: [T('place 3', 'الرتبة 3')], amount: '12.5%' },
          ],
        },
        { t: 'text', text: T('A small line under the class.', 'سطر صغير تحت الصف.'), tone: 'small' },
      ],
    },
    {
      id: 'yesterday',
      title: T('Fixture deliveries', 'تسليمات تجريبية'),
      blocks: [
        { t: 'figure', value: '14', sub: T('crates to 5 shops', 'صندوقًا إلى 5 محلات') },
        { t: 'text', text: T('One crate came back.', 'عاد صندوق واحد.'), tone: 'bad' },
      ],
    },
    {
      id: 'plan',
      title: T('Fixture plan', 'خطة تجريبية'),
      badge: { label: T('twelve shops', 'اثنا عشر محلًا'), tone: 'info' },
      blocks: [
        { t: 'list', items: planOf(lang), showFirst: 10 },
        { t: 'text', text: T('A small line under the plan.', 'سطر صغير تحت الخطة.'), tone: 'small' },
      ],
    },
    {
      id: 'extraVisits',
      title: T('Fixture extra visits', 'زيارات إضافية تجريبية'),
      blocks: [
        {
          t: 'list',
          items: [
            { name: 'Wool Hat', customerNo: 'ZZ-4431', sub: [`ZZ-4431 · ${T('once in 9 days', 'مرة كل 9 أيام')}`] },
            { name: 'Garden Hose', customerNo: 'ZZ-4432', sub: [`ZZ-4432 · ${T('once in 12 days', 'مرة كل 12 يومًا')}`] },
          ],
        },
        { t: 'text', text: T('Only an idea.', 'مجرد فكرة.'), tone: 'small' },
      ],
    },
    {
      id: 'recover',
      title: T('Fixture quiet shops', 'محلات هادئة تجريبية'),
      blocks: [
        {
          t: 'list',
          items: [
            {
              name: 'Brass Button',
              customerNo: 'ZZ-4441',
              sub: [T('Nothing since January.', 'لا شيء منذ يناير.'), 'ZZ-4441'],
              chips: [{ label: T('stands in the plan', 'ضمن الخطة'), tone: 'info' }],
            },
          ],
        },
      ],
    },
    {
      id: 'collect',
      title: T('Fixture dues', 'مستحقات تجريبية'),
      tone: 'warn',
      blocks: [
        {
          t: 'list',
          items: [
            {
              name: 'Iron Spade',
              customerNo: 'ZZ-4451',
              sub: [`ZZ-4451 · ${T('31-60 days', '31-60 يومًا')}`],
              amount: 'OMR 64',
            },
            {
              name: 'Cotton Bag',
              customerNo: 'ZZ-4452',
              sub: [`ZZ-4452 · ${T('a cheque came back', 'عاد شيك')}`],
              amount: 'OMR 40',
              tone: 'bad',
            },
          ],
        },
      ],
    },
    nearbySection(lang, 'of the morning'),
    {
      id: 'coach',
      title: T('Fixture tip', 'نصيحة تجريبية'),
      blocks: [
        { t: 'text', text: T('Ask for the shelf by the door.', 'اطلب الرف القريب من الباب.') },
        { t: 'list', items: [{ name: 'Rubber Stamp', customerNo: 'ZZ-4461', sub: ['ZZ-4461'] }] },
      ],
    },
  ];
}

/** What the engine sends for a working day: all nine cards, in its own order. */
export type RawDay = Raw & {
  header: { brand: string; tagline: string | null; asOfLabel: string | null };
  guide: {
    greeting: string;
    line: string | null;
    stepsTitle: string | null;
    steps: Array<{ kind: string; label: string; text: string; customers?: Array<{ name: string }> }>;
    tail: string | null;
  };
  notes: Raw[];
  banner: { tone: string; title: string; lines: string[]; dates: string } | null;
  sections: RawSection[];
  footer: string | null;
  chat: { available: boolean; left: number | null; quickQuestions: Array<{ id: string; label: string }> };
};
export function fullDay(lang: QareenLang): RawDay {
  const T = speak(lang);
  const step = (kind: string, label: string, text: string, ...names: string[]) => ({
    kind,
    label,
    text,
    customers: names.map((name) => ({ customerNo: 'ZZ-4499', name })),
  });
  return {
    api: 'qareen.v1',
    status: 'ready',
    lang,
    day: TODAY,
    salesman: { displayName: 'Salim Fixture' },
    briefing: { id: 7, version: 1, date: TODAY, dataStatus: 'ready', arComplete: true },
    header: {
      brand: 'Fixture brand',
      tagline: T('A made-up tagline', 'شعار تجريبي'),
      asOfLabel: T('up to Mon 3 Mar', 'حتى الإثنين 3 مارس'),
    },
    guide: {
      greeting: T('Welcome to the fixture.', 'أهلًا بك في التجربة.'),
      line: T('A made-up line with OMR 12 in it.', 'سطر تجريبي فيه OMR 12.'),
      stepsTitle: T('Four steps', 'أربع خطوات'),
      steps: [
        step(
          'visit',
          T('Go to', 'اذهب إلى'),
          T('Blue Door Shop, before noon.', 'Blue Door Shop قبل الظهر.'),
          'Blue Door Shop'
        ),
        step('collect', T('Bring in', 'اجمع'), T('OMR 64 at Iron Spade.', 'OMR 64 من Iron Spade.'), 'Iron Spade'),
        step('winback', T('Ask again', 'اسأل مجددًا'), T('Brass Button is quiet.', 'Brass Button هادئ.'), 'Brass Button'),
        step('paperwork', T('Hand in', 'سلّم'), T('the van papers.', 'أوراق السيارة.')),
      ],
      tail: T('Twelve shops stand below.', 'اثنا عشر محلًا في الأسفل.'),
    },
    notes: [
      {
        id: 71,
        text: 'Take the spare handle along.',
        dir: 'ltr',
        customerNo: 'ZZ-4402',
        customer: 'Wooden Spoon',
        from: null,
        on: T('Wed 5 Mar', 'الأربعاء 5 مارس'),
      },
      {
        id: 72,
        text: 'يسأل عن رف أطول.',
        dir: 'rtl',
        customerNo: null,
        customer: null,
        from: T('Sun 2 Mar', 'الأحد 2 مارس'),
        on: null,
      },
    ],
    banner: {
      tone: 'ok',
      title: T('All made-up data is in.', 'كل البيانات التجريبية موجودة.'),
      lines: [
        T('First line of the banner.', 'السطر الأول للشريط.'),
        T('Second line of the banner.', 'السطر الثاني للشريط.'),
      ],
      dates: T('Invoices: Mon 3 Mar', 'الفواتير: الإثنين 3 مارس'),
    },
    sections: sectionsOf(lang),
    footer: T('The made-up foot of the page.', 'تذييل تجريبي للصفحة.'),
    chat: {
      available: true,
      left: 9,
      quickQuestions: [
        { id: 'what_first', label: T('Pill one', 'سؤال أول') },
        { id: 'who_owes', label: T('Pill two', 'سؤال ثانٍ') },
        { id: 'explain', label: T('Pill three', 'سؤال ثالث') },
      ],
    },
    figures: FIGURES,
    generatedAt: '2031-03-04T03:00:00Z',
  };
}

/** What the server hands the page: read by the app's own reader (lib/qareen/schema.ts). */
export function asAnswer(raw: unknown): QareenResult<DayAnswer> {
  const r = parseDay(raw, TODAY);
  if (!r.ok) throw new Error(`the made-up day is not of the engine's shape: ${r.code}`);
  return { state: 'answered', body: r.value };
}

export type RouteCall = { op: QareenOp; body: Raw; signal: AbortSignal };
/** What the CRM's own route (app/api/qareen/[op]) says to one call. */
export type Say = () => Response | Promise<Response>;

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
export const answered =
  (body: unknown): Say =>
  () =>
    json({ ok: true, data: { state: 'answered', body } });
/** What this server says to `here`: which day it is, and whether it is an hour for his location. */
export const hereIs = (day: string, locationHour = true): Say => answered({ day, locationHour });
/** The engine did not answer, is not connected, or knows no such note. */
export const engineIs =
  (state: 'unreachable' | 'not_connected' | 'gone'): Say =>
  () =>
    json({ ok: true, data: { state } });
export const refused =
  (code: string, status = 200): Say =>
  () =>
    json({ ok: false, code, message: 'made up' }, status);
export const signedOut = refused('SIGNED_OUT', 401);
export const anotherMan = refused('OTHER_ACCOUNT', 409);
export const noSignal: Say = () => {
  throw new TypeError('Failed to fetch');
};
/** What his phone itself says of its signal, from now on. It can be wrong: no answer goes by it. */
export const phoneSays = (signal: 'no signal' | 'a signal') =>
  vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(signal === 'a signal');
/**
 * Shops, as the route hands them on: `source` is the engine's word for where they come from, and
 * `toUpdate` the CRM's own card beside them, which it has made of the codes that came with them.
 */
export function shops(
  lang: QareenLang,
  which: WhichShops | 'none',
  source: 'phone' | 'route' = which === 'near him' ? 'phone' : 'route',
  toUpdate: OwnCard | null = null
): Say {
  const section = which === 'none' ? null : nearbySection(lang, which);
  const r = parseNearby({ api: 'qareen.v1', status: 'ready', outcome: 'stored', source, section });
  if (!r.ok) throw new Error(`the made-up list is not of the engine's shape: ${r.code}`);
  if (!('section' in r.value)) throw new Error('the made-up list is not a list');
  return answered({ section: r.value.section, ofRoute: r.value.ofRoute, toUpdate });
}
/**
 * What a browser's own translator does to a page: each text goes, and stands again inside a new
 * element. React knows nothing of that.
 */
export function translated(page: Element): void {
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  const texts: Node[] = [];
  while (walk.nextNode()) if (walk.currentNode.textContent!.trim() !== '') texts.push(walk.currentNode);
  for (const text of texts) {
    const font = document.createElement('font');
    font.textContent = text.textContent;
    text.parentNode!.replaceChild(font, text);
  }
}
/** An answer that is on its way until the test lets it come. */
export function onItsWay() {
  let come!: (r: Promise<Response>) => void;
  const answer = new Promise<Response>((resolve) => {
    come = resolve;
  });
  return { say: () => answer, comes: (say: Say) => come((async () => say())()) };
}

/**
 * The route, as fetch finds it: each op says what the test has put there, every time it is asked. A
 * call to anything else is kept in `unplanned`, which must stay empty: a page that asks for more
 * than the test knows of may not pass by it.
 */
export function standInRoute() {
  const calls: RouteCall[] = [];
  const unplanned: string[] = [];
  const says: Partial<Record<QareenOp, Say>> = {};
  vi.stubGlobal('fetch', async (address: string, init: RequestInit) => {
    const op = /^\/api\/qareen\/([a-z]+)$/.exec(String(address))?.[1] as QareenOp | undefined;
    const say = op && says[op];
    if (!op || !say) {
      unplanned.push(String(address));
      throw new TypeError('Failed to fetch');
    }
    const signal = init.signal!;
    calls.push({ op, body: JSON.parse(String(init.body)) as Raw, signal });
    // Given up by the page, at its time limit: then a real call ends too.
    const givenUp = new Promise<never>((_resolve, stop) => {
      signal.addEventListener('abort', () => stop(new DOMException('given up', 'AbortError')));
    });
    return Promise.race([(async () => say())(), givenUp]);
  });
  return {
    calls,
    unplanned,
    says,
    /** The ops alone: enough where another test says what is in them. */
    ops: () => calls.map((c) => c.op),
  };
}
