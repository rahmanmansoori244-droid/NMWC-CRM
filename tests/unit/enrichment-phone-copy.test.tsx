/**
 * Code review 2026-11-10, finding 5 — the edit form's copy on the phone.
 *
 * The form wrote a copy half a second after it opened, changed or not, and never
 * expired it. So "Restored a local draft from your last visit" showed on almost
 * every re-open and meant nothing; a counter bumped by accident weeks ago came
 * back inside an unrelated edit and went out with it (for a Manager or the
 * Steward, straight to the master); a customer changed on the server meanwhile
 * read "your offline draft is older than the latest server changes" to someone
 * who had typed nothing; and Sign out counted every customer merely opened as an
 * unsent form.
 *
 * Now, through the real form (jsdom; the photo slot is mocked, the GPS button is
 * the real one):
 *   - a copy is written only while the boxes differ from what the page loaded,
 *     and removed when they no longer do — never on open;
 *   - a restored copy says which fields it changes and how old it is, and offers
 *     "Discard these changes";
 *   - a copy is kept for seven days from its last change;
 *   - one line above Submit names what is being changed, from the real diff;
 *   - a copy that changes nothing (what the old form left on every phone) is
 *     removed without a word, stale or not;
 *   - the customer as it is and a change of him that was sent back are two forms with
 *     a copy each: with one key for both, opening the one deleted the other's work;
 *   - it is written when the page is hidden, goes or is left, not only after the pause;
 *   - an answer that comes after he has left the form moves no page, and a page from
 *     before his change arrived is loaded again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CLOCK_AND_FRAMES, LATE_MS } from '../support/late-button';
import { useState, type ComponentProps } from 'react';
import type { Role } from '@prisma/client';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
type SlotProps = { kind: string; initial?: { attachmentId: string } | null; onChange?: (p: { attachmentId: string } | null, sure?: false) => void };
/** By kind, the slot that was drawn last. A photo gets on through it, also when its form is gone. */
const slots = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@/components/nmwc/PhotoCaptureSlot', () => ({
  PhotoCaptureSlot: (p: SlotProps) => {
    // As the real one: it reads its photo when it is drawn first.
    const [shows] = useState(p.initial?.attachmentId ?? 'empty');
    slots.set(p.kind, p);
    return (
      <button data-testid={`slot-${p.kind}`} data-shows={shows}>
        Photo fixture
      </button>
    );
  },
}));
const nav = vi.hoisted(() => ({ hardReplace: vi.fn() }));
vi.mock('@/lib/navigate', () => nav);

import { OldWorkRemoved } from '@/components/nmwc/OldWorkRemoved';
import { EnrichmentForm } from '@/app/(app)/customers/[id]/edit/EnrichmentForm';
import { returnedPrefill } from '@/app/(app)/customers/[id]/edit/returned';
import { enrichmentBase } from '@/lib/enrichment-draft';
import { draftBranchStates, loadedFormState } from '@/lib/enrichment-patch';
import { countDeviceDrafts } from '@/lib/device-drafts';
import { GPS_LISTEN_MS } from '@/lib/gps-listen';
import { setPageLoad } from '@/lib/page-load';
import { forgetLateArrival, lateArrival, savedSinceLoad } from '@/lib/saved-since-load';
import { gpsAccuracyAdvice } from '@/lib/gps-accuracy';

type Customer = ComponentProps<typeof EnrichmentForm>['customer'];

const NOW = new Date('2026-11-10T08:00:00.000Z').getTime();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const KEY = 'nmwc:draft:u1:c1';
/** The form of a change of his that was sent back keeps its own. */
const OWN = 'nmwc:draft:u1:c1:e9';

const branch = (id: string, over: Partial<Customer['branches'][number]> = {}): Customer['branches'][number] => ({
  id,
  branchName: 'Main',
  address: 'Way 1, Ruwi',
  areaDescription: null,
  gpsLat: 23.5,
  gpsLng: 58.3,
  gpsAccuracy: 5,
  gpsCapturedAt: new Date('2026-10-01T08:00:00.000Z'),
  dayOfVisit: 'SUN',
  openingHours: null,
  deliveryWindow: null,
  coolersCount: 2,
  standsCount: 0,
  emptyBottlesCount: 0,
  equipmentConfirmed: true,
  status: 'ACTIVE',
  shopPhotoId: 'p-shop',
  signboardPhotoId: 'p-sign',
  region: { name: 'Muscat' },
  route: { code: 'MCT-01' },
  ...over,
});
const customer: Customer = {
  id: 'c1',
  nmwcCode: 'NMWC-000001',
  legalName: 'Al Noor Trading',
  paymentTerms: 'CASH',
  crNumber: '1234567',
  channelId: 'ch1',
  subChannelId: null,
  primaryPhone: '+96891234567',
  altPhone: null,
  contactPerson: 'Said',
  contactRole: null,
  status: 'ACTIVE',
  notes: null,
  crPhotoId: 'p-cr',
  branches: [branch('b1')],
};
const channels = [{ id: 'ch1', key: 'retail', label: 'Retail', subChannels: [] }];

type Asked = { ok: PositionCallback };
let gps: Asked[];
let sent: Array<Record<string, unknown>>;
let reply: unknown;

type Extra = Partial<ComponentProps<typeof EnrichmentForm>>;
/** As its page draws it: what he sent, the customer as it is, and a request that is over are a form each. */
const formOf = (role: Role = 'SALESMAN', c: Customer = customer, extra: Extra = {}) => (
  <EnrichmentForm
    key={extra.returned ? `returned:${extra.returned.id}` : `live:${extra.notWaiting ?? ''}`}
    customer={c}
    channels={channels}
    lockName={role === 'SALESMAN'}
    lockCr={false}
    userRole={role}
    canSubmit
    sessionUserId="u1"
    gate="CORE"
    {...extra}
  />
);
const form = (role: Role = 'SALESMAN', c: Customer = customer, extra: Extra = {}) => render(formOf(role, c, extra));
const tick = (ms = 600) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const stored = (key = KEY) => {
  const raw = window.localStorage.getItem(key);
  return raw === null ? null : (JSON.parse(raw) as Record<string, unknown> & { savedAt: number });
};
/** The copy on the phone, as if it had last changed `ms` ago. */
const age = (ms: number) => {
  const copy = stored()!;
  window.localStorage.setItem(KEY, JSON.stringify({ ...copy, savedAt: Date.now() - ms }));
};
/** What the form before this fix left behind for a customer merely opened. */
const mirrorCopy = (c: Customer, role: Role, savedAt: number) => {
  const boxes = loadedFormState(c);
  const { status, ...text } = boxes.customer;
  return {
    ...text,
    ...(role === 'MANAGER' || role === 'STEWARD' ? { status } : {}),
    branchStates: draftBranchStates(boxes.branches, c),
    savedAt,
    base: enrichmentBase(c),
  };
};
const notes = () => screen.getByLabelText('Notes');
const phone = () => screen.getByLabelText('Primary phone *');
const contact = () => screen.getByLabelText('Contact person *');
const contactRole = () => screen.getByLabelText('Contact role');
const visitDay = () => screen.getByLabelText(/^Day of visit/);
const write = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });
const keys = () => Object.keys(window.localStorage).sort();
const says = (text: string | RegExp) => screen.queryByText(text) !== null;
const changingLine = () => screen.queryByText(/^You are changing:/)?.textContent ?? null;
const banner = () => screen.queryByText('Restored a local draft from your last visit.')?.parentElement ?? null;
const submitBtn = () => screen.getByRole('button', { name: 'Submit for approval ▶' });
/** A tap on a button that takes none in its first second (LateButton), once that is over. */
const tapLate = async (name: string) => {
  await tick(LATE_MS);
  fireEvent.click(screen.getByRole('button', { name }));
};
/** "Discard these changes", and "Yes" to its question. */
const discard = async () => {
  await tapLate('Discard these changes');
  await tapLate('Yes, discard');
};

