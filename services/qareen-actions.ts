'use server';

/**
 * Qareen (2026-12): what a salesman's screen may ask this server. Each action refuses a session
 * that must change its password before it looks at its argument, works only for the signed-in
 * active salesman, checks what goes into an address or a body, makes at most one call to the
 * engine (the location: two), and hands the engine's own codes back.
 * An engine that does not answer is a result, not an error.
 *
 * A live page reaches them through app/api/qareen/[op]; the forms of Done and of the language
 * switch post straight to theirs while the page is not alive yet.
 */
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { authConfig } from '@/auth.config';
import { getAuditEnvelope, writeAudit } from '@/lib/audit';
import { AppError, ValidationError, runAction, type SafeAction } from '@/lib/errors';
import { hisShops } from '@/lib/his-shops';
import { requireActor } from '@/lib/session';
import { omanDateISO } from '@/lib/tz';
import {
  askQareen,
  closeQareenNote,
  getQareenChat,
  getQareenNearby,
  pollQareenTurn,
  sendQareenLocation,
} from '@/lib/qareen/client';
import { qareenConfigured } from '@/lib/qareen/config';
import { qareenIdentity, type QareenActor } from '@/lib/qareen/identity';
import {
  ONE_YEAR_S,
  QAREEN_LANG_COOKIE,
  QAREEN_LOCATION_COOKIE,
  asQareenLang,
  type QareenLang,
} from '@/lib/qareen/lang';
import { ownCard, type NearbyForHim } from '@/lib/qareen/own-shops';
import {
  QUICK_IDS,
  type AskAnswer,
  type ChatAnswer,
  type DoneAnswer,
  type NearbyAnswer,
  type PollAnswer,
  type QareenResult,
  type QuickId,
} from '@/lib/qareen/schema';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CURSOR = /^\d{4}-\d{2}-\d{2}\.\d{1,6}$/;
const NOTE_ID = /^\d{1,12}$/;
/** Above this nothing is sent; below it the engine's own limit (maxChars) decides. */
const TEXT_MAX = 2_000;

/** Every action starts here, before it looks at its argument (password-change-required.test.ts). */
async function salesman(): Promise<QareenActor> {
  await requireActor();
  return qareenIdentity();
}

const fieldsOf = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
const lang = async (): Promise<QareenLang> =>
  asQareenLang((await cookies()).get(QAREEN_LANG_COOKIE)?.value);

/**
 * Both screens are read again at the next visit (next.config.ts staleTimes keeps a page for 30 s
 * otherwise). Only where something changed, and never after a call that failed: called straight
 * from a page, an action redraws that page, and his day would give way to an error card.
 */
function revalidateQareen(): void {
  revalidatePath('/qareen');
  revalidatePath('/qareen/chat');
}

/** A question in his own words, or a one-tap question by its id, never its label. */
export async function askQareenAction(
  input: { requestId: string; text: string } | { requestId: string; quick: QuickId }
): SafeAction<QareenResult<AskAnswer>> {
  return runAction(async (): Promise<QareenResult<AskAnswer>> => {
    const me = await salesman();
    const { requestId, text, quick } = fieldsOf(input);
    if (typeof requestId !== 'string' || !UUID_V4.test(requestId)) {
      throw new ValidationError({ requestId: 'Not a request id.' });
    }
    if ((text === undefined) === (quick === undefined)) {
      throw new ValidationError({ text: 'Send either words or a one-tap question.' });
    }
    let question: { text: string } | { quick: QuickId };
    if (quick !== undefined) {
      if (!(QUICK_IDS as readonly unknown[]).includes(quick)) {
        throw new ValidationError({ quick: 'No such question.' });
      }
      question = { quick: quick as QuickId };
    } else {
      if (typeof text !== 'string') throw new ValidationError({ text: 'Not words.' });
      const words = text.trim();
      if (words === '') return { state: 'answered', body: { outcome: 'empty' } };
      if (words.length > TEXT_MAX) return { state: 'answered', body: { outcome: 'too_long' } };
      question = { text: words };
    }
    const r = await askQareen(me, { requestId, lang: await lang(), ...question });
    if (r.state === 'answered') revalidateQareen();
    return r;
  });
}

/** Waits up to 4 s at the engine for the answer to one of his questions. */
export async function pollQareenTurnAction(input: {
  day: string;
  turn: number;
}): SafeAction<QareenResult<PollAnswer>> {
  return runAction(async () => {
    const me = await salesman();
    const { day, turn } = fieldsOf(input);
    // Both go into the address the server signs: digits only, or a made-up "turn" would become
    // a signed call to another address of the engine.
    if (typeof day !== 'string' || !DAY.test(day)) throw new ValidationError({ day: 'Not a day.' });
    if (typeof turn !== 'number' || !Number.isInteger(turn) || turn < 0 || turn > 999_999) {
      throw new ValidationError({ turn: 'Not a turn.' });
    }
    const r = await pollQareenTurn(me, { day, turn });
    const stillWriting = r.state === 'answered' && 'state' in r.body && r.body.state === 'pending';
    if (r.state === 'answered' && !stillWriting) revalidateQareen();
    return r;
  });
}

/**
 * The newest page of his chat, for a chat that is on the screen already: after an answer, when he
 * comes back to it, and on another day. It changes nothing, so nothing is redrawn.
 */
export async function readQareenChatAction(): SafeAction<QareenResult<ChatAnswer>> {
  return runAction(async () => getQareenChat(await salesman(), await lang()));
}

