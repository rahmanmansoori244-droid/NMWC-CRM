/**
 * N01 / X-APPR-1 / X-APPR-2 (auditor recheck, 2026-09-27): the two approval
 * pages hand their client components a decision token made from the very row
 * they render, the credit figures the queue card shows, and the words for what
 * approving the current step does.
 *
 * The pages are rendered with their database and session mocked. The queue's
 * mocked query honours the page's `select`, so a token field the page forgot
 * to select arrives as undefined here exactly as it would from Prisma.
 *
 * A new-customer request's token also binds the live guarantee documents the
 * page listed; the mocked attachment table answers the guarantee queries the
 * way Postgres would — live GUARANTEE rows of the requests asked about.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { EditProcess, PaymentTerms, Prisma } from '@prisma/client';
import { resolveChain } from '@/lib/approval-chains';
import { decisionView, guaranteeDigest, parseDecisionToken, type DecisionRow } from '@/lib/decision-token';
import { LEGACY_CREDIT_CHAIN } from '../support/legacy-chain';

type Att = { id: string; editId: string; kind: string; deletedAt: Date | null };
const h = vi.hoisted(() => ({
  role: 'FINANCE_MANAGER',
  edit: null as unknown,
  queueRows: [] as Array<Record<string, unknown>>,
  /** Each read of the queue, with the arguments it was given, in order. */
  queueReads: [] as Array<{ op: 'findMany' | 'count'; args: { where: unknown; orderBy?: unknown } }>,
  actionProps: [] as Array<Record<string, unknown>>,
  queueItems: [] as Array<Record<string, unknown>>,
  attachments: [] as Array<{ id: string; editId: string; kind: string; deletedAt: Date | null }>,
  /** Phase 2: the live customer and the submitter as the stale-field check reads them. */
  live: null as unknown,
  submitter: null as unknown,
  /** Launch fix: live customers on a new request's phone, as the review page reads them. */
  phoneCustomers: [] as Array<Record<string, unknown>>,
}));

/** The attachment table, for a `where` of { editId | editId.in, kind | kind.in, deletedAt: null }. */
function attachmentsFor(where: {
  editId?: string | { in: string[] };
  kind?: string | { in: string[] };
  deletedAt?: null;
}): Att[] {
  if (where.editId === undefined) return [];
  const ids = typeof where.editId === 'string' ? [where.editId] : where.editId.in;
  const kinds = where.kind === undefined ? null : typeof where.kind === 'string' ? [where.kind] : where.kind.in;
  return h.attachments.filter(
    (a) =>
      ids.includes(a.editId) &&
      (kinds === null || kinds.includes(a.kind)) &&
      (where.deletedAt !== null || a.deletedAt === null)
  );
}

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('notFound');
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { id: 'u-viewer', role: h.role, username: 'viewer.x' } }) }));
vi.mock('@/lib/access', () => ({
  // Launch fix: the review page names a live customer sharing a new request's phone only if the viewer can open it.
  canSeeCustomer: (_u: unknown, c: { canSee?: boolean }) => c.canSee !== false,
  loadScope: async () => ({ managedRegionIds: ['g1'] }),
  filterBranchesByScope: (_u: unknown, branches: unknown[]) => branches,
}));

/** Prisma's `select`, applied: only the selected keys come back. */
function project(row: Record<string, unknown>, select: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(select)) {
    if (v === true) out[k] = row[k];
    else if (v && typeof v === 'object' && 'select' in v) {
      const sel = (v as { select: Record<string, unknown> }).select;
      const nested = row[k] as Record<string, unknown> | Record<string, unknown>[] | null | undefined;
      // A list relation comes back as a list of projected rows.
      out[k] = nested == null ? nested : Array.isArray(nested) ? nested.map((r) => project(r, sel)) : project(nested, sel);
    }
  }
  return out;
}
vi.mock('@/lib/db', () => ({
  prisma: {
    customerEdit: {
      findUnique: async () => h.edit,
      // The queue's rows match its `where` by construction, so `take` is all the
      // list applies and `count` is all of them — as Postgres would answer.
      findMany: async (args: { where: unknown; select: Record<string, unknown>; take?: number }) => {
        h.queueReads.push({ op: 'findMany', args });
        return h.queueRows.slice(0, args.take ?? h.queueRows.length).map((r) => project(r, args.select));
      },
      count: async (args: { where: unknown }) => {
        h.queueReads.push({ op: 'count', args });
        return h.queueRows.length;
      },
    },
    attachment: {
      findMany: async (args: { where: Parameters<typeof attachmentsFor>[0] }) =>
        attachmentsFor(args.where).map(({ id, editId, kind }) => ({ id, editId, kind })),
    },
    branch: { findMany: async () => [] },
    channel: { findMany: async () => [] },
    subChannel: { findMany: async () => [] },
    customer: { findUnique: async () => h.live, findMany: async () => h.phoneCustomers },
    user: { findUnique: async () => h.submitter },
  },
}));
vi.mock('@/app/(app)/approvals/[id]/ApproveRejectActions', () => ({
  ApproveRejectActions: (props: Record<string, unknown>) => {
    h.actionProps.push(props);
    return <div data-testid="actions" />;
  },
}));
vi.mock('@/app/(app)/approvals/BulkApprovalQueue', () => ({
  BulkApprovalQueue: ({ items }: { items: Array<Record<string, unknown>> }) => {
    h.queueItems = items;
    return <div data-testid="queue" />;
  },
}));

beforeEach(() => {
  h.role = 'FINANCE_MANAGER';
  h.actionProps = [];
  h.queueItems = [];
  h.queueReads = [];
  h.attachments = [];
  h.live = null;
  h.submitter = null;
  h.phoneCustomers = [];
});

const guarantee = (id: string, editId = 'e1', deletedAt: Date | null = null): Att => ({
  id,
  editId,
  kind: 'GUARANTEE',
  deletedAt,
});
afterEach(cleanup);

const STAGE = new Date('2026-09-23T09:15:00.789Z');

function createRow(paymentTerms: 'CASH' | 'CREDIT', currentStepIndex: number, over: Record<string, unknown> = {}) {
  const credit = paymentTerms === 'CREDIT';
  return {
    id: 'e1',
    process: 'CREATE',
    state: 'SUBMITTED',
    customerId: null,
    customer: null,
    approvalChain: resolveChain(EditProcess.CREATE, credit ? PaymentTerms.CREDIT : PaymentTerms.CASH),
    currentStepIndex,
    cycle: 2,
    stageEnteredAt: STAGE,
    slaDueAt: new Date(STAGE.getTime() + 8 * 3600_000),
    escalationLevel: 0,
    submittedAt: new Date('2026-09-22T07:00:00.000Z'),
    requestedCreditLimit: credit ? new Prisma.Decimal('10000') : null,
    requestedPaymentTermDays: credit ? 90 : null,
    fieldChanges: [],
    decisionReason: null,
    reviewedAt: null,
    reviewedBy: null,
    submittedBy: { id: 's1', fullName: 'Salesman One', username: 'salesman.one', supervisorId: 'sup1' },
    steps: [],
    customerDraft: {
      legalName: 'Al Noor Trading',
      crNumber: '1234567',
      paymentTerms,
      channel: { label: 'Retail' },
      subChannel: null,
      primaryPhone: null,
      altPhone: null,
      contactPerson: 'Ali',
      contactRole: null,
      notes: null,
      crPhotoAttachmentId: null,
    },
    branchDrafts: [],
    ...over,
  };
}

async function renderDetail(edit: unknown) {
  h.edit = edit;
  const { default: Page } = await import('@/app/(app)/approvals/[id]/page');
  render(await Page({ params: Promise.resolve({ id: 'e1' }) }));
  expect(h.actionProps).toHaveLength(1);
  return h.actionProps[0]!;
}