/** What he sent, and what came back. */
const sentBack = [
  { field: 'customer.contactRole', before: null, after: 'Partner' },
  { field: 'branch.b1.dayOfVisit', before: 'SUN', after: 'MON' },
];
const returned = (c: Customer = customer, changes: unknown = sentBack) => ({
  returned: { id: 'e9', prefill: returnedPrefill(c, changes, { lockName: true, lockCr: false }).state },
});
/** His correction of it, begun yesterday: another contact role. */
const beginToCorrect = (key = OWN, over: Record<string, unknown> = {}) =>
  window.localStorage.setItem(
    key,
    JSON.stringify({ ...mirrorCopy(customer, 'SALESMAN', NOW - DAY), contactRole: 'Manager', returnedId: 'e9', ...over })
  );
const receipt = (state: string, replayed = false) => ({ ok: true, data: { editId: 'e1', state, submittedAt: null, replayed } });
/** The next send gets its answer when the test gives it one. */
const holdTheAnswer = () => {
  let answer!: (r: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)))
  );
  return (body: unknown) =>
    act(async () => {
      answer(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
    });
};

beforeEach(() => {
  vi.useFakeTimers(CLOCK_AND_FRAMES);
  vi.setSystemTime(NOW);
  window.localStorage.clear();
  savedSinceLoad.clear();
  forgetLateArrival();
  setPageLoad(null);
  nav.hardReplace.mockReset();
  gps = [];
  sent = [];
  reply = { ok: true, data: { editId: 'e1', state: 'SUBMITTED', submittedAt: null, replayed: false } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
    })
  );
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    // Finding 19: the button watches the position (lib/gps-listen.ts).
    value: { watchPosition: (ok: PositionCallback) => gps.push({ ok }), clearWatch: () => {} },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'geolocation');
});

describe('5(a): a copy is written only while the form differs from what the page loaded', () => {
  it.each(['SALESMAN', 'MANAGER', 'STEWARD'] as const)('a form merely opened writes nothing, as %s', async (role) => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    form(role);
    await tick();
    await tick(5_000);
    expect(setItem).not.toHaveBeenCalled();
    expect(stored()).toBeNull();
    expect(changingLine()).toBeNull();
    // …and Sign out has no "unsent form" to ask about.
    expect(countDeviceDrafts('u1')).toBe(0);
  });

  it('a photo alone (which saves itself) writes nothing either', async () => {
    form();
    fireEvent.click(screen.getAllByRole('button', { name: 'Photo fixture' })[0]!);
    await tick();
    expect(stored()).toBeNull();
  });

  it('a change is written after the pause, and removed when it is undone', async () => {
    form();
    fireEvent.change(notes(), { target: { value: 'Closed Fridays' } });
    await tick();
    expect(stored()).toMatchObject({ notes: 'Closed Fridays', savedAt: NOW + 500, base: enrichmentBase(customer) });
    expect(countDeviceDrafts('u1')).toBe(1);

    fireEvent.change(notes(), { target: { value: '' } });
    await tick();
    expect(stored()).toBeNull();
    expect(countDeviceDrafts('u1')).toBe(0);

    // A branch box, and back.
    fireEvent.change(screen.getByLabelText(/^Day of visit/), { target: { value: 'MON' } });
    await tick();
    expect((stored()!.branchStates as Record<string, { dayOfVisit: string }>).b1!.dayOfVisit).toBe('MON');
    fireEvent.change(screen.getByLabelText(/^Day of visit/), { target: { value: 'SUN' } });
    await tick();
    expect(stored()).toBeNull();
  });

  it('the same phone number typed another way is no change, so no copy', async () => {
    form();
    fireEvent.change(phone(), { target: { value: '9123 4567' } });
    await tick();
    expect(stored()).toBeNull();
    expect(changingLine()).toBeNull();
  });

  it('a Save draft with nothing changed leaves no copy behind', async () => {
    reply = { ok: false, code: 'VALIDATION_FAILED', message: 'No changes to submit.', fields: { _form: 'No changes to submit.' } };
    form();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await tick();
    expect(stored()).toBeNull();
  });
});

