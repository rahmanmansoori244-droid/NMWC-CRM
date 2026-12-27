/**
 * Qareen (2026-12): the shapes of the engine's answers, checked before anything is drawn.
 * Unknown fields are ignored at every level; an unknown section id is kept, an unknown block
 * left out, an unknown tone drawn plain. What no screen draws is not read at all. An item or a
 * side text of another shape is left out, never the page it stands on, and the log says so.
 *
 * `figures` holds raw measures and colleagues' rows that the cards leave out on purpose. Two
 * things of it are read: the percentages of the class list, as bare numbers, for the thin bars
 * under its rows (owner, 2026-12-22; no name, no place, not which row is his), and the codes of
 * the shops of his own plan, which the CRM looks up among its own records (lib/his-shops.ts) and
 * does not pass on.
 *
 * No secret here, and only its types reach the browser.
 */
import { z } from 'zod';
import { PLAN_DAYS, type EnginePlan } from '../route-plan';

export const QAREEN_API = 'qareen.v1';

/** There is a salesman, with a page or at least his notes and his chats. */
const OPEN = ['ready', 'not_ready', 'no_page_today'] as const;
/** These come alone: the body holds nothing else. */
const CLOSED = [
  'not_linked',
  'not_covered',
  'switched_off',
  'not_in_pilot',
  'not_salesman',
] as const;
/** Who he is today, as the engine says it on every answer about him. */
export const STATUSES = [...OPEN, ...CLOSED] as const;
export type OpenStatus = (typeof OPEN)[number];
export type ClosedStatus = (typeof CLOSED)[number];
export type QareenStatus = OpenStatus | ClosedStatus;

export const NOT_TAKEN = ['busy', 'limited', 'allowance', 'resting', 'too_long', 'empty'] as const;
export const ANSWER_CODES = ['failed', 'refused', 'unfinished'] as const;
export const TURN_STATES = ['answered', 'pending', 'failed', 'refused'] as const;
export const QUICK_IDS = ['what_first', 'who_owes', 'explain'] as const;
export type QuickId = (typeof QUICK_IDS)[number];

/** What every caller sees. `body` holds the engine's own codes (status, outcome, answerCode). */
export type QareenResult<T> =
  | { state: 'answered'; body: T }
  | { state: 'unreachable' }
  | { state: 'not_connected' };

const isIn = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && (list as readonly string[]).includes(v);
const objectOf = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** How much of the answer being checked did not fit. A check runs in one go: none comes between. */
const leftOut = { count: 0 };
const counted = <T>(instead: T): T => {
  leftOut.count += 1;
  return instead;
};

const text = z.string();
/** Missing or null: null. Of another shape: null too, and counted. */
const orNull = <T extends z.ZodTypeAny>(of: T) =>
  of
    .nullish()
    .catch(() => counted(null))
    .transform((v) => (v ?? null) as z.output<T> | null);
const maybe = orNull(text);
/** Not counted, because his page loses nothing: a tone we do not know is drawn plain. */
const ifKnown = <T extends z.ZodTypeAny>(of: T) =>
  of
    .nullish()
    .catch(null)
    .transform((v) => (v ?? null) as z.output<T> | null);
/** A day that exists: "2026-02-30" is none. */
const isoDay = text.date();
const count = z.number().int().nonnegative();
/** Unknown: the browser decides. */
const dir = z.enum(['ltr', 'rtl', 'auto']).catch('auto');

/** Item by item: an item of a shape we do not know is left out; the rest is drawn. */
const keep = <T extends z.ZodTypeAny>(item: T, xs: unknown[]): z.output<T>[] =>
  xs.flatMap((x) => {
    const r = item.safeParse(x);
    return r.success ? [r.data as z.output<T>] : counted([]);
  });
/** The list must be there. */
const each = <T extends z.ZodTypeAny>(item: T) =>
  z.array(z.unknown()).transform((xs) => keep(item, xs));
