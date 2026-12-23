/**
 * Launch review, a shared or lost phone: Sign out left every form copy the
 * enrichment and new-customer forms keep in localStorage — customer names,
 * phones, contacts — for the next person on the phone to read. Sign out now
 * deletes the signing-out user's own copies first (lib/device-drafts.ts,
 * components/nmwc/SignOutButton.tsx), asks before deleting unsent work, and
 * leaves another user's copies and every other key alone; neither form on
 * screen writes its copy back while the sign-out is on its way. Driven through
 * the real button, the real TopBar and the real forms (jsdom).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ logout: vi.fn() }));
vi.mock('@/app/actions/auth', () => ({ logoutAction: h.logout }));
vi.mock('@/components/nmwc/Sidebar', () => ({ MobileNavDrawer: () => null }));
// For the two forms rendered at the end.
vi.mock('next/navigation', () => ({ useSearchParams: () => null, useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }) }));
vi.mock('@/components/nmwc/PhotoCaptureSlot', () => ({ PhotoCaptureSlot: () => null }));
vi.mock('@/lib/navigate', () => ({ hardReplace: vi.fn() }));

import { SignOutButton, signOutDraftsQuestion } from '@/components/nmwc/SignOutButton';
import { TopBar } from '@/components/nmwc/TopBar';
import {
  DEVICE_DRAFT_PREFIXES,
  clearDeviceDrafts,
  countDeviceDrafts,
  createDraftKey,
  editDraftKey,
  paperPagesDraftKey,
  signedFormDraftKey,
} from '@/lib/device-drafts';
import { EnrichmentForm } from '@/app/(app)/customers/[id]/edit/EnrichmentForm';
import { CreateCustomerForm } from '@/app/(app)/customers/new/CreateCustomerForm';

const MINE = ['nmwc:draft:u1:cust-a', 'nmwc:draft:u1:cust-b', 'nmwc:create:u1:new', 'nmwc:create:u1:edit-7'];
// Another user's copies on a shared phone, a user id that merely starts with
// "u1", and keys that are not form copies.
const KEPT = ['nmwc:draft:u2:cust-a', 'nmwc:create:u2:new', 'nmwc:draft:u10:cust-a', 'nmwc:sidebar', 'other'];

function seed() {
  for (const k of [...MINE, ...KEPT]) localStorage.setItem(k, '{"primaryPhone":"+96891234567"}');
}
const stored = () => Object.keys(localStorage).sort();

beforeEach(() => {
  localStorage.clear();
  h.logout.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Sign out deletes the signing-out user’s form copies from the phone', () => {
  it('asks first, then deletes exactly his copies and signs out', async () => {
    seed();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<SignOutButton userId="u1" className="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(confirm).toHaveBeenCalledWith(signOutDraftsQuestion(4));
    expect(stored()).toEqual([...KEPT].sort());
    await waitFor(() => expect(h.logout).toHaveBeenCalledTimes(1));
  });

  it('kept signed in, and every copy kept, when he says no', async () => {
    seed();
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<SignOutButton userId="u1" className="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(stored()).toEqual([...MINE, ...KEPT].sort());
    await new Promise((r) => setTimeout(r, 20));
    expect(h.logout).not.toHaveBeenCalled();
  });

  it('nothing to lose: no question, straight out', async () => {
    localStorage.setItem('nmwc:draft:u2:cust-a', '{}');
    const confirm = vi.spyOn(window, 'confirm');
    render(<SignOutButton userId="u1" className="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(confirm).not.toHaveBeenCalled();
    expect(stored()).toEqual(['nmwc:draft:u2:cust-a']);
    await waitFor(() => expect(h.logout).toHaveBeenCalledTimes(1));
  });

  it('the TopBar button deletes the signed-in user’s copies', async () => {
    seed();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<TopBar user={{ id: 'u2', fullName: 'Second', username: 'c5', role: 'SALESMAN' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(stored()).toEqual(
      [...MINE, ...KEPT.filter((k) => !k.startsWith('nmwc:draft:u2:') && !k.startsWith('nmwc:create:u2:'))].sort()
    );
    await waitFor(() => expect(h.logout).toHaveBeenCalledTimes(1));
  });

  it('a browser that refuses storage still signs out', async () => {
    vi.spyOn(Storage.prototype, 'key').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(countDeviceDrafts('u1')).toBe(0);
    expect(clearDeviceDrafts('u1')).toBe(0);
    render(<SignOutButton userId="u1" className="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(h.logout).toHaveBeenCalledTimes(1));
  });

  it('an empty user id matches nothing', () => {
    seed();
    expect(clearDeviceDrafts('')).toBe(0);
    expect(stored()).toEqual([...MINE, ...KEPT].sort());
  });

  it('the prefixes are the ones the two forms write', () => {
    // A form that renamed its key would keep its copies past Sign out again.
    const enrich = readFileSync('app/(app)/customers/[id]/edit/EnrichmentForm.tsx', 'utf8');
    const create = readFileSync('app/(app)/customers/new/CreateCustomerForm.tsx', 'utf8');
    expect(DEVICE_DRAFT_PREFIXES).toEqual(['nmwc:draft:', 'nmwc:create:']);
    expect(enrich).toContain('const draftKey = editDraftKey(sessionUserId, customer.id, returnedId);');
    for (const returnedId of [null, 'e1']) {
      expect(editDraftKey('u1', 'cust-a', returnedId)).toMatch(/^nmwc:draft:u1:/);
    }
    expect(create).toContain("const draftKey = `nmwc:create:${sessionUserId}:${editId ?? 'new'}`;");
  });

  // Code review 2026-11-10, finding 4: two more copies exist now — what is added
  // to a saved draft, and the signed-application pages. Both under the pinned
  // prefix, so Sign out deletes them with no rule of their own.
  it('the saved draft\'s copy and the signed-application pages are his copies too: counted, and deleted', async () => {
    expect(createDraftKey('u1', null)).toBe('nmwc:create:u1:new');
    expect(createDraftKey('u1', 'edit-7')).toBe('nmwc:create:u1:edit-7');
    expect(signedFormDraftKey('u1', 'edit-7')).toBe('nmwc:create:u1:signed:edit-7');
    const signed = readFileSync('app/(app)/customers/new/SignedFormUpload.tsx', 'utf8');
    expect(signed).toContain('const draftKey = signedFormDraftKey(sessionUserId, editId);');

    const mine = [createDraftKey('u1', 'edit-7'), signedFormDraftKey('u1', 'edit-7')];
    const theirs = [createDraftKey('u2', 'edit-7'), signedFormDraftKey('u2', 'edit-7')];
    for (const k of [...mine, ...theirs]) localStorage.setItem(k, '{"v":1,"token":"t","ids":["p1"],"savedAt":' + Date.now() + '}');
    expect(countDeviceDrafts('u1')).toBe(2);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<SignOutButton userId="u1" className="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(confirm).toHaveBeenCalledWith(signOutDraftsQuestion(2));
    expect(stored()).toEqual([...theirs].sort());
    await waitFor(() => expect(h.logout).toHaveBeenCalledTimes(1));
  });
});

// With only old copies on the phone Sign out asked nothing and deleted them, and beside fresh
// ones it counted only the fresh. It was the last place where old work went without a word.
describe('Sign out names the work that is past its seven days (lib/old-work.ts)', () => {
  const DAY = 24 * 3_600_000;
  const FRESH = '2 unsent forms are saved on this device. Signing out deletes them, so the next person to use this device cannot read them.';
  const ALSO = 'Also deleted, because work is kept on this device for 7 days and this is older:';
  const ONLY_OLD = 'Signing out deletes old work from this device. Work is kept for 7 days, and this is older:';
  const END = 'This older work cannot be opened or sent any more. Sign out?';
  const oldCustomer = (name: string, days: number) => JSON.stringify({ legalName: name, savedAt: Date.now() - days * DAY });
  const signOut = () => fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

  it('its words: as before with no old work; under the count, or alone; five lines and how many more', () => {
    const lines = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
    expect(signOutDraftsQuestion(2)).toBe(`${FRESH} Sign out?`);
    expect(signOutDraftsQuestion(2, [])).toBe(signOutDraftsQuestion(2));
    expect(signOutDraftsQuestion(1)).toBe(
      '1 unsent form is saved on this device. Signing out deletes it, so the next person to use this device cannot read it. Sign out?'
    );
    expect(signOutDraftsQuestion(2, ['one', 'two'])).toBe(`${FRESH}\n\n${ALSO}\n• one\n• two\n\n${END}`);
    expect(signOutDraftsQuestion(0, ['one'])).toBe(`${ONLY_OLD}\n• one\n\n${END}`);
    expect(signOutDraftsQuestion(0, lines.slice(0, 5))).not.toContain('• and');
    expect(signOutDraftsQuestion(0, lines)).toBe(
      `${ONLY_OLD}\n• one\n• two\n• three\n• four\n• five\n• and 3 more\n\n${END}`
    );
    // Chrome drops the end of a long question, and "Sign out?" with it.
    expect(signOutDraftsQuestion(0, ['a'.repeat(180)])).toContain(`\n• ${'a'.repeat(180)}\n`);
    expect(signOutDraftsQuestion(0, ['a'.repeat(181)])).toContain(`\n• ${'a'.repeat(179)}…\n`);
  });

  it('only old work: he is asked, and told whose it is, renewed papers included; "No" leaves every copy where it is', async () => {
    localStorage.setItem(createDraftKey('u1', null), oldCustomer('Blue Sea Cafe', 8));
    // Its own form is the only other place to hear of these, and he may never open that customer again.
    localStorage.setItem(
      paperPagesDraftKey('u1', 'cust-a', null),
      JSON.stringify({ v: 1, savedAt: Date.now() - 9 * DAY, papers: [{ kind: 'TAX_CARD', chosen: true, ids: ['t1'] }] })
    );
    const before = stored();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<SignOutButton userId="u1" className="" />);
    signOut();
    expect(confirm.mock.calls).toEqual([
      [
        `${ONLY_OLD}\n• New customer “Blue Sea Cafe” (last changed 8 days ago)\n• Renewed papers: photos of Tax card (last changed 9 days ago)\n\n${END}`,
      ],
    ]);
    expect(stored()).toEqual(before);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.logout).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    signOut();
    expect(stored()).toEqual([]);
    await waitFor(() => expect(h.logout).toHaveBeenCalledTimes(1));
  });

  it('beside fresh work it is named and not counted; another user’s is neither', async () => {
    for (const key of ['nmwc:draft:u1:cust-a', 'nmwc:draft:u1:cust-b']) localStorage.setItem(key, '{"notes":"x"}');
    localStorage.setItem(createDraftKey('u1', null), oldCustomer('Blue Sea Cafe', 8));
    localStorage.setItem(createDraftKey('u2', null), oldCustomer('A colleague’s', 8));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<SignOutButton userId="u1" className="" />);
    signOut();
    expect(confirm.mock.calls).toEqual([
      [`${FRESH}\n\n${ALSO}\n• New customer “Blue Sea Cafe” (last changed 8 days ago)\n\n${END}`],
    ]);
    expect(stored()).toEqual([createDraftKey('u2', null)]);
    await waitFor(() => expect(h.logout).toHaveBeenCalledTimes(1));
  });

  it('an old copy that held no work is not worth a question', async () => {
    localStorage.setItem(createDraftKey('u1', null), oldCustomer('  ', 8));
    const confirm = vi.spyOn(window, 'confirm');
    render(<SignOutButton userId="u1" className="" />);
    signOut();
    expect(confirm).not.toHaveBeenCalled();
    expect(stored()).toEqual([]);
    await waitFor(() => expect(h.logout).toHaveBeenCalledTimes(1));
  });
});

describe('a form on screen does not write its copy back while Sign out is on its way', () => {
  // logoutAction is a round trip, and the form stays on screen until the sign-in
  // page loads. Its 500 ms autosave, already due when Sign out was tapped, or
  // set off by a change in that time, wrote the copy straight back.
  const customer = {
    id: 'cust-a', nmwcCode: 'SYNTHETIC', legalName: 'Synthetic customer',
    paymentTerms: 'CASH' as const, crNumber: null, channelId: null, subChannelId: null,
    primaryPhone: '+96890000000', altPhone: null, contactPerson: 'Synthetic contact', contactRole: null,
    status: 'ACTIVE' as const, notes: null, crPhotoId: null,
    branches: [{
      id: 'synthetic-branch', branchName: 'Synthetic branch', address: 'Synthetic address', areaDescription: null,
      gpsLat: 23.5, gpsLng: 58.3, gpsAccuracy: 5, gpsCapturedAt: new Date('2026-01-01T00:00:00Z'),
      dayOfVisit: 'SUN' as const, openingHours: null, deliveryWindow: null,
      coolersCount: 0, standsCount: 0, emptyBottlesCount: 0, equipmentConfirmed: false,
      status: 'ACTIVE' as const, shopPhotoId: 'synthetic-photo', signboardPhotoId: null,
      region: { name: 'Synthetic region' }, route: { code: 'SYNTHETIC' },
    }],
  };
  const tick = (ms = 500) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const signOut = () => fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });
  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('the enrichment form', async () => {
    const key = 'nmwc:draft:u1:cust-a';
    render(
      <>
        <EnrichmentForm customer={customer} channels={[]} lockName={false} lockCr={false}
          userRole="SALESMAN" canSubmit sessionUserId="u1" gate="CORE" />
        <SignOutButton userId="u1" className="" />
      </>
    );
    const notes = () => screen.getByLabelText(/Notes/);
    fireEvent.change(notes(), { target: { value: 'Typed before Sign out' } });
    await tick();
    expect(JSON.parse(localStorage.getItem(key)!).notes).toBe('Typed before Sign out');

    fireEvent.change(notes(), { target: { value: 'Typed just before Sign out' } });
    signOut();
    expect(localStorage.getItem(key)).toBeNull();
    await tick(); // the autosave that was due
    expect(localStorage.getItem(key)).toBeNull();
    fireEvent.change(notes(), { target: { value: 'Typed while signing out' } });
    await tick(2000);
    expect(localStorage.getItem(key)).toBeNull();
    expect(h.logout).toHaveBeenCalledTimes(1);
  });

  it('the new-customer form', async () => {
    const key = 'nmwc:create:u1:new';
    render(
      <>
        <CreateCustomerForm channels={[]} initial={null} sessionUserId="u1" />
        <SignOutButton userId="u1" className="" />
      </>
    );
    const name = () => screen.getByLabelText('Legal name *');
    fireEvent.change(name(), { target: { value: 'Synthetic Trading' } });
    await tick();
    expect(JSON.parse(localStorage.getItem(key)!).legalName).toBe('Synthetic Trading');

    fireEvent.change(name(), { target: { value: 'Synthetic Trading LLC' } });
    signOut();
    expect(localStorage.getItem(key)).toBeNull();
    await tick();
    expect(localStorage.getItem(key)).toBeNull();
    fireEvent.change(name(), { target: { value: 'Synthetic Trading LLC (Ruwi)' } });
    await tick(2000);
    expect(localStorage.getItem(key)).toBeNull();
    expect(h.logout).toHaveBeenCalledTimes(1);
  });

  it('a form opened afterwards keeps its copy as before', async () => {
    const key = 'nmwc:create:u1:new';
    const first = render(<SignOutButton userId="u1" className="" />);
    signOut();
    first.unmount();
    render(<CreateCustomerForm channels={[]} initial={null} sessionUserId="u1" />);
    fireEvent.change(screen.getByLabelText('Legal name *'), { target: { value: 'Next sign-in' } });
    await tick();
    expect(JSON.parse(localStorage.getItem(key)!).legalName).toBe('Next sign-in');
  });
});