describe('the review page', () => {
  it('N01: the token it hands the buttons is the row it rendered', async () => {
    const row = createRow('CREDIT', 1);
    const props = await renderDetail(row);
    expect(props.editId).toBe('e1');
    expect(parseDecisionToken(props.decisionToken)).toEqual(decisionView(row as unknown as DecisionRow, []));
    // X-APPR-1: the figures bound are the figures printed.
    expect(screen.getByText('OMR 10000.000')).toBeTruthy();
    expect(screen.getByText('90 days')).toBeTruthy();
  });

  describe('the reject form is told where a rejection sends the request (lib/approval-chains.ts)', () => {
    /** An EditApproval row as the page loads it. */
    const decided = (stepIndex: number, cycle: number, decision: 'APPROVED' | 'REJECTED', i = 0) => ({
      id: `s-${stepIndex}-${cycle}-${decision}-${i}`,
      stepIndex,
      cycle,
      decision,
      role: 'SUPERVISOR',
      reason: decision === 'REJECTED' ? 'Please re-check.' : null,
      at: new Date('2026-09-22T08:00:00.000Z'),
      actor: { fullName: 'Someone' },
    });
    const rejectOutcomeOf = async (row: unknown) => {
      cleanup();
      h.actionProps = [];
      return (await renderDetail(row)).rejectOutcome;
    };

    it('a later step, the first time this round: one step back, to the previous role', async () => {
      // Owner decisions 2026-10-11: SUP 0, SD 1, signed application 2, FM 3, GM 4, ACC 5.
      expect(await rejectOutcomeOf(createRow('CREDIT', 1))).toEqual({ kind: 'STEP_BACK', toRole: 'SUPERVISOR' });
      // The Finance Manager sends it back to the salesman's signed-application step.
      expect(await rejectOutcomeOf(createRow('CREDIT', 3))).toEqual({ kind: 'STEP_BACK', toRole: 'SALESMAN' });
      expect(await rejectOutcomeOf(createRow('CREDIT', 4))).toEqual({ kind: 'STEP_BACK', toRole: 'FINANCE_MANAGER' });
      expect(await rejectOutcomeOf(createRow('CREDIT', 5))).toEqual({ kind: 'STEP_BACK', toRole: 'GM' });
      expect(await rejectOutcomeOf(createRow('CASH', 1))).toEqual({ kind: 'STEP_BACK', toRole: 'SUPERVISOR' });
      // A request frozen with the 4-step chain keeps its own cascade.
      expect(await rejectOutcomeOf(createRow('CREDIT', 2, { approvalChain: LEGACY_CREDIT_CHAIN }))).toEqual({
        kind: 'STEP_BACK',
        toRole: 'FINANCE_MANAGER',
      });
    });

    it('the first step: to the salesman', async () => {
      expect(await rejectOutcomeOf(createRow('CREDIT', 0))).toEqual({ kind: 'TO_SALESMAN' });
    });

    it('a step that already rejected it this round: to the salesman; an earlier round or another step does not count', async () => {
      expect(
        await rejectOutcomeOf(createRow('CREDIT', 1, { steps: [decided(1, 2, 'REJECTED'), decided(0, 2, 'APPROVED')] }))
      ).toEqual({ kind: 'TO_SALESMAN' });
      expect(
        await rejectOutcomeOf(
          createRow('CREDIT', 1, { steps: [decided(1, 1, 'REJECTED'), decided(2, 2, 'REJECTED'), decided(1, 2, 'APPROVED')] })
        )
      ).toEqual({ kind: 'STEP_BACK', toRole: 'SUPERVISOR' });
    });
  });

  it('N01: a credit application binds exactly the guarantee documents it lists — live ones, of this request', async () => {
    h.attachments = [
      guarantee('g-b'),
      guarantee('g-a'),
      guarantee('g-removed', 'e1', new Date()),
      guarantee('g-other', 'e9'),
      { id: 'cr-1', editId: 'e1', kind: 'CR', deletedAt: null },
    ];
    const props = await renderDetail(createRow('CREDIT', 1));
    // What the page shows under "Guarantee documents".
    const row = screen.getByText('Guarantee documents (2)').parentElement!;
    const shown = within(row)
      .getAllByRole('img')
      .map((i) => i.getAttribute('src')!.replace('/api/photos/', ''));
    expect(shown.sort()).toEqual(['g-a', 'g-b']);
    expect(parseDecisionToken(props.decisionToken)!.guarantees).toBe(guaranteeDigest(shown));
  });

  it('N01: an edit of a live customer binds no guarantees', async () => {
    h.role = 'GM';
    h.attachments = [guarantee('g-a')];
    const update = createRow('CASH', 0, {
      process: 'UPDATE',
      customerId: 'c1',
      customer: { id: 'c1', legalName: 'Muscat Pearl', nmwcCode: 'NMWC-000123', crPhotoId: null, branches: [] },
      approvalChain: resolveChain(EditProcess.UPDATE, PaymentTerms.CASH),
      customerDraft: null,
    });
    expect(parseDecisionToken((await renderDetail(update)).decisionToken)!.guarantees).toBeNull();
  });

  it('X-APPR-2: a mid-chain step sends it on to the next role', async () => {
    // Owner decisions 2026-10-11: the Sales Director sends it on for the
    // customer's signature, with the salesman's budget frozen on the request.
    expect((await renderDetail(createRow('CREDIT', 1))).outcome).toEqual({
      kind: 'ADVANCE',
      nextRole: 'SALESMAN',
      budget: '3 working days',
    });
    cleanup();
    h.actionProps = [];
    expect((await renderDetail(createRow('CREDIT', 3))).outcome).toEqual({ kind: 'ADVANCE', nextRole: 'GM' });
    cleanup();
    h.actionProps = [];
    expect((await renderDetail(createRow('CASH', 0))).outcome).toEqual({ kind: 'ADVANCE', nextRole: 'ACCOUNTANT' });
  });

  it('X-APPR-2: the final step of a new-customer request creates it', async () => {
    // Viewed by an org-wide role: the words follow the step, not the viewer.
    expect((await renderDetail(createRow('CREDIT', 5))).outcome).toEqual({ kind: 'CREATE' });
    cleanup();
    h.actionProps = [];
    expect((await renderDetail(createRow('CREDIT', 3, { approvalChain: LEGACY_CREDIT_CHAIN }))).outcome).toEqual({
      kind: 'CREATE',
    });
    cleanup();
    h.actionProps = [];
    expect((await renderDetail(createRow('CASH', 1))).outcome).toEqual({ kind: 'CREATE' });
  });

  it('X-APPR-2: an edit of a live customer changes it', async () => {
    h.role = 'GM';
    const update = createRow('CASH', 0, {
      process: 'UPDATE',
      customerId: 'c1',
      customer: { id: 'c1', legalName: 'Muscat Pearl', nmwcCode: 'NMWC-000123', crPhotoId: null, branches: [] },
      approvalChain: resolveChain(EditProcess.UPDATE, PaymentTerms.CASH),
      customerDraft: null,
      stageEnteredAt: null,
    });
    const props = await renderDetail(update);
    expect(props.outcome).toEqual({ kind: 'APPLY' });
    // A single-step edit: a rejection always goes to the salesman.
    expect(props.rejectOutcome).toEqual({ kind: 'TO_SALESMAN' });
    // A row older than the stage columns: the token carries its null stage.
    expect(parseDecisionToken(props.decisionToken)).toMatchObject({ cycle: 2, stepIndex: 0, stageEnteredAt: null, creditLimit: null });
  });

  // Launch fix (2026-10-07): a refused close keeps the salesman's reason for
  // asking (the reviewer's is on the decision row), so the decision box must not
  // present it as the reviewer's words. Finding 18 (code review 2026-11-10): the
  // fixture is the row a refusal really leaves — it has always written its
  // REJECTED decision row — and the reviewer's reason is now shown beside the
  // salesman's, each under its own label.
  it('a decided close request names its kept reason as the salesman’s; a sent-back update does not', async () => {
    const { default: Page } = await import('@/app/(app)/approvals/[id]/page');
    const decided = (target: 'BRANCH' | 'CUSTOMER', state: string, decisionReason: string, over: Record<string, unknown> = {}) =>
      createRow('CASH', 0, {
        process: 'UPDATE',
        target,
        state,
        customerId: 'c1',
        customer: { id: 'c1', legalName: 'Muscat Pearl', nmwcCode: 'NMWC-000123', crPhotoId: null, branches: [] },
        approvalChain: resolveChain(EditProcess.UPDATE, PaymentTerms.CASH),
        customerDraft: null,
        decisionReason,
        reviewedBy: { fullName: 'Manager B' },
        reviewedAt: new Date('2026-10-07T06:00:00.000Z'),
        ...over,
      });
    const refusal = {
      id: 's-refused',
      stepIndex: 0,
      cycle: 2,
      role: 'SUPERVISOR',
      decision: 'REJECTED',
      reason: 'The shop is open, I passed it today.',
      at: new Date('2026-10-07T06:00:00.000Z'),
      actor: { fullName: 'Manager B' },
    };
    h.role = 'GM';
    // A row the build before finding 18 left: his reason in decisionReason only.
    h.edit = decided('BRANCH', 'REJECTED', 'Shop shut, seen today.', { steps: [refusal] });
    render(await Page({ params: Promise.resolve({ id: 'e1' }) }));
    expect(screen.getByText(/Salesman.s reason:/).parentElement!.textContent).toContain('Shop shut, seen today.');
    // …and never inside the decision box, where it would read as the reviewer's.
    const box = screen.getByText(/^Decision:/);
    expect(box.textContent).toContain('Decision: REJECTED by Manager B');
    expect(box.textContent).not.toContain('Shop shut, seen today.');
    expect(box.textContent).toContain('Refused at the Supervisor step: “The shop is open, I passed it today.”');
    cleanup();
    h.edit = decided('CUSTOMER', 'NEEDS_CORRECTION', 'Phone number is wrong.');
    render(await Page({ params: Promise.resolve({ id: 'e1' }) }));
    expect(screen.getByText(/Phone number is wrong\./)).toBeTruthy();
    expect(screen.queryByText(/Salesman.s reason:/)).toBeNull();
  });
});

