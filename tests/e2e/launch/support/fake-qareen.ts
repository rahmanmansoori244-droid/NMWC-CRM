/**
 * A stand-in for Qareen's engine, for the browser suite (`--project=qareen`) and tests/unit/qareen-fake.test.ts.
 * It checks every signature with its own code (never the app's: Playwright cannot load a server-only module, and two
 * copies of one mistake would agree), refuses a browser as the real one does, and answers by the actor's id, so
 * parallel workers never meet. Every name, code and figure is invented here.
 *
 * Control, from a test: POST /__fake/plan { id, plan } and GET /__fake/seen?id=… . No signature: loopback only.
 * The three calls of the morning job (/health, /accounts/sync and /plan) are about nobody: their id is '?'.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { VECTOR, vectorKey } from '../../../support/qareen-vector';

type Lang = 'en' | 'ar';
/** A shop as the engine names it to this server beside its cards: by the ERP's codes. */
export type ShopCode = { customerNo: string; branchCode: string | null };
export type Plan = {
  /** Default 'ready'. */
  status?: string;
  /** The connection is dropped, as when the engine is down. */
  down?: boolean;
  /** Answer every call with this HTTP status; 0: as usual again. */
  http?: number;
  /** The same for one path alone ('/health'), before the two above; 0 drops the connection. */
  paths?: Record<string, number>;
  delayMs?: number;
  /** What the next questions come to; 'started' when empty. */
  outcomes?: string[];
  /** Polls that still say "pending" before the answer comes (default 1). */
  pendingPolls?: number;
  /** Drop the connection after taking the next question: the phone cannot know whether it arrived. */
  loseNextReply?: boolean;
  left?: number;
  answer?: string;
  /** POST /me/location answers 404, as before the engine has that part. */
  noLocation?: boolean;
  /** `source` of both location answers. Our own assumption until the engine's text of these calls is here. */
  source?: string;
  /** `today` of /health, whatever a test wants to send. Without it: eight pages of eight. */
  today?: unknown;
  /** The shops of today's plan by their codes; without it those of the card, which the CRM does not have. */
  planShops?: ShopCode[];
  /** `plan` of GET /plan, RoutePro's plan of every route, whatever a test wants to send. Without it: none is on file. */
  routePlan?: unknown;
  /** With both location answers: his own customers near him (default none). */
  yourShops?: (ShopCode & { distanceM: number | null; area: string | null })[];
};
type Asked = {
  turn: number;
  requestId: string;
  question: string;
  dir: 'ltr' | 'rtl';
  polls: number;
  at: number;
};
export type Seen = {
  method: string;
  path: string;
  body: string;
  signed: boolean;
  browserHeaders: string[];
};
type User = { plan: Plan; turns: Asked[]; closed: Set<string>; seen: Seen[]; positions: number };

const T = (lang: Lang, en: string, ar: string) => (lang === 'ar' ? ar : en);
const QUICK = [
  { id: 'what_first', en: 'Fixture tap one', ar: 'سؤال أول' },
  { id: 'who_owes', en: 'Fixture tap two', ar: 'سؤال ثانٍ' },
  { id: 'explain', en: 'Fixture tap three', ar: 'سؤال ثالث' },
];
const SHOP = (n: number) => `Fixture Shop ${n}`;
const MAPS = (q: string) => `https://www.google.com/maps/search/?api=1&query=${q}`;

const notesFor = (lang: Lang, u: User) =>
  [
    {
      id: 71,
      text: 'Bring the rack key.',
      dir: 'ltr',
      customerNo: 'ZZ-4401',
      customer: SHOP(1),
      from: null,
      on: T(lang, 'Tue 6 Jan', 'الثلاثاء 6 يناير'),
    },
    {
      id: 72,
      text: 'يريد عرض سعر للثلاجة.',
      dir: 'rtl',
      customerNo: null,
      customer: null,
      from: T(lang, 'Mon 5 Jan', 'الإثنين 5 يناير'),
      on: null,
    },
  ].filter((n) => !u.closed.has(String(n.id)));