/** The list may be missing. */
const maybeEach = <T extends z.ZodTypeAny>(item: T) =>
  orNull(z.array(z.unknown())).transform((xs) => keep(item, xs ?? []));

const chip = z.object({
  label: text,
  tone: z.enum(['good', 'warn', 'info', 'neutral', 'bad']).catch('neutral'),
});
const item = z.object({
  /** Can be missing: '' here, and what stands under it is drawn. */
  name: text.nullish().transform((v) => v ?? ''),
  sub: maybeEach(text),
  amount: maybe,
  chips: maybeEach(chip),
  tone: ifKnown(z.enum(['bad'])),
  mapsUrl: maybe,
  /** The ERP's customer number: the name opens the customer in the CRM, if he may see him there. */
  customerNo: maybe,
});
const block = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('text'),
    text,
    tone: ifKnown(z.enum(['muted', 'small', 'warn', 'bad', 'good'])),
  }),
  z.object({
    t: z.literal('figure'),
    value: text,
    /** The contract names no type; the bar's own `pct` is a number of 0 to 100: 35 reads "35%". */
    pct: orNull(z.union([text, z.number().finite().transform((n) => `${n}%`)])),
    label: maybe,
    sub: maybe,
    subTone: ifKnown(z.enum(['good', 'bad'])),
  }),
  z.object({
    t: z.literal('progress'),
    pct: z
      .number()
      .finite()
      .transform((n) => Math.max(0, Math.min(100, n))),
    tone: z.enum(['good', 'info', 'warn']).catch('info'),
  }),
  z.object({
    t: z.literal('list'),
    items: each(item),
    showFirst: ifKnown(z.number().int().positive()),
  }),
]);
const KINDS: readonly string[] = block.options.map((o) => o.shape.t.value);
/** A block of a new kind is skipped, as the contract says: not counted. */
const isNewKind = (b: unknown) => {
  const t = objectOf(b)?.t;
  return typeof t === 'string' && !KINDS.includes(t);
};
/** `id` is ANY text, never an enum: a card we do not know is drawn like the others. */
const section = z.object({
  id: text,
  title: text,
  badge: orNull(chip),
  tone: ifKnown(z.enum(['warn'])),
  blocks: z
    .array(z.unknown())
    .catch(() => counted([]))
    .transform((xs) => keep(block, xs.filter((b) => !isNewKind(b)))),
});
const note = z.object({
  id: z.union([count, text]).transform(String),
  text,
  dir,
  customer: maybe,
  from: maybe,
  on: maybe,
});
const quick = z.object({ id: z.enum(QUICK_IDS), label: text });
const step = z.object({
  kind: text,
  label: text,
  text,
  customers: maybeEach(z.object({ name: text })),
});
const banner = z.object({
  tone: z.enum(['ok', 'behind', 'stale', 'unknown']).catch('unknown'),
  title: text,
  lines: maybeEach(text),
  dates: maybe,
});

/**
 * The one reader of `figures`: see the header. In the engine's order; null when in doubt. A bar is
 * 0 to 100 wide and no more than that goes to the phone: where the card says "below 0%", or rounds,
 * the page must not hold the number itself.
 */
function classBars(figures: unknown): number[] | null {
  const board = objectOf(objectOf(figures)?.board);
  if (board?.available !== true || !Array.isArray(board.rows)) return null;
  const bars = board.rows.map((row) => objectOf(row)?.pct);
  if (!bars.every((n): n is number => typeof n === 'number' && Number.isFinite(n))) return null;
  return bars.map((n) => Math.round(Math.max(0, Math.min(100, n))));
}

/** A shop as the ERP names it. `skip`: not to be sold to, or nobody has sold to it for a year. */
export type PlanShop = { customerNo: string; branchCode: string | null; skip: boolean };
/** The shops of today's plan, in the engine's order; none when in doubt. */
function planShops(figures: unknown): PlanShop[] {
  const plan = objectOf(objectOf(figures)?.plan);
  if (plan?.available !== true || !Array.isArray(plan.items)) return [];
  return plan.items.flatMap((x): PlanShop[] => {
    const o = objectOf(x);
    if (typeof o?.customer_no !== 'string' || o.customer_no === '') return [];
    const branchCode = typeof o.branch_code === 'string' ? o.branch_code : null;
    const skip = o.doNotSell === true || o.dormant === true;
    return [{ customerNo: o.customer_no, branchCode, skip }];
  });
}

