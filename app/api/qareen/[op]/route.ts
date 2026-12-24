import { NextRequest, NextResponse } from 'next/server';
import type { ActionResult } from '@/lib/errors';
import { readJsonObject, refuse, refuseCrossSite } from '@/lib/fetch-route';
import type { Here, QareenOp } from '@/lib/qareen/browser';
import { isLocationHour } from '@/lib/qareen/location';
import { checkActor } from '@/lib/session';
import { omanDateISO } from '@/lib/tz';
import {
  askQareenAction,
  closeQareenNoteAction,
  loadEarlierChatAction,
  loadQareenNearbyAction,
  pollQareenTurnAction,
  readQareenChatAction,
  sendQareenLocationAction,
  setQareenLanguageAction,
} from '@/services/qareen-actions';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Every call of a live Qareen page (lib/qareen/browser.ts), for the reason app/api/forms/[form]
 * gives: a stalled server action cannot be stopped, and every later one waits behind it. Each op
 * runs the SAME action, so who may ask, what may be sent and what is logged are one code path. An
 * engine that does not answer is an answer here (200, state "unreachable").
 */
type Json = Record<string, unknown>;
type Run = (body: Json) => Promise<ActionResult<unknown>>;
const answered = (body: unknown) => ({ ok: true as const, data: { state: 'answered', body } });

const OPS: Record<QareenOp, Run> = {
  // The signed-in check below is the whole answer; the engine is not asked.
  here: async () =>
    answered({ day: omanDateISO(), locationHour: isLocationHour() } satisfies Here),
  ask: (body) => askQareenAction(body as Parameters<typeof askQareenAction>[0]),
  poll: (body) => pollQareenTurnAction(body as Parameters<typeof pollQareenTurnAction>[0]),
  page: () => readQareenChatAction(),
  earlier: (body) => loadEarlierChatAction(body as Parameters<typeof loadEarlierChatAction>[0]),
  done: (body) => closeQareenNoteAction(body as Parameters<typeof closeQareenNoteAction>[0]),
  lang: async ({ to }) => {
    const r = await setQareenLanguageAction(to as Parameters<typeof setQareenLanguageAction>[0]);
    return r.ok ? answered(null) : r;
  },
  location: (body) =>
    sendQareenLocationAction(body as Parameters<typeof sendQareenLocationAction>[0]),
  nearby: (body) => loadQareenNearbyAction(body as Parameters<typeof loadQareenNearbyAction>[0]),
};
const MAX_BYTES = 16 * 1024;

export async function POST(req: NextRequest, ctx: { params: Promise<{ op: string }> }) {
  const { op } = await ctx.params;
  const run = Object.hasOwn(OPS, op) ? OPS[op as QareenOp] : undefined;
  if (!run) return refuse(404, 'NOT_FOUND', 'Unknown request.');
  const crossSite = refuseCrossSite(req);
  if (crossSite) return crossSite;
  const who = await checkActor();
  if (!who.ok) return refuse(who.status, who.code, who.message);
  const read = await readJsonObject(req, MAX_BYTES);
  if ('refused' in read) return read.refused;
  // The page on the screen was drawn for `account`. Somebody else is signed in on this phone now:
  // nothing is read for that page and nothing is sent from it. It only ever refuses; whose data
  // is read is decided by the session alone (lib/qareen/identity.ts).
  const { account, ...body } = read.body;
  if (account !== who.user.id) {
    return refuse(409, 'OTHER_ACCOUNT', 'This page belongs to another sign-in.');
  }
  return NextResponse.json(await run(body));
}