describe('finding 18 (code review 2026-11-10): whose reason is on the review page, and whether it is still current', () => {
  type Row = Record<string, unknown>;
  const at = (min: number) => new Date(Date.UTC(2026, 10, 9, 6, min, 0));
  const step = (
    stepIndex: number,
    role: string,
    decision: 'APPROVED' | 'REJECTED',
    actor: string,
    min: number,
    reason: string | null = null,
    cycle = 2
  ) => ({ id: `s-${stepIndex}-${decision}-${min}`, stepIndex, cycle, role, decision, reason, at: at(min), actor: { fullName: actor } });
  const closeRequest = (over: Row = {}) =>
    createRow('CASH', 0, {
      process: 'UPDATE',
      target: 'BRANCH',
      isReactivation: false,
      customerId: 'c1',
      customer: { id: 'c1', legalName: 'Muscat Pearl', nmwcCode: 'NMWC-000123', crPhotoId: null, branches: [] },
      approvalChain: resolveChain(EditProcess.UPDATE, PaymentTerms.CASH),
      customerDraft: null,
      // As the submit writes it now: his reason in its own column, and the rollback bridge's copy.
      requestReason: 'The owner has left the country.',
      decisionReason: 'The owner has left the country.',
      ...over,
    });
  const show = async (row: unknown) => {
    cleanup();
    h.actionProps = [];
    h.edit = row;
    const { default: Page } = await import('@/app/(app)/approvals/[id]/page');
    render(await Page({ params: Promise.resolve({ id: 'e1' }) }));
  };
  /** The "Decision: …" box of a decided request (the state is also a word in the chain list). */
  const decisionBox = (state: string) => {
    const box = screen.getByText(/^Decision:/);
    expect(box.textContent).toContain(`Decision: ${state}`);
    return box;
  };
  const salesmanNote = () => screen.queryByText(/Salesman.s reason:/)?.parentElement?.textContent ?? null;

  beforeEach(() => {
    h.role = 'GM';
  });

  it('a PENDING close request shows the salesman’s reason to its approver (it was shown only once decided)', async () => {
    await show(closeRequest({ state: 'SUBMITTED' }));
    expect(salesmanNote()).toBe("Salesman's reason: “The owner has left the country.”");
    // Still pending: there is no decision box, and the buttons are there.
    expect(screen.queryByText(/^Decision:/)).toBeNull();
    expect(h.actionProps).toHaveLength(1);
  });

  it('a pending reactivation, opened here by its link, shows it too — also one an older build sent', async () => {
    await show(closeRequest({ state: 'SUBMITTED', isReactivation: true, requestReason: 'Open again under a new owner.' }));
    expect(salesmanNote()).toContain('“Open again under a new owner.”');
    await show(closeRequest({ state: 'SUBMITTED', isReactivation: true, requestReason: null, decisionReason: 'Open again.' }));
    expect(salesmanNote()).toContain('“Open again.”');
  });

  it('an update or a new-customer request has no salesman’s reason line, whatever decisionReason holds', async () => {
    await show(createRow('CASH', 1, { decisionReason: 'CR number does not match the photo' }));
    expect(salesmanNote()).toBeNull();
  });

  it('an APPROVED request shows no reason in its decision box — the step-back’s reason stays in the chain list only', async () => {
    const steps = [
      step(0, 'SUPERVISOR', 'APPROVED', 'Manager B', 10),
      step(1, 'ACCOUNTANT', 'REJECTED', 'Accountant A', 20, 'CR number does not match the photo'),
      step(0, 'SUPERVISOR', 'APPROVED', 'Manager B', 30),
      step(1, 'ACCOUNTANT', 'APPROVED', 'Accountant A', 40),
    ];
    await show(
      createRow('CASH', 1, {
        state: 'APPROVED',
        customerId: 'c9',
        customer: { id: 'c9', legalName: 'Al Noor Trading', nmwcCode: 'NMWC-2026-000900', temixCode: 'CAA0367', crPhotoId: null, deletedAt: null, branches: [] },
        // A row an older build approved: the step-back's reason was never cleared.
        decisionReason: 'CR number does not match the photo',
        reviewedBy: { fullName: 'Accountant A' },
        reviewedAt: at(40),
        steps,
      })
    );
    const box = decisionBox('APPROVED');
    expect(box.textContent).toContain('Decision: APPROVED by Accountant A');
    expect(box.textContent).toContain('Created as customer NMWC-2026-000900.');
    expect(box.textContent).not.toContain('CR number does not match the photo');
    expect(box.textContent).not.toMatch(/Sent back|Refused|“/);
    // The trail is complete: the rejection, with its reason, is one of the four decisions.
    const trail = screen.getAllByRole('list').find((l) => l.textContent!.includes('REJECTED'))!;
    expect(within(trail).getAllByRole('listitem')).toHaveLength(4);
    expect(trail.textContent).toContain('REJECTED at Accountant step by Accountant A — “CR number does not match the photo”');
  });

  it('a request sent back to the salesman says at which step, with the LATEST reason of the round', async () => {
    const steps = [
      step(0, 'SUPERVISOR', 'APPROVED', 'Manager B', 10),
      step(1, 'ACCOUNTANT', 'REJECTED', 'Accountant A', 20, 'CR number does not match the photo'),
      step(0, 'SUPERVISOR', 'REJECTED', 'Manager B', 30, 'Phone number format is incorrect'),
      // Another round's rejection is not this round's.
      step(0, 'SUPERVISOR', 'REJECTED', 'Manager B', 5, 'from round 1', 1),
    ];
    await show(
      createRow('CASH', 0, {
        state: 'NEEDS_CORRECTION',
        decisionReason: 'Phone number format is incorrect',
        reviewedBy: { fullName: 'Manager B' },
        reviewedAt: at(30),
        steps,
      })
    );
    const box = decisionBox('NEEDS_CORRECTION');
    expect(box.textContent).toContain('Sent back at the Supervisor step: “Phone number format is incorrect”');
    expect(box.textContent).not.toContain('CR number does not match the photo');
    expect(box.textContent).not.toContain('from round 1');
  });

  it('a close refused by its reviewer shows both reasons, each under its own label', async () => {
    await show(
      closeRequest({
        state: 'REJECTED',
        reviewedBy: { fullName: 'Manager B' },
        reviewedAt: at(20),
        steps: [step(0, 'SUPERVISOR', 'REJECTED', 'Manager B', 20, 'The shop is open, I passed it today.')],
      })
    );
    expect(salesmanNote()).toContain('“The owner has left the country.”');
    const box = decisionBox('REJECTED');
    expect(box.textContent).toContain('Refused at the Supervisor step: “The shop is open, I passed it today.”');
    expect(box.textContent).not.toContain('The owner has left the country.');
  });

  it('a close auto-closed by a merge keeps the salesman’s reason beside the merge’s note', async () => {
    await show(
      closeRequest({
        state: 'REJECTED',
        decisionReason: 'Auto-closed: customer NMWC-000007 merged into NMWC-000003.',
        reviewedBy: { fullName: 'Steward S' },
        reviewedAt: at(20),
      })
    );
    expect(salesmanNote()).toContain('“The owner has left the country.”');
    const box = decisionBox('REJECTED');
    expect(box.textContent).toContain('“Auto-closed: customer NMWC-000007 merged into NMWC-000003.”');
    expect(box.textContent).not.toMatch(/Refused|Sent back/);
  });

  it('an older row that cannot be told apart is not guessed: no salesman’s line, and the box points to the audit log', async () => {
    // REJECTED with no decision row and no requestReason: a reactivation kept
    // closed before decisions were recorded — or a merge. The text is shown as nobody's.
    await show(
      closeRequest({
        state: 'REJECTED',
        isReactivation: true,
        requestReason: null,
        decisionReason: 'Open again.',
        reviewedBy: { fullName: 'Manager B' },
        reviewedAt: at(20),
      })
    );
    expect(salesmanNote()).toBeNull();
    const box = decisionBox('REJECTED');
    expect(box.textContent).toContain("The reviewer's reason is in the audit log.");
    expect(box.textContent).not.toContain('Open again.');
  });

  it('a withdrawn new-customer request shows its closure note, and not a rejection from its round', async () => {
    await show(
      createRow('CASH', 0, {
        state: 'REJECTED',
        decisionReason: 'Withdrawn by the salesman who sent it.',
        decisionCategory: 'withdrawn',
        reviewedBy: { fullName: 'Salesman One' },
        reviewedAt: at(50),
        steps: [step(0, 'SUPERVISOR', 'REJECTED', 'Manager B', 30, 'Phone number format is incorrect')],
      })
    );
    const box = decisionBox('REJECTED');
    expect(box.textContent).toContain('“Withdrawn by the salesman who sent it.”');
    expect(box.textContent).not.toMatch(/Refused|Sent back/);
    expect(box.textContent).not.toContain('Phone number format is incorrect');
  });

  it('the reject form is told how many reasons this round already has — this round only', async () => {
    await show(
      createRow('CASH', 0, {
        steps: [
          step(0, 'SUPERVISOR', 'APPROVED', 'Manager B', 10),
          step(1, 'ACCOUNTANT', 'REJECTED', 'Accountant A', 20, 'CR number does not match the photo'),
          step(1, 'ACCOUNTANT', 'REJECTED', 'Accountant A', 5, 'from round 1', 1),
        ],
      })
    );
    expect(h.actionProps[0]).toMatchObject({ earlierSendBacks: 1, rejectOutcome: { kind: 'TO_SALESMAN' } });
    await show(createRow('CASH', 0));
    expect(h.actionProps[0]).toMatchObject({ earlierSendBacks: 0 });
  });
});