/** The page of his chat before the one on the screen. It changes nothing, so nothing is redrawn. */
export async function loadEarlierChatAction(input: {
  before: string;
}): SafeAction<QareenResult<ChatAnswer>> {
  return runAction(async () => {
    const me = await salesman();
    const { before } = fieldsOf(input);
    if (typeof before !== 'string' || !CURSOR.test(before)) {
      throw new ValidationError({ before: 'Not a place in the chat.' });
    }
    return getQareenChat(me, await lang(), before);
  });
}

export async function closeQareenNoteAction(input: {
  id: string;
}): SafeAction<QareenResult<DoneAnswer> | { state: 'gone' }> {
  return runAction(async () => {
    const me = await salesman();
    const { id } = fieldsOf(input);
    if (typeof id !== 'string' || !NOTE_ID.test(id)) {
      throw new ValidationError({ id: 'No such note.' });
    }
    const r = await closeQareenNote(me, id);
    if (r.state === 'answered' || r.state === 'gone') revalidateQareen();
    return r;
  });
}

/** Qareen's screens only: the rest of the CRM is English. */
export async function setQareenLanguageAction(to: QareenLang): SafeAction<void> {
  return runAction(async () => {
    await salesman();
    if (to !== 'en' && to !== 'ar') throw new ValidationError({ lang: 'English or Arabic only.' });
    (await cookies()).set({
      name: QAREEN_LANG_COOKIE,
      value: to,
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: authConfig.cookies.sessionToken.options.secure,
      maxAge: ONE_YEAR_S,
    });
    revalidateQareen();
  });
}

/**
 * Working days only (owner, 2026-12-22): the screen has no location card on his day off, and a
 * page left open past midnight sends nothing, because the new day may be one. `day` is the day
 * this server drew the page on; the phone's clock is not asked.
 */
function sameDayOnly(day: unknown): void {
  if (day !== omanDateISO()) throw new AppError('ANOTHER_DAY', 'This page is of another day.', 409);
}

const isCoordinate = (v: unknown, most: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= most;

/**
 * Everything is logged: that he agreed to share the location of this phone, and that this ended
 * (owner, 2026-12-23). Who and when, never where. /audit shows it to the Data Steward and to his
 * manager.
 */
async function recordAgreement(me: QareenActor, agreed: boolean): Promise<void> {
  await writeAudit(null, await getAuditEnvelope(me.id), {
    action: 'UPDATE',
    entityType: 'User',
    entityId: me.id,
    before: { qareenLocation: !agreed },
    after: { qareenLocation: agreed },
    reason: agreed
      ? 'agreed to share the location of this phone with Qareen'
      : 'no longer shares the location with Qareen: the browser or the phone refused it',
  });
}

/**
 * The codes of his own customers near him came with the answer: they are looked up in the CRM, and he
 * gets those whose records lack something. The codes stay here; where he stands is not used for it.
 */
async function withHisCustomers(
  me: QareenActor,
  r: QareenResult<NearbyAnswer>
): Promise<QareenResult<NearbyForHim>> {
  if (r.state !== 'answered') return r;
  if (!('yourShops' in r.body)) return { state: 'answered', body: r.body };
  const { yourShops, ...list } = r.body;
  const toUpdate = ownCard(true, yourShops, await hisShops(me.id, yourShops));
  return { state: 'answered', body: { ...list, toUpdate } };
}

/**
 * His position, once per opening or refresh, only after he pressed "Use my location" on Qareen's
 * own screen. It is signed, sent and forgotten: no table, log line, result or address holds it.
 * If the engine does not take it, the list for his route is asked for once.
 */
export async function sendQareenLocationAction(input: {
  day: string;
  lat: number;
  lon: number;
  accuracyM: number;
}): SafeAction<QareenResult<NearbyForHim>> {
  return runAction(async () => {
    const me = await salesman();
    const { day, lat, lon, accuracyM } = fieldsOf(input);
    if (
      !isCoordinate(lat, 90) ||
      !isCoordinate(lon, 180) ||
      !isCoordinate(accuracyM, Number.MAX_SAFE_INTEGER) ||
      accuracyM < 0
    ) {
      throw new ValidationError({ position: 'Not a position.' });
    }
    sameDayOnly(day);
    if (!qareenConfigured()) return { state: 'not_connected' };
    const jar = await cookies();
    // A new yes. Written down before anything is sent: without the record, no position.
    if (jar.get(QAREEN_LOCATION_COOKIE)?.value !== me.id) await recordAgreement(me, true);
    // That he pressed it, on this phone and as himself; never where he was.
    jar.set({
      name: QAREEN_LOCATION_COOKIE,
      value: me.id,
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: authConfig.cookies.sessionToken.options.secure,
      maxAge: ONE_YEAR_S,
    });
    const inLang = await lang();
    const r = await sendQareenLocation(me, { lat, lon, accuracyM: Math.round(accuracyM) }, inLang);
    return withHisCustomers(me, r.state === 'unreachable' ? await getQareenNearby(me, inLang) : r);
  });
}

/**
 * The shops for his route, or near his last position of today, when he sends none. `refused`: his
 * browser says no to the location. That takes his yes back: allowed again later, for the CRM's own
 * forms, it is none for Qareen until he presses the button there once more.
 */
export async function loadQareenNearbyAction(input: {
  day: string;
  refused?: boolean;
}): SafeAction<QareenResult<NearbyForHim>> {
  return runAction(async () => {
    const me = await salesman();
    const { day, refused } = fieldsOf(input);
    sameDayOnly(day);
    if (refused === true) {
      const jar = await cookies();
      if (jar.get(QAREEN_LOCATION_COOKIE)?.value === me.id) await recordAgreement(me, false);
      jar.delete(QAREEN_LOCATION_COOKIE);
    }
    return withHisCustomers(me, await getQareenNearby(me, await lang()));
  });
}