describe('5(b): a restored copy says which fields it changes and how old it is, and can be discarded', () => {
  /** A visit that changed the contact person and bumped a counter, then left. */
  const leaveUnsent = async (role: Role = 'SALESMAN') => {
    const visit = form(role);
    fireEvent.change(contact(), { target: { value: 'Said Al Harthy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Increase Coolers' }));
    await tick();
    visit.unmount();
  };

  it('a reload puts the changes back, names them and says when they were saved', async () => {
    await leaveUnsent();
    age(3 * DAY);
    form();
    expect(contact()).toHaveValue('Said Al Harthy');
    expect(screen.getByRole('spinbutton', { name: 'Coolers' })).toHaveValue('3');
    const box = banner()!;
    expect(box).not.toBeNull();
    expect(box.getAttribute('role')).toBe('status');
    expect(within(box).getByText('Saved on this phone 3 days ago. It changes: Contact person, Coolers.')).toBeTruthy();
    await tick(LATE_MS);
    expect(within(box).getByRole('button', { name: 'Discard these changes' })).toBeEnabled();
    // The line above Submit says the same, from the boxes as they are.
    expect(changingLine()).toBe('You are changing: Contact person, Coolers.');
  });

  it.each([
    [30_000, 'just now'],
    [5 * MINUTE, '5 minutes ago'],
    [MINUTE, '1 minute ago'],
    [2 * 60 * MINUTE, '2 hours ago'],
    [DAY, '1 day ago'],
  ])('a copy last changed %d ms ago reads "%s"', async (ms, words) => {
    await leaveUnsent();
    age(ms);
    form();
    expect(within(banner()!).getByText(`Saved on this phone ${words}. It changes: Contact person, Coolers.`)).toBeTruthy();
  });

  it('with more than one branch on the page, a branch field says which branch', async () => {
    const two = { ...customer, branches: [branch('b1'), branch('b2', { branchName: 'Seeb', address: 'Way 2, Seeb' })] };
    const visit = form('SALESMAN', two);
    fireEvent.change(screen.getAllByLabelText(/^Day of visit/)[1]!, { target: { value: 'TUE' } });
    fireEvent.change(notes(), { target: { value: 'Closed Fridays' } });
    await tick();
    visit.unmount();
    form('SALESMAN', two);
    expect(within(banner()!).getByText('Saved on this phone just now. It changes: Notes, Branch 2: Day of visit.')).toBeTruthy();
    expect(changingLine()).toBe('You are changing: Notes, Branch 2: Day of visit.');
  });

  it('"Discard these changes" asks, then puts the boxes back and removes the copy', async () => {
    await leaveUnsent();
    form();
    await tapLate('Discard these changes');
    expect(screen.getByText('Discard them? The form goes back to the customer as saved.')).toBeTruthy();
    // "Keep them" changes nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Keep them' }));
    expect(contact()).toHaveValue('Said Al Harthy');
    expect(stored()).not.toBeNull();

    await discard();
    expect(contact()).toHaveValue('Said');
    expect(screen.getByRole('spinbutton', { name: 'Coolers' })).toHaveValue('2');
    expect(banner()).toBeNull();
    expect(changingLine()).toBeNull();
    expect(stored()).toBeNull();
    // …and the autosave already due does not write it back.
    await tick(5_000);
    expect(stored()).toBeNull();
    expect(countDeviceDrafts('u1')).toBe(0);
  });

  // It comes up as the form opens, where "Legal name" was, and "Yes, discard" meets its lower
  // edge: a thumb still tapping there threw his correction away.
  it('a thumb still tapping as the form opens discards nothing: each of the two takes no tap in its first second', async () => {
    await leaveUnsent();
    form();
    const tap = (name: string) => act(() => screen.getByRole('button', { name }).click());
    for (const name of ['Discard these changes', 'Yes, discard']) {
      tap(name);
      await tick(1_000);
      tap(name);
      expect(screen.getByRole('button', { name })).toBeDisabled();
      expect(stored()).toMatchObject({ contactPerson: 'Said Al Harthy' });
      await tick(LATE_MS - 1_000);
      tap(name);
    }
    expect(contact()).toHaveValue('Said');
    expect(stored()).toBeNull();
  });

  it('a discarded GPS point: the chip goes back to the saved location, and the point is not sent', async () => {
    const visit = form();
    fireEvent.click(screen.getByRole('button', { name: 'Recapture GPS' }));
    await act(async () => {
      gps[0]!.ok({ coords: { latitude: 24, longitude: 59, accuracy: 3 } } as GeolocationPosition);
    });
    await tick();
    visit.unmount();

    form();
    expect(screen.getByText('24.000000, 59.000000')).toBeTruthy();
    expect(within(banner()!).getByText('Saved on this phone just now. It changes: Location.')).toBeTruthy();
    await discard();
    expect(screen.getByText('23.500000, 58.300000')).toBeTruthy();
    expect(screen.queryByText('24.000000, 59.000000')).toBeNull();

    fireEvent.change(notes(), { target: { value: 'Closed Fridays' } });
    fireEvent.click(submitBtn());
    await tick(0);
    expect(sent[0]).toMatchObject({ customer: { notes: 'Closed Fridays' }, branches: [] });
  });

  it('the banner is off while a submit is on its way, and goes once the server has the changes', async () => {
    await leaveUnsent();
    form();
    let answer!: (r: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)))
    );
    await tick(LATE_MS); // Past its first second: the send alone holds it.
    expect(screen.getByRole('button', { name: 'Discard these changes' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(screen.getByRole('button', { name: 'Discard these changes' })).toBeDisabled();
    await act(async () => {
      answer(
        new Response(JSON.stringify({ ok: true, data: { editId: 'd1', state: 'DRAFT', submittedAt: null, replayed: false } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    });
    await tick(0);
    expect(banner()).toBeNull();
    // Owner decision (item 22): a saved draft stays on the phone.
    expect(stored()).toMatchObject({ contactPerson: 'Said Al Harthy' });
  });

  it('the banner goes when he undoes the restored changes by hand', async () => {
    const visit = form();
    fireEvent.change(notes(), { target: { value: 'Closed Fridays' } });
    await tick();
    visit.unmount();
    form();
    expect(banner()).not.toBeNull();
    fireEvent.change(notes(), { target: { value: '' } });
    expect(banner()).toBeNull();
    await tick();
    expect(stored()).toBeNull();
  });

  it("the review's case: an old counter bump is listed, discarded, and a phone-only submit then sends only the phone", async () => {
    // Two weeks… no: five days ago he bumped Coolers while scrolling, and left.
    const first = form();
    fireEvent.click(screen.getByRole('button', { name: 'Increase Coolers' }));
    await tick();
    first.unmount();
    age(5 * DAY);

    // Today he opens the customer to fix the phone number.
    form();
    expect(within(banner()!).getByText('Saved on this phone 5 days ago. It changes: Coolers.')).toBeTruthy();
    await discard();
    fireEvent.change(phone(), { target: { value: '+96899887766' } });
    expect(changingLine()).toBe('You are changing: Primary phone.');
    fireEvent.click(submitBtn());
    await tick(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.customer).toEqual({ primaryPhone: '+96899887766' });
    expect(sent[0]!.branches).toEqual([]);
  });

  it('left in, the old change is named above Submit before it goes — also for a Manager, whose submit is written at once', async () => {
    const first = form('MANAGER');
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'SUSPENDED' } });
    await tick();
    first.unmount();
    age(2 * DAY);

    form('MANAGER');
    expect(within(banner()!).getByText('Saved on this phone 2 days ago. It changes: Status.')).toBeTruthy();
    fireEvent.change(phone(), { target: { value: '+96899887766' } });
    expect(changingLine()).toBe('You are changing: Primary phone, Status.');
  });
});

describe('5(c): a copy is kept for seven days from its last change', () => {
  const leaveNote = async () => {
    const visit = form();
    fireEvent.change(notes(), { target: { value: 'Closed Fridays' } });
    await tick();
    visit.unmount();
  };

  it('an eight-day-old copy is not restored: it is removed, with what it had changed', async () => {
    await leaveNote();
    age(8 * DAY);
    form();
    expect(notes()).toHaveValue('');
    expect(banner()).toBeNull();
    expect(
      screen.getByText(
        'An unsent draft saved on this phone 8 days ago was removed: drafts are kept for 7 days. It had changed: Notes.'
      )
    ).toBeTruthy();
    expect(stored()).toBeNull();
    expect(changingLine()).toBeNull();
  });

  it('seven days less a minute is still restored; seven days and a minute is not', async () => {
    await leaveNote();
    age(7 * DAY - MINUTE);
    const kept = form();
    expect(notes()).toHaveValue('Closed Fridays');
    kept.unmount();
    age(7 * DAY + MINUTE);
    form();
    expect(notes()).toHaveValue('');
    expect(stored()).toBeNull();
  });

  it('opening the form again does not make the copy younger; a change to it does', async () => {
    await leaveNote();
    age(6 * DAY);
    const savedAt = stored()!.savedAt;
    const again = form();
    await tick(5_000);
    expect(stored()!.savedAt).toBe(savedAt);
    again.unmount();
    // The next day it is past seven days, although he looked at it yesterday.
    vi.setSystemTime(NOW + 2 * DAY);
    const late = form();
    expect(screen.getByText(/was removed: drafts are kept for 7 days/)).toBeTruthy();
    late.unmount();

    // A copy he goes on working on stays young.
    vi.setSystemTime(NOW);
    await leaveNote();
    age(6 * DAY);
    form();
    fireEvent.change(notes(), { target: { value: 'Closed Fridays and Saturdays' } });
    await tick();
    expect(Date.now() - stored()!.savedAt).toBeLessThan(1_000);
  });

  it('the expired copies of other customers leave the phone when the form\'s page opens, and he is told; another user\'s stay', async () => {
    const old = JSON.stringify({ notes: 'x', savedAt: NOW - 9 * DAY, base: enrichmentBase(customer) });
    const fresh = JSON.stringify({ notes: 'x', savedAt: NOW - DAY, base: enrichmentBase(customer) });
    window.localStorage.setItem('nmwc:draft:u1:other-old', old);
    window.localStorage.setItem('nmwc:draft:u1:other-fresh', fresh);
    window.localStorage.setItem('nmwc:draft:u2:c1', old);
    // As the page has it (every page and every kind of copy: old-work-pages.test.tsx).
    render(
      <OldWorkRemoved userId="u1">
        <EnrichmentForm
          customer={customer}
          channels={channels}
          lockName
          lockCr={false}
          userRole="SALESMAN"
          canSubmit
          sessionUserId="u1"
          gate="CORE"
        />
      </OldWorkRemoved>
    );
    expect(window.localStorage.getItem('nmwc:draft:u1:other-old')).toBeNull();
    expect(window.localStorage.getItem('nmwc:draft:u1:other-fresh')).toBe(fresh);
    expect(window.localStorage.getItem('nmwc:draft:u2:c1')).toBe(old);
    expect(screen.getByText('“Al Noor Trading”: Notes (last changed 9 days ago)')).toBeTruthy();
  });
});

describe('5(d): one line above Submit says what is being changed', () => {
  it('follows the boxes as they are, and is absent when nothing differs', async () => {
    form();
    expect(changingLine()).toBeNull();
    fireEvent.change(phone(), { target: { value: '+96899887766' } });
    expect(changingLine()).toBe('You are changing: Primary phone.');
    fireEvent.change(notes(), { target: { value: 'Closed Fridays' } });
    expect(changingLine()).toBe('You are changing: Primary phone, Notes.');
    fireEvent.click(screen.getByRole('button', { name: 'Recapture GPS' }));
    await act(async () => {
      gps[0]!.ok({ coords: { latitude: 24, longitude: 59, accuracy: 3 } } as GeolocationPosition);
    });
    // The point is one box: its coordinates, accuracy and capture time are "Location", once.
    expect(changingLine()).toBe('You are changing: Primary phone, Notes, Location.');
    fireEvent.change(phone(), { target: { value: '+96891234567' } });
    expect(changingLine()).toBe('You are changing: Notes, Location.');
  });

  it('it sits in the Submit bar, above the buttons', () => {
    form();
    fireEvent.change(notes(), { target: { value: 'Closed Fridays' } });
    const line = screen.getByText(/^You are changing:/);
    const bar = submitBtn().closest('.sticky')!;
    expect(bar.contains(line)).toBe(true);
    expect(line.compareDocumentPosition(submitBtn()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a count entered says "Equipment counted" too, when the branch was not counted before', () => {
    form('SALESMAN', { ...customer, branches: [branch('b1', { equipmentConfirmed: false })] });
    fireEvent.click(screen.getByRole('button', { name: 'Increase Coolers' }));
    expect(changingLine()).toBe('You are changing: Coolers, Equipment counted.');
  });

  it('is gone once the submit arrived', async () => {
    form();
    fireEvent.change(notes(), { target: { value: 'Closed Fridays' } });
    fireEvent.click(submitBtn());
    await tick(0);
    expect(nav.hardReplace).toHaveBeenCalled();
    expect(changingLine()).toBeNull();
  });
});

describe('5(e): no false "Restored", no false "older than the server", no inflated count', () => {
  it.each(['SALESMAN', 'MANAGER'] as const)(
    'a copy that only mirrors the customer (left by the old form) is removed without a word, as %s',
    async (role) => {
      window.localStorage.setItem(KEY, JSON.stringify(mirrorCopy(customer, role, NOW - 20 * DAY)));
      // Sign out no longer counts it as an unsent form.
      expect(countDeviceDrafts('u1')).toBe(0);
      form(role);
      expect(banner()).toBeNull();
      expect(screen.queryByText(/older than the latest server changes/)).toBeNull();
      expect(screen.queryByText(/was removed/)).toBeNull();
      expect(stored()).toBeNull();
    }
  );

  it('a mirror copy of the customer as it WAS says nothing either — he typed nothing, so he lost nothing', () => {
    // He opened the customer (old form: a copy). Then an import changed the contact.
    window.localStorage.setItem(KEY, JSON.stringify(mirrorCopy(customer, 'SALESMAN', NOW - DAY)));
    expect(countDeviceDrafts('u1')).toBe(0);
    form('SALESMAN', { ...customer, contactPerson: 'Omar', branches: [branch('b1', { coolersCount: 4 })] });
    expect(screen.queryByText(/older than the latest server changes/)).toBeNull();
    expect(banner()).toBeNull();
    expect(contact()).toHaveValue('Omar');
    expect(stored()).toBeNull();
  });

  it('a copy that held a real change, on a customer changed since, still says so — with what it had changed and when', async () => {
    const visit = form();
    fireEvent.change(notes(), { target: { value: 'Closed Fridays' } });
    fireEvent.change(screen.getByLabelText(/^Day of visit/), { target: { value: 'MON' } });
    await tick();
    visit.unmount();
    age(2 * 60 * MINUTE);
    expect(countDeviceDrafts('u1')).toBe(1);
    form('SALESMAN', { ...customer, contactPerson: 'Omar' });
    const told = screen.getByText(
      'Your offline draft is older than the latest server changes. The form has been refreshed — re-enter anything you still need. It was saved 2 hours ago and had changed: Notes, Day of visit.'
    );
    // A loss: not in the green of good news, and a screen reader reads it out.
    expect(told).toHaveAttribute('role', 'status');
    expect(told).toHaveClass('bg-amber-50');
    expect(notes()).toHaveValue('');
    expect(stored()).toBeNull();
  });

  it('a copy with no starting values at all (before item 22) is dropped with the plain warning, as before', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ notes: 'Typed long ago', savedAt: NOW - DAY }));
    // Nothing says it holds no change: it is counted, and said.
    expect(countDeviceDrafts('u1')).toBe(1);
    form();
    expect(
      screen.getByText(
        'Your offline draft is older than the latest server changes. The form has been refreshed — re-enter anything you still need.'
      )
    ).toBeTruthy();
    expect(stored()).toBeNull();
  });
});

