import 'server-only';

/**
 * Qareen (2026-12): the only place that calls the engine, another NMWC system. Every call is
 * signed, follows no redirect, gives up after a few seconds and is never tried again. An answer
 * that is not of the agreed size, or whose needed fields do not fit, is one result,
 * `unreachable`; the reason goes to the log as a code, with the engine's own reference. An item
 * or a side text that does not fit is left out, and the log says `left_out`.
 * Never logged: the key, a signature, who asked, his words, an answer, a row of the list of
 * accounts, the engine's address.
 */
import { createHash, createHmac } from 'node:crypto';
import { logger } from '@/lib/logger';
import { checkLimitLocal } from '@/lib/rate-limit';
import type { EnginePlan } from '@/lib/route-plan';
import { omanDateISO } from '@/lib/tz';
import type { QareenAccount } from './accounts';
import { qareenConfigured } from './config';
import type { QareenActor } from './identity';
import type { QareenLang } from './lang';
import {
  QAREEN_API,
  parseAccounts,
  parseAsk,
  parseChat,
  parseDay,
  parseDone,
  parseHealth,
  parseNearby,
  parsePlan,
  parseTurn,
  type AskAnswer,
  type ChatAnswer,
  type DayAnswer,
  type DoneAnswer,
  type HealthAnswer,
  type NearbyAnswer,
  type Parsed,
  type PollAnswer,
  type QareenResult,
  type QuickId,
} from './schema';

const BASE = '/api/v1/qareen';
const TIMEOUT_MS = 8_000;
/** The engine holds a poll for POLL_WAIT_MS at most. */
const POLL_TIMEOUT_MS = 5_000;
const POLL_WAIT_MS = 4_000;
const MAX_BYTES = 512 * 1024;
/**
 * Counted by their `{` before the answer is parsed; no page comes near it. Items are checked one
 * by one: half a megabyte of empty ones would hold this whole server process for seconds.
 */
const MAX_OBJECTS = 5_000;
/**
 * All salesmen share one allowance at the engine, and whether a refused call counts there is not
 * known: one of them in a loop must not use it up. An ordinary day never meets this limit.
 */
const PER_SALESMAN = { capacity: 120, refillPerSec: 2 };
/** The morning job asks for nobody: a bucket of its own. No account's id is this short. */
const NOBODY = 'morning';
/** The contract's error codes: the only words of a refusal that reach a log. */
const ERROR_CODES = new Set([
  'bad_request',
  'unauthorized',
  'browser_refused',
  'not_found',
  'rate_limited',
  'not_configured',
  'maintenance',
  'internal',
]);

/**
 * The contract's signing rule, word for word: the text that is signed is six parts, one a
 * line. The ONE reader of the key's value; it returns headers, never the key.
 */
export function sign(input: {
  method: 'GET' | 'POST';
  url: URL;
  /** base64url of the actor's JSON, exactly as it goes into the header; null for none. */
  actor: string | null;
  /** The very bytes that are sent; null when there is no body. */
  bytes: Uint8Array | null;
  timestamp: number;
}): Record<string, string> {
  const { method, url, actor, bytes, timestamp } = input;
  const bodyHash = createHash('sha256').update(bytes ?? new Uint8Array(0)).digest('hex');
  const canonical = [
    'qareen-v1',
    String(timestamp),
    method,
    url.pathname + url.search,
    actor ?? '',
    bodyHash,
  ].join('\n');
  const signature = createHmac('sha256', (process.env.NMWC_ENGINE_KEY ?? '').trim())
    .update(canonical, 'utf8')
    .digest('hex');
  return {
    'X-Qareen-Key-Id': (process.env.NMWC_ENGINE_KEY_ID ?? '').trim(),
    'X-Qareen-Timestamp': String(timestamp),
    ...(actor === null ? {} : { 'X-Qareen-Actor': actor }),
    'X-Qareen-Signature': `v1=${signature}`,
    ...(bytes === null ? {} : { 'Content-Type': 'application/json' }),
  };
}

type Op =
  'day' | 'chat' | 'ask' | 'poll' | 'done' | 'location' | 'nearby' | 'accounts' | 'health' | 'plan';
type Call<T> = {
  op: Op;
  method: 'GET' | 'POST';
  path: string;
  /** Null on the three calls of the morning job: they are about nobody who is signed in. */
  actor: QareenActor | null;
  body?: Record<string, unknown>;
  timeoutMs?: number;
  parse: (json: unknown) => Parsed<T>;
};
/** What the exported functions see; `code` never leaves this file. */
type Raw<T> =
  | { state: 'answered'; body: T }
  | { state: 'unreachable'; code: string }
  | { state: 'not_connected' };