const readyDay = z
  .object({
    status: z.literal('ready'),
    day: isoDay,
    salesman: z.object({ displayName: text }),
    briefing: z.object({ arComplete: z.boolean().catch(true) }).catch({ arComplete: true }),
    header: z.object({ brand: text, tagline: maybe, asOfLabel: maybe }),
    guide: z.object({
      greeting: text,
      line: maybe,
      stepsTitle: maybe,
      steps: maybeEach(step),
      tail: maybe,
    }),
    notes: maybeEach(note),
    banner: orNull(banner),
    sections: each(section),
    footer: maybe,
    /** Closed when in doubt. */
    chat: z
      .object({ available: z.boolean(), left: orNull(count), quickQuestions: maybeEach(quick) })
      .catch(() => counted({ available: false, left: null, quickQuestions: [] })),
    figures: z.unknown(),
  })
  .transform(({ figures, ...day }) => ({
    ...day,
    boardBars: classBars(figures),
    planShops: planShops(figures),
  }));
/** No figure of an earlier day: whatever else such an answer holds is not read. */
const waitingDay = z.object({
  status: z.enum(['not_ready', 'no_page_today']),
  day: isoDay,
  nextDay: orNull(isoDay),
  notes: maybeEach(note),
});

const turnFields = {
  day: isoDay,
  turn: count,
  question: text,
  questionDir: dir,
  state: text,
  answer: maybe,
  answerDir: dir.nullish().transform((v) => v ?? 'auto'),
  /** Strict: a turn whose code cannot be read is left out, never shown with its answer. */
  answerCode: text.nullish().transform((v) => v ?? null),
  beforeCorrection: z.boolean().catch(false),
};
type SentTurn = { state: string; answer: string | null; answerCode: string | null };
type TurnState = (typeof TURN_STATES)[number];
type AnswerCode = (typeof ANSWER_CODES)[number] | 'unknown';
/**
 * A state or a code we do not know costs that one turn its answer ('unknown'), never the whole
 * history. A turn that failed without a code reads as its state.
 */
function asTurn<T extends SentTurn>(m: T) {
  const strange = strangeTurn(m) !== null;
  const state: TurnState = isIn(TURN_STATES, m.state) ? m.state : 'failed';
  let answerCode = (strange ? 'unknown' : m.answerCode) as AnswerCode | null;
  if (answerCode === null && m.answer === null && state !== 'pending') {
    answerCode = state === 'answered' ? 'unknown' : state;
  }
  return { ...m, state, answerCode, answer: strange ? null : m.answer };
}
const turn = z.object(turnFields).transform(asTurn);
const polledTurn = z.object({ ...turnFields, pollAfterMs: ifKnown(count) }).transform(asTurn);
const chatPage = z.object({
  status: z.enum(OPEN),
  today: isoDay,
  /** Oldest first, as the engine sends them. */
  messages: each(turn),
  nextBefore: orNull(text.regex(/^\d{4}-\d{2}-\d{2}\.\d{1,6}$/)),
  available: z.boolean().catch(() => counted(false)),
  left: orNull(count),
  maxChars: z.number().int().positive().catch(500),
  pending: orNull(
    z.object({
      day: isoDay,
      turn: count,
      // Two clocks can make it a little less than nothing. What counts is that a turn is pending.
      ageMs: z
        .number()
        .catch(0)
        .transform((n) => Math.max(0, n)),
    })
  ),
  retry: maybe,
  quickQuestions: maybeEach(quick),
  dataTo: orNull(isoDay),
});
const taken = z.object({ outcome: z.enum(['started', 'replay']), day: isoDay, turn: count });
/** `soon`, with 'resting' only: nothing is wrong, too many questions are being answered at this moment. */
const notTaken = z.object({
  outcome: z.enum(NOT_TAKEN),
  soon: z.boolean().optional().catch(undefined),
});
const done = z.object({ ok: z.literal(true), already: z.boolean().catch(false) });
/** `/health`, for the morning job: null when the engine cannot tell. Numbers of people, no name. */
const health = z.object({
  today: orNull(
    z.object({ workingDay: z.boolean(), pilots: count, pages: count, linked: orNull(count) })
  ),
});
/**
 * The shops near him. The contract text of the two location calls is not here yet (2026-12-23),
 * so the reader takes the list and one word, `source`, and nothing else can fail it. The raw
 * shops, the time and the channel beside the list stay on the server: no screen needs them.
 *
 * `yourShops`: the customers of his own routes near him, the nearest first, as codes. The CRM looks
 * them up and shows those whose records lack something; the codes stay on the server. An engine that
 * does not know them yet leaves them out.
 */