describe('opened on a sent-back update (what he sent, filled in)', () => {
  it('what he sent is no work on the phone, and no restore each time he opens it; only what he added is', async () => {
    const first = form('SALESMAN', customer, returned());
    await tick();
    // What he sent differs from the customer, but the page fills it in every time: a copy of
    // it alone would be told a week later as work he had lost, and counted at Sign out.
    expect(stored(OWN)).toBeNull();
    expect(countDeviceDrafts('u1')).toBe(0);
    first.unmount();

    const second = form('SALESMAN', customer, returned());
    expect(banner()).toBeNull();
    expect(changingLine()).toBe('You are changing: Contact role, Day of visit.');
    await tick();
    fireEvent.change(notes(), { target: { value: 'Asked for by the supervisor' } });
    await tick();
    // Kept with all of it, and tagged.
    expect(stored(OWN)).toMatchObject({
      returnedId: 'e9',
      contactRole: 'Partner',
      notes: 'Asked for by the supervisor',
    });
    second.unmount();

    form('SALESMAN', customer, returned());
    expect(within(banner()!).getByText('Saved on this phone just now. It changes: Notes.')).toBeTruthy();
    await tapLate('Discard these changes');
    expect(screen.getByText('Discard them? The form goes back to what you sent.')).toBeTruthy();
    await tapLate('Yes, discard');
    expect(notes()).toHaveValue('');
    expect(screen.getByLabelText('Contact role')).toHaveValue('Partner');
    expect(changingLine()).toBe('You are changing: Contact role, Day of visit.');
    await tick();
    expect(stored(OWN)).toBeNull();
  });

  it('an addition taken back again leaves nothing on the phone; what he sent taken back is his work', async () => {
    form('SALESMAN', customer, returned());
    fireEvent.change(notes(), { target: { value: 'Asked for by the supervisor' } });
    await tick();
    expect(stored(OWN)).not.toBeNull();
    fireEvent.change(notes(), { target: { value: '' } });
    await tick();
    expect(stored(OWN)).toBeNull();
    fireEvent.change(screen.getByLabelText('Contact role'), { target: { value: '' } });
    await tick();
    expect(stored(OWN)).toMatchObject({ returnedId: 'e9', contactRole: '' });
  });

  // The page fills in only what still stands against the customer as he is. After "Keep mine"
  // on a value that changed meanwhile, it leaves that field out: only the phone has it.
  it('"Keep mine" on what he sent is kept, and comes back over the page that does not fill it in any more', async () => {
    const visit = form('SALESMAN', customer, returned());
    reply = {
      ok: false,
      code: 'STALE_FIELDS',
      message: 'x',
      fields: { 'customer.contactRole': 'Changed' },
      current: { 'customer.contactRole': 'Manager' },
    };
    fireEvent.click(submitBtn());
    await tick(0);
    await tapLate('Keep mine');
    await tick();
    expect(stored(OWN)).toMatchObject({ returnedId: 'e9', contactRole: 'Partner', kept: { customer: ['contactRole'] } });
    visit.unmount();

    savedSinceLoad.clear(); // The new document.
    const now = { ...customer, contactRole: 'Manager' };
    form('SALESMAN', now, returned(now));
    expect(screen.getByLabelText('Contact role')).toHaveValue('Partner');
    expect(within(banner()!).getByText('Saved on this phone just now. It changes: Contact role.')).toBeTruthy();
  });

  // Two of his boxes were changed by somebody else. Answered, the first question goes and the
  // second moves up under the finger: a second tap gave his own value away there too, unread.
  it.each([
    ['Use this value', 'Manager'],
    ['Keep mine', 'Partner'],
  ])('a second tap on "%s" does not answer the next question', async (choice, role) => {
    form();
    fireEvent.change(screen.getByLabelText('Contact role'), { target: { value: 'Partner' } });
    fireEvent.change(notes(), { target: { value: 'His notes' } });
    reply = {
      ok: false,
      code: 'STALE_FIELDS',
      message: 'x',
      fields: { 'customer.contactRole': 'Changed', 'customer.notes': 'Changed' },
      current: { 'customer.contactRole': 'Manager', 'customer.notes': 'Ring first' },
    };
    fireEvent.click(submitBtn());
    await tick(0);
    const asked = () => screen.queryAllByRole('button', { name: choice }).length;
    const tap = () => act(() => screen.getAllByRole('button', { name: choice })[0]!.click());
    expect(asked()).toBe(2);
    tap();
    expect(asked(), 'not in the first second of the list either').toBe(2);
    await tick(LATE_MS);
    tap();
    await tick(300);
    tap();
    expect(asked()).toBe(1);
    expect(notes()).toHaveValue('His notes');
    expect(screen.getByLabelText('Contact role')).toHaveValue(role);
    await tick(LATE_MS - 300);
    tap();
    expect(asked()).toBe(0);
  });

  it('so is "Keep mine" on a shop\'s field', async () => {
    const visit = form('SALESMAN', customer, returned());
    reply = {
      ok: false,
      code: 'STALE_FIELDS',
      message: 'x',
      fields: { 'branch.b1.dayOfVisit': 'Changed' },
      current: { 'branch.b1.dayOfVisit': 'TUE' },
    };
    fireEvent.click(submitBtn());
    await tick(0);
    await tapLate('Keep mine');
    await tick();
    expect(stored(OWN)).toMatchObject({ returnedId: 'e9', kept: { branches: { b1: ['dayOfVisit'] } } });
    visit.unmount();

    savedSinceLoad.clear(); // The new document.
    const now = { ...customer, branches: [branch('b1', { dayOfVisit: 'TUE' })] };
    form('SALESMAN', now, returned(now));
    expect(screen.getByLabelText(/^Day of visit/)).toHaveValue('MON');
  });

  // The version before this one wrote such a copy half a second after he opened the form, under the
  // one key of the customer.
  it('a copy of only what he sent leaves the phone at once, without a word', () => {
    const { prefill } = returned().returned;
    window.localStorage.setItem(
      KEY,
      JSON.stringify({
        ...mirrorCopy(customer, 'SALESMAN', NOW - 3 * DAY),
        contactRole: prefill.customer.contactRole,
        branchStates: draftBranchStates(prefill.branches, customer),
        returnedId: 'e9',
      })
    );
    form('SALESMAN', customer, returned());
    expect(window.localStorage.length).toBe(0);
    expect(banner()).toBeNull();
    expect(screen.queryByText(/was removed/)).toBeNull();
  });

  it.each([
    ['on what he sent', returned(), OWN],
    ['on the customer as it is', {}, KEY],
  ])('Save draft says how long the phone keeps it, and says nothing of the phone when it keeps nothing: %s', async (_which, extra, key) => {
    reply = { ok: true, data: { editId: 'd1', state: 'DRAFT', submittedAt: null, replayed: false } };
    form('SALESMAN', customer, extra);
    const said = () => screen.queryByText(/^✓ Draft saved/)?.textContent ?? null;
    const save = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
      await tick(0);
      return said();
    };
    expect(await save()).toBe('✓ Draft saved.');
    expect(stored(key)).toBeNull();
    fireEvent.change(notes(), { target: { value: 'Asked for by the supervisor' } });
    expect(said(), 'it goes when he types on').toBeNull();
    expect(await save()).toBe('✓ Draft saved. It stays on this phone for 7 days, or until you submit.');
    expect(stored(key)).toMatchObject({ notes: 'Asked for by the supervisor' });
    // Taken back again, it is on the phone no more.
    fireEvent.change(notes(), { target: { value: '' } });
    await tick();
    expect(await save()).toBe('✓ Draft saved.');
    expect(stored(key)).toBeNull();
  });
});

