/**
 * What a renewed credit paper (owner decisions 2026-12-19, lib/renewed-papers.ts)
 * is called on its sender's pages: this form, Work and Needs correction. Which
 * papers the request carries, who it waits for, and why no other can be sent now.
 *
 * For server pages only: the step names come with the approval chains.
 */
import type { EditTarget, Role } from '@prisma/client';
import { stepName } from '@/lib/approval-chains';
import { readRenewedPapers, renewedPapersLabel, type RenewedPaperEdit } from '@/lib/renewed-papers';
import { omanWhen } from '@/lib/submission';
import { requestKindOf, type RequestKind } from '@/lib/submission-replay';

/** "Owner's ID card and Tax card"; a request that cannot be read is still said to be about papers. */
export function papersOf(request: RenewedPaperEdit): string {
  const read = readRenewedPapers(request);
  return read.state === 'papers' ? renewedPapersLabel(read.papers) : 'Credit papers';
}

/**
 * Who has to decide it now. The first step of a salesman's is the region's
 * Manager's (owner rule 2; there are no Supervisor accounts), so "your
 * supervisor" is never said of a renewed paper, at either step.
 */
export function paperWaitsFor(pendingRole: Role | null): string {
  return pendingRole === null || pendingRole === 'SUPERVISOR'
    ? 'the Manager'
    : `the ${stepName(pendingRole)}`;
}

/** A customer has one open request at a time: this one is it. */
type OpenRequest = RenewedPaperEdit & {
  target: EditTarget;
  pendingRole: Role | null;
  submittedAt: Date | null;
  submittedBy: { fullName: string };
};

const OPEN: Record<RequestKind, { his: string; anothers: string }> = {
  update: { his: 'Your change to this customer', anothers: 'A change to this customer' },
  close: {
    his: 'Your request to mark a branch closed',
    anothers: 'A request to mark a branch closed',
  },
  reactivate: {
    his: 'Your request to reactivate a branch',
    anothers: 'A request to reactivate a branch',
  },
  paper: { his: 'Your renewed paper', anothers: 'A renewed paper of this customer' },
};

/**
 * Why there is no form: what is waiting on this customer, whose it is and for
 * whom it waits. Nothing was refused yet, so not the words a refused submit gets
 * (lib/submission-replay.ts: "… was NOT sent").
 */
export function openRequestText(open: OpenRequest, his: boolean, now: Date = new Date()): string {
  const kind = requestKindOf(open);
  const isPaper = kind === 'paper';
  const what = `${OPEN[kind][his ? 'his' : 'anothers']}${isPaper ? ` (${papersOf(open)})` : ''}`;
  const sent = `sent${his ? '' : ` by ${open.submittedBy.fullName}`}${open.submittedAt ? ` at ${omanWhen(open.submittedAt, now)}` : ''}`;
  const next = isPaper ? 'another one' : 'a renewed paper';
  return `${what}, ${sent}, is waiting for ${isPaper ? paperWaitsFor(open.pendingRole) : 'approval'}. You can send ${next} once it is decided.`;
}