const yourShop = z.object({
  customerNo: text.min(1),
  branchCode: maybe,
  /** For a shop with a pin of its own; one that is only known by its area has the area's name. */
  distanceM: ifKnown(z.number().finite().nonnegative()),
  area: maybe,
});
const nearby = z
  .object({ section: orNull(section), source: orNull(text), yourShops: maybeEach(yourShop) })
  .transform(({ section, source, yourShops }) => ({
    section,
    ofRoute: source === 'route',
    yourShops,
  }));

/** Above any plan there can be: the rows of a longer answer are not looked at one by one. */
const MAX_PLAN_ROWS = 20_000;
const planShop = {
  route: text,
  customerNo: text,
  /** Null: the customer's plain code. */
  branchCode: text.nullable().transform((v) => v?.trim() || null),
};
const planRow = z.object({
  ...planShop,
  days: text.transform((v) => v.split(',')).pipe(z.array(z.enum(PLAN_DAYS))),
});
/** A shop without a visit: on the Friday alone, where RoutePro parks a closed one, or on no day. */
const noVisitRow = z
  .object({ ...planShop, days: z.enum(['FRI', '']) })
  .transform(({ days, ...shop }) => ({ ...shop, parked: days === 'FRI' }));
const planHead = { version: text, planDate: orNull(isoDay), routes: z.array(text) };
/**
 * Whole or not at all: a row that is left out would take a shop off somebody's list of today. A
 * row is a list; what stands where in it is said by `columns`, and a new column is ignored.
 */
const plan = z
  .object({
    ...planHead,
    columns: z.array(text).max(20),
    rows: z.array(z.array(z.unknown())),
    /** An older engine does not send it. */
    noVisit: z.array(z.array(z.unknown())).optional(),
  })
  .refine(({ rows, noVisit = [] }) => rows.length + noVisit.length <= MAX_PLAN_ROWS)
  .transform(({ columns, rows, noVisit, ...head }) => {
    const named = (list: unknown[][]) =>
      list.map((row) => Object.fromEntries(columns.map((name, i) => [name, row[i]])));
    return { ...head, rows: named(rows), ...(noVisit && { noVisit: named(noVisit) }) };
  })
  .pipe(z.object({ ...planHead, rows: z.array(planRow), noVisit: z.array(noVisitRow).optional() }));

export type Chip = z.output<typeof chip>;
export type Item = z.output<typeof item>;
export type Block = z.output<typeof block>;
export type Section = z.output<typeof section>;
export type Note = z.output<typeof note>;
export type QuickQuestion = z.output<typeof quick>;
export type ReadyDay = z.output<typeof readyDay>;
export type WaitingDay = z.output<typeof waitingDay>;
export type Turn = z.output<typeof turn>;
export type PolledTurn = z.output<typeof polledTurn>;
export type ChatPage = z.output<typeof chatPage>;
/** One of the five statuses that come alone. Any call can be answered with it. */
export type ClosedAnswer = { status: ClosedStatus };
export type DayAnswer = ReadyDay | WaitingDay | ClosedAnswer;
export type ChatAnswer = ChatPage | ClosedAnswer;
export type AskAnswer =
  | z.output<typeof taken>
  | z.output<typeof notTaken>
  | { outcome: 'not_ready'; status: QareenStatus };