// The value he was told not to send, put back to what is on file, is what he was asked to do. It
// changes nothing on the customer, so the phone kept no copy, and the page filled the refused
// value in again.
describe('refused values that he puts back to what is on file are his correction', () => {
  const putBack = async () => {
    const visit = form('SALESMAN', customer, returned());
    write(contactRole(), '');
    write(visitDay(), 'SUN');
    await tick();
    expect(changingLine(), 'nothing differs from the customer').toBeNull();
    visit.unmount();
  };

  it('kept, there again when he opens it, with its line of what it changes, and counted at Sign out', async () => {
    await putBack();
    expect(stored(OWN)).toMatchObject({ returnedId: 'e9', contactRole: '' });
    expect(countDeviceDrafts('u1')).toBe(1);
    form('SALESMAN', customer, returned());
    expect(contactRole()).toHaveValue('');
    expect(visitDay()).toHaveValue('SUN');
    expect(within(banner()!).getByText('Saved on this phone just now. It changes: Contact role, Day of visit.')).toBeTruthy();
    // The line goes when nothing in the boxes is his any more.
    write(contactRole(), 'Partner');
    write(visitDay(), 'MON');
    expect(banner()).toBeNull();
  });

  it('the customer changed on file since: he is told, though there is no field of his to name', async () => {
    await putBack();
    form('SALESMAN', { ...customer, notes: 'By a Manager' }, returned());
    expect(
      says(
        'Your offline draft is older than the latest server changes. The form has been refreshed — re-enter anything you still need.'
      )
    ).toBe(true);
    expect(keys()).toEqual([]);
  });

  it('"Counted" that he un-ticks stays un-ticked', async () => {
    const notCounted = { ...customer, branches: [branch('b1', { equipmentConfirmed: false })] };
    const counted = returned(notCounted, [{ field: 'branch.b1.equipmentConfirmed', before: false, after: true }]);
    const box = () => screen.getByRole('checkbox', { name: /^Counted at the shop/ });
    const visit = form('SALESMAN', notCounted, counted);
    expect(box()).toBeChecked();
    fireEvent.click(box());
    await tick();
    visit.unmount();
    form('SALESMAN', notCounted, counted);
    expect(box()).not.toBeChecked();
    expect(within(banner()!).getByText('Saved on this phone just now. It changes: Equipment counted.')).toBeTruthy();
  });
});

