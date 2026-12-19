/**
 * Owner decision 8 (2026-10-07): the rules of the Data Steward's Edit account
 * and of the leaver/joiner hand-over (lib/account-edit.ts), each on its own.
 * services/users.ts applies them; tests/integration/account-edit.test.ts proves
 * the action on Postgres.
 */
import { describe, it, expect } from 'vitest';
import {
  accountEditAudit,
  changedFields,
  compareCodes,
  importNameIssue,
  importRouteHolderIssue,
  importSupervisorCoverIssue,
  managerPaperNotes,
  retiredUsername,
  revokesSessions,
  routeHandover,
  routeMoveNotes,
  routeSignInName,
  strandedCreatesImportIssue,
  strandedHolderImportIssue,
  signedFormDisableIssue,
  strandedCreatesIssue,
  supervisorCoverIssue,
  supervisorStepNotes,
  type EditableAccount,
  type SupervisorCandidate,
} from '@/lib/account-edit';

const salesman: EditableAccount = {
  role: 'SALESMAN',
  username: 'c4',
  route: 'C4',
  supervisor: 'mct-gt',
  regions: [],
  phone: '+96890000001',
  email: null,
};

describe('a salesman signs in with his route code', () => {
  it('the sign-in name is the code, lower-cased and trimmed', () => {
    expect(routeSignInName('C4')).toBe('c4');
    expect(routeSignInName(' SH01 ')).toBe('sh01');
    expect(routeSignInName('PDO-N')).toBe('pdo-n');
  });

  it('a leaver’s sign-in name is retired with the Oman date, and a counter on a second one that day', () => {
    expect(retiredUsername('c4', '2026-10-07')).toBe('c4.left.20261007');
    expect(retiredUsername('c4', '2026-10-07', 1)).toBe('c4.left.20261007');
    expect(retiredUsername('c4', '2026-10-07', 2)).toBe('c4.left.20261007.2');
    // Still a valid username (services/users.ts usernameRule) and never a demo prefix.
    expect(retiredUsername('pdo-n', '2026-10-07')).toMatch(/^[a-z0-9._-]+$/);
  });
});

describe('a route has one salesman (routeHandover)', () => {
  const leaver = { id: 'u-old', username: 'c4', fullName: 'Old Salesman', isActive: false };

  it('nobody holds it, or the account already does: free', () => {
    expect(
      routeHandover({ routeCode: 'C4', holder: null, targetId: 'u-new', mayHandOver: true })
    ).toEqual({ kind: 'free' });
    expect(
      routeHandover({
        routeCode: 'C4',
        holder: { ...leaver, id: 'u-new', isActive: true },
        targetId: 'u-new',
        mayHandOver: false,
      })
    ).toEqual({ kind: 'free' });
  });

  it('an active holder is never displaced: disable him or move him first', () => {
    const v = routeHandover({
      routeCode: 'C4',
      holder: { ...leaver, isActive: true },
      targetId: 'u-new',
      mayHandOver: true,
    });
    expect(v.kind).toBe('refused');
    if (v.kind === 'refused') {
      expect(v.message).toContain('Old Salesman (c4)');
      expect(v.message).toMatch(
        /disable him first if he has left, or move him to another route first/
      );
    }
  });

  it('a disabled holder (the leaver) hands the route over when the actor may hand routes over', () => {
    expect(
      routeHandover({ routeCode: 'C4', holder: leaver, targetId: null, mayHandOver: true })
    ).toEqual({
      kind: 'handover',
      from: leaver,
    });
  });

  it('a Manager does not hand a route over: that stays the Steward’s', () => {
    expect(
      routeHandover({ routeCode: 'C4', holder: leaver, targetId: null, mayHandOver: false })
    ).toEqual({
      kind: 'refused',
      message: 'That route is already assigned to another salesman.',
    });
  });
});

