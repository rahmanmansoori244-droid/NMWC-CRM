import 'server-only';

/**
 * Qareen (2026-12): the salesmen's accounts, as the engine is told of them once a morning
 * (app/api/cron/qareen-morning). Its administrator links a salesman to his page from this list, so
 * nobody has to open Qareen first, and he sees a changed name or route the same morning.
 */
import { Role } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ACTOR_COLUMNS, actorOf, type QareenActor } from './identity';

/** The actor of a call, and whether the account may sign in. */
export type QareenAccount = Omit<QareenActor, 'v'> & { isActive: boolean };

/**
 * The engine's rule for a row. One row outside it and the whole list is refused, so such a row is
 * left out and counted. actorOf() has tidied the sign-in name and the route: what can still be
 * wrong is an id of another shape, or a sign-in name that is empty.
 */
const fits = (a: QareenAccount): boolean =>
  /^[A-Za-z0-9_-]{8,64}$/.test(a.id) &&
  /^[\w.@-]{1,64}$/.test(a.username) &&
  (a.routeCode === null || /^[A-Za-z0-9 _-]{1,20}$/.test(a.routeCode));

/**
 * Every account with the role SALESMAN, and no other person's name. The ones that are switched off
 * are on it, and marked: at a route hand-over the joiner takes the leaver's sign-in name
 * (lib/account-edit.ts), and the engine must not show the two as one name on two live accounts.
 */
export async function qareenAccounts(): Promise<{ accounts: QareenAccount[]; leftOut: number }> {
  const users = await prisma.user.findMany({
    where: { role: Role.SALESMAN },
    select: { id: true, ...ACTOR_COLUMNS },
    orderBy: { id: 'asc' },
  });
  const rows = users.map((u): QareenAccount => {
    const { id, username, fullName, role, routeCode, isTest } = actorOf(u.id, u);
    return { id, username, fullName, role, routeCode, isActive: u.isActive, isTest };
  });
  const accounts = rows.filter(fits);
  return { accounts, leftOut: rows.length - accounts.length };
}
