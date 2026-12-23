'use server';

/**
 * Qareen (2026-12): what a salesman's screen may ask this server. Each action refuses a session
 * that must change its password before it looks at its argument, works only for the signed-in
 * active salesman, checks what goes into an address or a body, makes at most one call to the
 * engine, and hands the engine's own codes back.
 * An engine that does not answer is a result, not an error.
 */
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { authConfig } from '@/auth.config';
import { ValidationError, runAction, type SafeAction } from '@/lib/errors';
import { requireActor } from '@/lib/session';
import { askQareen, closeQareenNote, getQareenChat, pollQareenTurn } from '@/lib/qareen/client';
import { qareenIdentity, type QareenActor } from '@/lib/qareen/identity';
import { ONE_YEAR_S, QAREEN_LANG_COOKIE, asQareenLang, type QareenLang } from '@/lib/qareen/lang';
import {
  QUICK_IDS,
  type AskAnswer,
  type ChatAnswer,
  type DoneAnswer,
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