describe('a supervisor covers the route’s region (supervisorCoverIssue)', () => {
  const mgr = (over: Partial<SupervisorCandidate> = {}): SupervisorCandidate => ({
    id: 'm1',
    role: 'MANAGER',
    isActive: true,
    managedRegionIds: ['MCT'],
    teamRegionIds: [],
    ...over,
  });

  it('a Manager of the route’s region may supervise; one of other regions may not', () => {
    expect(
      supervisorCoverIssue({ supervisor: mgr(), targetId: 's1', routeRegionId: 'MCT' })
    ).toBeNull();
    expect(
      supervisorCoverIssue({
        supervisor: mgr(),
        targetId: 's1',
        routeRegionId: 'SLL',
        routeRegionCode: 'SLL',
      })
    ).toMatch(/does not manage SLL/);
  });

  it('a Supervisor covers the region his team works in, or any while he has no team', () => {
    const sup = (team: string[]) =>
      mgr({ role: 'SUPERVISOR', managedRegionIds: [], teamRegionIds: team });
    expect(
      supervisorCoverIssue({ supervisor: sup([]), targetId: 's1', routeRegionId: 'MCT' })
    ).toBeNull();
    expect(
      supervisorCoverIssue({ supervisor: sup(['MCT']), targetId: 's1', routeRegionId: 'MCT' })
    ).toBeNull();
    expect(
      supervisorCoverIssue({ supervisor: sup(['KHB']), targetId: 's1', routeRegionId: 'MCT' })
    ).toMatch(/works outside/);
  });

  it('refuses a missing, disabled or non-supervising account, and the account itself', () => {
    expect(
      supervisorCoverIssue({ supervisor: null, targetId: 's1', routeRegionId: 'MCT' })
    ).toMatch(/exist and be active/);
    expect(
      supervisorCoverIssue({
        supervisor: mgr({ isActive: false }),
        targetId: 's1',
        routeRegionId: 'MCT',
      })
    ).toMatch(/exist and be active/);
    expect(
      supervisorCoverIssue({
        supervisor: mgr({ role: 'ACCOUNTANT' }),
        targetId: 's1',
        routeRegionId: 'MCT',
      })
    ).toMatch(/Supervisor or a Manager/);
    expect(
      supervisorCoverIssue({ supervisor: mgr({ id: 's1' }), targetId: 's1', routeRegionId: 'MCT' })
    ).toMatch(/cannot report to itself/);
  });

  it('with no route (a Supervisor reporting to a Manager) only the role and state are judged', () => {
    expect(
      supervisorCoverIssue({
        supervisor: mgr({ managedRegionIds: [] }),
        targetId: 's1',
        routeRegionId: null,
      })
    ).toBeNull();
  });
});

describe('the audit row (accountEditAudit)', () => {
  it('holds the before and after of each value that changed, and nothing else', () => {
    const after = { ...salesman, route: 'C5', username: 'c5', supervisor: 'mct-mt' };
    expect(accountEditAudit(salesman, after)).toEqual({
      before: { username: 'c4', route: 'C4', supervisor: 'mct-gt' },
      after: { username: 'c5', route: 'C5', supervisor: 'mct-mt' },
    });
    expect(changedFields(salesman, after)).toEqual(['username', 'route', 'supervisor']);
  });

  it('names a phone change and never copies the number (AuditLog is append-only)', () => {
    const after = { ...salesman, phone: '+96890000002' };
    const row = accountEditAudit(salesman, after)!;
    expect(row).toEqual({ before: {}, after: { changed: ['phone'] } });
    expect(JSON.stringify(row)).not.toMatch(/9000000/);
    expect(accountEditAudit(salesman, { ...salesman, phone: null })).toEqual({
      before: {},
      after: { changed: ['phone'] },
    });
  });

  it('a role change with its regions, as values', () => {
    const mgr: EditableAccount = {
      ...salesman,
      role: 'MANAGER',
      route: null,
      supervisor: null,
      regions: ['KHB', 'MCT'],
    };
    expect(accountEditAudit(salesman, mgr)).toEqual({
      before: { role: 'SALESMAN', route: 'C4', supervisor: 'mct-gt', regions: [] },
      after: { role: 'MANAGER', route: null, supervisor: null, regions: ['KHB', 'MCT'] },
    });
  });

  it('is null when nothing changed, so a save that changes nothing records nothing', () => {
    expect(accountEditAudit(salesman, { ...salesman })).toBeNull();
    expect(changedFields(salesman, { ...salesman })).toEqual([]);
  });
});