/** Twelve shops under three labels, so the plan gets its coloured line and its filter buttons. */
const planItems = (lang: Lang) =>
  Array.from({ length: 12 }, (_, i) => {
    const no = `ZZ-${4401 + i}`;
    const chip =
      i % 3 === 1
        ? { label: T(lang, 'visited', 'تمت زيارته'), tone: 'good' }
        : { label: T(lang, 'waiting', 'ينتظر'), tone: 'warn' };
    const office = { label: T(lang, 'ask the office', 'اسأل المكتب'), tone: 'neutral' };
    const order =
      i === 0
        ? [
            T(
              lang,
              'Often: 4 Crates 1L · maybe: Tea 200ml',
              'غالبًا: 4 Crates 1L · ربما: Tea 200ml'
            ),
          ]
        : [];
    return {
      name: SHOP(i + 1),
      customerNo: no,
      sub: [`${no} · ${T(lang, 'seen 3 days ago', 'زيارة قبل 3 أيام')}`, ...order],
      chips: i === 11 ? [office, chip] : [chip],
    };
  });

const nearbySection = (lang: Lang, near: boolean) => ({
  id: 'nearby',
  title: near
    ? T(lang, 'Fixture shops nearby', 'محلات تجريبية قريبة')
    : T(lang, 'Fixture shops of the route', 'محلات تجريبية على الخط'),
  blocks: [
    {
      t: 'list',
      items: [
        {
          name: 'Blue Door Shop',
          customerNo: null,
          sub: [T(lang, 'Grocery', 'بقالة'), ...(near ? [T(lang, '120 m', '120 م')] : [])],
          mapsUrl: MAPS('20.5,57.5'),
        },
        {
          name: 'متجر الباب الأزرق',
          customerNo: null,
          sub: [T(lang, 'Bakery', 'مخبز')],
          mapsUrl: 'http://maps.example.test/',
        },
        {
          name: null,
          customerNo: null,
          sub: [T(lang, 'Kiosk', 'كشك')],
          mapsUrl: MAPS('20.6,57.6'),
        },
      ],
    },
  ],
});