/** Reads at most MAX_BYTES; null when there is more. */
async function readCapped(res: Response): Promise<string | null> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return Buffer.concat(chunks).toString('utf8');
    size += value.byteLength;
    if (size > MAX_BYTES) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
}

function parsedJson(text: string | null): unknown {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return undefined; // the error quotes the text: never read
  }
}

/**
 * The code of a refusal, if the engine itself made it and it is one of the contract's. Whatever
 * the host in front of the engine says is `http_error`. Nothing else of the body is used.
 */
function refusalCode(text: string | null): string {
  const body = parsedJson(text) as { api?: unknown; error?: { code?: unknown } } | null | undefined;
  const said = body?.api === QAREEN_API ? body.error?.code : undefined;
  return typeof said === 'string' && ERROR_CODES.has(said) ? said : 'http_error';
}

async function call<T>(c: Call<T>): Promise<Raw<T>> {
  if (!qareenConfigured()) return { state: 'not_connected' };
  const startedAt = Date.now();
  let http: number | null = null;
  let ref: string | null = null;
  /** The one log line of this call: these six fields and nothing else. */
  const write = (level: 'info' | 'warn' | 'error', code: string): void => {
    const line = { evt: 'qareen', op: c.op, http, ms: Date.now() - startedAt, code, ref };
    if (level === 'error') logger.error(line, 'qareen.call');
    else if (level === 'warn') logger.warn(line, 'qareen.call');
    else logger.info(line, 'qareen.call');
  };
  const lost = (code: string, level: 'warn' | 'error' = 'warn'): Raw<T> => {
    write(level, code);
    return { state: 'unreachable', code };
  };
  const bucket = `qareen:${c.actor?.id ?? NOBODY}`;
  if (!checkLimitLocal(bucket, PER_SALESMAN).ok) return lost('too_many');
  try {
    const url = new URL(BASE + c.path, new URL((process.env.NMWC_ENGINE_URL ?? '').trim()).origin);
    const actor =
      c.actor === null ? null : Buffer.from(JSON.stringify(c.actor), 'utf8').toString('base64url');
    // One set of bytes: hashed and sent.
    const bytes = c.body === undefined ? null : new TextEncoder().encode(JSON.stringify(c.body));
    const res = await fetch(url, {
      method: c.method,
      headers: sign({ method: c.method, url, actor, bytes, timestamp: Date.now() }),
      ...(bytes === null ? {} : { body: bytes }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(c.timeoutMs ?? TIMEOUT_MS),
    });
    http = res.status;
    const sentRef = res.headers.get('x-qareen-request-ref');
    ref = sentRef !== null && /^[\w.-]{1,64}$/.test(sentRef) ? sentRef : null;
    const text = await readCapped(res);
    // 401 and 403: the key, its id or a clock is wrong, and every call fails until it is put right.
    if (!res.ok) return lost(refusalCode(text), http === 401 || http === 403 ? 'error' : 'warn');
    if (text === null || text.split('{', MAX_OBJECTS + 2).length - 1 > MAX_OBJECTS) {
      return lost('too_large');
    }
    const parsed = c.parse(parsedJson(text));
    if (!parsed.ok) return lost(parsed.code, parsed.strange ? 'error' : 'warn');
    const partly = parsed.code === 'left_out';
    write(parsed.strange ? 'error' : partly ? 'warn' : 'info', parsed.code);
    return { state: 'answered', body: parsed.value };
  } catch (err) {
    // The error's class only: its text or its cause can hold the engine's address.
    const name = err instanceof Error ? err.name : '';
    return lost(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network');
  }
}

const plain = <T>(r: Raw<T>): QareenResult<T> =>
  r.state === 'unreachable' ? { state: 'unreachable' } : r;

export async function getQareenDay(
  actor: QareenActor,
  lang: QareenLang
): Promise<QareenResult<DayAnswer>> {
  const today = omanDateISO(); // before the call, which can cross midnight
  const r = plain(
    await call({
      op: 'day',
      method: 'GET',
      path: `/me/day?lang=${lang}`,
      actor,
      parse: (json) => parseDay(json, today),
    })
  );
  // Something on the page has no Arabic yet. It is drawn as it came and he is told nothing; whoever
  // keeps the engine is.
  const day = r.state === 'answered' && r.body.status === 'ready' ? r.body : null;
  if (lang === 'ar' && day && !day.briefing.arComplete) {
    logger.warn({ evt: 'qareen', op: 'day', code: 'ar_incomplete' }, 'qareen.ar_incomplete');
  }
  return r;
}

/** `before`: the `nextBefore` the engine sent with a page, for the page before it. */
export async function getQareenChat(
  actor: QareenActor,
  lang: QareenLang,
  before?: string
): Promise<QareenResult<ChatAnswer>> {
  const path = `/me/chat?lang=${lang}${before === undefined ? '' : `&before=${before}`}`;
  return plain(await call({ op: 'chat', method: 'GET', path, actor, parse: parseChat }));
}

export async function askQareen(
  actor: QareenActor,
  q: { requestId: string; lang: QareenLang } & ({ text: string } | { quick: QuickId })
): Promise<QareenResult<AskAnswer>> {
  const { requestId, lang } = q;
  const body =
    'quick' in q ? { requestId, quick: q.quick, lang } : { requestId, text: q.text, lang };
  return plain(
    await call({ op: 'ask', method: 'POST', path: '/me/chat', actor, body, parse: parseAsk })
  );
}

export async function pollQareenTurn(
  actor: QareenActor,
  t: { day: string; turn: number }
): Promise<QareenResult<PollAnswer>> {
  return plain(
    await call({
      op: 'poll',
      method: 'GET',
      path: `/me/chat/turns/${t.turn}?day=${t.day}&waitMs=${POLL_WAIT_MS}`,
      actor,
      timeoutMs: POLL_TIMEOUT_MS,
      parse: parseTurn,
    })
  );
}

/**
 * `gone`: the engine itself says that note is not his, or is no more. A 404 of the host in front
 * of it is an outage.
 */
export async function closeQareenNote(
  actor: QareenActor,
  id: string
): Promise<QareenResult<DoneAnswer> | { state: 'gone' }> {
  const r = await call({
    op: 'done',
    method: 'POST',
    path: `/me/notes/${id}/done`,
    actor,
    body: {},
    parse: parseDone,
  });
  return r.state === 'unreachable' && r.code === 'not_found' ? { state: 'gone' } : plain(r);
}

/** His position goes into the body of this one call: not an address, a log line or a result. */
export async function sendQareenLocation(
  actor: QareenActor,
  at: { lat: number; lon: number; accuracyM: number },
  lang: QareenLang
): Promise<QareenResult<NearbyAnswer>> {
  const { lat, lon, accuracyM } = at;
  return plain(
    await call({
      op: 'location',
      method: 'POST',
      path: '/me/location',
      actor,
      body: { lat, lon, accuracyM, lang },
      parse: parseNearby,
    })
  );
}

export async function getQareenNearby(
  actor: QareenActor,
  lang: QareenLang
): Promise<QareenResult<NearbyAnswer>> {
  const path = `/me/nearby?lang=${lang}`;
  return plain(await call({ op: 'nearby', method: 'GET', path, actor, parse: parseNearby }));
}

/**
 * `refused`: the engine itself refuses the key, its id or our clock, and every call fails until
 * that is put right. Whatever else is no answer is `unreachable`.
 */
const orRefused = <T>(r: Raw<T>): QareenResult<T> | { state: 'refused' } =>
  r.state === 'unreachable' && r.code === 'unauthorized' ? { state: 'refused' } : plain(r);

/** The salesmen's accounts, for whoever links them at the engine. It takes all of them or none. */
export async function sendQareenAccounts(
  accounts: QareenAccount[]
): Promise<QareenResult<null> | { state: 'refused' }> {
  const path = '/accounts/sync';
  const body = { accounts };
  return orRefused(
    await call({ op: 'accounts', method: 'POST', path, actor: null, body, parse: parseAccounts })
  );
}

/** Whether the engine is up, takes our key and has made the pages of today. */
export async function getQareenHealth(): Promise<
  QareenResult<HealthAnswer> | { state: 'refused' }
> {
  return orRefused(
    await call({ op: 'health', method: 'GET', path: '/health', actor: null, parse: parseHealth })
  );
}

/**
 * RoutePro's plan of visits, of every route; null when the engine has none on file. `unknown`: the
 * engine itself says that there is no such call. It is an older one, and that is no outage.
 */
export async function getQareenPlan(): Promise<
  QareenResult<EnginePlan | null> | { state: 'refused' | 'unknown' }
> {
  const r = await call({ op: 'plan', method: 'GET', path: '/plan', actor: null, parse: parsePlan });
  return r.state === 'unreachable' && r.code === 'not_found' ? { state: 'unknown' } : orRefused(r);
}