describe('the customer as it is, and what he had sent: two forms, a copy each', () => {
  const CHANGES_TOO = 'This phone also keeps changes that you made starting from the customer as it is.';
  const CORRECTION_TOO =
    'You also began to correct what was sent back. Your correction is not in this form. If you submit this form, your correction is removed from this phone.';
  const NOT_WAITING =
    'Your correction was removed from this phone: the change that was sent back is not waiting for you any more.';

  it('he types on the customer as it is and taps "Fill in what I sent" a moment later: both stay, and each form names the other', async () => {
    const page = form();
    expect(says(CORRECTION_TOO)).toBe(false);
    write(notes(), 'Closed Fridays');
    page.rerender(formOf('SALESMAN', customer, returned())); // within the half second
    expect(stored()).toMatchObject({ notes: 'Closed Fridays' });
    expect(contactRole()).toHaveValue('Partner');
    expect(notes()).toHaveValue('');
    expect(says(CHANGES_TOO)).toBe(true);
    expect(screen.getByRole('link', { name: 'Open them' })).toHaveAttribute('href', '/customers/c1/edit');
    await tick();
    expect(keys()).toEqual([KEY]);

    // He corrects, and goes back the same way.
    write(contactRole(), 'Manager');
    page.rerender(formOf());
    expect(stored(OWN)).toMatchObject({ returnedId: 'e9', contactRole: 'Manager' });
    expect(contactRole()).toHaveValue('');
    expect(notes()).toHaveValue('Closed Fridays');
    expect(says(CORRECTION_TOO)).toBe(true);
    expect(screen.getByRole('link', { name: 'Open it' })).toHaveAttribute('href', '/customers/c1/edit?returned=e9');
    expect(screen.getByRole('link', { name: 'Open it' }).closest('[role=status]')).not.toBeNull();
    await tick(5_000);
    expect(keys()).toEqual([KEY, OWN]);
    expect(countDeviceDrafts('u1')).toBe(2);
  });

  // The server counts the change that came back as answered by it: it cannot be sent any more.
  it.each([
    ['at the first try', false],
    ['a try before had got no answer', true],
  ])('the customer as it is arrives (%s): his correction goes with it, as the form had said', async (_how, replayed) => {
    beginToCorrect();
    const page = form();
    write(notes(), 'Closed Fridays');
    await tick();
    expect(keys()).toEqual([KEY, OWN]);
    write(notes(), 'Closed Fridays and Saturdays'); // its save is due in half a second
    reply = receipt('SUBMITTED', replayed);
    fireEvent.click(submitBtn());
    await tick(0);
    expect(keys()).toEqual([]);
    expect(says(CORRECTION_TOO)).toBe(false);
    // Nothing writes one back, neither as the page goes nor as he leaves it.
    window.dispatchEvent(new Event('pagehide'));
    page.unmount();
    await tick(5_000);
    expect(keys()).toEqual([]);
  });

  it.each([
    ['a refusal', { ok: false, code: 'FORBIDDEN', message: 'Not on your route.' }, 'Submit for approval ▶'],
    ['no answer', null, 'Submit for approval ▶'],
    ['Save draft', receipt('DRAFT'), 'Save draft'],
  ])('%s of the customer as it is leaves his correction where it is', async (_what, answer, button) => {
    beginToCorrect();
    form();
    write(notes(), 'Closed Fridays');
    reply = answer;
    fireEvent.click(screen.getByRole('button', { name: button }));
    await tick();
    expect(sent).toHaveLength(1);
    expect(keys()).toEqual([KEY, OWN]);
  });

  it('nor does one go that this form does not know of (begun in another tab): he is told when he opens it', async () => {
    form();
    beginToCorrect();
    write(notes(), 'Closed Fridays');
    fireEvent.click(submitBtn());
    await tick(0);
    expect(keys()).toEqual([OWN]);
  });

  it('his correction arrives: what he typed on the customer as it is stays', async () => {
    const plain = form();
    write(notes(), 'Closed Fridays');
    await tick();
    plain.unmount();
    form('SALESMAN', customer, returned());
    write(contactRole(), 'Manager');
    await tick();
    expect(keys()).toEqual([KEY, OWN]);
    fireEvent.click(submitBtn());
    await tick(0);
    expect(keys()).toEqual([KEY]);
  });

  it.each([
    ['on what he had sent', true],
    ['on the customer as it is', false],
  ])('a correction that the version before kept under the one key of the customer is still his: opened %s', async (_which, fill) => {
    beginToCorrect(KEY);
    form('SALESMAN', customer, fill ? returned() : {});
    expect(contactRole()).toHaveValue(fill ? 'Manager' : '');
    expect(says(CORRECTION_TOO)).toBe(!fill);
    await tick(5_000);
    expect(keys()).toEqual([OWN]);
    expect(stored(OWN)!.savedAt, 'as old as it was').toBe(NOW - DAY);
  });

  it('he asks for a change that waits for him no more: his correction goes, and he is told; what he typed on the customer as it is stays', async () => {
    const plain = form();
    write(notes(), 'Closed Fridays');
    await tick();
    plain.unmount();
    beginToCorrect();
    const page = form('SALESMAN', customer, { notWaiting: 'e9' });
    expect(says(NOT_WAITING)).toBe(true);
    expect(screen.queryByRole('link')).toBeNull();
    expect(notes()).toHaveValue('Closed Fridays');
    expect(keys()).toEqual([KEY]);
    page.unmount();
    // There is nothing to say where there was no correction.
    form('SALESMAN', customer, { notWaiting: 'e9' });
    expect(says(NOT_WAITING)).toBe(false);
  });

  it('…past its seven days it is told once, as old work on top of the page', () => {
    beginToCorrect(OWN, { savedAt: NOW - 9 * DAY });
    render(<OldWorkRemoved userId="u1">{formOf('SALESMAN', customer, { notWaiting: 'e9' })}</OldWorkRemoved>);
    expect(says(NOT_WAITING)).toBe(false);
    expect(says('“Al Noor Trading”: your correction of a change that was sent back (last changed 9 days ago)')).toBe(true);
    expect(keys()).toEqual([]);
  });

  // Next shows a page again as it was first drawn. That one knows of no change that came back.
  it('a page that he comes Back to removes no correction: only one he asks for by name goes', async () => {
    beginToCorrect();
    beginToCorrect(`${KEY}:e8`, { returnedId: 'e8' });
    const page = form('SALESMAN', customer, { notWaiting: 'e8' });
    expect(keys()).toEqual([OWN]);
    page.unmount();
    form();
    await tick(5_000);
    expect(keys()).toEqual([OWN]);
  });
});

// The half second after the last letter may never end: he opens the camera, or taps a link.
describe('the copy is written when the page goes, not half a second too late', () => {
  it('the page is hidden, goes, or he leaves it: what he typed just before is on the phone', () => {
    const page = form();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    write(notes(), 'one');
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(stored()).toBeNull();
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(stored()).toMatchObject({ notes: 'one' });
    write(notes(), 'two');
    window.dispatchEvent(new Event('pagehide'));
    expect(stored()).toMatchObject({ notes: 'two' });
    write(notes(), 'three');
    page.unmount();
    expect(stored()).toMatchObject({ notes: 'three' });
  });

  it('nothing is written when nothing is due: a form merely opened, one that is written already, and one he has emptied again', async () => {
    const goes = () => window.dispatchEvent(new Event('pagehide'));
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const opened = form();
    goes();
    opened.unmount();
    expect(setItem).not.toHaveBeenCalled();

    const typed = form();
    write(notes(), 'Closed Fridays');
    await tick();
    // The same customer in another tab, or another form of him since: this one has nothing new to say.
    window.localStorage.setItem(KEY, 'written since');
    goes();
    typed.unmount();
    expect(window.localStorage.getItem(KEY)).toBe('written since');
    window.localStorage.clear();

    const emptied = form();
    write(notes(), 'Closed Fridays');
    write(notes(), '');
    emptied.unmount();
    expect(keys()).toEqual([]);
  });
});