const readyDay = (lang: Lang, today: string, u: User) => ({
  status: 'ready',
  lang,
  day: today,
  salesman: { displayName: 'Salim Fixture', routes: ['ZZ'] },
  briefing: { id: 1, version: 1, date: today, dataStatus: 'ready', dataAsOf: {}, arComplete: true },
  header: {
    brand: 'Qareen · قرين',
    tagline: T(lang, 'Your day', 'يومك'),
    name: 'Salim Fixture',
    asOfLabel: T(lang, 'Tue 6 Jan', 'الثلاثاء 6 يناير'),
  },
  guide: {
    greeting: T(lang, 'Hello, Salim.', 'أهلاً يا سالم.'),
    line: T(lang, 'Fixture line, 4% up.', 'سطر تجريبي، 4% زيادة.'),
    stepsTitle: T(lang, 'Two steps', 'خطوتان'),
    steps: [
      {
        kind: 'visit',
        label: T(lang, 'Visit', 'زُر'),
        text: `${SHOP(1)}: ${T(lang, 'nothing for 15 days.', 'لا شيء منذ 15 يومًا.')}`,
        customers: [{ customerNo: 'ZZ-4401', name: SHOP(1) }],
      },
      {
        kind: 'collect',
        label: T(lang, 'Collect', 'حصّل'),
        text: `${SHOP(2)}: OMR 64.`,
        customers: [],
      },
    ],
    tail: T(lang, 'The list is below.', 'القائمة أدناه.'),
  },
  notes: notesFor(lang, u),
  banner: {
    tone: 'ok',
    title: T(lang, 'All fixture data is in.', 'كل البيانات التجريبية موجودة.'),
    lines: [],
    dates: '',
  },
  sections: [
    {
      id: 'standing',
      title: T(lang, 'Fixture standing', 'وضعي التجريبي'),
      badge: { label: T(lang, 'third of eight', 'الثالث من ثمانية'), tone: 'info' },
      blocks: [
        { t: 'figure', value: 'OMR 1,250', pct: '50%' },
        { t: 'text', text: T(lang, 'out of OMR 2,500', 'من أصل OMR 2,500'), tone: 'muted' },
        { t: 'progress', pct: 50, tone: 'info' },
        { t: 'text', text: T(lang, 'OMR 1,250 left.', 'بقي OMR 1,250.'), tone: 'muted' },
        {
          t: 'figure',
          label: T(lang, 'Per day', 'لكل يوم'),
          value: 'OMR 125',
          sub: T(lang, '10 days left', 'بقي 10 أيام'),
        },
        {
          t: 'figure',
          label: T(lang, 'So far', 'حتى الآن'),
          value: 'OMR 140',
          sub: T(lang, 'good', 'جيد'),
          subTone: 'good',
        },
      ],
    },
    {
      id: 'board',
      title: T(lang, 'Fixture class', 'صف تجريبي'),
      badge: { label: 'CLASS Z', tone: 'info' },
      blocks: [
        {
          t: 'list',
          items: [
            {
              name: 'Person One',
              customerNo: null,
              sub: [T(lang, '1st', 'المركز 1')],
              amount: '71%',
            },
            {
              name: 'Salim Fixture',
              customerNo: null,
              sub: [T(lang, '2nd', 'المركز 2')],
              amount: '50%',
              chips: [{ label: T(lang, 'this is you', 'هذا أنت'), tone: 'info' }],
            },
          ],
        },
      ],
    },
    {
      id: 'plan',
      title: T(lang, 'Fixture plan', 'خطة تجريبية'),
      badge: { label: T(lang, 'twelve shops', 'اثنا عشر محلًا'), tone: 'info' },
      blocks: [{ t: 'list', showFirst: 10, items: planItems(lang) }],
    },
    {
      id: 'futureCard',
      title: T(lang, 'A new card', 'بطاقة جديدة'),
      blocks: [
        { t: 'hologram' },
        { t: 'text', text: T(lang, 'Drawn like the others.', 'تُرسم كغيرها.') },
      ],
    },
    {
      id: 'collect',
      title: T(lang, 'Fixture dues', 'مستحقات تجريبية'),
      tone: 'warn',
      blocks: [
        {
          t: 'list',
          items: [
            {
              name: SHOP(2),
              customerNo: 'ZZ-4402',
              sub: [`ZZ-4402 · 31-60 ${T(lang, 'days', 'يومًا')}`],
              amount: 'OMR 64',
              tone: 'bad',
            },
          ],
        },
      ],
    },
    nearbySection(lang, false),
  ],
  footer: T(lang, 'Invented data.', 'بيانات مخترعة.'),
  chat: {
    available: true,
    left: u.plan.left ?? 9,
    limit: 30,
    allowance: false,
    quickQuestions: QUICK.map((q) => ({ id: q.id, label: q[lang] })),
  },
  // Of all this only the two bare percentages may reach the page: the widths of the class list's bars.
  figures: {
    hidden: 'RAW-FIGURE-NEVER-SHOWN',
    board: {
      available: true,
      rows: [
        { rank: 1, name: 'RAW-NAME-NEVER-SHOWN', pct: 71, you: false },
        { rank: 2, name: 'RAW-NAME-NEVER-SHOWN', pct: 50, you: true },
      ],
    },
    // Read by the server alone, to look for his customers among them.
    plan: {
      available: true,
      items: (
        u.plan.planShops ??
        planItems(lang).map(({ customerNo }) => ({ customerNo, branchCode: null }))
      ).map(({ customerNo, branchCode }) => ({
        customer_no: customerNo,
        branch_code: branchCode,
        name: 'RAW-NAME-NEVER-SHOWN',
      })),
    },
  },
});