describe('sessions end on a change of role or regions (revokesSessions)', () => {
  it('a role change or a region change ends them', () => {
    expect(revokesSessions(salesman, { ...salesman, role: 'VIEWER' })).toBe(true);
    const acc: EditableAccount = { ...salesman, role: 'ACCOUNTANT', regions: ['MCT'] };
    expect(revokesSessions(acc, { ...acc, regions: ['KHB', 'MCT'] })).toBe(true);
  });

  it('a route, supervisor, sign-in name or phone change does not: his scope is read live', () => {
    expect(
      revokesSessions(salesman, {
        ...salesman,
        route: 'C5',
        username: 'c5',
        supervisor: 'x',
        phone: null,
      })
    ).toBe(false);
  });
});

describe('what the Steward is told about open requests (routeMoveNotes)', () => {
  it('requests in review stay with the same approvers; sent-back ones he clears', () => {
    const notes = routeMoveNotes({ who: 'Ali', fromRoute: 'C4', inReview: 2, sentBack: 1 });
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/2 request\(s\) in review\. They stay with the same approvers/);
    expect(notes[1]).toMatch(
      /clears it on Needs correction, and the salesman of C4 sends a fresh one/
    );
  });

  it('a leaver sends nothing again', () => {
    const notes = routeMoveNotes({
      who: 'Ali',
      fromRoute: 'C4',
      inReview: 0,
      sentBack: 3,
      leaver: true,
    });
    expect(notes).toEqual([
      expect.stringMatching(/3 request\(s\) sent back to him, which nobody will send again/),
    ]);
  });

  // Owner decisions 2026-12-19: a Manager sends renewed credit papers himself.
  it('a salesman who becomes a Manager keeps the renewed papers sent back to him; the rest nobody sends again', () => {
    const became = { who: 'Ali', fromRoute: 'C4', inReview: 0, leaver: true };
    expect(routeMoveNotes({ ...became, sentBack: 3, sentBackPapersOfManager: 2 })).toEqual([
      'Ali has 2 renewed credit paper request(s) sent back to him. As a Manager he finds them on Work: he can send one again if the customer is in his region, or clear it.',
      expect.stringMatching(/^Ali has 1 request\(s\) sent back to him, which nobody will send again/),
    ]);
    const papersOnly = routeMoveNotes({ ...became, sentBack: 2, sentBackPapersOfManager: 2 });
    expect(papersOnly).toHaveLength(1);
    expect(papersOnly[0]).not.toMatch(/nobody will send again/);
  });

  it('a Manager who loses a region or the role: who sends his sent-back papers afresh', () => {
    const says = (role: 'MANAGER' | 'SALESMAN' | 'ACCOUNTANT' | 'VIEWER') =>
      managerPaperNotes({ who: 'Salim', sentBack: 2, role });
    const fresh =
      ": another Manager of the customer's region, or the salesman of the route, sends a fresh one.";
    const has = 'Salim has 2 renewed credit paper request(s) sent back to him. ';
    expect(says('MANAGER')).toEqual([
      `${has}One of a customer outside his regions he cannot send again${fresh}`,
    ]);
    expect(says('SALESMAN')).toEqual([
      `${has}One of a customer that is not on his route he cannot send again${fresh}`,
    ]);
    for (const role of ['ACCOUNTANT', 'VIEWER'] as const) {
      expect(says(role), role).toEqual([`${has}He cannot send them again${fresh}`]);
    }
    expect(managerPaperNotes({ who: 'Salim', sentBack: 0, role: 'VIEWER' })).toEqual([]);
  });

  it('says nothing when there is nothing open', () => {
    expect(routeMoveNotes({ who: 'Ali', fromRoute: 'C4', inReview: 0, sentBack: 0 })).toEqual([]);
  });

  // Security review: a new-customer request in review stays with its approvers,
  // but one sent back after the move cannot be sent again from his new route
  // (services/creates.ts refuses it); he withdraws it.
  it('new-customer requests in review: one sent back cannot be sent again from his new route', () => {
    const notes = routeMoveNotes({
      who: 'Ali',
      fromRoute: 'C4',
      inReview: 3,
      inReviewCreates: { count: 2, routes: ['C4'] },
      sentBack: 0,
    });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/3 request\(s\) in review\. They stay with the same approvers/);
    expect(notes[0]).toMatch(
      /New-customer requests among them \(2\): if one is sent back to him, he cannot send it again from his new route — he opens it from Needs correction and withdraws it at the bottom of its page, and the salesman of C4 adds the shop afresh\./
    );
    // Updates only: nothing about new-customer requests.
    expect(
      routeMoveNotes({
        who: 'Ali',
        fromRoute: 'C4',
        inReview: 1,
        inReviewCreates: { count: 0, routes: [] },
        sentBack: 0,
      })[0]
    ).not.toMatch(/new-customer/);
  });

  // A salesman moved twice: requests sent from his first route (C2) are still in
  // review when he leaves his second (C4). The count covers creates on any route
  // but the new one, so the route named must be theirs, not the one he leaves.
  it('names the routes the new-customer requests were started on, not the route he leaves', () => {
    const [note] = routeMoveNotes({
      who: 'Ali',
      fromRoute: 'C4',
      inReview: 3,
      inReviewCreates: { count: 3, routes: ['C2', 'C4'] },
      sentBack: 0,
    });
    expect(note).toMatch(/New-customer requests among them \(3\):/);
    expect(note).toMatch(/the salesman of C2 or C4 adds the shop afresh\./);
    const [one] = routeMoveNotes({
      who: 'Ali',
      fromRoute: 'C4',
      inReview: 1,
      inReviewCreates: { count: 1, routes: ['C2'] },
      sentBack: 0,
    });
    expect(one).toMatch(/the salesman of C2 adds the shop afresh\./);
    expect(one).not.toMatch(/C4/);
  });
});

