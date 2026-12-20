// @vitest-environment node
/**
 * lib/submission-replay.ts (benchmark item 22), the parts that need no database:
 * when a failed submit is answered from its receipt, which receipt is refused,
 * the time a receipt shows, and the words for a customer whose one open request
 * is the salesman's own, or somebody else's. The Postgres behaviour is golive-update-flow section 12.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  answerIfLanded,
  findReceipt,
  othersOpenRequestMessage,
  ownArrivedPaperMessage,
  ownOpenRequestMessage,
  ownPendingBanner,
  pendingReplacesDraft,
  requestKindOf,
  shownTime,
} from '@/lib/submission-replay';
import { renewedPaperEntries } from '@/lib/renewed-papers';
import type { SubmitReceipt } from '@/lib/submission';

const receipt: SubmitReceipt = { editId: 'e1', state: 'SUBMITTED', submittedAt: '2026-09-25T06:42:00.000Z', replayed: true };

describe('answerIfLanded', () => {
  it('returns the work when it succeeds, without asking for a receipt', async () => {
    const fresh = { ...receipt, replayed: false };
    const ask = vi.fn();
    expect(await answerIfLanded(async () => fresh, ask)).toBe(fresh);
    expect(ask).not.toHaveBeenCalled();
  });

  it('a failure after its own id landed is answered with the receipt', async () => {
    const out = await answerIfLanded(
      async () => {
        throw new Error('EDIT_LOCKED');
      },
      async () => receipt
    );
    expect(out).toBe(receipt);
  });

  it('a failure with no landed id stands', async () => {
    await expect(
      answerIfLanded(
        async () => {
          throw new Error('No changes to submit.');
        },
        async () => null
      )
    ).rejects.toThrow('No changes to submit.');
  });

  it('a lookup that fails too (the database still down) leaves the ORIGINAL error standing', async () => {
    await expect(
      answerIfLanded(
        async () => {
          throw new Error('P1001 unreachable');
        },
        async () => {
          throw new Error('lookup failed');
        }
      )
    ).rejects.toThrow('P1001 unreachable');
  });
});

describe('findReceipt', () => {
  const row = {
    id: 'e1',
    state: 'SUBMITTED' as const,
    process: 'UPDATE' as const,
    target: 'CUSTOMER' as const,
    customerId: 'c1',
    branchId: null,
    isReactivation: false,
    attachmentChanges: [],
    submittedAt: new Date('2026-09-25T06:42:00.000Z'),
    updatedAt: new Date('2026-09-25T07:00:00.000Z'),
  };
  const db = (found: unknown) => ({ customerEdit: { findUnique: vi.fn(async () => found) } });

  it('no id: no lookup at all', async () => {
    const d = db(row);
    expect(await findReceipt(d as never, 'u1', undefined, { process: 'UPDATE' })).toBeNull();
    expect(d.customerEdit.findUnique).not.toHaveBeenCalled();
  });

  it("looks the id up among the submitter's OWN requests only", async () => {
    const d = db(null);
    await findReceipt(d as never, 'u1', 'sid', { process: 'UPDATE' });
    expect(d.customerEdit.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { submittedById_submissionId: { submittedById: 'u1', submissionId: 'sid' } } })
    );
  });

  it('answers the request as it stands now', async () => {
    expect(
      await findReceipt(db(row) as never, 'u1', 'sid', { process: 'UPDATE', target: 'CUSTOMER', customerId: 'c1' })
    ).toEqual({ editId: 'e1', state: 'SUBMITTED', submittedAt: '2026-09-25T06:42:00.000Z', replayed: true });
  });

  it.each([
    ['another customer', { process: 'UPDATE', customerId: 'c2' }],
    ['another form', { process: 'CREATE' }],
    ['a close for a reactivation', { process: 'UPDATE', isReactivation: true }],
    ['another resumed request', { process: 'UPDATE', editId: 'e9' }],
    ['a renewed paper, for an update', { process: 'UPDATE', target: 'CUSTOMER', customerId: 'c1', paper: true }],
  ] as const)('refuses the same id for %s rather than hand back the wrong receipt', async (_l, expectation) => {
    await expect(findReceipt(db(row) as never, 'u1', 'sid', expectation)).rejects.toMatchObject({
      code: 'SUBMISSION_ID_REUSED',
    });
  });

  it('a renewed paper answers the submit of a renewed paper, and no update', async () => {
    const paper = { ...row, attachmentChanges: renewedPaperEntries([{ kind: 'ID_CARD', attachmentIds: ['p1'] }]) };
    const asked = { process: 'UPDATE', target: 'CUSTOMER', customerId: 'c1' } as const;
    expect(await findReceipt(db(paper) as never, 'u1', 'sid', { ...asked, paper: true })).toMatchObject({ editId: 'e1' });
    await expect(findReceipt(db(paper) as never, 'u1', 'sid', { ...asked, paper: false })).rejects.toMatchObject({
      code: 'SUBMISSION_ID_REUSED',
    });
    expect(await findReceipt(db(row) as never, 'u1', 'sid', { ...asked, paper: false })).toMatchObject({ editId: 'e1' });
  });
});

describe('shownTime', () => {
  const submittedAt = new Date('2026-09-20T06:00:00.000Z');
  const updatedAt = new Date('2026-09-25T06:42:00.000Z');
  it('a draft shows when it was saved — not a previous round’s submit', () => {
    expect(shownTime({ state: 'DRAFT', submittedAt, updatedAt })).toBe(updatedAt);
  });
  it('anything else shows when it was sent', () => {
    expect(shownTime({ state: 'SUBMITTED', submittedAt, updatedAt })).toBe(submittedAt);
    expect(shownTime({ state: 'SUBMITTED', submittedAt: null, updatedAt })).toBe(updatedAt);
  });
});

describe('pendingReplacesDraft — whether approving what is pending throws away a draft saved meanwhile', () => {
  // The draft is dropped when the server values it started from change, and
  // the customer's status is one of them (lib/enrichment-draft.ts).
  it('a pending update does, whatever the status', () => {
    for (const st of ['ACTIVE', 'CLOSED', 'SUSPENDED'] as const) expect(pendingReplacesDraft('update', st)).toBe(true);
  });

  it('a pending close does when it may close the customer (owner decision 7) — never when it already is closed', () => {
    // Closing the last open branch closes the customer (lib/customer-status.ts),
    // and the page cannot tell whether it is the last one.
    expect(pendingReplacesDraft('close', 'ACTIVE')).toBe(true);
    expect(pendingReplacesDraft('close', 'SUSPENDED')).toBe(true);
    expect(pendingReplacesDraft('close', 'CLOSED')).toBe(false);
  });

  it('a reactivation does when it turns the customer ACTIVE — never when it already is (item 22 review)', () => {
    expect(pendingReplacesDraft('reactivate', 'ACTIVE')).toBe(false);
    expect(pendingReplacesDraft('reactivate', 'CLOSED')).toBe(true);
    expect(pendingReplacesDraft('reactivate', 'SUSPENDED')).toBe(true);
  });

  it('a renewed paper never does: it changes no field, no branch and no status', () => {
    for (const st of ['ACTIVE', 'CLOSED', 'SUSPENDED'] as const) expect(pendingReplacesDraft('paper', st)).toBe(false);
  });

  it('nothing pending: nothing replaces it', () => {
    expect(pendingReplacesDraft(null, 'CLOSED')).toBe(false);
  });
});

describe('the words for his own open request', () => {
  // CLAUDE.md: a fixture that reads the real clock is never asserted against a
  // literal. The helpers take `now`; every call here passes this one. (The first
  // version read the real clock and went red at 00:00 Muscat the day it merged.)
  const now = new Date('2026-09-25T10:00:00.000Z'); // 14:00 Muscat, 25 Sep
  const at = new Date('2026-09-25T06:42:00.000Z'); // 10:42 Muscat, same day
  const evidence = [{ v: 1, action: 'EVIDENCE', attachmentId: 'a1', branchStatusChangedAt: null }];
  const update = { target: 'CUSTOMER' as const, isReactivation: false, branchId: null, attachmentChanges: [], submittedAt: at };
  const close = (branchId: string) => ({
    target: 'BRANCH' as const,
    isReactivation: false,
    branchId,
    attachmentChanges: evidence,
    submittedAt: at,
  });
  const reactivate = {
    target: 'BRANCH' as const,
    isReactivation: true,
    branchId: 'b1',
    attachmentChanges: evidence,
    submittedAt: at,
  };
  const paper = { ...update, attachmentChanges: renewedPaperEntries([{ kind: 'ID_CARD', attachmentIds: ['p1'] }]) };

  it('a renewed paper is a kind of its own; every other request is what it was', () => {
    expect(requestKindOf(update)).toBe('update');
    expect(requestKindOf({ ...update, attachmentChanges: null })).toBe('update');
    expect(requestKindOf(close('b1'))).toBe('close');
    expect(requestKindOf(reactivate)).toBe('reactivate');
    expect(requestKindOf(paper)).toBe('paper');
    // One that cannot be read is a paper too: never "your changes".
    expect(requestKindOf({ ...update, attachmentChanges: [{ v: 2, action: 'RENEWED_PAPER' }] })).toBe('paper');
  });

  it('the same request: it arrived', () => {
    expect(ownOpenRequestMessage(update, { kind: 'update' }, now)).toMatch(/^Your changes sent at 10:42 already arrived/);
    expect(ownOpenRequestMessage(close('b1'), { kind: 'close', branchId: 'b1' }, now)).toMatch(
      /^Your request to mark a branch closed, sent at 10:42, already arrived/
    );
  });

  it('a different request: names what is waiting, and that THIS was not sent', () => {
    expect(ownOpenRequestMessage(close('b1'), { kind: 'update' }, now)).toBe(
      'Your request to mark a branch closed, sent at 10:42, is still waiting for review, so these changes were NOT sent. Send them once that is decided.'
    );
    expect(ownOpenRequestMessage(update, { kind: 'close', branchId: 'b1' }, now)).toBe(
      'Your changes to this customer, sent at 10:42, are still waiting for approval, so this request was NOT sent. Send it once that is decided.'
    );
    // Same kind, another branch: not "it arrived".
    expect(ownOpenRequestMessage(close('b2'), { kind: 'close', branchId: 'b1' }, now)).toMatch(/NOT sent/);
    expect(ownOpenRequestMessage(reactivate, { kind: 'close', branchId: 'b1' }, now)).toMatch(
      /^Your request to reactivate a branch, sent at 10:42, is still waiting/
    );
  });

  it('on another day it names the day — so the clock it reads is the one it is given', () => {
    const nextDay = new Date('2026-09-26T05:00:00.000Z');
    expect(ownOpenRequestMessage(update, { kind: 'update' }, nextDay)).toMatch(/^Your changes sent at 25 Sept, 10:42/);
    expect(ownPendingBanner(update, nextDay)).toMatch(/^Your changes sent at 25 Sept, 10:42/);
  });

  it('never names an approver: a reactivation is a Manager’s, not "your supervisor’s"', () => {
    for (const m of [
      ownOpenRequestMessage(update, { kind: 'update' }, now),
      ownOpenRequestMessage(reactivate, { kind: 'reactivate', branchId: 'b1' }, now),
      ownPendingBanner(update, now),
      ownPendingBanner(reactivate, now),
      ownOpenRequestMessage(paper, { kind: 'paper' }, now),
      ownPendingBanner(paper, now),
    ]) {
      expect(m).not.toMatch(/supervisor|manager/i);
    }
  });

  it('the edit page banner names what is waiting — and does not invite a draft its approval would replace', () => {
    expect(ownPendingBanner(update, now)).toBe(
      'Your changes sent at 10:42 arrived and are waiting for approval. You cannot submit again until they are decided.'
    );
    expect(ownPendingBanner(close('b1'), now)).toBe(
      'Your request to mark a branch closed, sent at 10:42, is waiting for review. You cannot submit changes until it is decided.'
    );
    expect(ownPendingBanner(paper, now)).toBe(
      "Your renewed-paper request (Owner's ID card), sent at 10:42, is waiting for review. You cannot submit changes until it is decided."
    );
  });

  it('his renewed paper: named by its papers, so one for another paper is not taken for this one', () => {
    expect(ownOpenRequestMessage(paper, { kind: 'paper' }, now)).toBe(
      "Your renewed-paper request (Owner's ID card), sent at 10:42, already arrived and is waiting for review. Anything you added or changed since was NOT sent. Once that request is decided you can send another paper. To add a page to a paper you sent, take all its pages again."
    );
    // It stops everything else he sends, and is never "your changes".
    expect(ownOpenRequestMessage(paper, { kind: 'update' }, now)).toBe(
      "Your renewed-paper request (Owner's ID card), sent at 10:42, is still waiting for review, so these changes were NOT sent. Send them once that is decided."
    );
    expect(ownOpenRequestMessage(paper, { kind: 'close', branchId: 'b1' }, now)).toMatch(/so this request was NOT sent\. Send it once/);
    // And a paper he sends while something else waits did not arrive.
    expect(ownOpenRequestMessage(update, { kind: 'paper' }, now)).toBe(
      'Your changes to this customer, sent at 10:42, are still waiting for approval, so this renewed paper was NOT sent. Send it once that is decided.'
    );
    expect(ownOpenRequestMessage(close('b1'), { kind: 'paper' }, now)).toMatch(/still waiting for review, so this renewed paper was NOT sent/);
    // No paper can be named on one that cannot be read; the rest is still true.
    expect(ownPendingBanner({ ...update, attachmentChanges: { action: 'RENEWED_PAPER' } }, now)).toMatch(/^Your renewed-paper request, sent at 10:42/);
  });

  it('his renewed paper that was decided before he tried again: that it arrived, and what became of it', () => {
    const said = (state: SubmitReceipt['state']) => ownArrivedPaperMessage({ ...paper, state }, now);
    expect(said('APPROVED')).toBe(
      "Your renewed-paper request (Owner's ID card), sent at 10:42, already arrived and was approved. Anything you added or changed since was NOT sent. Open the customer again and start from there."
    );
    expect(said('NEEDS_CORRECTION')).toMatch(/already arrived and was sent back to you\. Anything/);
    expect(said('REJECTED')).toMatch(/already arrived and was closed\. Anything/);
    // One that landed while this was checked.
    expect(said('SUBMITTED')).toMatch(/already arrived and is waiting for review\. Anything/);
  });

  describe("somebody else's open request", () => {
    const UPDATE_WORDS = 'A submitted edit is already pending review for this customer.';
    const BRANCH_WORDS =
      'This customer already has a pending change awaiting review. That must be approved or rejected before you can submit another.';

    it('with no renewed paper on either side: the words it always had', () => {
      for (const open of [update, close('b1'), reactivate, null]) {
        expect(othersOpenRequestMessage(open, 'update')).toBe(UPDATE_WORDS);
        expect(othersOpenRequestMessage(open, 'close')).toBe(BRANCH_WORDS);
        expect(othersOpenRequestMessage(open, 'reactivate')).toBe(BRANCH_WORDS);
      }
    });

    it('a renewed paper in the way is named', () => {
      expect(othersOpenRequestMessage(paper, 'update')).toBe(
        'A renewed credit paper of this customer is waiting for approval, so these changes were NOT sent. Send them once that is decided.'
      );
      expect(othersOpenRequestMessage(paper, 'close')).toBe(
        'A renewed credit paper of this customer is waiting for approval, so this request was NOT sent. Send it once that is decided.'
      );
    });

    it('a renewed paper refused: what is in the way, and whose', () => {
      expect(othersOpenRequestMessage(paper, 'paper', 'Salesman One')).toBe(
        'A renewed credit paper of this customer, sent by Salesman One, is waiting for approval, so this renewed paper was NOT sent. Send it once that is decided.'
      );
      expect(othersOpenRequestMessage(update, 'paper')).toMatch(/^A change to this customer is waiting for approval, so this renewed paper/);
      expect(othersOpenRequestMessage(close('b1'), 'paper')).toMatch(/^A request to mark a branch closed is waiting/);
      expect(othersOpenRequestMessage(reactivate, 'paper')).toMatch(/^A request to reactivate a branch is waiting/);
      // Decided between the refusal and this look: nothing to name.
      expect(othersOpenRequestMessage(null, 'paper')).toBe(BRANCH_WORDS);
    });
  });
});