describe('an answer that comes after he has left the form', () => {
  const PATH = '/customers/c1/edit';
  beforeEach(() => window.history.replaceState(null, '', PATH));
  afterEach(() => window.history.replaceState(null, '', '/'));
  /** He types a note, taps Submit, and is on another page before the answer. */
  const leaveWhileItSends = () => {
    const answer = holdTheAnswer();
    const page = form();
    write(notes(), 'Closed Fridays');
    fireEvent.click(submitBtn());
    page.unmount();
    return answer;
  };

  // The page of the customer was loaded under his hands, wherever he was by then.
  it('it arrived: he stays where he is and it leaves the phone; Back loads the page again, and that one says so', async () => {
    const answer = leaveWhileItSends();
    expect(stored()).toMatchObject({ notes: 'Closed Fridays' });
    await answer(receipt('SUBMITTED'));
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(keys()).toEqual([]);
    // Work and Today, where he is now, list what was before it (components/nmwc/DrawAgain.tsx).
    expect(lateArrival()).toBe(true);

    // As it was first drawn, without his change and without "Your changes … arrived".
    const back = form();
    expect(nav.hardReplace.mock.calls).toEqual([[PATH, 'shut']]);
    expect(notes()).toBeDisabled();
    await tick(5_000);
    back.unmount();
    nav.hardReplace.mockReset();
    // The page as it is now holds Submit: the change waits for approval.
    form('SALESMAN', customer, { canSubmit: false });
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(notes()).toBeEnabled();
  });

  it('it arrived, and he had opened the form again and gone on: what is on the phone is his work, and stays', async () => {
    const answer = leaveWhileItSends();
    const again = form();
    write(notes(), 'Closed Fridays and Saturdays');
    await tick();
    again.unmount();
    await answer(receipt('SUBMITTED'));
    expect(stored()).toMatchObject({ notes: 'Closed Fridays and Saturdays' });
    expect(nav.hardReplace).not.toHaveBeenCalled();
  });

  // The form writes half a second after it has opened, too. Sign out counted that copy as unsent, and
  // a week later it was named as lost.
  it('it arrived a moment after he had gone Back: what the phone had put into the boxes does not come back to the phone', async () => {
    const answer = leaveWhileItSends();
    const again = form();
    expect(notes()).toHaveValue('Closed Fridays');
    await answer(receipt('SUBMITTED'));
    await tick(5_000);
    again.unmount();
    expect(keys()).toEqual([]);
  });

  it('it was refused: the phone keeps it, and no page moves', async () => {
    const answer = leaveWhileItSends();
    const copy = window.localStorage.getItem(KEY);
    await answer({ ok: false, code: 'FORBIDDEN', message: 'Not on your route.' });
    expect(window.localStorage.getItem(KEY)).toBe(copy);
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(lateArrival()).toBe(false);
    form();
    expect(nav.hardReplace, 'nothing has arrived').not.toHaveBeenCalled();
    expect(notes()).toHaveValue('Closed Fridays');
  });

  it('his correction arrived: it goes, and what he typed on the customer as it is stays', async () => {
    const plain = form();
    write(notes(), 'Closed Fridays');
    await tick();
    plain.unmount();
    const answer = holdTheAnswer();
    const page = form('SALESMAN', customer, returned());
    write(contactRole(), 'Manager');
    await tick();
    fireEvent.click(submitBtn());
    page.unmount();
    await answer(receipt('SUBMITTED'));
    expect(keys()).toEqual([KEY]);
  });

  // Here he is still on the form when he hears it, and goes by himself: no page was loaded since.
  it('"Already received", then another page and Back: the page is loaded again, not shown as it was before', async () => {
    const page = form();
    write(notes(), 'Closed Fridays');
    reply = receipt('SUBMITTED', true);
    fireEvent.click(submitBtn());
    await tick(0);
    expect(says(/^✓ Already received/)).toBe(true);
    expect(nav.hardReplace).not.toHaveBeenCalled();
    page.unmount();
    form();
    expect(nav.hardReplace.mock.calls).toEqual([[PATH, 'shut']]);
  });

  // Told here, it would be gone again with the page a moment later, and the copy with it.
  it('a page that is loaded again takes nothing off the phone: what goes is told by the page that comes', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ ...mirrorCopy(customer, 'SALESMAN', NOW - DAY), notes: 'Closed Fridays' }));
    beginToCorrect();
    const since: Customer = { ...customer, contactPerson: 'Omar' };
    savedSinceLoad.set('c1', 'his last send');
    const before = { ...window.localStorage };
    const old = form('SALESMAN', since, { notWaiting: 'e9' });
    expect(nav.hardReplace).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('pagehide'));
    await tick(5_000);
    old.unmount();
    expect({ ...window.localStorage }).toEqual(before);

    savedSinceLoad.clear(); // The new document.
    form('SALESMAN', since, { notWaiting: 'e9' });
    expect(says(/^Your correction was removed from this phone/)).toBe(true);
    expect(says(/^Your offline draft is older than the latest server changes\..* had changed: Notes\.$/)).toBe(true);
    expect(keys()).toEqual([]);
  });

  it('…nor the old work of another customer: he could not read whose it was', () => {
    const other = 'nmwc:draft:u1:c5';
    window.localStorage.setItem(
      other,
      JSON.stringify({ ...mirrorCopy({ ...customer, id: 'c5', legalName: 'Corner Shop' }, 'SALESMAN', NOW - 8 * DAY), notes: 'Two doors from the mosque' })
    );
    savedSinceLoad.set('c1', 'his last send');
    nav.hardReplace.mockImplementation((url: string) => setPageLoad({ url, waitsFor: null }));
    const old = render(<OldWorkRemoved userId="u1">{formOf()}</OldWorkRemoved>);
    expect(nav.hardReplace).toHaveBeenCalledTimes(1);
    expect(says('Removed from this phone')).toBe(false);
    expect(keys()).toEqual([other]);
    old.unmount();

    savedSinceLoad.clear(); // The new document.
    setPageLoad(null);
    render(<OldWorkRemoved userId="u1">{formOf()}</OldWorkRemoved>);
    expect(screen.getByRole('listitem').textContent).toBe('“Corner Shop”: Notes (last changed 8 days ago)');
    expect(keys()).toEqual([]);
  });

  it('while it is shut for its page it says why, outside the form that is drawn pale', async () => {
    savedSinceLoad.set('c1', 'his last send');
    form();
    act(() => setPageLoad({ url: PATH, waitsFor: 'send' }));
    const line = screen.getByText('What you sent is still on its way. The page opens when it has its answer.');
    expect(line.closest('fieldset')).toBeNull();
    expect(line.closest('[role=status]')).toHaveClass('sticky');
    expect(document.querySelector('fieldset')).toHaveClass('form-opening');
  });

  // "Nothing to send again", above this form. The page after it can wait for a photo of another
  // customer, and what he typed meanwhile was kept nowhere.
  it('while the app takes him to another page the form takes nothing more', async () => {
    form('SALESMAN', customer, returned());
    expect(notes()).toBeEnabled();
    act(() => setPageLoad({ url: '/customers/c1/edit', waitsFor: 'photo' }));
    expect(notes()).toBeDisabled();
    expect(document.querySelector('fieldset')).toHaveClass('form-opening');
    // The button that did it is gone with the answer: the form says why it is shut.
    expect(screen.getByText('A photo is still going up. The page opens when it is in.').closest('[role=status]')).toHaveClass('sticky');
    act(() => setPageLoad(null));
    expect(notes(), 'given up: it is open, and silent').toBeEnabled();
    expect(says(/^A photo is still going up/)).toBe(false);
  });

  it('…nor a GPS point that was being measured: it would be lost', async () => {
    form('SALESMAN', customer, returned());
    fireEvent.click(screen.getByRole('button', { name: 'Recapture GPS' }));
    act(() => setPageLoad({ url: '/customers/c1/edit', waitsFor: 'photo' }));
    await act(async () => {
      gps[0]!.ok({ coords: { latitude: 24, longitude: 59, accuracy: 3 } } as GeolocationPosition);
    });
    expect(screen.queryByText('24.000000, 59.000000')).toBeNull();
    expect(screen.getByText('23.500000, 58.300000')).toBeTruthy();
  });

  it('when his Submit has arrived it is said beside that, and not a second time', async () => {
    reply = receipt('SUBMITTED');
    nav.hardReplace.mockImplementation((url: string) => setPageLoad({ url, waitsFor: 'photo' }));
    form();
    write(notes(), 'Closed Fridays');
    fireEvent.click(submitBtn());
    await tick(0);
    expect(says('✓ Submitted for approval. It arrived — nothing more to do.')).toBe(true);
    expect(screen.getAllByText('A photo is still going up. The page opens when it is in.')).toHaveLength(1);
  });

  it('renewed papers of this customer that arrived are no change of his details: the form opens', () => {
    savedSinceLoad.set('papers:c1', 'his last send');
    form();
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(notes()).toBeEnabled();
  });
});

// Back shows this page with the value of before, and the copy starts from the one he had answered to:
// "older than the latest server changes", and his change was gone.
describe('a value was changed on file while he worked, and he has gone to another page since', () => {
  const refusedAsStale = async () => {
    const page = form();
    write(contact(), 'Omar');
    reply = {
      ok: false,
      code: 'STALE_FIELDS',
      message: 'Some details changed after you opened this form.',
      fields: { 'customer.contactPerson': 'Changed after you opened this form.' },
      current: { 'customer.contactPerson': 'By a Manager' },
    };
    fireEvent.click(submitBtn());
    await tick(0);
    return page;
  };

  it('"Keep mine", then Back: the page is loaded again, and his change is in it', async () => {
    const page = await refusedAsStale();
    await tapLate('Keep mine');
    await tick();
    page.unmount();
    form().unmount();
    expect(nav.hardReplace).toHaveBeenCalledTimes(1);
    expect(stored()).toMatchObject({ contactPerson: 'Omar' });
    savedSinceLoad.clear(); // The new document.
    form('SALESMAN', { ...customer, contactPerson: 'By a Manager' });
    expect(contact()).toHaveValue('Omar');
    expect(says(/^Your offline draft is older/)).toBe(false);
  });

  it('…with the question still open, Back shows his change as it was: the page needs no loading', async () => {
    (await refusedAsStale()).unmount();
    form();
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(contact()).toHaveValue('Omar');
  });
});