describe('reviewer fixes (2026-10-07)', () => {
  it('the e-mail is named in the audit row like the phone, never copied', () => {
    const row = accountEditAudit(salesman, { ...salesman, email: 'ali@example.test' })!;
    expect(row).toEqual({ before: {}, after: { changed: ['email'] } });
    expect(JSON.stringify(row)).not.toContain('ali@');
    expect(changedFields(salesman, { ...salesman, email: 'ali@example.test' })).toEqual(['email']);
  });

  it('region codes sort one way before and after, so an unchanged set is no change', () => {
    // localeCompare puts "M_B" first, a bare sort() puts "MB" first: before the
    // fix the edit sorted its "before" one way and its "after" the other.
    const codes = ['MB', 'M_B', 'MA'];
    expect([...codes].sort(compareCodes)).toEqual([...codes].sort());
    const mgr: EditableAccount = {
      ...salesman,
      role: 'MANAGER',
      regions: [...codes].sort(compareCodes),
    };
    expect(revokesSessions(mgr, { ...mgr, regions: [...codes].reverse().sort(compareCodes) })).toBe(
      false
    );
  });

  it('a route change with new-customer requests not in review is refused, unless they are withdrawn with it', () => {
    const moved = strandedCreatesIssue({
      who: 'Ali',
      count: 2,
      fromRoutes: ['C4'],
      toRoute: 'C5',
      withdraw: false,
    });
    expect(moved).toMatch(
      /Ali has 2 new-customer request\(s\) started on route C4 that are not in review/
    );
    // Security review: sent again from C5 they are refused, not filed under it;
    // and one sent first stays with C4's approvers only while it is in review.
    expect(moved).toMatch(
      /After the move he cannot send them again from route C5, only withdraw them\./
    );
    expect(moved).not.toMatch(/filed under/);
    expect(moved).toMatch(
      /in review they stay with the approvers of route C4, but if one is sent back after the move he cannot send it again and withdraws it/
    );
    expect(moved).toMatch(/Withdraw them with this change/);
    expect(
      strandedCreatesIssue({
        who: 'Ali',
        count: 1,
        fromRoutes: ['C4'],
        toRoute: null,
        withdraw: false,
      })
    ).toMatch(/Without a route he can never send them again/);
    expect(
      strandedCreatesIssue({
        who: 'Ali',
        count: 2,
        fromRoutes: ['C4'],
        toRoute: 'C5',
        withdraw: true,
      })
    ).toBeNull();
    expect(
      strandedCreatesIssue({ who: 'Ali', count: 0, fromRoutes: [], toRoute: 'C5', withdraw: false })
    ).toBeNull();
    expect(strandedCreatesImportIssue('c4', 2)).toMatch(
      /"c4" has 2 new-customer request\(s\).*Nothing was written/
    );
    expect(strandedCreatesImportIssue('c4', 2)).toMatch(
      /Afterwards he could not send them again from his new route, only withdraw them\./
    );
  });

  // Bug hunt round 2, F2: the account import's words for the ACTIVE salesman a
  // change_route=yes row would take the route from.
  it('the salesman a route is taken from is named, with what he would be left unable to send', () => {
    const m = strandedHolderImportIssue({ username: 'joiner', holder: 'c4', routeCode: 'C4', count: 2 });
    expect(m).toMatch(/^route C4 is worked by "c4", who has 2 new-customer request\(s\) only he can send or close/);
    expect(m).toMatch(/Nothing was written for "joiner"\. This row would leave "c4" with no route, and then he could never send them again\./);
    expect(m).toMatch(/Ask him to send or withdraw them first, or change his account on Users \(Edit account\)/);
  });

  // Owner decisions 2026-10-11 (review, Q-signed-form-stranded): a credit request
  // at his signed-application step is stranded by a move too — only he uploads
  // its signed form, from the route it was started on.
  it('a credit request at his signed-application step is named as such, alone or beside drafts', () => {
    const alone = strandedCreatesIssue({
      who: 'Ali',
      count: 1,
      atSignedForm: 1,
      fromRoutes: ['C4'],
      toRoute: 'C5',
      withdraw: false,
    });
    expect(alone).toBe(
      "Ali has 1 credit request(s) started on route C4 waiting for him to upload the customer's signed credit application, which nobody else can upload, send back or close. After the move he cannot send them again from route C5, only withdraw them. Ask him to upload the signed application first, or to withdraw them; or tick \"Withdraw them with this change\"."
    );
    const both = strandedCreatesIssue({
      who: 'Ali',
      count: 3,
      atSignedForm: 1,
      fromRoutes: ['C4'],
      toRoute: null,
      withdraw: false,
    });
    expect(both).toMatch(
      /^Ali has 2 new-customer request\(s\) started on route C4 that are not in review \(drafts, or sent back to him\), and 1 credit request\(s\) started on route C4 waiting for him to upload/
    );
    expect(both).toMatch(/Without a route he can never send them again/);
    expect(
      strandedCreatesIssue({ who: 'Ali', count: 1, atSignedForm: 1, fromRoutes: ['C4'], toRoute: 'C5', withdraw: true })
    ).toBeNull();
    expect(strandedCreatesImportIssue('c4', 1)).toMatch(
      /only he can send or close \(drafts, sent back to him, or waiting for his upload of the customer's signed credit application\)/
    );
    expect(routeMoveNotes({ who: 'Ali', fromRoute: 'C4', inReview: 0, sentBack: 0, withdrawn: 1 })[0]).toMatch(
      /\(drafts, sent back to him, or waiting for his signed credit application\) were withdrawn/
    );
  });

  it('a disable is held back by a request at his signed-application step, unless it is withdrawn with it', () => {
    expect(signedFormDisableIssue({ who: 'Ali', count: 2, withdraw: false })).toBe(
      "Ali has 2 credit request(s) waiting for him to upload the customer's signed credit application. Nobody else can upload it, send the request back or close it, so once his account is disabled it would hold its shop and CR number for every salesman. Ask him to upload it or withdraw the request first, or withdraw it with the disable."
    );
    expect(signedFormDisableIssue({ who: 'Ali', count: 2, withdraw: true })).toBeNull();
    expect(signedFormDisableIssue({ who: 'Ali', count: 0, withdraw: false })).toBeNull();
  });

  it('the notes count withdrawn new-customer requests apart from sent-back updates', () => {
    expect(
      routeMoveNotes({ who: 'Ali', fromRoute: 'C4', inReview: 0, sentBack: 0, withdrawn: 2 })
    ).toEqual([
      expect.stringMatching(
        /^2 new-customer request\(s\) Ali had started on route C4 .* were withdrawn/
      ),
    ]);
  });

  it('a salesman moved twice: the withdrawn note names the routes the requests were started on, not his last one', () => {
    const [note] = routeMoveNotes({
      who: 'Ali',
      fromRoute: 'C9',
      inReview: 0,
      sentBack: 0,
      withdrawn: 1,
      withdrawnRoutes: ['C4'],
    });
    expect(note).toMatch(/started on route C4 /);
    expect(note).toMatch(/The salesman of C4 adds/);
    expect(note).not.toMatch(/C9/);
  });

  it('a supervisor change moves the Supervisor step only when a Supervisor-role account is involved', () => {
    const mgrA = { name: 'Manager A', role: 'MANAGER' as const };
    const supS = { name: 'Supervisor S', role: 'SUPERVISOR' as const };
    expect(
      supervisorStepNotes({
        who: 'Ali',
        waiting: 3,
        from: mgrA,
        to: { ...mgrA, name: 'Manager B' },
      })
    ).toEqual([]);
    expect(supervisorStepNotes({ who: 'Ali', waiting: 0, from: supS, to: mgrA })).toEqual([]);
    const [lost] = supervisorStepNotes({ who: 'Ali', waiting: 3, from: supS, to: mgrA });
    expect(lost).toMatch(/3 of Ali's requests wait at the Supervisor step/);
    expect(lost).toMatch(/Supervisor S can no longer decide them/);
    expect(lost).toMatch(/Managers of each customer’s region can decide them either way/);
    expect(supervisorStepNotes({ who: 'Ali', waiting: 1, from: mgrA, to: supS })[0]).toMatch(
      /Supervisor S now can, wherever the customer is/
    );
  });

  it('the import holds back a row that names another person on a salesman’s account', () => {
    const base = {
      username: 'c4',
      storedRole: 'SALESMAN' as const,
      storedName: 'Joining  Salesman',
      wantsNameChange: false,
      retired: null,
    };
    // Spaces and case are not a different person.
    expect(importNameIssue({ ...base, rowName: 'joining salesman' })).toBeNull();
    expect(importNameIssue({ ...base, rowName: 'Leaving Salesman' })).toMatch(
      /full_name is not the name of the salesman who signs in as "c4"\. Nothing was written/
    );
    expect(
      importNameIssue({ ...base, rowName: 'Leaving Salesman', retired: 'c4.left.20261007' })
    ).toMatch(
      /"c4" was handed to a new salesman on Users \(the previous one now signs in as "c4\.left\.20261007"\)/
    );
    expect(
      importNameIssue({ ...base, rowName: 'Leaving Salesman', wantsNameChange: true })
    ).toBeNull();
    expect(importNameIssue({ ...base, storedRole: 'VIEWER', rowName: 'Someone Else' })).toBeNull();
  });

  it('the import takes a route from an active salesman only on change_route=yes', () => {
    const p = { username: 'new.one', routeCode: 'C4', wantsRouteChange: false };
    expect(importRouteHolderIssue({ ...p, holder: null })).toBeNull();
    expect(
      importRouteHolderIssue({ ...p, holder: { username: 'c4', isActive: false } })
    ).toBeNull();
    expect(
      importRouteHolderIssue({ ...p, holder: { username: 'new.one', isActive: true } })
    ).toBeNull();
    expect(importRouteHolderIssue({ ...p, holder: { username: 'c4', isActive: true } })).toMatch(
      /route C4 is worked by "c4", whose account is active\. Nothing was written for "new\.one"/
    );
    expect(
      importRouteHolderIssue({
        ...p,
        wantsRouteChange: true,
        holder: { username: 'c4', isActive: true },
      })
    ).toBeNull();
  });

  it('the import judges a supervisor’s cover of the route’s region in its own words', () => {
    const mgr: SupervisorCandidate = {
      id: 'm1',
      role: 'MANAGER',
      isActive: true,
      managedRegionIds: ['g-mct'],
      teamRegionIds: [],
    };
    const p = {
      username: 'c4',
      supervisorUsername: 'mct-gt',
      targetId: 's1',
      routeCode: 'K1',
      routeRegionId: 'g-khb',
      regionCode: 'KHB',
    };
    expect(importSupervisorCoverIssue({ ...p, supervisor: mgr })).toBe(
      'supervisor "mct-gt" does not cover region KHB, where route K1 is: a MANAGER must manage the region, and a SUPERVISOR\'s team must work in it. Nothing was written for "c4". Name a supervisor who covers region KHB in supervisor_username.'
    );
    expect(
      importSupervisorCoverIssue({ ...p, supervisor: { ...mgr, managedRegionIds: ['g-khb'] } })
    ).toBeNull();
    expect(importSupervisorCoverIssue({ ...p, supervisor: { ...mgr, isActive: false } })).toMatch(
      /^supervisor "mct-gt" is deactivated or missing/
    );
  });
});