describe('the review page of a customer update — phase 2 (F06, F20, F21, rulings 1, 2 and 8)', () => {
  const liveCustomer = (over: Record<string, unknown> = {}) => ({
    legalName: 'Muscat Pearl',
    paymentTerms: 'CASH',
    crNumber: '1234567',
    channelId: null,
    subChannelId: null,
    primaryPhone: '+96891234567',
    altPhone: null,
    contactPerson: 'Omar',
    contactRole: null,
    status: 'ACTIVE',
    notes: 'old note',
    deletedAt: null,
    branches: [{ id: 'b1', equipmentConfirmed: false, address: 'Ruwi', status: 'ACTIVE' }],
    ...over,
  });
  const update = (over: Record<string, unknown> = {}) =>
    createRow('CASH', 0, {
      process: 'UPDATE',
      target: 'CUSTOMER',
      isReactivation: false,
      customerId: 'c1',
      submittedById: 's1',
      submitGate: { v: 1, branchIds: ['b1'] },
      customer: { id: 'c1', legalName: 'Muscat Pearl', nmwcCode: 'NMWC-000123', crPhotoId: null, branches: [] },
      approvalChain: resolveChain(EditProcess.UPDATE, PaymentTerms.CASH),
      customerDraft: null,
      submittedBy: { id: 's1', fullName: 'Salesman One', username: 'salesman.one', supervisorId: 'sup1', role: 'SALESMAN' },
      ...over,
    });
  const STALE_BANNER = /^Changed on the customer since this request was sent:/;

  beforeEach(() => {
    h.role = 'GM';
    h.submitter = { role: 'SALESMAN' };
  });

  it('ruling 8: a stored change whose field moved since is named in one banner — labels only, and Approve stays on', async () => {
    h.live = liveCustomer();
    const props = await renderDetail(
      update({
        fieldChanges: [
          { field: 'customer.contactPerson', before: 'Said', after: 'Ali' },
          { field: 'customer.notes', before: 'old note', after: 'new note' },
        ],
      })
    );
    const banner = screen.getByText(STALE_BANNER);
    expect(banner.textContent).toBe('Changed on the customer since this request was sent: Contact person.');
    // The value it holds now is not on the page (the approver may not see every branch).
    expect(banner.parentElement!.textContent).not.toMatch(/Omar/);
    expect(banner.parentElement!.textContent).toMatch(/it will be refused — reject it/);
    // Finding 18 added a count of this round's earlier rejections (a number, nothing of the customer's).
    expect(Object.keys(props).sort()).toEqual(['decisionToken', 'earlierSendBacks', 'editId', 'outcome', 'rejectOutcome']);
    expect(props.earlierSendBacks).toBe(0);
  });

  it('ruling 8: judged after the QA-013 re-check, as the approval judges it — a CR number it would drop does not warn', async () => {
    h.live = liveCustomer({ paymentTerms: 'CREDIT', crNumber: 'CR-NOW' });
    await renderDetail(update({ fieldChanges: [{ field: 'customer.crNumber', before: 'CR-THEN', after: 'CR-MINE' }] }));
    expect(screen.queryByText(STALE_BANNER)).toBeNull();
    // A Manager's request keeps the field, so the same change warns.
    cleanup();
    h.actionProps = [];
    h.submitter = { role: 'MANAGER' };
    await renderDetail(update({ fieldChanges: [{ field: 'customer.crNumber', before: 'CR-THEN', after: 'CR-MINE' }] }));
    expect(screen.getByText(STALE_BANNER).textContent).toMatch(/CR number\.$/);
  });

  it('ruling 8: nothing moved since, no banner', async () => {
    h.live = liveCustomer({ contactPerson: 'Said' });
    await renderDetail(update({ fieldChanges: [{ field: 'customer.contactPerson', before: 'Said', after: 'Ali' }] }));
    expect(screen.queryByText(STALE_BANNER)).toBeNull();
  });

  it("ruling 2: a salesman's pending request stored with no gated branches came from the previous form, and says so", async () => {
    h.live = liveCustomer({ contactPerson: 'Said' });
    const OLD = /^Sent by the previous version of the form, which sent every field/;
    const changes = [{ field: 'customer.contactPerson', before: 'Said', after: 'Ali' }];
    await renderDetail(update({ submitGate: null, fieldChanges: changes }));
    expect(screen.getByText(OLD)).toBeTruthy();
    for (const over of [
      { submitGate: { v: 1, branchIds: ['b1'] } },
      { submitGate: null, submittedBy: { id: 's1', fullName: 'Manager One', supervisorId: null, role: 'MANAGER' } },
      { submitGate: null, state: 'APPROVED' },
    ]) {
      cleanup();
      h.actionProps = [];
      h.edit = update({ fieldChanges: changes, ...over });
      const { default: Page } = await import('@/app/(app)/approvals/[id]/page');
      render(await Page({ params: Promise.resolve({ id: 'e1' }) }));
      expect(screen.queryByText(OLD), JSON.stringify(over)).toBeNull();
    }
  });

  it('the rows: a clear reads "Cleared", Counted reads Yes / No, and a "Keep mine" says what it replaces', async () => {
    h.live = liveCustomer({ notes: 'old note', contactPerson: 'Omar' });
    await renderDetail(
      update({
        fieldChanges: [
          { field: 'customer.notes', before: 'old note', after: null },
          { field: 'customer.altPhone', before: null, after: '+96899887766' },
          { field: 'customer.contactPerson', before: 'Omar', after: 'Ali', overrodeLive: 'Omar' },
          { field: 'branch.b1.equipmentConfirmed', before: false, after: true },
        ],
      })
    );
    const row = (label: string) => screen.getByText(label, { selector: 'div' }).parentElement!;
    expect(within(row('notes')).getByText('Cleared').tagName).toBe('EM');
    // An empty before is not a clear: "—" still means it was empty.
    expect(within(row('altPhone')).queryByText('Cleared')).toBeNull();
    expect(within(row('altPhone')).getByText('—')).toBeTruthy();
    expect(within(row('equipmentConfirmed')).getByText('No')).toBeTruthy();
    expect(within(row('equipmentConfirmed')).getByText('Yes')).toBeTruthy();
    expect(within(row('contactPerson')).getByText('Replaces a value changed after the form was opened.')).toBeTruthy();
    expect(screen.getAllByText('Replaces a value changed after the form was opened.')).toHaveLength(1);
  });

  it('finding 2: the unmoved coordinate a point change records is no row, but still places the map link', async () => {
    const b1 = { id: 'b1', status: 'ACTIVE', gpsLat: 23.6, gpsLng: 58.4 };
    h.live = liveCustomer({ branches: [b1] });
    await renderDetail(
      update({
        fieldChanges: [
          { field: 'branch.b1.gpsLat', before: 23.6, after: 23.7 },
          { field: 'branch.b1.gpsLng', before: 58.4, after: 58.4 },
        ],
      })
    );
    expect(screen.getByText('gpsLat', { selector: 'div' })).toBeTruthy();
    expect(screen.queryByText('gpsLng', { selector: 'div' })).toBeNull();
    expect(screen.getByText('View proposed location on map')).toBeTruthy();
  });

  it("launch fix: times read in Oman time on a UTC server — the submit time and a moved point's capture time", async () => {
    // Vercel runs in UTC. 21:30 UTC on 7 October is 01:30 on the 8th in Oman; the
    // page printed "07/10/2026, 21:30:05", and the capture time as a raw UTC ISO string.
    vi.stubEnv('TZ', 'UTC');
    try {
      h.live = liveCustomer({ branches: [{ id: 'b1', status: 'ACTIVE', gpsLat: 23.6, gpsLng: 58.4 }] });
      await renderDetail(
        update({
          submittedAt: new Date('2026-10-07T21:30:05.000Z'),
          fieldChanges: [
            { field: 'branch.b1.gpsLat', before: 23.6, after: 23.7 },
            { field: 'branch.b1.gpsCapturedAt', before: '2026-09-01T06:00:00.000Z', after: '2026-10-07T21:30:00.000Z' },
          ],
        })
      );
      expect(screen.getByText(/submitted by Salesman One/).textContent).toMatch(/ · 08\/10\/2026, 01:30:05$/);
      const row = screen.getByText('gpsCapturedAt', { selector: 'div' }).parentElement!;
      expect(within(row).getByText('01/09/2026, 10:00:00')).toBeTruthy();
      expect(within(row).getByText('08/10/2026, 01:30:00')).toBeTruthy();
      expect(row.textContent).not.toMatch(/Z/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('the approval queue', () => {
  async function renderQueue(rows: Array<Record<string, unknown>>) {
    h.queueRows = rows;
    const { default: Page } = await import('@/app/(app)/approvals/page');
    render(await Page());
    expect(screen.getByTestId('queue')).toBeTruthy();
    return h.queueItems;
  }

  it("N01 + X-APPR-1: every card's token is its row, and a credit card carries the same figures", async () => {
    const credit = createRow('CREDIT', 1);
    const cash = { ...createRow('CASH', 0), id: 'e2', stageEnteredAt: null };
    const [c, k] = await renderQueue([credit, cash]);
    expect(c!.id).toBe('e1');
    expect(parseDecisionToken(c!.decisionToken)).toEqual(decisionView(credit as unknown as DecisionRow, []));
    expect(c!.credit).toEqual({ limit: '10000.000', termDays: 90 });
    const bound = parseDecisionToken(c!.decisionToken)!;
    expect([bound.creditLimit, bound.paymentTermDays]).toEqual([
      (c!.credit as { limit: string }).limit,
      (c!.credit as { termDays: number }).termDays,
    ]);

    expect(k!.id).toBe('e2');
    expect(k!.credit).toBeNull();
    expect(parseDecisionToken(k!.decisionToken)).toEqual({
      cycle: 2,
      stepIndex: 0,
      stageEnteredAt: null,
      creditLimit: null,
      paymentTermDays: null,
      // A new-customer request with no guarantee document: bound as none.
      guarantees: guaranteeDigest([]),
    });
  });

  it('owner decision 2026-10-08: a new-customer card at its last step is marked as needing its Temix code, and only it', async () => {
    const update = {
      ...createRow('CASH', 0),
      id: 'u1',
      process: 'UPDATE',
      customerId: 'c1',
      customer: { id: 'c1', legalName: 'Muscat Pearl', nmwcCode: 'NMWC-000123', completenessScore: 50, paymentTerms: 'CASH' },
      customerDraft: null,
      approvalChain: resolveChain(EditProcess.UPDATE, PaymentTerms.CASH),
    };
    const cards = await renderQueue([
      { ...createRow('CASH', 0), id: 'cash-sup' },
      { ...createRow('CASH', 1), id: 'cash-acc' },
      { ...createRow('CREDIT', 4), id: 'credit-gm' },
      { ...createRow('CREDIT', 5), id: 'credit-acc' },
      update,
    ]);
    expect(Object.fromEntries(cards.map((c) => [c.id, c.needsTemixCode]))).toEqual({
      'cash-sup': false,
      'cash-acc': true,
      'credit-gm': false,
      'credit-acc': true,
      u1: false,
    });
  });

  it("N01: each new-customer card binds its own request's live guarantees, read once for the page", async () => {
    h.attachments = [
      guarantee('g-a', 'e1'),
      guarantee('g-b', 'e1'),
      guarantee('g-gone', 'e1', new Date()),
      guarantee('g-c', 'e3'),
    ];
    const credit = createRow('CREDIT', 1);
    const other = { ...createRow('CREDIT', 1), id: 'e3' };
    const update = {
      ...createRow('CASH', 0),
      id: 'u1',
      process: 'UPDATE',
      customerId: 'c1',
      customer: { id: 'c1', legalName: 'Muscat Pearl', nmwcCode: 'NMWC-000123', completenessScore: 50, paymentTerms: 'CASH' },
      customerDraft: null,
    };
    const cards = await renderQueue([credit, other, update]);
    const bound = (id: string) => parseDecisionToken(cards.find((c) => c.id === id)!.decisionToken)!.guarantees;
    expect(bound('e1')).toBe(guaranteeDigest(['g-a', 'g-b']));
    expect(bound('e3')).toBe(guaranteeDigest(['g-c']));
    expect(bound('u1')).toBeNull();
  });

  it('launch browser suite 2026-11-10: an empty queue keeps the queue mounted, with "Nothing pending" beside it', async () => {
    // A bulk approve that empties the queue refreshes into this page: the queue
    // component keeps what the batch did only while it stays mounted.
    const cards = await renderQueue([]);
    expect(cards).toEqual([]);
    expect(screen.getByText('Nothing pending')).toBeTruthy();
    // The queue (and so the outcome it holds) comes before the empty state.
    const queue = screen.getByTestId('queue');
    const empty = screen.getByText('Nothing pending');
    expect(queue.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  describe('the header counts the queue, not the page', () => {
    // It printed the number of cards, so a queue of 600 read "200 pending".
    const rows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...createRow('CASH', 0), id: `q${String(i).padStart(3, '0')}` }));
    const subtitle = () => screen.getByText(/ pending/).textContent;

    it('600 waiting: all 600 counted, and it says which 200 are on screen — the most overdue, in queue order', async () => {
      const all = rows(600);
      const cards = await renderQueue(all);
      expect(subtitle()).toBe('600 pending · showing the 200 most overdue');
      expect(cards.map((c) => c.id)).toEqual(all.slice(0, 200).map((r) => r.id));
      const list = h.queueReads.find((r) => r.op === 'findMany')!;
      expect(list.args.orderBy).toEqual([{ slaDueAt: 'asc' }, { submittedAt: 'asc' }]);
    });

    it.each([
      [3, '3 pending'],
      [200, '200 pending'],
      [201, '201 pending · showing the 200 most overdue'],
    ])('%i waiting reads "%s"', async (n, text) => {
      await renderQueue(rows(n));
      expect(subtitle()).toBe(text);
    });

    it("the count reads the list's own `where` — the same object, for every approver role", async () => {
      for (const role of ['SUPERVISOR', 'MANAGER', 'ACCOUNTANT', 'FINANCE_MANAGER', 'GM']) {
        cleanup();
        h.queueReads = [];
        h.role = role;
        await renderQueue(rows(2));
        // The list is the read that orders the cards. A Manager's queue first
        // reads the requests on customers that also have branches outside his
        // regions, to judge each one (owner decision 3, lib/manager-queue.ts).
        const list = h.queueReads.filter((r) => r.op === 'findMany' && r.args.orderBy);
        const count = h.queueReads.filter((r) => r.op === 'count');
        expect([list.length, count.length], role).toEqual([1, 1]);
        // Not an equal copy: a second derivation of the scope could drift from
        // the list's and count requests this approver cannot open.
        expect(count[0]!.args.where, role).toBe(list[0]!.args.where);
        // Nothing else narrows the count — no take, no skip.
        expect(Object.keys(count[0]!.args), role).toEqual(['where']);
      }
    });
  });
});

describe('F1: the review page says when its viewer cannot decide the request (lib/decision-lane.ts)', () => {
  const liveBranch = {
    id: 'b1',
    branchName: 'Main',
    branchCode: 'B-1',
    address: 'Synthetic address',
    gpsLat: null,
    gpsLng: null,
    gpsAccuracy: null,
    gpsCapturedAt: null,
    shopPhotoId: null,
    signboardPhotoId: null,
    routeId: 'r1',
    regionId: 'g1',
    deletedAt: null,
    route: { code: 'R1' },
  };
  const update = (over: Record<string, unknown> = {}) =>
    createRow('CASH', 0, {
      process: 'UPDATE',
      customerId: 'c1',
      customer: { id: 'c1', legalName: 'Muscat Pearl', nmwcCode: 'NMWC-000123', crPhotoId: null, branches: [liveBranch] },
      approvalChain: resolveChain(EditProcess.UPDATE, PaymentTerms.CASH),
      customerDraft: null,
      ...over,
    });

  it('an Accountant told for information while the request is at the Supervisor step reads it under a banner', async () => {
    h.role = 'ACCOUNTANT';
    await renderDetail(update());
    const note = screen.getByRole('note');
    expect(note.textContent).toMatch(/For your information/);
    // The step in words (lib/approval-chains.ts stepName), never the enum.
    expect(note.textContent).toContain('waiting at the Supervisor step');
    expect(note.textContent).not.toContain('SUPERVISOR');
  });

  it('the approver of the current step sees no banner', async () => {
    h.role = 'MANAGER';
    await renderDetail(update());
    expect(screen.queryByRole('note')).toBeNull();
  });

  describe('owner decision 3 (2026-10-07): a customer with branches in two regions', () => {
    // b1 is in g1, which the viewing Manager manages (the access mock); b2 is in g2.
    const otherBranch = { ...liveBranch, id: 'b2', branchName: 'Sohar shop', branchCode: 'B-2', routeId: 'r2', regionId: 'g2', route: { code: 'R2' } };
    const twoRegions = { id: 'c1', legalName: 'Muscat Pearl', nmwcCode: 'NMWC-000123', crPhotoId: null, branches: [liveBranch, otherBranch] };
    const onBranch = (id: string) =>
      update({
        customer: twoRegions,
        fieldChanges: [{ field: `branch.${id}.openingHours`, before: null, after: '08:00 – 20:00' }],
        submitGate: { v: 1, branchIds: [id] },
      });

    it('a change to the other region’s branch: read-only for him, and its changes are not shown', async () => {
      h.role = 'MANAGER';
      await renderDetail(onBranch('b2'));
      const notes = screen.getAllByRole('note').map((n) => n.textContent ?? '');
      expect(notes.some((t) => /For your information/.test(t))).toBe(true);
      expect(notes.some((t) => /Not shown: the changes to 1 branch outside your regions/.test(t))).toBe(true);
      expect(screen.queryByText('08:00 – 20:00')).toBeNull();
    });

    it('a change to his own region’s branch: his to decide, every change shown', async () => {
      h.role = 'MANAGER';
      await renderDetail(onBranch('b1'));
      expect(screen.queryByRole('note')).toBeNull();
      expect(screen.getByText('08:00 – 20:00')).toBeTruthy();
    });
  });

  it('a reactivation says where it is decided; only a Manager gets the link', async () => {
    h.role = 'GM';
    await renderDetail(update({ isReactivation: true, approvalChain: null }));
    expect(screen.getByRole('note').textContent).toMatch(/decided on the Reactivations page/);
    expect(screen.queryByRole('link', { name: 'Open Reactivations' })).toBeNull();

    cleanup();
    h.actionProps = [];
    h.role = 'MANAGER';
    await renderDetail(update({ isReactivation: true, approvalChain: null }));
    expect(screen.getByRole('link', { name: 'Open Reactivations' }).getAttribute('href')).toBe('/reactivations');
  });
});

describe('launch fixes on the new-customer review page and queue card', () => {
  const draftBranch = (over: Record<string, unknown> = {}) => ({
    id: 'bd1',
    branchName: 'Main',
    // The region frozen in the draft at submit; the route has moved since.
    region: { name: 'Frozen Region' },
    route: { code: 'MCT-01', regionId: 'g1', region: { name: 'Muscat' } },
    address: 'Way 1234, Ruwi',
    areaDescription: null,
    gpsLat: 23.6,
    gpsLng: 58.4,
    gpsAccuracy: 8,
    dayOfVisit: 'SUN',
    openingHours: '08:00 – 22:00',
    deliveryWindow: null,
    coolersCount: 1,
    standsCount: 0,
    emptyBottlesCount: 0,
    shopPhotoAttachmentId: 'p-shop',
    signboardPhotoAttachmentId: 'p-sign',
    extraPhotoAttachmentIds: [],
    ...over,
  });

  it("each branch is headed with its route's current region, not the one frozen in the draft", async () => {
    await renderDetail(createRow('CASH', 0, { branchDrafts: [draftBranch()] }));
    expect(screen.getByText('Branch 1: Main (Muscat · MCT-01)')).toBeTruthy();
    expect(screen.queryByText(/Frozen Region/)).toBeNull();
  });

  it('a photo removed since the request was sent reads as removed, with what to do — never a broken image', async () => {
    h.attachments = [{ id: 'p-shop', editId: 'e1', kind: 'SHOP', deletedAt: null }];
    await renderDetail(createRow('CASH', 1, { branchDrafts: [draftBranch()] }));
    const imgs = [...document.querySelectorAll('img')].map((i) => i.getAttribute('src'));
    expect(imgs).toEqual(['/api/photos/p-shop']);
    expect(
      screen.getByText(
        '1 photo was removed since the request was sent — it cannot be approved; reject it and say which photo is missing.'
      )
    ).toBeTruthy();
  });

  it('before the last step it is not "cannot be approved": only the last step refuses it (review finding)', async () => {
    h.attachments = [{ id: 'p-shop', editId: 'e1', kind: 'SHOP', deletedAt: null }];
    await renderDetail(createRow('CASH', 0, { branchDrafts: [draftBranch()] }));
    expect(
      screen.getByText(
        '1 photo was removed since the request was sent — it will be refused at the last step; reject it and say which photo is missing.'
      )
    ).toBeTruthy();
    expect(screen.queryByText(/cannot be approved/)).toBeNull();
    // The guarantee the same, on a request frozen with the 4-step chain (which
    // still needs one): at the Finance Manager step, and at the last.
    cleanup();
    h.actionProps = [];
    h.attachments = [];
    await renderDetail(createRow('CREDIT', 1, { approvalChain: LEGACY_CREDIT_CHAIN }));
    expect(
      screen.getByText(
        'None on file: removed since the request was sent. It will be refused at the last step — reject it and say the guarantee is missing.'
      )
    ).toBeTruthy();
    cleanup();
    h.actionProps = [];
    await renderDetail(createRow('CREDIT', 3, { approvalChain: LEGACY_CREDIT_CHAIN }));
    expect(
      screen.getByText(
        'None on file: removed since the request was sent. It cannot be approved — reject it and say the guarantee is missing.'
      )
    ).toBeTruthy();
    // Owner decisions 2026-10-11: on the new chain a missing credit document says
    // the same, naming the document; no guarantee row at all when there is none.
    cleanup();
    h.actionProps = [];
    await renderDetail(createRow('CREDIT', 3));
    expect(screen.queryByText(/Guarantee documents/)).toBeNull();
    expect(
      screen.getAllByText(
        'None on file: removed since the request was sent. It will be refused at the last step — reject it and say which document is missing.'
      )
    ).toHaveLength(4);
    cleanup();
    h.actionProps = [];
    await renderDetail(createRow('CREDIT', 5));
    expect(
      screen.getAllByText(
        'None on file: removed since the request was sent. It cannot be approved — reject it and say which document is missing.'
      )
    ).toHaveLength(4);
  });

  // Owner decisions 2026-12-19: a renewed paper takes the place of the one the credit was
  // approved with. The application must not read as if it had been approved without it.
  it('an approved application whose papers were renewed since says so, and shows the ones still there', async () => {
    const shown = (label: string) => screen.getByText(label).parentElement!;
    // Decided, or not sent yet: the page has no buttons to render, which renderDetail asks for.
    const open = async (edit: unknown) => {
      cleanup();
      h.edit = edit;
      const { default: Page } = await import('@/app/(app)/approvals/[id]/page');
      render(await Page({ params: Promise.resolve({ id: 'e1' }) }));
    };
    h.attachments = [{ id: 'p-vat', editId: 'e1', kind: 'VAT_CERT', deletedAt: null }];
    await open(createRow('CREDIT', 5, { state: 'APPROVED' }));
    for (const label of ["Owner's ID card", 'Membership certificate', 'Tax card'])
      expect(shown(label).textContent).toBe(`${label}No longer on file: replaced or removed since.`);
    expect(within(shown('VAT registration certificate')).getByRole('img')).toBeTruthy();
    // One that was never sent had none to lose.
    h.attachments = [];
    await open(createRow('CREDIT', 0, { state: 'DRAFT', submittedAt: null }));
    expect(shown('Tax card').textContent).toBe('Tax cardNone on file');
  });

  it('a live customer on the same phone is shown: named when the approver can open it, counted when not', async () => {
    h.phoneCustomers = [
      { id: 'c1', nmwcCode: 'NMWC-000001', legalName: 'Al Noor One', branches: [] },
      { id: 'c2', nmwcCode: 'NMWC-000002', legalName: 'Hidden Shop', branches: [], canSee: false },
    ];
    const row = createRow('CASH', 0);
    await renderDetail({ ...row, customerDraft: { ...row.customerDraft, primaryPhoneNorm: '+96891234567' } });
    expect(screen.getByRole('link', { name: 'NMWC-000001 — Al Noor One' }).getAttribute('href')).toBe('/customers/c1');
    expect(screen.getByText(/This phone is already on another customer/).parentElement!.textContent).toContain(
      ', and 1 you cannot open.'
    );
    expect(screen.queryByText(/Hidden Shop|NMWC-000002/)).toBeNull();
  });

  it('once created, the request names the customer code it created', async () => {
    h.edit = createRow('CASH', 1, {
      state: 'APPROVED',
      customerId: 'c-new',
      customer: { id: 'c-new', legalName: 'Al Noor Trading', nmwcCode: 'NMWC-2026-000123', crPhotoId: null, branches: [] },
      reviewedBy: { fullName: 'Accountant One' },
      reviewedAt: new Date('2026-10-05T08:00:00Z'),
    });
    const { default: Page } = await import('@/app/(app)/approvals/[id]/page');
    render(await Page({ params: Promise.resolve({ id: 'e1' }) }));
    expect(screen.getByText(/^New customer NMWC-2026-000123 · submitted by Salesman One/)).toBeTruthy();
    expect(screen.queryByText(/New customer request/)).toBeNull();
    expect(screen.getByText('NMWC-2026-000123', { selector: 'strong' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open profile' }).getAttribute('href')).toBe('/customers/c-new');
  });

  it('owner decision 2026-10-08: once created, it shows the Temix code the Accountant typed beside the customer code', async () => {
    h.edit = createRow('CASH', 1, {
      state: 'APPROVED',
      customerId: 'c-new',
      customer: {
        id: 'c-new',
        legalName: 'Al Noor Trading',
        nmwcCode: 'NMWC-2026-000123',
        temixCode: 'CAA0367',
        crPhotoId: null,
        branches: [],
      },
      reviewedBy: { fullName: 'Accountant One' },
      reviewedAt: new Date('2026-10-08T08:00:00Z'),
    });
    const { default: Page } = await import('@/app/(app)/approvals/[id]/page');
    render(await Page({ params: Promise.resolve({ id: 'e1' }) }));
    // The line the Accountant has read since wave 1 is unchanged; the Temix code is its own line.
    expect(screen.getByText('Created as customer', { exact: false }).textContent).toBe(
      'Created as customer NMWC-2026-000123.'
    );
    expect(screen.getByText('CAA0367', { selector: 'strong' }).parentElement!.textContent).toBe('Temix code CAA0367.');
  });

  it("the queue card's ring scores the new customer from its drafts, not 0%", async () => {
    h.queueRows = [
      createRow('CASH', 0, {
        customerDraft: {
          legalName: 'Al Noor Trading',
          paymentTerms: 'CASH',
          channelId: 'ch1',
          subChannelId: 'sub1',
          primaryPhone: '+96891234567',
          contactPerson: 'Ali',
          crNumber: '1234567',
          crPhotoAttachmentId: 'p-cr',
          notes: null,
        },
        branchDrafts: [draftBranch()],
      }),
    ];
    const { default: Page } = await import('@/app/(app)/approvals/page');
    render(await Page());
    // 35 of 40 on the customer (no notes) + 60 of 60 on its one branch.
    expect((h.queueItems[0]!.customer as { completenessScore: number }).completenessScore).toBe(95);
  });
});

describe('owner decisions 2026-10-11: the credit chain on the review page', () => {
  /** Rendered without the one-actions assertion: the signed-application step has none. */
  async function renderPage(edit: unknown) {
    h.edit = edit;
    const { default: Page } = await import('@/app/(app)/approvals/[id]/page');
    render(await Page({ params: Promise.resolve({ id: 'e1' }) }));
  }
  const doc = (id: string, kind: string, deletedAt: Date | null = null): Att => ({ id, editId: 'e1', kind, deletedAt });
  const step = (stepIndex: number, role: string, decision: string, actor: string, at: string) => ({
    id: `s-${stepIndex}-${decision}`,
    stepIndex,
    cycle: 2,
    role,
    decision,
    reason: null,
    at: new Date(at),
    actor: { fullName: actor },
  });

  it('at the signed-application step nobody gets Approve or Reject — the page says what it waits on, and until when', async () => {
    // The Sales Director who sent it on, and any other approver: no buttons.
    h.role = 'SALES_DIRECTOR';
    await renderPage(createRow('CREDIT', 2, { slaDueAt: new Date('2026-09-29T12:00:00.000Z') }));
    expect(h.actionProps).toHaveLength(0);
    const note = screen.getByRole('note');
    expect(note.textContent).toContain(
      "Waiting for Salesman One to upload the customer's signed and stamped credit application"
    );
    // Oman time: 12:00 UTC is 16:00 in Muscat.
    expect(note.textContent).toContain('due 29/09/2026, 16:00:00');
    expect(note.textContent).toMatch(/It then goes to the Finance Manager\./);
  });

  it('the chain reads as steps in words, and the salesman’s upload is not an approval', async () => {
    await renderDetail(
      createRow('CREDIT', 3, {
        steps: [
          step(0, 'SUPERVISOR', 'APPROVED', 'Manager A', '2026-09-22T05:00:00Z'),
          step(1, 'SALES_DIRECTOR', 'APPROVED', 'Sales Director A', '2026-09-22T06:00:00Z'),
          step(2, 'SALESMAN', 'FORM_UPLOADED', 'Salesman One', '2026-09-23T09:15:00Z'),
        ],
      })
    );
    const chips = screen.getByText('Approval chain').closest('section')!;
    for (const name of ['Supervisor', 'Sales Director', 'Signed application', 'Finance Manager', 'GM', 'Accountant']) {
      expect(within(chips).getAllByText(name).length, name).toBeGreaterThan(0);
    }
    expect(chips.textContent).not.toMatch(/SALES_DIRECTOR|SALESMAN|FINANCE MANAGER/);
    expect(chips.textContent).toContain('Signed application uploaded by Salesman One');
    expect(chips.textContent).toContain('APPROVED at Sales Director step by Sales Director A');
    expect(chips.textContent).not.toContain('FORM_UPLOADED');
  });

  it('the credit documents are listed one row per kind, with the signed application and who uploaded it', async () => {
    h.attachments = [
      doc('id-1', 'ID_CARD'),
      doc('id-2', 'ID_CARD'),
      doc('mem-1', 'MEMBERSHIP_CERT'),
      doc('vat-1', 'VAT_CERT'),
      doc('tax-1', 'TAX_CARD'),
      doc('form-1', 'CREDIT_FORM'),
      doc('form-old', 'CREDIT_FORM', new Date()),
    ];
    const props = await renderDetail(
      createRow('CREDIT', 3, {
        steps: [step(2, 'SALESMAN', 'FORM_UPLOADED', 'Salesman One', '2026-09-23T09:15:00Z')],
      })
    );
    const section = screen.getByText('Credit documents').closest('section')!;
    const imgs = (label: string) =>
      within(within(section).getByText(label).parentElement!)
        .getAllByRole('img')
        .map((i) => i.getAttribute('src')!.replace('/api/photos/', ''));
    expect(imgs("Owner's ID card")).toEqual(['id-1', 'id-2']);
    expect(imgs('Membership certificate')).toEqual(['mem-1']);
    expect(imgs('VAT registration certificate')).toEqual(['vat-1']);
    expect(imgs('Tax card')).toEqual(['tax-1']);
    expect(imgs('Signed credit application')).toEqual(['form-1']);
    expect(section.textContent).toContain('Uploaded bySalesman One · 23/09/2026, 13:15:00');
    // N01: the Finance Manager's decision is bound to every one of them.
    expect(parseDecisionToken(props.decisionToken)!.guarantees).toBe(
      guaranteeDigest(['id-1', 'id-2', 'mem-1', 'vat-1', 'tax-1', 'form-1'])
    );
  });

  it('before the salesman uploads it, the signed application is "not uploaded yet", not "removed"', async () => {
    h.role = 'SALES_DIRECTOR';
    await renderDetail(createRow('CREDIT', 1));
    expect(screen.getByText('Not uploaded yet: the salesman uploads it after the Sales Director approves.')).toBeTruthy();
  });

  it('a credit request shows the customer’s e-mail; a request frozen before the change shows no credit-documents section', async () => {
    const row = createRow('CREDIT', 1);
    await renderDetail({ ...row, customerDraft: { ...row.customerDraft, email: 'owner@shop.example' } });
    expect(screen.getByText('E-mail').parentElement!.textContent).toBe('E-mailowner@shop.example');
    cleanup();
    h.actionProps = [];
    await renderDetail(createRow('CREDIT', 1, { approvalChain: LEGACY_CREDIT_CHAIN }));
    expect(screen.queryByText('Credit documents')).toBeNull();
    expect(screen.getByText('Guarantee documents (0)')).toBeTruthy();
  });

  it('part C: the signed-application banner links to the credit application, in a tab of its own', async () => {
    for (const role of ['SALES_DIRECTOR', 'FINANCE_MANAGER', 'GM']) {
      h.role = role;
      await renderPage(createRow('CREDIT', 2));
      const link = within(screen.getByRole('note')).getByRole('link', { name: 'Print credit application' });
      expect(link.getAttribute('href'), role).toBe('/print/credit-application/e1');
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener');
      cleanup();
    }
    // At any other step there is nothing to print yet.
    await renderDetail(createRow('CREDIT', 1));
    expect(screen.queryByRole('link', { name: 'Print credit application' })).toBeNull();
  });

  it('part C: an approved new customer offers its customer form beside the profile; an archived one does not', async () => {
    const created = (deletedAt: Date | null) =>
      createRow('CREDIT', 5, {
        state: 'APPROVED',
        customerId: 'c-new',
        customer: { id: 'c-new', legalName: 'Al Noor Trading', nmwcCode: 'NMWC-2026-000123', crPhotoId: null, branches: [], deletedAt },
        reviewedBy: { fullName: 'Accountant One' },
        reviewedAt: new Date('2026-10-11T08:00:00Z'),
      });
    await renderPage(created(null));
    const link = screen.getByRole('link', { name: 'Print customer form' });
    expect(link.getAttribute('href')).toBe('/print/customer/c-new');
    expect(link.getAttribute('target')).toBe('_blank');
    cleanup();
    await renderPage(created(new Date()));
    expect(screen.queryByRole('link', { name: 'Print customer form' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open profile' })).toBeTruthy();
  });
});

describe('the review page’s approval chain, for a screen reader', () => {
  // The pills said by colour alone which step was done and which was current.
  it('is an ordered list of steps; the current one is aria-current="step", and each says its state in words', async () => {
    await renderDetail(createRow('CREDIT', 3));
    const list = screen.getByRole('list', { name: 'Approval steps' });
    expect(list.tagName).toBe('OL');
    const items = within(list).getAllByRole('listitem');
    expect(items.map((li) => li.textContent?.replace(/\s+/g, ' ').replace(/^→ ?/, '').trim())).toEqual([
      'Supervisor (done)',
      'Sales Director (done)',
      'Signed application (done)',
      'Finance Manager (current step)',
      'GM (to come)',
      'Accountant (to come)',
    ]);
    const current = list.querySelectorAll('[aria-current]');
    expect(current).toHaveLength(1);
    expect(current[0]!.getAttribute('aria-current')).toBe('step');
    // The pill's own text stays the step's name; the state is a sibling.
    expect(current[0]!.textContent).toBe('Finance Manager');
    expect(current[0]!.className).toContain('bg-brand-600');
    // The arrows between the pills are not read out.
    for (const arrow of within(list).getAllByText('→')) expect(arrow.getAttribute('aria-hidden')).toBe('true');
  });
});