// Back shows the page as it was first drawn, and a photo goes straight on the customer: its box was
// empty, the photo "missing" and Submit shut. He took it again.
describe('the photos that he took on this form are in their boxes after Back', () => {
  const bare: Customer = { ...customer, crPhotoId: null, branches: [branch('b1', { shopPhotoId: null, signboardPhotoId: null })] };
  const shows = (kind: string) => screen.getByTestId(`slot-${kind}`).getAttribute('data-shows');
  const slot = (kind: string) => slots.get(kind) as SlotProps;
  const gets = (kind: string, id: string | null) => act(() => slot(kind).onChange!(id === null ? null : { attachmentId: id }));
  const open = (c = bare) => {
    const view = form('SALESMAN', c, { gate: 'FULL' });
    write(notes(), 'Closed Fridays');
    write(screen.getByLabelText('Address *'), 'Way 2, Ruwi');
    return view;
  };
  const missing = () => screen.queryByText(/^Cannot submit yet/)?.parentElement?.textContent ?? '';

  it('each in its own, nothing is missing that is there, and no page is loaded', () => {
    const page = open();
    expect(missing()).toMatch(/CR document photo.*Branch 1 shop photo.*Branch 1 signboard photo/);
    gets('CR', 'att-cr');
    gets('SHOP', 'att-shop');
    gets('SIGNBOARD', 'att-sign');
    page.unmount();
    open();
    expect(['CR', 'SHOP', 'SIGNBOARD'].map(shows)).toEqual(['att-cr', 'att-shop', 'att-sign']);
    expect(missing()).not.toMatch(/photo/);
    expect(nav.hardReplace).not.toHaveBeenCalled();
  });

  it('one that got on after he had left the form', () => {
    const c = { ...bare, id: 'c2', branches: [{ ...bare.branches[0]!, id: 'b2' }] };
    const page = open(c);
    const left = slot('SHOP');
    page.unmount();
    act(() => left.onChange!({ attachmentId: 'att-late' }));
    open(c);
    expect(shows('SHOP')).toBe('att-late');
    expect(missing()).not.toMatch(/shop photo/);
  });

  // The two pictures of a shop side by side: one noted under the place of the other showed the wrong one.
  it('the signboard has a place of its own: taken alone, the shop front is still missing after Back', () => {
    const c = { ...bare, id: 'c5', branches: [{ ...bare.branches[0]!, id: 'b5' }] };
    const page = open(c);
    gets('SIGNBOARD', 'att-sign');
    page.unmount();
    open(c);
    expect(['SHOP', 'SIGNBOARD'].map(shows)).toEqual(['empty', 'att-sign']);
    expect(missing()).toMatch(/shop photo/);
    expect(missing()).not.toMatch(/signboard/);
  });

  // It was called missing in this tab from then on, though the customer still had it.
  it('one that he took off without an answer: the next page shows what the server has', () => {
    const KINDS = ['CR', 'SHOP', 'SIGNBOARD'];
    const shop = { ...bare.branches[0]!, id: 'b4', shopPhotoId: 'att-old', signboardPhotoId: 'att-sign' };
    const c = { ...bare, id: 'c4', crPhotoId: 'att-cr', branches: [shop] };
    const page = open(c);
    for (const kind of KINDS) act(() => slot(kind).onChange!(null, false));
    page.unmount();
    const again = open(c);
    expect(KINDS.map(shows), 'it was not removed').toEqual(['att-cr', 'att-old', 'att-sign']);
    again.unmount();
    open({ ...c, crPhotoId: null, branches: [{ ...shop, shopPhotoId: null, signboardPhotoId: null }] });
    expect(KINDS.map(shows), 'it was').toEqual(['empty', 'empty', 'empty']);
  });

  it('one that he took off is not there again; and one that somebody else has put there since is what the page shows', () => {
    const c = { ...bare, id: 'c3', branches: [{ ...bare.branches[0]!, id: 'b3', shopPhotoId: 'att-old' }] };
    const page = open(c);
    gets('SHOP', null);
    page.unmount();
    const again = open(c);
    expect(shows('SHOP')).toBe('empty');
    expect(missing()).toMatch(/shop photo/);
    again.unmount();
    open({ ...c, branches: [{ ...c.branches[0]!, shopPhotoId: 'att-of-a-manager' }] });
    expect(shows('SHOP')).toBe('att-of-a-manager');
  });
});

// He types on day 0 and taps Save draft on day 6. No page shows him the server's draft, and on
// day 8 the phone's copy, his only way back to it, was gone.
describe('Save draft begins the seven days anew', () => {
  const typeOnDay0 = async () => {
    const visit = form();
    write(notes(), 'Closed Fridays');
    await tick();
    visit.unmount();
  };
  const onDay = (n: number) => vi.setSystemTime(NOW + n * DAY);
  const saveDraft = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await tick(0);
  };

  it('saved on day 6: it is there on day 12, and told and removed on day 14', async () => {
    await typeOnDay0();
    onDay(6);
    reply = receipt('DRAFT');
    const saved = form();
    await saveDraft();
    expect(says('✓ Draft saved. It stays on this phone for 7 days, or until you submit.')).toBe(true);
    saved.unmount();
    onDay(12);
    const later = form();
    expect(notes()).toHaveValue('Closed Fridays');
    expect(within(banner()!).getByText('Saved on this phone 6 days ago. It changes: Notes.')).toBeTruthy();
    // Opening it does not make it younger.
    await tick(5_000);
    later.unmount();
    onDay(14);
    form();
    expect(says(/^An unsent draft saved on this phone 8 days ago was removed: drafts are kept for 7 days\./)).toBe(true);
    expect(keys()).toEqual([]);
  });

  it('the answer comes after he has left the form: the same', async () => {
    await typeOnDay0();
    onDay(6);
    const answer = holdTheAnswer();
    const saved = form();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    saved.unmount();
    expect(stored()!.savedAt).toBeLessThan(NOW + DAY);
    await answer(receipt('DRAFT'));
    expect(stored()!.savedAt).toBeGreaterThanOrEqual(NOW + 6 * DAY);
    expect(stored()).toMatchObject({ notes: 'Closed Fridays' });
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(lateArrival(), 'no page shows such a draft').toBe(false);
    // Nothing arrived that the page of before would not show: Back opens the form.
    form();
    expect(notes()).toBeEnabled();
  });

  it('no answer: it is as old as his last change', async () => {
    await typeOnDay0();
    const { savedAt } = stored()!;
    onDay(6);
    reply = null;
    const visit = form();
    await saveDraft();
    expect(says(/^No answer/)).toBe(true);
    visit.unmount();
    expect(stored()!.savedAt).toBe(savedAt);
  });
});

describe('finding 19 (code review 2026-11-10): a rough GPS point on the edit form, and the way back', () => {
  it('a rougher reading is asked about first; taken anyway, it comes back from the phone copy, held at submit — and "Go back to the saved location" undoes it', async () => {
    const visit = form();
    fireEvent.click(screen.getByRole('button', { name: 'Recapture GPS' }));
    await act(async () => {
      gps[0]!.ok({ coords: { latitude: 24, longitude: 59, accuracy: 150 } } as GeolocationPosition);
    });
    await tick(GPS_LISTEN_MS);
    // Not put over the ±5 m point on file without asking.
    expect(screen.getByText('23.500000, 58.300000')).toBeTruthy();
    expect(screen.getByText('The new reading is ±150 m, rougher than the saved location (±5 m).')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use the new reading (±150 m)' }));
    expect(screen.getByText('24.000000, 59.000000')).toBeTruthy();
    expect(submitBtn().getAttribute('title')).toContain('Branch 1 GPS within 100 m');
    await tick();
    visit.unmount();

    // Reopened: the point comes back from the copy, and is said as held at submit.
    form();
    expect(screen.getByText('24.000000, 59.000000')).toBeTruthy();
    expect(screen.getByText(gpsAccuracyAdvice(150, true)!)).toBeTruthy();
    expect(submitBtn().getAttribute('title')).toContain('Branch 1 GPS within 100 m');
    fireEvent.click(screen.getByRole('button', { name: 'Go back to the saved location (±5 m)' }));
    expect(screen.getByText('23.500000, 58.300000')).toBeTruthy();
    expect(submitBtn().getAttribute('title') ?? '').not.toContain('GPS within');

    fireEvent.change(notes(), { target: { value: 'Closed Fridays' } });
    fireEvent.click(submitBtn());
    await tick(0);
    // The saved location is not a change: nothing is sent for it.
    expect(sent[0]).toMatchObject({ customer: { notes: 'Closed Fridays' }, branches: [] });
  });
});
