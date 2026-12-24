import 'server-only';

/** Qareen (2026-12): who opened one of its pages, in which language, and on which day. */
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { Role } from '@prisma/client';
import { AppError } from '@/lib/errors';
import { requireSession } from '@/lib/session';
import { omanDateISO } from '@/lib/tz';
import { qareenIdentity, type QareenActor } from './identity';
import { QAREEN_LANG_COOKIE, QAREEN_LOCATION_COOKIE, asQareenLang, type QareenLang } from './lang';

export type QareenVisitor = {
  actor: QareenActor;
  lang: QareenLang;
  /** He pressed "Use my location" before, on this phone and as himself, and has not refused since. */
  agreed: boolean;
  /** Today in Oman by this server's clock. The page carries it: is it still that day? */
  drawnOn: string;
};

/** A page may not call requireActor() itself (tests/unit/actor-guard.test.ts): it would loop. */
export async function qareenVisitor(): Promise<QareenVisitor> {
  const me = await requireSession(); // signed out: /login
  if (me.role !== Role.SALESMAN) redirect('/home');
  let actor: QareenActor;
  try {
    actor = await qareenIdentity();
  } catch (err) {
    // Switched off, or another role since his sign-in: nothing here is for him.
    if (err instanceof AppError) redirect('/home');
    throw err;
  }
  const jar = await cookies();
  return {
    actor,
    lang: asQareenLang(jar.get(QAREEN_LANG_COOKIE)?.value),
    agreed: jar.get(QAREEN_LOCATION_COOKIE)?.value === actor.id,
    drawnOn: omanDateISO(),
  };
}
