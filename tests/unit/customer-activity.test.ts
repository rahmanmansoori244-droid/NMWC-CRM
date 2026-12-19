// @vitest-environment node
/**
 * One line of the customer page's Recent activity: what was asked, by whom
 * (app/(app)/customers/[id]/activity.ts). A renewed credit paper (owner decisions
 * 2026-12-19) changes no field: it is named, never "submitted 0 change(s)".
 */
import { describe, expect, it } from 'vitest';
import { activityLine } from '@/app/(app)/customers/[id]/activity';
import { renewedPaperEntries, type RenewedPaper } from '@/lib/renewed-papers';

const request = (over: Partial<Parameters<typeof activityLine>[0]> = {}) => ({
  process: 'UPDATE',
  target: 'CUSTOMER',
  isReactivation: false,
  branchId: null,
  fieldChanges: [],
  attachmentChanges: [],
  submittedBy: { fullName: 'Salim' },
  ...over,
});
const paper = (...papers: RenewedPaper[]) => ({ attachmentChanges: renewedPaperEntries(papers) });

describe('a line of Recent activity', () => {
  it('names a renewed-paper request, with its papers', () => {
    expect(activityLine(request(paper({ kind: 'ID_CARD', attachmentIds: ['a', 'b'] })))).toBe(
      "Salim sent a renewed-paper request: Owner's ID card"
    );
    expect(
      activityLine(
        request(paper({ kind: 'TAX_CARD', attachmentIds: ['c'] }, { kind: 'MEMBERSHIP_CERT', attachmentIds: ['d'] }))
      )
    ).toBe('Salim sent a renewed-paper request: Membership certificate and Tax card');
  });

  it('one that cannot be read is still that, without a name it cannot vouch for', () => {
    const changed = { fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }] };
    expect(activityLine(request({ ...paper({ kind: 'ID_CARD', attachmentIds: ['a'] }), ...changed }))).toBe(
      'Salim sent a renewed-paper request'
    );
  });

  it('every other request reads as before', () => {
    expect(activityLine(request({ fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }] }))).toBe(
      'Salim submitted 1 change(s)'
    );
    expect(activityLine(request())).toBe('Salim submitted 0 change(s)');
    expect(activityLine(request({ process: 'CREATE' }))).toBe('Salim requested this new customer');
    expect(activityLine(request({ target: 'BRANCH', branchId: 'b1' }))).toBe('Salim asked to mark a branch closed');
    expect(activityLine(request({ target: 'BRANCH', branchId: 'b1', isReactivation: true }))).toBe(
      'Salim asked to reactivate a branch'
    );
  });
});