const isOpen = (s: string) => s === 'ready' || s === 'not_ready' || s === 'no_page_today';
/** The code that goes with a planned status; 'internal' with every other one. */
const CODES: Record<number, string> = { 401: 'unauthorized', 404: 'not_found', 503: 'maintenance' };

/** The contract's rule for POST /accounts/sync: one row that breaks it, and the whole list is refused. */
function isGoodList(list: unknown): list is { id: string }[] {
  if (!Array.isArray(list) || list.length > 500) return false;
  const text = (v: unknown, shape: RegExp) => typeof v === 'string' && shape.test(v);
  const yesOrNo = (v: unknown) => v == null || typeof v === 'boolean';
  const isGood = (a: Record<string, unknown> | null) =>
    text(a?.id, /^[A-Za-z0-9_-]{8,64}$/) &&
    text(a?.username, /^[\w.@-]{1,64}$/) &&
    text(a?.role, /^[A-Z_]{2,32}$/) &&
    (a?.routeCode == null || text(a.routeCode, /^[A-Za-z0-9 _-]{0,20}$/)) &&
    (a?.fullName == null || typeof a.fullName === 'string') &&
    yesOrNo(a?.isActive) &&
    yesOrNo(a?.isTest);
  return list.every(isGood) && new Set(list.map((a) => a.id)).size === list.length;
}