export type PollAnswer = PolledTurn | ClosedAnswer;
export type DoneAnswer = z.output<typeof done> | ClosedAnswer;
/**
 * `pilots`: the salesmen who should have a page today. `pages`: how many of those are made.
 * `linked`: how many of these salesmen have a linked CRM account.
 */
export type HealthAnswer = z.output<typeof health>;
/**
 * `ofRoute`: the engine says that this is his route's list, not one near a position. A status that
 * comes alone: the page it was asked from is out of date.
 */
export type NearbyAnswer = z.output<typeof nearby> | ClosedAnswer | { status: 'no_page_today' };

/**
 * `code`: what the log line says. `strange`: a code we do not know, or a page of another day
 * (logged at error level).
 */
export type Parsed<T> =
  | { ok: true; value: T; code: string; strange: boolean }
  | { ok: false; code: string; strange: boolean };
type Refused = Extract<Parsed<never>, { ok: false }>;
const refused = (code: string, strange = false): Refused => ({ ok: false, code, strange });

/** Only what looks like a code is repeated in a log line; anything else the engine sent is not. */
const shown = (v: unknown) =>
  typeof v === 'string' && /^[a-z_]{1,32}$/.test(v) ? v : 'unreadable';
const unknownCode = (v: unknown) => refused(`unknown:${shown(v)}`, true);

function fits<T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  json: unknown,
  code: string,
  strange = false
): Parsed<T> {
  leftOut.count = 0;
  const r = schema.safeParse(json);
  // The issues are never read: they quote what was received.
  if (!r.success) return refused('bad_shape');
  const partly = leftOut.count > 0 && !strange;
  return { ok: true, value: r.data, code: partly ? 'left_out' : code, strange };
}
/** `not_salesman` is an answer too, but nobody else is asked for (./identity.ts): strange. */
const statusAlone = (status: ClosedStatus): Parsed<ClosedAnswer> => ({
  ok: true,
  value: { status },
  code: status,
  strange: status === 'not_salesman',
});

type Envelope = { ok: true; o: Record<string, unknown> } | Refused;
/** Every answer is an object of the agreed API. */
function ofTheApi(json: unknown): Envelope {
  const o = objectOf(json);
  if (!o) return refused('bad_shape');
  return o.api === QAREEN_API ? { ok: true, o } : refused('wrong_api');
}
/** And one about a salesman names no status we do not know. */
function envelope(json: unknown): Envelope {
  const e = ofTheApi(json);
  if (e.ok && e.o.status != null && !isIn(STATUSES, e.o.status)) return unknownCode(e.o.status);
  return e;
}
/** What to log about a turn whose state or code we do not know. */
function strangeTurn(m: unknown): string | null {
  const o = objectOf(m);
  if (!o) return null;
  if (!isIn(TURN_STATES, o.state)) return `unknown:${shown(o.state)}`;
  if (o.answerCode == null || isIn(ANSWER_CODES, o.answerCode)) return null;
  return `unknown:${shown(o.answerCode)}`;
}

/** `today`: the Oman date when the call began. */
export function parseDay(json: unknown, today: string): Parsed<DayAnswer> {
  const e = envelope(json);
  if (!e.ok) return e;
  const { status } = e.o;
  if (isIn(CLOSED, status)) return statusAlone(status);
  if (status === 'ready') {
    const r = fits<ReadyDay>(readyDay, json, status);
    // An earlier day's figures would pass for today's. A later day is drawn: a call can cross
    // midnight.
    return r.ok && r.value.day < today ? refused('other_day', true) : r;
  }
  if (isIn(OPEN, status)) return fits<DayAnswer>(waitingDay, json, status);
  return unknownCode(status);
}