export async function startFakeQareen(
  port: number,
  today: string
): Promise<{ url: string; stop: () => Promise<void> }> {
  const users = new Map<string, User>();
  const user = (id: string): User => {
    let u = users.get(id);
    if (!u) users.set(id, (u = { plan: {}, turns: [], closed: new Set(), seen: [], positions: 0 }));
    return u;
  };
  const key = vectorKey();
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => void answer(Buffer.concat(chunks)));

    async function answer(body: Buffer): Promise<void> {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const send = (status: number, o: Record<string, unknown>) => {
        res.writeHead(status, {
          'content-type': 'application/json',
          'x-qareen-request-ref': 'q_fixture',
        });
        res.end(JSON.stringify({ api: 'qareen.v1', ...o }));
      };
      const fail = (status: number, code: string) => send(status, { error: { code } });
      if (url.pathname === '/__fake/plan') {
        const { id, plan } = JSON.parse(body.toString('utf8')) as { id: string; plan: Plan };
        user(id).plan = { ...user(id).plan, ...plan };
        return send(200, { ok: true });
      }
      if (url.pathname === '/__fake/seen') {
        const u = user(url.searchParams.get('id') ?? '');
        return send(200, {
          seen: u.seen,
          turns: u.turns,
          positions: u.positions,
          browserCalls: [...users.values()]
            .flatMap((x) => x.seen)
            .filter((s) => s.browserHeaders.length > 0).length,
          unsigned: [...users.values()].flatMap((x) => x.seen).filter((s) => !s.signed).length,
        });
      }

      const h = req.headers;
      const actorText = typeof h['x-qareen-actor'] === 'string' ? h['x-qareen-actor'] : '';
      const canonical = [
        'qareen-v1',
        h['x-qareen-timestamp'],
        req.method,
        req.url,
        actorText,
        createHash('sha256').update(body).digest('hex'),
      ].join('\n');
      const want = Buffer.from(
        `v1=${createHmac('sha256', key).update(canonical, 'utf8').digest('hex')}`
      );
      const got = Buffer.from(String(h['x-qareen-signature'] ?? ''));
      const signed =
        h['x-qareen-key-id'] === VECTOR.keyId &&
        Math.abs(Date.now() - Number(h['x-qareen-timestamp'])) <= 300_000 &&
        got.length === want.length &&
        timingSafeEqual(got, want);
      const browserHeaders = [
        'origin',
        'cookie',
        'sec-fetch-site',
        'sec-fetch-dest',
        'sec-fetch-user',
      ].filter((n) => h[n] !== undefined);
      let actor: { v?: number; id?: string; role?: string } = {};
      try {
        actor = JSON.parse(Buffer.from(actorText, 'base64url').toString('utf8')) as typeof actor;
      } catch {
        /* no actor: refused below */
      }
      const u = user(String(actor.id ?? '?'));
      u.seen.push({
        method: req.method ?? '',
        path: req.url ?? '',
        body: /\/me\/location$/.test(url.pathname) ? '(position)' : body.toString('utf8'),
        signed,
        browserHeaders,
      });
      if (browserHeaders.length > 0) return fail(403, 'browser_refused');
      if (!signed) return fail(401, 'unauthorized');
      const { plan } = u;
      const path = url.pathname.replace('/api/v1/qareen', '');
      const ofNobody = ['/health', '/accounts/sync', '/plan'].includes(path);
      if (
        !ofNobody &&
        (actor.v !== 1 ||
          !/^[A-Za-z0-9_-]{8,64}$/.test(actor.id ?? '') ||
          !/^[A-Z_]{2,32}$/.test(actor.role ?? ''))
      )
        return fail(400, 'bad_request');
      const planned = plan.paths?.[path] ?? (plan.down ? 0 : plan.http || undefined);
      if (planned === 0) return void req.socket.destroy();
      if (plan.delayMs) await new Promise((r) => setTimeout(r, plan.delayMs));
      if (planned) return fail(planned, CODES[planned] ?? 'internal');

      if (req.method === 'GET' && path === '/health')
        return send(200, {
          ok: true,
          serverTime: new Date().toISOString(),
          keyId: VECTOR.keyId,
          keySlot: 'current',
          today:
            'today' in plan
              ? plan.today
              : { day: today, workingDay: true, pilots: 8, pages: 8, linked: 8 },
        });
      if (req.method === 'POST' && path === '/accounts/sync') {
        const { accounts } = JSON.parse(body.toString('utf8')) as { accounts?: unknown };
        if (body.length > 256 * 1024 || !isGoodList(accounts)) return fail(400, 'bad_request');
        return send(200, { received: accounts.length, recorded: accounts.length, linked: 0 });
      }
      if (req.method === 'GET' && path === '/plan')
        return send(200, { plan: plan.routePlan ?? null });

      const status = plan.status ?? 'ready';
      const lang: Lang = url.searchParams.get('lang') === 'ar' ? 'ar' : 'en';
      const left = plan.left ?? 9;
      const view = (a: Asked) => {
        const open = a.polls < (plan.pendingPolls ?? 1);
        return {
          day: today,
          turn: a.turn,
          question: a.question,
          questionDir: a.dir,
          state: open ? 'pending' : 'answered',
          answer: open ? null : (plan.answer ?? 'Fixture answer.\n✓ Saved: a fixture note'),
          answerDir: open ? null : 'ltr',
          answerCode: null,
          beforeCorrection: false,
          askedAt: 'x',
          answeredAt: open ? null : 'x',
        };
      };

      if (req.method === 'GET' && path === '/me/day') {
        if (!isOpen(status)) return send(200, { status, lang });
        return status === 'ready'
          ? send(200, readyDay(lang, today, u))
          : send(200, {
              status,
              lang,
              day: today,
              nextDay: status === 'no_page_today' ? '2027-01-10' : null,
              salesman: { displayName: 'Salim Fixture' },
              notes: notesFor(lang, u),
              chat: { available: false },
            });
      }
      if (req.method === 'GET' && path === '/me/chat') {
        if (!isOpen(status)) return send(200, { status, lang });
        const pending = u.turns.map(view).find((t) => t.state === 'pending');
        return send(200, {
          status,
          lang,
          today,
          windowFrom: today,
          viewDays: 30,
          messages: u.turns.map(view),
          nextBefore: null,
          available: status === 'ready',
          left,
          limit: 30,
          allowance: false,
          maxChars: 500,
          pending: pending
            ? {
                day: today,
                turn: pending.turn,
                ageMs: Date.now() - (u.turns.find((t) => t.turn === pending.turn)?.at ?? 0),
              }
            : null,
          pollAfterMs: pending ? 3000 : null,
          retry: null,
          quickQuestions:
            status === 'ready' ? QUICK.map((q) => ({ id: q.id, label: q[lang] })) : [],
          dataTo: '2026-01-05',
        });
      }
      if (req.method === 'POST' && path === '/me/chat') {
        const q = JSON.parse(body.toString('utf8')) as {
          requestId: string;
          text?: string;
          quick?: string;
          lang?: Lang;
        };
        if (status !== 'ready') return send(200, { status, outcome: 'not_ready', keepText: true });
        const again = u.turns.find((t) => t.requestId === q.requestId);
        if (again) return send(200, { status, outcome: 'replay', day: today, turn: again.turn });
        const outcome = plan.outcomes?.shift() ?? 'started';
        if (outcome !== 'started')
          return send(200, outcome === 'empty' ? { outcome } : { outcome, keepText: true });
        const question = q.text ?? QUICK.find((x) => x.id === q.quick)?.[q.lang ?? 'en'] ?? '?';
        const turn = u.turns.length + 1;
        u.turns.push({
          turn,
          requestId: q.requestId,
          question,
          dir: /[\u0600-\u06ff]/.test(question) ? 'rtl' : 'ltr',
          polls: 0,
          at: Date.now(),
        });
        if (plan.loseNextReply) {
          plan.loseNextReply = false;
          return void req.socket.destroy();
        }
        return send(202, { status, outcome: 'started', day: today, turn, pollAfterMs: 3000 });
      }
      const poll = /^\/me\/chat\/turns\/(\d+)$/.exec(path);
      if (req.method === 'GET' && poll) {
        const t = u.turns.find(
          (x) => x.turn === Number(poll[1]) && url.searchParams.get('day') === today
        );
        if (!t) return fail(404, 'not_found');
        await new Promise((r) =>
          setTimeout(r, Math.min(300, Number(url.searchParams.get('waitMs') ?? 0)))
        );
        const now = view(t);
        t.polls += 1;
        return send(200, { status, ...now, pollAfterMs: now.state === 'pending' ? 300 : null });
      }
      const done = /^\/me\/notes\/(\d+)\/done$/.exec(path);
      if (req.method === 'POST' && done) {
        if (!['71', '72'].includes(done[1]!)) return fail(404, 'not_found');
        const already = u.closed.has(done[1]!);
        u.closed.add(done[1]!);
        return send(200, { status, ok: true, already });
      }
      if (req.method === 'POST' && path === '/me/location') {
        if (plan.noLocation) return fail(404, 'not_found');
        const p = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
        if (typeof p.lat !== 'number' || typeof p.lon !== 'number') return fail(400, 'bad_request');
        u.positions += 1;
        if (status === 'no_page_today')
          return send(200, { status, outcome: 'ignored', section: null, items: [] });
        return send(200, {
          status,
          outcome: 'stored',
          source: plan.source ?? 'phone',
          section: nearbySection(p.lang === 'ar' ? 'ar' : 'en', true),
          items: [],
          yourShops: plan.yourShops ?? [],
        });
      }
      if (req.method === 'GET' && path === '/me/nearby')
        return plan.noLocation
          ? fail(404, 'not_found')
          : send(200, {
              status,
              source: plan.source ?? 'route',
              section: nearbySection(lang, false),
              items: [],
              yourShops: plan.yourShops ?? [],
            });
      return fail(404, 'not_found');
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const { port: bound } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${bound}`,
    stop: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