export function parseChat(json: unknown): Parsed<ChatAnswer> {
  const e = envelope(json);
  if (!e.ok) return e;
  const { status, messages } = e.o;
  if (isIn(CLOSED, status)) return statusAlone(status);
  if (!isIn(OPEN, status)) return unknownCode(status);
  const odd = Array.isArray(messages) ? (messages.map(strangeTurn).find(Boolean) ?? null) : null;
  return fits<ChatAnswer>(chatPage, json, odd ?? status, odd !== null);
}

export function parseAsk(json: unknown): Parsed<AskAnswer> {
  const e = envelope(json);
  if (!e.ok) return e;
  const { outcome, status } = e.o;
  if (outcome === 'started' || outcome === 'replay') return fits<AskAnswer>(taken, json, outcome);
  if (isIn(NOT_TAKEN, outcome)) return fits<AskAnswer>(notTaken, json, outcome);
  // Nothing was asked, because he has no page today: the status is the reason. It can also come
  // alone.
  if (outcome === 'not_ready' || (outcome === undefined && isIn(CLOSED, status))) {
    if (!isIn(STATUSES, status)) return unknownCode(status);
    const strange = status === 'not_salesman';
    const code = strange ? status : 'not_ready';
    return { ok: true, value: { outcome: 'not_ready', status }, code, strange };
  }
  return unknownCode(outcome);
}

export function parseTurn(json: unknown): Parsed<PollAnswer> {
  const e = envelope(json);
  if (!e.ok) return e;
  const { status, state, answerCode } = e.o;
  if (state === undefined && isIn(CLOSED, status)) return statusAlone(status);
  const odd = strangeTurn(e.o);
  return fits<PollAnswer>(polledTurn, json, odd ?? shown(answerCode ?? state), odd !== null);
}

export function parseDone(json: unknown): Parsed<DoneAnswer> {
  const e = envelope(json);
  if (!e.ok) return e;
  const { status, ok, already } = e.o;
  if (ok === undefined && isIn(CLOSED, status)) return statusAlone(status);
  return fits<DoneAnswer>(done, json, already === true ? 'already' : 'done');
}

/** POST /me/location and GET /me/nearby. */
export function parseNearby(json: unknown): Parsed<NearbyAnswer> {
  const e = envelope(json);
  if (!e.ok) return e;
  const { status, outcome } = e.o;
  if (isIn(CLOSED, status)) return statusAlone(status);
  // His day off, declared after his page was drawn: no shops near him are shown and no position is
  // asked for (owner, 2026-12-22), whatever was sent.
  if (status === 'no_page_today') {
    return { ok: true, value: { status }, code: status, strange: false };
  }
  const odd = outcome != null && !isIn(['stored', 'outside_oman'], outcome);
  const code = odd ? `unknown:${shown(outcome)}` : shown(outcome ?? status ?? 'list');
  return fits<NearbyAnswer>(nearby, json, code, odd);
}

/** POST /accounts/sync. The engine takes the whole list or refuses it: nothing else is needed. */
export function parseAccounts(json: unknown): Parsed<null> {
  const e = ofTheApi(json);
  return e.ok ? { ok: true, value: null, code: 'taken', strange: false } : e;
}

/** GET /health. That there is an answer says that the engine is up and takes our key. */
export function parseHealth(json: unknown): Parsed<HealthAnswer> {
  const e = ofTheApi(json);
  return e.ok ? fits<HealthAnswer>(health, json, 'up') : e;
}

/** GET /plan. Null when the engine has no plan on file. */
export function parsePlan(json: unknown): Parsed<EnginePlan | null> {
  const e = ofTheApi(json);
  if (!e.ok) return e;
  if (e.o.plan === null) return { ok: true, value: null, code: 'no_plan', strange: false };
  return fits<EnginePlan | null>(plan, e.o.plan, 'plan');
}
