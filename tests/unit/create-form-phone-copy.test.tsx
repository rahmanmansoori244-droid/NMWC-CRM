/**
 * Code review 2026-11-10, finding 4 — the new-customer form's copy on the phone.
 *
 * A credit request needs seven or more camera shots. If the page reloaded before
 * it was sent — Android discarding the tab while the camera is open, a pull down
 * at the top of the page, the Back gesture, a mis-tap on the bottom bar — the
 * form came back with its typed text only: shops, GPS points and every photo had
 * to be done again. After the first Save draft the copy was switched off for
 * good, so everything after that tap was lost too.
 *
 * Now, through the real form (jsdom). The photo slot and the GPS button are
 * passive stand-ins: like the real ones they show the photo or point they were
 * MOUNTED with, so a restore that did not remount them would show nothing, and
 * the test drives their onChange / onBusyChange / onCapture by hand.
 *   - the copy holds the boxes, each shop, each GPS point and the id of every
 *     photo, and a reload puts all of it back: the request saved after a reload
 *     is the one that would have been saved before it;
 *   - it is written at once when a photo or a point is in, and when the page is
 *     hidden, goes, or the form unmounts;
 *   - after Save draft the form goes on keeping what is added, under the saved
 *     request's own key, and puts it back only over the version it was added to;
 *   - never on open; never another salesman's or another request's; gone after a
 *     submit, a withdraw and Sign out; kept seven days;
 *   - leaving with unsent work asks first;
 *   - the form shows the request that the address names, as it was last saved: Next draws
 *     a page again as it was first drawn, on Back and from the side menu;
 *   - an answer that comes after he has left the form moves no page, and what went with a
 *     send that nobody heard of is told apart from what he added after it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CLOCK_AND_FRAMES, LATE_MS } from '../support/late-button';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

/** Next's useSearchParams: it changes when the router's state is drawn, after the address itself. */
const router = vi.hoisted(() => ({ drawn: '', tell: new Set<() => void>() }));
vi.mock('next/navigation', () => ({
  useSearchParams: () =>
    useSyncExternalStore(
      (changed) => {
        router.tell.add(changed);
        return () => router.tell.delete(changed);
      },
      () => router.drawn
    ),
}));

type SlotProps = {
  kind: string;
  initial?: { attachmentId: string } | null;
  onChange?: (p: { attachmentId: string } | null) => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
};
type Point = { lat: number; lng: number; accuracy?: number; capturedAt: Date; isManual?: boolean; manualReason?: string };
type GpsProps = { initial?: Point | null; onCapture: (g: Point) => void; disabled?: boolean };

const h = vi.hoisted(() => ({
  slots: new Map<string, unknown>(),
  points: new Map<string, unknown>(),
  n: 0,
}));
vi.mock('@/components/nmwc/PhotoCaptureSlot', () => ({
  PhotoCaptureSlot: (p: SlotProps) => {
    const id = useRef<string | null>(null);
    if (id.current === null) id.current = `slot-${++h.n}`;
    const mine = id.current;
    // What it was mounted with: the real slot reads `initial` once.
    const [shown] = useState(p.initial?.attachmentId ?? 'empty');
    h.slots.set(mine, p);
    useEffect(() => () => void h.slots.delete(mine), [mine]);
    return (
      <span data-testid="slot" data-kind={p.kind} data-id={mine} data-locked={p.disabled ? 'yes' : 'no'}>
        {shown}
      </span>
    );
  },
}));
vi.mock('@/components/nmwc/GpsCaptureButton', () => ({
  GpsCaptureButton: (p: GpsProps) => {
    const id = useRef<string | null>(null);
    if (id.current === null) id.current = `gps-${++h.n}`;
    const mine = id.current;
    const [shown] = useState(
      p.initial ? `${p.initial.lat}, ${p.initial.lng}${p.initial.isManual ? ` (manual: ${p.initial.manualReason})` : ''}` : 'no point'
    );
    h.points.set(mine, p);
    useEffect(() => () => void h.points.delete(mine), [mine]);
    return (
      <span data-testid="gps" data-id={mine}>
        {shown}
      </span>
    );
  },
}));
const nav = vi.hoisted(() => ({ hardReplace: vi.fn() }));
vi.mock('@/lib/navigate', () => nav);

import {
  CreateCustomerForm,
  DISCARDED_SEND_IN_DOUBT,
  SEND_CHECK_WAIT,
  type CreateFormInitial,
} from '@/app/(app)/customers/new/CreateCustomerForm';
import {
  announceRequestClosed,
  announceSignOut,
  clearDeviceDrafts,
  countDeviceDrafts,
  signedFormDraftKey,
} from '@/lib/device-drafts';
import { whenClear } from '@/lib/going-up';
import { LEAVE_FORM_LOST_QUESTION, LEAVE_NEW_CUSTOMER_QUESTION, NO_PULL_REFRESH_CLASS } from '@/lib/leave-guard';
import { OFFLINE_MESSAGE, PHOTO_UPLOADING_MESSAGE, UNCONFIRMED_MESSAGE } from '@/lib/submission';
import { setPageLoad } from '@/lib/page-load';
import { forgetLateArrival, lateArrival, onLateArrival, savedSinceLoad } from '@/lib/saved-since-load';
import * as photoQueue from '@/components/nmwc/photo-queue';

const NOW = new Date('2026-11-10T08:00:00.000Z').getTime();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NEW_KEY = 'nmwc:create:u1:new';
const keyOf = (editId: string) => `nmwc:create:u1:${editId}`;

type Sent = { url: string; method: string; body: Record<string, unknown> };
let sent: Sent[] = [];
let replies: Array<() => Promise<Response>> = [];
const answer = (body: unknown) => async () =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const noAnswer = async (): Promise<Response> => {
  throw new TypeError('Failed to fetch');
};
const saved = (editId: string, state = 'DRAFT', replayed = false) =>
  answer({ ok: true, data: { editId, state, submittedAt: null, replayed } });
const refused = () =>
  answer({ ok: false, code: 'VALIDATION_FAILED', message: 'x', fields: { 'customer.primaryPhone': 'Enter a valid Oman number.' } });
/** A reply that arrives only when the test lets it. */
let held: Array<() => void> = [];
const later = (reply: () => Promise<Response>) => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  held.push(release);
  replies.push(async () => {
    await gate;
    return reply();
  });
  return () => act(async () => release());
};

const channels = [{ id: 'ch1', key: 'retail', label: 'Retail', subChannels: [{ id: 'sc1', key: 'grocery', label: 'Grocery' }] }];

beforeEach(() => {
  vi.useFakeTimers(CLOCK_AND_FRAMES);
  vi.setSystemTime(NOW);
  sent = [];
  replies = [];
  held = [];
  h.slots.clear();
  h.points.clear();
  nav.hardReplace.mockReset();
  window.localStorage.clear();
  savedSinceLoad.clear();
  forgetLateArrival();
  setPageLoad(null);
  window.history.replaceState(null, '', '/customers/new');
  router.drawn = '';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    sent.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : {} });
    const next = replies.shift();
    if (!next) throw new Error(`no reply queued for ${url}`);
    return next();
  });
});
afterEach(async () => {
  cleanup();
  // A save without its answer holds back the next one of that request, in the next test too.
  held.forEach((release) => release());
  for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(0);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.className = '';
});

/* ── driving the form ── */

const tick = (ms = 600) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** Lets a send's continuation run without firing the half-second autosave. */
const settleUntil = async (done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
  expect(done()).toBe(true);
};
const type = (label: string | RegExp, value: string, nth = 0) =>
  fireEvent.change(screen.getAllByLabelText(label)[nth]!, { target: { value } });
const box = (label: string | RegExp, nth = 0) => screen.getAllByLabelText(label)[nth] as HTMLInputElement;

/** The mounted photo slots of a kind, in page order, with what each shows and its props. */
const slots = (kind: string) =>
  screen
    .getAllByTestId('slot')
    .filter((e) => e.getAttribute('data-kind') === kind)
    .map((e) => ({ shows: e.textContent, props: h.slots.get(e.getAttribute('data-id')!) as SlotProps }));
const shows = (kind: string) => slots(kind).map((s) => s.shows);
/** A photo taken in a slot: busy, attached with its id, done. */
const take = (slot: { props: SlotProps }, id: string) =>
  act(() => {
    slot.props.onBusyChange?.(true);
    slot.props.onChange?.({ attachmentId: id });
    slot.props.onBusyChange?.(false);
  });
const gps = () =>
  screen.getAllByTestId('gps').map((e) => ({ shows: e.textContent, props: h.points.get(e.getAttribute('data-id')!) as GpsProps }));
const capture = (nth: number, point: Omit<Point, 'capturedAt'> & { capturedAt?: Date }) =>
  act(() => {
    gps()[nth]!.props.onCapture({ capturedAt: new Date(NOW), ...point });
  });

const stored = (key = NEW_KEY) => {
  const raw = window.localStorage.getItem(key);
  return raw === null ? null : (JSON.parse(raw) as Record<string, unknown> & { savedAt: number });
};
/** The copy on the phone, as if it had last changed `ms` ago. */
const age = (ms: number, key = NEW_KEY) =>
  window.localStorage.setItem(key, JSON.stringify({ ...stored(key)!, savedAt: Date.now() - ms }));
const createKeys = () => Object.keys(window.localStorage).filter((k) => k.startsWith('nmwc:create:')).sort();

const renderNew = (user = 'u1') => render(<CreateCustomerForm channels={channels} initial={null} sessionUserId={user} />);
const saveDraft = () => fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
const untilSaved = () => settleUntil(() => screen.queryByText('✓ Draft saved. Finish and submit when ready.') !== null);
const untilNoAnswer = () => settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
/** The browser would ask before this page goes. */
const unloadIsHeld = () => {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};
const NEVER_SAVED = 'You have a new customer on this phone that was never saved';
/**
 * A never-saved copy that comes back holds the form until he says it is this
 * shop (review of finding 4): "Continue …" lets him on with it.
 */
const chooseContinue = () => fireEvent.click(screen.getByRole('button', { name: /^Continue / }));
/** A tap on a button that takes none in its first second (LateButton), once that is over. */
const tapLate = async (name: string) => {
  await tick(LATE_MS);
  fireEvent.click(screen.getByRole('button', { name }));
};
/**
 * A thumb that was tapping on the shut form and taps on. `ask` came to stand under it, and the
 * answer that throws the work away takes the place of `ask`: neither takes a tap in its first
 * second, and `kept` is there until both are over.
 */
const tapsOn = async (ask: string, yes: string, kept: () => unknown) => {
  const before = kept();
  const tap = (name: string) => act(() => screen.getByRole('button', { name }).click());
  for (const name of [ask, yes]) {
    for (let taps = 0; taps < 4; taps += 1) {
      tap(name);
      await tick(250);
    }
    tap(name);
    expect(screen.getByRole('button', { name })).toBeDisabled();
    expect(kept()).toEqual(before);
    await tick(LATE_MS - 1_000);
    tap(name);
  }
};
/** The never-saved form reopened over its copy, and continued. */
const reopenNew = (user = 'u1') => {
  const view = renderNew(user);
  chooseContinue();
  return view;
};
const restoredBanner = () =>
  screen.queryByText(/^Restored (the details you typed on this phone — shops|what you added on this phone after)/)?.parentElement ?? null;
/** What a send carried, without the id of that send. */
const payload = (s: Sent) => {
  const { submissionId: _id, ...rest } = s.body;
  return rest;
};

/** A cash request with everything in it: Submit is on offer. */
function fillCash() {
  type('Legal name *', 'Blue Sea Cafe');
  type('CR number *', '7654321');
  type('Primary phone *', '9123 4567');
  type('Contact person *', 'Said');
  fireEvent.change(box('Channel *'), { target: { value: 'ch1' } });
  fireEvent.change(box('Sub-channel *'), { target: { value: 'sc1' } });
  take(slots('CR')[0]!, 'att-cr');
  type('Address *', 'Way 1, Ruwi');
  capture(0, { lat: 23.5881, lng: 58.3829, accuracy: 9 });
  fireEvent.change(screen.getAllByLabelText('Day of visit *')[0]!, { target: { value: 'SUN' } });
  take(slots('SHOP')[0]!, 'att-shop');
  take(slots('SIGNBOARD')[0]!, 'att-sign');
}

/** A credit request for two shops: every kind of thing the form holds. */
async function fillACreditRequest() {
  type('Legal name *', 'Blue Sea Cafe');
  type('CR number *', '7654321');
  type('Primary phone *', '9123 4567');
  type('Contact person *', 'Said');
  type('Notes', 'Closed Fridays');
  fireEvent.click(screen.getByRole('radio', { name: 'Credit' }));
  type('E-mail *', 'accounts@bluesea.om');
  type('Requested credit limit (OMR) *', '500');
  type('Requested payment term (days) *', '30');
  take(slots('CR')[0]!, 'att-cr');
  // Two pages of the ID card, one of the tax card.
  take(slots('ID_CARD').at(-1)!, 'att-id1');
  take(slots('ID_CARD').at(-1)!, 'att-id2');
  take(slots('TAX_CARD').at(-1)!, 'att-tax');
  // The first shop.
  type('Address *', 'Way 1, Ruwi');
  capture(0, { lat: 23.5881, lng: 58.3829, accuracy: 9 });
  fireEvent.change(screen.getAllByLabelText('Day of visit *')[0]!, { target: { value: 'SUN' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Increase Coolers' })[0]!);
  take(slots('SHOP')[0]!, 'att-shop');
  take(slots('SIGNBOARD')[0]!, 'att-sign');
  take(slots('FREE')[1]!, 'att-extra'); // the SECOND "other" slot: kept by position
  // A second shop, its point typed in by hand.
  fireEvent.click(screen.getByRole('button', { name: '+ Add another branch' }));
  type('Branch name *', 'Seeb', 1);
  type('Address *', 'Way 2, Seeb', 1);
  capture(1, { lat: 23.67, lng: 58.19, isManual: true, manualReason: 'No fix inside the mall' });
  take(slots('SHOP')[1]!, 'att-shop2');
}

const draftOnFile = (over: Partial<CreateFormInitial> = {}): CreateFormInitial => ({
  editId: 'd7',
  version: 'v-on-file',
  state: 'DRAFT',
  decisionReason: null,
  pendingRole: null,
  customer: {
    legalName: 'Blue Sea Cafe',
    paymentTerms: 'CASH',
    crNumber: '7654321',
    channelId: 'ch1',
    subChannelId: 'sc1',
    primaryPhone: '+96891234567',
    altPhone: '',
    contactPerson: 'Said',
    contactRole: '',
    notes: '',
    crPhotoAttachmentId: 'att-cr',
    email: '',
  },
  credit: { requestedCreditLimit: null, requestedPaymentTermDays: null },
  guaranteeAttachmentIds: [],
  creditDocuments: { ID_CARD: [], MEMBERSHIP_CERT: [], VAT_CERT: [], TAX_CARD: [] },
  branches: [
    {
      branchName: 'Main',
      address: 'Way 1, Ruwi',
      areaDescription: '',
      gpsLat: 23.5,
      gpsLng: 58.3,
      gpsAccuracy: 5,
      gpsCapturedAt: '2026-11-09T08:00:00.000Z',
      gpsManualReason: null,
      dayOfVisit: 'SUN',
      openingHours: '',
      deliveryWindow: '',
      coolersCount: 0,
      standsCount: 0,
      emptyBottlesCount: 0,
      shopPhotoAttachmentId: 'att-shop',
      signboardPhotoAttachmentId: null,
      extraPhotoAttachmentIds: [],
    },
  ],
  ...over,
});
/** Its page as the server draws it now, in a new document. */
const renderSaved = (initial: CreateFormInitial = draftOnFile(), props: { signedFormOpen?: boolean } = {}) => {
  savedSinceLoad.clear();
  return render(<CreateCustomerForm channels={channels} initial={initial} sessionUserId="u1" {...props} />);
};
/** Complete: Submit is on offer. */
const completeDraft = (over: Partial<CreateFormInitial> = {}) =>
  draftOnFile({ branches: [{ ...draftOnFile().branches[0]!, signboardPhotoAttachmentId: 'att-sign' }], ...over });

/** Next draws the address as it is now. */
const drawRouter = () =>
  act(() => {
    router.drawn = window.location.search;
    router.tell.forEach((changed) => changed());
  });
/** The page at an address as Next shows it from memory: as it was first drawn, in the same document. */
const renderFromMemory = (at: string, initial: CreateFormInitial | null) => {
  window.history.pushState(null, '', at);
  router.drawn = window.location.search;
  return render(<CreateCustomerForm channels={channels} initial={initial} sessionUserId="u1" />);
};
const address = () => window.location.pathname + window.location.search;

/* ─────────────────────────────────────────────────────────────────────────── */

describe('4(a): a reload brings back the shops, the GPS points and the photos', () => {
  it('a never-saved credit request for two shops comes back whole, and saves as the same request', async () => {
    const before = renderNew();
    await fillACreditRequest();
    // What Save draft sends now (the server refuses it: nothing is saved, nothing to ask about later).
    replies.push(refused());
    saveDraft();
    await settleUntil(() => screen.queryByText('Enter a valid Oman number.') !== null);
    await tick();
    before.unmount(); // the tab is gone

    reopenNew(); // …and reopened
    // The boxes.
    expect(box('Legal name *')).toHaveValue('Blue Sea Cafe');
    expect(box('CR number *')).toHaveValue('7654321');
    expect(box('Primary phone *')).toHaveValue('9123 4567');
    expect(box('Notes')).toHaveValue('Closed Fridays');
    expect(screen.getByRole('radio', { name: 'Credit' })).toBeChecked();
    expect(box('E-mail *')).toHaveValue('accounts@bluesea.om');
    expect(box('Requested credit limit (OMR) *')).toHaveValue('500');
    // Both shops, each with its boxes.
    expect(screen.getAllByLabelText('Address *').map((e) => (e as HTMLInputElement).value)).toEqual(['Way 1, Ruwi', 'Way 2, Seeb']);
    expect(box('Branch name *', 1)).toHaveValue('Seeb');
    expect(screen.getAllByLabelText('Day of visit *')[0]).toHaveValue('SUN');
    expect(screen.getAllByRole('spinbutton', { name: 'Coolers' })[0]).toHaveValue('1');
    // Both points, the typed-in one with its reason — on chips that mounted with them.
    expect(gps().map((g) => g.shows)).toEqual(['23.5881, 58.3829', '23.67, 58.19 (manual: No fix inside the mall)']);
    // Every photo, on the slot it was taken in.
    expect(shows('CR')).toEqual(['att-cr']);
    expect(shows('ID_CARD')).toEqual(['att-id1', 'att-id2', 'empty']);
    expect(shows('TAX_CARD')).toEqual(['att-tax', 'empty']);
    expect(shows('VAT_CERT')).toEqual(['empty']);
    expect(shows('SHOP')).toEqual(['att-shop', 'att-shop2']);
    expect(shows('SIGNBOARD')).toEqual(['att-sign', 'empty']);
    expect(shows('FREE')).toEqual(['empty', 'att-extra', 'empty', 'empty']);

    // Said, with what the copy holds: CR 1 + documents 3 + shop 2 + signboard 1 + other 1 = 8.
    const banner = restoredBanner()!;
    expect(banner.getAttribute('role')).toBe('status');
    expect(
      within(banner).getByText('Restored the details you typed on this phone — shops, GPS points and photos included.')
    ).toBeTruthy();
    expect(
      within(banner).getByText('Saved on this phone just now: “Blue Sea Cafe” — 2 shops, 2 GPS points, 8 photos.')
    ).toBeTruthy();
    // The old words, which told him to do it all again, are gone.
    expect(screen.queryByText(/are not kept on the phone/)).toBeNull();

    // The request it saves is the one it would have saved before the reload.
    replies.push(saved('d7'));
    saveDraft();
    await settleUntil(() => sent.length === 2);
    expect(payload(sent[1]!)).toEqual(payload(sent[0]!));
    expect(sent[1]!.body).toMatchObject({
      customer: { crPhotoAttachmentId: 'att-cr' },
      creditDocuments: { ID_CARD: ['att-id1', 'att-id2'], TAX_CARD: ['att-tax'] },
      branches: [
        {
          gpsLat: 23.5881,
          gpsLng: 58.3829,
          gpsAccuracy: 9,
          shopPhotoAttachmentId: 'att-shop',
          signboardPhotoAttachmentId: 'att-sign',
          extraPhotoAttachmentIds: ['att-extra'],
        },
        { branchName: 'Seeb', gpsLat: 23.67, gpsManualReason: 'No fix inside the mall', shopPhotoAttachmentId: 'att-shop2' },
      ],
    });
  });

  it('the copy holds only ids for the photos — and nothing the form does not', async () => {
    renderNew();
    await fillACreditRequest();
    const copy = stored()!;
    expect(copy).toMatchObject({
      v: 2,
      legalName: 'Blue Sea Cafe',
      paymentTerms: 'CREDIT',
      crPhotoId: 'att-cr',
      creditDocs: { ID_CARD: ['att-id1', 'att-id2'], MEMBERSHIP_CERT: [], VAT_CERT: [], TAX_CARD: ['att-tax'] },
      unanswered: [],
    });
    expect((copy.branches as unknown[]).length).toBe(2);
    // A never-saved form's copy names no draft version.
    expect(copy).not.toHaveProperty('base');
    expect(JSON.stringify(copy)).not.toMatch(/blob:|data:image/);
    expect(countDeviceDrafts('u1')).toBe(1);
  });

  it('a second reload brings the same form back again', async () => {
    const first = renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    take(slots('SHOP')[0]!, 'att-shop');
    first.unmount();
    const second = reopenNew();
    expect(shows('SHOP')).toEqual(['att-shop']);
    await tick();
    second.unmount();
    reopenNew();
    expect(box('Legal name *')).toHaveValue('Blue Sea Cafe');
    expect(shows('SHOP')).toEqual(['att-shop']);
  });
});

describe('4(b): the copy is written when it matters, not half a second too late', () => {
  it('at once when a photo is in, and at once when a GPS point is in — with the text typed just before', () => {
    renderNew();
    type('Legal name *', 'Blue Sea Cafe'); // the half-second timer is armed, not fired
    expect(stored()).toBeNull();
    take(slots('SHOP')[0]!, 'att-shop');
    expect(stored()).toMatchObject({ legalName: 'Blue Sea Cafe' });
    expect((stored()!.branches as Array<{ shopPhotoId: string }>)[0]!.shopPhotoId).toBe('att-shop');

    type('Address *', 'Way 1, Ruwi');
    capture(0, { lat: 23.5881, lng: 58.3829, accuracy: 9 });
    expect((stored()!.branches as Array<{ address: string; gps: { lat: number } }>)[0]).toMatchObject({
      address: 'Way 1, Ruwi',
      gps: { lat: 23.5881, lng: 58.3829, accuracy: 9, capturedAt: new Date(NOW).toISOString() },
    });
  });

  it('a photo finished, then the tab gone within the half second: it is in the copy', () => {
    const view = renderNew();
    take(slots('CR')[0]!, 'att-cr');
    view.unmount();
    expect(stored()).toMatchObject({ crPhotoId: 'att-cr' });
    reopenNew();
    expect(shows('CR')).toEqual(['att-cr']);
  });

  it('text typed, then the form gone before the timer (a tap on a link): written as it unmounts', () => {
    const view = renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    expect(stored()).toBeNull();
    view.unmount();
    expect(stored()).toMatchObject({ legalName: 'Blue Sea Cafe' });
  });

  it('…and when the page is hidden (the camera opens, another app) or goes (a reload, Back)', () => {
    renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    // Becoming visible again writes nothing by itself.
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(stored()).toBeNull();
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(stored()).toMatchObject({ legalName: 'Blue Sea Cafe' });

    type('Legal name *', 'Blue Sea Cafe LLC');
    window.dispatchEvent(new Event('pagehide'));
    expect(stored()).toMatchObject({ legalName: 'Blue Sea Cafe LLC' });
  });

  it('typing alone is written after the half-second pause, as before', async () => {
    renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    await tick(499);
    expect(stored()).toBeNull();
    await tick(1);
    expect(stored()).toMatchObject({ legalName: 'Blue Sea Cafe', savedAt: NOW + 500 });
  });

  it('nothing is written for a form merely opened — blank, or on a saved draft', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const blank = renderNew();
    await tick(5_000);
    blank.unmount();
    renderSaved();
    await tick(5_000);
    window.dispatchEvent(new Event('pagehide'));
    expect(setItem).not.toHaveBeenCalled();
    expect(createKeys()).toEqual([]);
    expect(countDeviceDrafts('u1')).toBe(0);
  });

  it('a change undone leaves no copy', async () => {
    renderNew();
    take(slots('SHOP')[0]!, 'att-shop');
    expect(stored()).not.toBeNull();
    act(() => slots('SHOP')[0]!.props.onChange?.(null)); // Remove photo
    expect(stored()).toBeNull();
    type('Legal name *', 'Blue Sea Cafe');
    await tick();
    type('Legal name *', '  ');
    await tick();
    expect(stored()).toBeNull();
  });
});

describe('4(b): after Save draft the form goes on keeping what is added', () => {
  /** A never-saved form, typed and saved as d7. Returns the id that save carried. */
  const saveAsD7 = async () => {
    type('Legal name *', 'Blue Sea Cafe');
    take(slots('CR')[0]!, 'att-cr');
    replies.push(saved('d7'));
    saveDraft();
    await settleUntil(() => screen.queryByText('✓ Draft saved. Finish and submit when ready.') !== null);
    return sent[0]!.body.submissionId as string;
  };
  /** The draft as that save left it on the server, for the page that loads it. */
  const d7OnFile = (version: string, over: Partial<CreateFormInitial> = {}) =>
    draftOnFile({
      version,
      customer: { ...draftOnFile().customer, crNumber: '', channelId: '', subChannelId: '', primaryPhone: '', contactPerson: '' },
      branches: [
        {
          ...draftOnFile().branches[0]!,
          address: '',
          gpsLat: null,
          gpsLng: null,
          gpsAccuracy: null,
          gpsCapturedAt: null,
          dayOfVisit: null,
          shopPhotoAttachmentId: null,
        },
      ],
      ...over,
    });

  it('the never-saved copy goes; nothing is kept while nothing is added; a later photo is kept under the request\'s own key', async () => {
    renderNew();
    const id = await saveAsD7();
    expect(stored(NEW_KEY), 'the next new customer does not open on this shop').toBeNull();
    expect(createKeys()).toEqual([]);
    expect(window.location.search).toBe('?edit=d7');
    await tick(5_000);
    expect(createKeys(), 'saved, and nothing added since').toEqual([]);

    // The finding: everything after the first Save draft used to be lost on a reload.
    take(slots('SHOP')[0]!, 'att-shop');
    expect(createKeys()).toEqual([keyOf('d7')]);
    expect(stored(keyOf('d7'))).toMatchObject({ v: 2, legalName: 'Blue Sea Cafe', crPhotoId: 'att-cr', base: id });
    type('Contact person *', 'Said');
    await tick();
    expect(stored(keyOf('d7'))).toMatchObject({ contactPerson: 'Said', base: id });
    expect(stored(NEW_KEY)).toBeNull();
  });

  it('a reload of the saved draft puts back what was added after it, and says it is not on the server yet', async () => {
    const first = renderNew();
    const id = await saveAsD7();
    take(slots('SHOP')[0]!, 'att-shop');
    type('Contact person *', 'Said');
    capture(0, { lat: 23.5881, lng: 58.3829, accuracy: 9 });
    await tick();
    first.unmount();
    age(20 * MINUTE, keyOf('d7'));

    // The page loads the draft as the server has it: without the shop photo, contact and point.
    renderSaved(d7OnFile(id));
    expect(shows('SHOP')).toEqual(['att-shop']);
    expect(box('Contact person *')).toHaveValue('Said');
    expect(gps()[0]!.shows).toBe('23.5881, 58.3829');
    expect(shows('CR')).toEqual(['att-cr']);
    const banner = restoredBanner()!;
    expect(within(banner).getByText('Restored what you added on this phone after your last Save draft.')).toBeTruthy();
    expect(
      within(banner).getByText('Saved on this phone 20 minutes ago. It is not on the server yet — tap Save draft to keep it.')
    ).toBeTruthy();

    // Save draft sends it, to the same request; then nothing is left to keep.
    replies.push(saved('d7'));
    saveDraft();
    await settleUntil(() => sent.length === 2);
    expect(sent[1]!.body).toMatchObject({
      editId: 'd7',
      customer: { contactPerson: 'Said' },
      branches: [{ shopPhotoAttachmentId: 'att-shop', gpsLat: 23.5881 }],
    });
    await settleUntil(() => restoredBanner() === null);
    await tick();
    expect(createKeys()).toEqual([]);
  });

  it('on a request that was sent back to him his last save was a Submit, and it says so', async () => {
    const back = draftOnFile({ state: 'NEEDS_CORRECTION' });
    const page = renderSaved(back);
    type('Notes', 'Closed Fridays');
    page.unmount();
    renderSaved(back);
    expect(screen.getByText('Restored what you added on this phone after you sent this request.')).toBeTruthy();
    await tapLate('Discard these changes');
    expect(screen.getByText('Go back to the request as you sent it? What you added since will be lost.')).toBeTruthy();
  });

  it('a draft saved again since, from another phone or tab, is the truth: the copy is dropped, and said', async () => {
    const first = renderNew();
    await saveAsD7();
    take(slots('SHOP')[0]!, 'att-shop');
    first.unmount();

    renderSaved(d7OnFile('saved-from-the-other-phone', { customer: { ...d7OnFile('x').customer, notes: 'Typed on the other phone' } }));
    expect(shows('SHOP'), 'not put over the newer draft').toEqual(['empty']);
    expect(box('Notes')).toHaveValue('Typed on the other phone');
    expect(restoredBanner()).toBeNull();
    expect(
      screen.getByText(
        'What you had added on this phone was not restored, because this draft was saved again since (from another phone or tab). The form shows what is saved now — check it and add anything that is missing.'
      )
    ).toBeTruthy();
    expect(createKeys()).toEqual([]);
  });

  it('a Save draft of his own that got no answer but landed: the draft is still the one this copy grew on', async () => {
    const first = renderNew();
    const id = await saveAsD7();
    take(slots('SHOP')[0]!, 'att-shop');
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
    const lost = sent[1]!.body.submissionId as string;
    expect(stored(keyOf('d7'))).toMatchObject({ base: id, sent: [lost] });
    // He adds a signboard photo, and the tab reloads.
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    first.unmount();

    // It had landed: the draft's version is that send's id, and it holds the shop photo.
    renderSaved(d7OnFile(lost, { branches: [{ ...d7OnFile('x').branches[0]!, shopPhotoAttachmentId: 'att-shop' }] }));
    expect(shows('SIGNBOARD')).toEqual(['att-sign']);
    expect(restoredBanner()).not.toBeNull();
  });

  // Three of his sends were remembered. He read that the draft had been saved "from another phone
  // or tab", and what he had added since was gone.
  it('four Save drafts without an answer, and the first had landed: it is still his own save, and all he added since comes back', async () => {
    const page = renderSaved();
    for (const [i, note] of ['one', 'two', 'three', 'four'].entries()) {
      type('Notes', note);
      replies.push(noAnswer);
      saveDraft();
      await settleUntil(() => sent.length === i + 1);
      await untilNoAnswer();
      await tick();
    }
    page.unmount();
    const landed = sent[0]!.body.submissionId as string;
    renderSaved(draftOnFile({ version: landed, customer: { ...draftOnFile().customer, notes: 'one' } }));
    expect(screen.queryByText(/was not restored/)).toBeNull();
    expect(box('Notes')).toHaveValue('four');
  });

  it('…and one that did not land: the draft is still at the version before it', async () => {
    const first = renderNew();
    const id = await saveAsD7();
    take(slots('SHOP')[0]!, 'att-shop');
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
    first.unmount();
    renderSaved(d7OnFile(id));
    expect(shows('SHOP')).toEqual(['att-shop']);
  });

  it('a refused Save draft of a saved form is not kept as a version it might be', async () => {
    renderNew();
    const id = await saveAsD7();
    take(slots('SHOP')[0]!, 'att-shop');
    replies.push(refused());
    saveDraft();
    await settleUntil(() => screen.queryByText('Enter a valid Oman number.') !== null);
    expect(stored(keyOf('d7'))).toMatchObject({ base: id });
    expect(stored(keyOf('d7'))).not.toHaveProperty('sent');
  });

  it('typed while the save was on its way: kept under the request\'s key the moment the answer comes, never in the never-saved slot', async () => {
    renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    let reply!: (r: Response) => void;
    replies.push(() => new Promise<Response>((resolve) => (reply = resolve)));
    saveDraft();
    await settleUntil(() => sent.length === 1);
    // Open to his thumb too (toBeEnabled sees a fieldset that is not): the form is shut only
    // until what the phone kept is in it.
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(box('Notes')).toBeEnabled();
    expect(box('Notes').closest('fieldset')).not.toHaveClass('form-opening');
    expect(box('Notes').closest('fieldset')).not.toHaveAttribute('aria-busy');
    expect(gps()[0]!.props.disabled).toBe(false);
    type('Notes', 'Typed while saving'); // arms the half-second write
    await act(async () => {
      reply(await saved('d7')());
    });
    await settleUntil(() => screen.queryByRole('button', { name: 'Save draft' }) !== null && !box('Notes').disabled);
    await settleUntil(() => stored(keyOf('d7')) !== null);
    expect(stored(keyOf('d7'))).toMatchObject({ notes: 'Typed while saving', base: sent[0]!.body.submissionId });
    await tick(5_000);
    expect(stored(NEW_KEY)).toBeNull();
    expect(createKeys()).toEqual([keyOf('d7')]);
  });

  // The server keeps 99887766 as +96899887766. In a copy that differed in this alone, the request
  // was "not on the server yet", and a week later "removed from this phone".
  it('the same phone number written the short way is nothing he added: it does not come back, and leaves no copy', async () => {
    const first = renderSaved();
    type('Primary phone *', '9988 7766');
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
    first.unmount();
    expect(createKeys()).toEqual([keyOf('d7')]);

    // It had arrived.
    const { customer } = draftOnFile();
    renderSaved(draftOnFile({ version: sent[0]!.body.submissionId as string, customer: { ...customer, primaryPhone: '+96899887766' } }));
    expect(restoredBanner()).toBeNull();
    expect(createKeys()).toEqual([]);
    type('Primary phone *', '99887766');
    await tick();
    expect(createKeys()).toEqual([]);
    type('Primary phone *', '99887755');
    await tick();
    expect(stored(keyOf('d7'))).toMatchObject({ primaryPhone: '99887755' });
  });

  // Review of the repairs (2026-12-23). A box put back as the page opened on it was "nothing he
  // added": no copy, no word. But the request held what he had typed before.
  it.each([
    ['the number, typed the short way', 'Primary phone *', '99887755', '91234567', { primaryPhone: '+96899887755' }],
    ['the contact person', 'Contact person *', 'Salim', 'Said', { contactPerson: 'Salim' }],
  ])('put back as it was after a save that got no answer but had arrived: %s comes back with him', async (_what, label, wrong, right, arrived) => {
    const first = renderSaved();
    type(label, wrong);
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
    type(label, right);
    await tick();
    first.unmount();
    expect(createKeys()).toEqual([keyOf('d7')]);

    const { customer } = draftOnFile();
    renderSaved(draftOnFile({ version: sent[0]!.body.submissionId as string, customer: { ...customer, ...arrived } }));
    expect(box(label)).toHaveValue(right);
    expect(within(restoredBanner()!).getByText('Restored what you added on this phone after your last Save draft.')).toBeTruthy();
  });

  it('…and where that save had not arrived, nothing differs: the copy goes without a word', async () => {
    const first = renderSaved();
    type('Contact person *', 'Salim');
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
    type('Contact person *', 'Said');
    await tick();
    first.unmount();
    renderSaved();
    expect(box('Contact person *')).toHaveValue('Said');
    expect(restoredBanner()).toBeNull();
    expect(createKeys()).toEqual([]);
  });

  it('a copy that holds nothing the saved draft does not is removed without a word', () => {
    // As the form writes it: the draft's own boxes, nothing added.
    const first = renderSaved();
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    const copy = stored(keyOf('d7'))!;
    first.unmount();
    // …and the page now loads the draft WITH that photo (it was saved from this phone, the answer lost).
    window.localStorage.setItem(keyOf('d7'), JSON.stringify(copy));
    renderSaved(draftOnFile({ branches: [{ ...draftOnFile().branches[0]!, signboardPhotoAttachmentId: 'att-sign' }] }));
    expect(restoredBanner()).toBeNull();
    expect(screen.queryByText(/was not restored/)).toBeNull();
    expect(createKeys()).toEqual([]);
  });
});

describe('the restored copy can be given up', () => {
  it('"Start a blank form": asks, then empties every box and slot and removes the copy', async () => {
    const first = renderNew();
    await fillACreditRequest();
    first.unmount();
    reopenNew();
    await tapLate('Start a blank form');
    expect(screen.getByText('Discard this unsent form? Its photos will have to be taken again.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(box('Legal name *')).toHaveValue('Blue Sea Cafe');
    expect(stored()).not.toBeNull();

    await tapLate('Start a blank form');
    await tapLate('Yes, start blank');
    expect(box('Legal name *')).toHaveValue('');
    expect(box('Notes')).toHaveValue('');
    expect(screen.getByRole('radio', { name: 'Cash' })).toBeChecked();
    expect(screen.getAllByLabelText('Address *')).toHaveLength(1);
    expect(box('Address *')).toHaveValue('');
    expect(gps().map((g) => g.shows)).toEqual(['no point']);
    expect(shows('CR')).toEqual(['empty']);
    expect(shows('SHOP')).toEqual(['empty']);
    expect(shows('FREE')).toEqual(['empty', 'empty']);
    expect(restoredBanner()).toBeNull();
    // Gone with that render, not half a second later — and it stays gone.
    expect(stored()).toBeNull();
    await tick(5_000);
    expect(createKeys()).toEqual([]);
    // The next shop's request carries nothing of the last one.
    type('Legal name *', 'Next Shop');
    replies.push(saved('d8'));
    saveDraft();
    await settleUntil(() => sent.length === 1);
    expect(sent[0]!.body).toMatchObject({ customer: { legalName: 'Next Shop', paymentTerms: 'CASH' }, creditDocuments: {} });
    expect(JSON.stringify(sent[0]!.body)).not.toMatch(/att-|Blue Sea|Seeb|23\.5881/);
  });

  it('"Discard these changes": the form goes back to the draft as it was last saved', async () => {
    const first = renderSaved();
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    type('Notes', 'Added on the phone');
    capture(0, { lat: 24, lng: 59, accuracy: 3 });
    await tick();
    first.unmount();

    renderSaved();
    expect(shows('SIGNBOARD')).toEqual(['att-sign']);
    await tapLate('Discard these changes');
    expect(screen.getByText('Go back to the draft as it was last saved? What you added since will be lost.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep them' }));
    expect(box('Notes')).toHaveValue('Added on the phone');
    await tapLate('Discard these changes');
    await tapLate('Yes, discard');
    expect(box('Notes')).toHaveValue('');
    expect(shows('SIGNBOARD')).toEqual(['empty']);
    expect(shows('SHOP')).toEqual(['att-shop']);
    expect(shows('CR')).toEqual(['att-cr']);
    expect(gps()[0]!.shows).toBe('23.5, 58.3');
    expect(restoredBanner()).toBeNull();
    expect(createKeys()).toEqual([]);
    await tick(5_000);
    expect(createKeys()).toEqual([]);
  });

  // The banner comes up as the form opens, where he may be tapping, and "Yes, discard" meets the
  // lower edge of the button that asked.
  it('a thumb still tapping as the form opens discards nothing: each of the two takes no tap in its first second', async () => {
    const first = renderSaved();
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    first.unmount();
    renderSaved();
    await tapsOn('Discard these changes', 'Yes, discard', () => stored(keyOf('d7')));
    expect(shows('SIGNBOARD')).toEqual(['empty']);
    expect(createKeys()).toEqual([]);
  });

  // The banner moves the page down as the form opens. "Remove branch 1" then stands where the name
  // box of the second shop was, and it asks nothing.
  it('a thumb still tapping on the next shop does not remove the one above it: "Remove branch" takes no tap in its first second', async () => {
    const shop = draftOnFile().branches[0]!;
    const twoShops = draftOnFile({ branches: [shop, { ...shop, branchName: 'Seeb' }] });
    const first = renderSaved(twoShops);
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    first.unmount();
    renderSaved(twoShops);
    const tap = () => act(() => screen.getByRole('button', { name: 'Remove branch 1' }).click());
    tap();
    // From the frame that shows it: a slow phone shows it long after React has drawn it.
    await tick(1_000);
    tap();
    expect(shows('SIGNBOARD')).toEqual(['att-sign', 'empty']);
    await tick(LATE_MS - 1_000);
    tap();
    expect(shows('SIGNBOARD')).toEqual(['empty']);
    expect(box('Branch name *')).toHaveValue('Seeb');
  });

  // Shop 3 goes, the page moves, and "Remove branch 2" stands under the same finger.
  it('a second tap on "Remove branch" does not take the next shop too', async () => {
    const shop = draftOnFile().branches[0]!;
    renderSaved(draftOnFile({ branches: ['Main', 'Seeb', 'By mistake'].map((branchName) => ({ ...shop, branchName })) }));
    const names = () => screen.getAllByLabelText('Branch name *').map((e) => (e as HTMLInputElement).value);
    await tick(LATE_MS);
    const tap = (n: number) => act(() => screen.getByRole('button', { name: `Remove branch ${n}` }).click());
    tap(3);
    expect(names()).toEqual(['Main', 'Seeb']);
    await tick(300);
    tap(2);
    await tick(600);
    tap(2);
    expect(names()).toEqual(['Main', 'Seeb']);
    // Meant, it still goes.
    await tick(LATE_MS - 900);
    tap(2);
    expect(names()).toEqual(['Main']);
  });

  it('the way out is off while a photo is going up or a send is on its way', async () => {
    const first = renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    first.unmount();
    reopenNew();
    const out = () => screen.getByRole('button', { name: 'Start a blank form' });
    await tick(LATE_MS);
    expect(out()).toBeEnabled();
    act(() => slots('SHOP')[0]!.props.onBusyChange?.(true));
    expect(out()).toBeDisabled();
    act(() => slots('SHOP')[0]!.props.onBusyChange?.(false));
    expect(out()).toBeEnabled();

    let reply!: (r: Response) => void;
    replies.push(() => new Promise<Response>((resolve) => (reply = resolve)));
    saveDraft();
    await settleUntil(() => sent.length === 1);
    expect(out()).toBeDisabled();
    await act(async () => {
      reply(await refused()());
    });
  });

  it('the banner goes when he empties the form by hand, and with it the copy', async () => {
    const first = renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    first.unmount();
    reopenNew();
    expect(restoredBanner()).not.toBeNull();
    type('Legal name *', '');
    expect(restoredBanner()).toBeNull();
    await tick();
    expect(stored()).toBeNull();
  });
});

describe('4(e): never another salesman\'s copy, nor another request\'s', () => {
  it('a second salesman on the same phone gets a blank form, and the first one\'s copy is left alone', async () => {
    const first = renderNew('u1');
    type('Legal name *', 'Blue Sea Cafe');
    take(slots('SHOP')[0]!, 'att-shop');
    first.unmount();
    const his = window.localStorage.getItem(NEW_KEY);

    const other = renderNew('u2');
    expect(box('Legal name *')).toHaveValue('');
    expect(shows('SHOP')).toEqual(['empty']);
    expect(restoredBanner()).toBeNull();
    type('Legal name *', 'Typed by the second salesman');
    await tick();
    other.unmount();
    expect(window.localStorage.getItem(NEW_KEY), 'untouched').toBe(his);
    expect(JSON.parse(window.localStorage.getItem('nmwc:create:u2:new')!).legalName).toBe('Typed by the second salesman');

    // …and the first one still finds his own.
    reopenNew('u1');
    expect(box('Legal name *')).toHaveValue('Blue Sea Cafe');
    expect(shows('SHOP')).toEqual(['att-shop']);
  });

  it('what was added to one saved draft is not shown on another, nor on a new form — and the other way round', () => {
    const d7 = renderSaved();
    take(slots('SIGNBOARD')[0]!, 'att-sign-of-d7');
    d7.unmount();
    const fresh = renderNew();
    type('Legal name *', 'A never-saved form');
    fresh.unmount();
    expect(createKeys()).toEqual([keyOf('d7'), NEW_KEY].sort());

    const d8 = renderSaved(draftOnFile({ editId: 'd8' }));
    expect(shows('SIGNBOARD')).toEqual(['empty']);
    expect(box('Legal name *')).toHaveValue('Blue Sea Cafe');
    expect(restoredBanner()).toBeNull();
    d8.unmount();
    const again = reopenNew();
    expect(shows('SIGNBOARD')).toEqual(['empty']);
    expect(box('Legal name *')).toHaveValue('A never-saved form');
    again.unmount();
    // Both copies are still there, each for its own form.
    expect(createKeys()).toEqual([keyOf('d7'), NEW_KEY].sort());
    renderSaved();
    expect(shows('SIGNBOARD')).toEqual(['att-sign-of-d7']);
  });

  it('the banner of a never-saved form names the shop it holds, so the next shop\'s form is not filled with it unseen', async () => {
    const first = renderNew();
    type('Legal name *', 'Shop A');
    take(slots('SHOP')[0]!, 'att-shop-a');
    capture(0, { lat: 23.5881, lng: 58.3829, accuracy: 9 });
    first.unmount();
    age(2 * DAY);
    reopenNew();
    expect(
      within(restoredBanner()!).getByText('Saved on this phone 2 days ago: “Shop A” — 1 shop, 1 GPS point, 1 photo.')
    ).toBeTruthy();
    await tick(LATE_MS);
    expect(within(restoredBanner()!).getByRole('button', { name: 'Start a blank form' })).toBeEnabled();
    // A reminder to check, not a success: amber, not green.
    expect(restoredBanner()!.className).toMatch(/amber/);
    expect(restoredBanner()!.className).not.toMatch(/emerald/);
  });
});

/*
 * Review of finding 4 (code review 2026-11-10): the never-saved form has ONE slot
 * per salesman, and its copy carries the shop's GPS point and every photo id. A
 * salesman who left shop A unsaved and tapped New customer at shop B days later
 * found the form filled with A, its point and photos counted as present: typed
 * over with B's name and phones, it went out with A's point and photos, behind a
 * green banner only. Now the form is held until he says which shop it is.
 */
describe('review of finding 4: a never-saved copy is not used until he says it is this shop', () => {
  /** Shop A, complete enough to submit, left unsaved two days ago. */
  const leaveShopA = () => {
    const first = renderNew();
    type('Legal name *', 'Shop A');
    type('CR number *', '1111111');
    take(slots('CR')[0]!, 'att-cr-a');
    fireEvent.change(screen.getByLabelText('Channel *'), { target: { value: 'ch1' } });
    fireEvent.change(screen.getByLabelText('Sub-channel *'), { target: { value: 'sc1' } });
    type('Primary phone *', '9111 1111');
    type('Contact person *', 'Ali');
    type('Address *', 'Way 1, Ruwi');
    capture(0, { lat: 23.5881, lng: 58.3829, accuracy: 9 });
    fireEvent.change(screen.getAllByLabelText('Day of visit *')[0]!, { target: { value: 'SUN' } });
    take(slots('SHOP')[0]!, 'att-shop-a');
    take(slots('SIGNBOARD')[0]!, 'att-sign-a');
    // Complete: Submit is on offer before it is left.
    expect(screen.getByRole('button', { name: 'Submit for approval ▶' })).toBeEnabled();
    first.unmount();
    age(2 * DAY);
  };
  /** The question, when it is on screen (SubmitNoticeBox keeps an empty alert region of its own). */
  const held = () =>
    (screen.queryByRole('heading', { name: 'You have a new customer on this phone that was never saved' })?.closest('section') ??
      null) as HTMLElement | null;

  it('reopened, the form is held: nothing of it can be changed, saved or submitted, and it says which shop it holds and how old it is', async () => {
    leaveShopA();
    const copyBefore = window.localStorage.getItem(NEW_KEY);
    renderNew();
    const panel = held()!;
    expect(panel).not.toBeNull();
    expect(panel.className).toMatch(/amber/);
    expect(within(panel).getByText('You have a new customer on this phone that was never saved')).toBeTruthy();
    expect(within(panel).getByText('“Shop A” — 1 shop, 1 GPS point, 3 photos. Saved on this phone 2 days ago.')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Continue “Shop A” (saved 2 days ago)' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Start a new customer' })).toBeTruthy();
    // Not one box, photo slot, GPS button, Save draft or Submit is there to use.
    expect(screen.queryAllByLabelText('Legal name *')).toEqual([]);
    expect(screen.queryAllByTestId('slot')).toEqual([]);
    expect(screen.queryAllByTestId('gps')).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit for approval ▶' })).toBeNull();
    // Waiting on the question changes nothing on the phone and sends nothing.
    await tick(5_000);
    window.dispatchEvent(new Event('pagehide'));
    expect(window.localStorage.getItem(NEW_KEY)).toBe(copyBefore);
    expect(sent).toEqual([]);
  });

  it('"Continue": the form opens as it was left, and can then be submitted', async () => {
    leaveShopA();
    renderNew();
    fireEvent.click(screen.getByRole('button', { name: 'Continue “Shop A” (saved 2 days ago)' }));
    expect(held()).toBeNull();
    expect(box('Legal name *')).toHaveValue('Shop A');
    expect(shows('SHOP')).toEqual(['att-shop-a']);
    expect(gps()[0]!.shows).toBe('23.5881, 58.3829');
    const submitButton = screen.getByRole('button', { name: 'Submit for approval ▶' });
    expect(submitButton).toBeEnabled();
    replies.push(saved('e1', 'SUBMITTED'));
    fireEvent.click(submitButton);
    await settleUntil(() => sent.length === 1);
    expect(sent[0]!.body).toMatchObject({ isDraft: false, customer: { legalName: 'Shop A' } });
  });

  it('"Start a new customer": asks, then a blank form — and nothing of shop A goes with the next shop', async () => {
    leaveShopA();
    renderNew();
    await tapLate('Start a new customer');
    expect(
      screen.getByText('Discard “Shop A”? It was never saved: its photos and GPS point will have to be taken again.')
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Continue “Shop A” (saved 2 days ago)' })).toBeTruthy();
    expect(stored()).not.toBeNull();

    await tapLate('Start a new customer');
    await tapLate('Yes, discard it');
    expect(held()).toBeNull();
    expect(restoredBanner()).toBeNull();
    expect(box('Legal name *')).toHaveValue('');
    expect(gps().map((g) => g.shows)).toEqual(['no point']);
    expect(shows('CR')).toEqual(['empty']);
    expect(shows('SHOP')).toEqual(['empty']);
    expect(shows('SIGNBOARD')).toEqual(['empty']);
    expect(stored()).toBeNull();
    expect(screen.getByRole('button', { name: 'Submit for approval ▶' })).toBeDisabled();

    type('Legal name *', 'Shop B');
    replies.push(saved('d8'));
    saveDraft();
    await settleUntil(() => sent.length === 1);
    expect(sent[0]!.body).toMatchObject({ customer: { legalName: 'Shop B' } });
    expect(JSON.stringify(sent[0]!.body)).not.toMatch(/att-|Shop A|1111111|23\.5881/);
  });

  // On a slow phone the blank form stands there first and takes no tap, so he taps "Legal name"
  // again and again. The question comes up with its buttons where that box was, one after the
  // other: two of those taps threw the customer away.
  it('a thumb still tapping where the name box was answers neither question: each takes no tap in its first second', async () => {
    leaveShopA();
    renderNew();
    await tapsOn('Start a new customer', 'Yes, discard it', () => stored());
    expect(held()).toBeNull();
    expect(stored()).toBeNull();
  });

  it('asked on every reopen until he chooses; a form without a name is named as unsaved', () => {
    const first = renderNew();
    take(slots('SHOP')[0]!, 'att-shop');
    first.unmount();
    const again = renderNew();
    expect(screen.getByRole('button', { name: 'Continue the unsaved form (saved just now)' })).toBeTruthy();
    expect(within(held()!).getByText('“no name yet” — 1 shop, 0 GPS points, 1 photo. Saved on this phone just now.')).toBeTruthy();
    again.unmount();
    renderNew();
    expect(held()).not.toBeNull();
  });

  it('not asked over a blank form, another salesman\'s slot, or a saved draft (its copy is under its own key)', () => {
    const blank = renderNew();
    expect(held()).toBeNull();
    type('Legal name *', 'Shop A');
    blank.unmount();
    const other = renderNew('u2');
    expect(held()).toBeNull();
    other.unmount();
    const d7 = renderSaved();
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    d7.unmount();
    renderSaved();
    expect(held()).toBeNull();
    expect(shows('SIGNBOARD')).toEqual(['att-sign']);
  });

  it('the old text-only copy is held the same way: it carries the last shop\'s name and CR number', () => {
    window.localStorage.setItem(NEW_KEY, JSON.stringify({ legalName: 'Shop A', crNumber: '1111111', savedAt: NOW - DAY, unanswered: [] }));
    renderNew();
    expect(screen.getByRole('button', { name: 'Continue “Shop A” (saved 1 day ago)' })).toBeTruthy();
    expect(screen.queryAllByLabelText('Legal name *')).toEqual([]);
  });

  it('a send of it found already submitted (the reload check) is said, with the form locked — no question', async () => {
    const first = renderNew();
    type('Legal name *', 'Shop A');
    take(slots('SHOP')[0]!, 'att-shop');
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
    first.unmount();
    replies.push(answer({ ok: true, data: { editId: 'e1', state: 'SUBMITTED', submittedAt: '2026-11-10T07:42:00.000Z', replayed: true } }));
    renderNew();
    expect(held()).not.toBeNull();
    await settleUntil(() => screen.queryByText(/^Your last send arrived after all\./) !== null);
    expect(held()).toBeNull();
    expect(screen.getByRole('button', { name: 'Sent ✓' })).toBeTruthy();
  });

  it('a form with photos but no name yet says so', () => {
    const first = renderNew();
    take(slots('SHOP')[0]!, 'att-shop');
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    first.unmount();
    reopenNew();
    expect(
      within(restoredBanner()!).getByText('Saved on this phone just now: “no name yet” — 1 shop, 0 GPS points, 2 photos.')
    ).toBeTruthy();
  });
});

describe('4(e): the copy is cleared on a submit, a withdraw and Sign out — and nothing writes it back', () => {
  const complete = () =>
    draftOnFile({ branches: [{ ...draftOnFile().branches[0]!, signboardPhotoAttachmentId: 'att-sign' }] });

  it('Submit', async () => {
    renderSaved(complete());
    take(slots('FREE')[0]!, 'att-extra');
    expect(stored(keyOf('d7'))).not.toBeNull();
    replies.push(saved('d7', 'SUBMITTED'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
    await settleUntil(() => nav.hardReplace.mock.calls.length > 0);
    expect(nav.hardReplace).toHaveBeenCalledWith('/work');
    expect(createKeys()).toEqual([]);
    // The form is still on screen until Work loads: its boxes are off, and nothing brings the copy back.
    expect(box('Notes')).toBeDisabled();
    type('Notes', 'Typed while Work loads');
    window.dispatchEvent(new Event('pagehide'));
    await tick(5_000);
    expect(createKeys()).toEqual([]);
  });

  it('while Work is on its way after a withdraw the form takes nothing more: it would be kept nowhere', () => {
    renderSaved();
    act(() => {
      announceRequestClosed('d7');
      setPageLoad({ url: '/work', waitsFor: 'photo' });
    });
    expect(box('Notes')).toBeDisabled();
    expect(gps()[0]!.props.disabled).toBe(true);
    expect(document.querySelector('fieldset')).toHaveClass('form-opening');
    // "Withdrawn", and why Work is not there yet, went with the answer that drew the page anew.
    expect(screen.getByText('A photo is still going up. The page opens when it is in.').closest('[role=status]')).toHaveClass('sticky');
    act(() => setPageLoad({ url: '/work', waitsFor: null }));
    expect(screen.getByText('Opening the next page…')).toBeTruthy();
  });

  it('…and a link does not ask whether to leave: that what he entered comes back would not be true', () => {
    renderSaved();
    type('Notes', 'Closed Fridays');
    expect(unloadIsHeld()).toBe(true);
    act(() => {
      announceRequestClosed('d7');
      setPageLoad({ url: '/work', waitsFor: 'photo' });
    });
    expect(unloadIsHeld()).toBe(false);
  });

  it('a withdraw of this request (WithdrawRequest, beside the form)', async () => {
    renderSaved();
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    expect(stored(keyOf('d7'))).not.toBeNull();
    // Another request's withdraw is not this one's.
    act(() => announceRequestClosed('d8'));
    expect(stored(keyOf('d7'))).not.toBeNull();
    act(() => announceRequestClosed('d7'));
    expect(createKeys()).toEqual([]);
    take(slots('FREE')[0]!, 'att-extra');
    type('Notes', 'Typed while Work loads');
    await tick(5_000);
    expect(createKeys()).toEqual([]);
  });

  it('Sign out', async () => {
    const view = renderNew();
    take(slots('SHOP')[0]!, 'att-shop');
    expect(stored()).not.toBeNull();
    act(() => {
      announceSignOut();
      clearDeviceDrafts('u1');
    });
    expect(createKeys()).toEqual([]);
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    type('Legal name *', 'Typed while signing out');
    await tick(5_000);
    view.unmount();
    expect(createKeys()).toEqual([]);
  });

  it('a request in review keeps no copy: a leftover of it, and of its signed-application pages, is removed', () => {
    const signedKey = signedFormDraftKey('u1', 'd7');
    const leftover = () => {
      window.localStorage.setItem(keyOf('d7'), JSON.stringify({ v: 2, legalName: 'Old', branches: [], savedAt: NOW, base: 'x' }));
      window.localStorage.setItem(signedKey, JSON.stringify({ v: 1, savedAt: NOW, token: 't', ids: ['p1'] }));
    };
    leftover();
    const review = renderSaved(draftOnFile({ state: 'SUBMITTED', pendingRole: 'Sales Director' }));
    expect(createKeys()).toEqual([]);
    review.unmount();

    // At his signed-application step the pages he has added are kept (SignedFormUpload's).
    leftover();
    renderSaved(draftOnFile({ state: 'SUBMITTED', pendingRole: 'Signed application' }), { signedFormOpen: true });
    expect(createKeys()).toEqual([signedKey]);
  });

  // He sends the signed application, does not wait, comes back to the card and adds a page. Or it
  // got no answer, and he adds one. The page of the request took them off the phone without a word.
  describe('past the signed-application step it says what it takes off the phone of those pages', () => {
    const ADDED =
      'Pages that you had added to the signed application on this phone were not sent, and were removed: they cannot be sent with this request any more.';
    const CHANGED =
      'What you had changed in the pages of the signed application on this phone was not sent, and was removed: it cannot be sent with this request any more.';
    it.each([
      ['a page that is not on the request', ['p1', 'p2'], ['p1'], ADDED],
      ['one in the place of another', ['p2'], ['p1'], ADDED],
      ['one that he took off, and that had gone', ['p1'], ['p1', 'p2'], CHANGED],
      ['just the pages that are on it: they arrived, though the answer never came', ['p1', 'p2'], ['p1', 'p2'], null],
      ['none', null, ['p1'], null],
    ])('%s', (_what, onThePhone, onTheRequest, words) => {
      const key = signedFormDraftKey('u1', 'd7');
      if (onThePhone) window.localStorage.setItem(key, JSON.stringify({ v: 1, savedAt: NOW, token: 't', ids: onThePhone }));
      render(
        <CreateCustomerForm
          channels={channels}
          initial={draftOnFile({ state: 'SUBMITTED', pendingRole: 'Finance Manager' })}
          sessionUserId="u1"
          signedPageIds={onTheRequest}
        />
      );
      expect(screen.queryByText(/signed application on this phone/)?.textContent ?? null).toBe(words);
      expect(window.localStorage.getItem(key)).toBeNull();
    });
  });

  describe('a request that cannot be changed any more says what it takes off the phone', () => {
    const REMOVED =
      'This request cannot be changed here any more. What you had added to it on this phone is not in it, and was removed.';
    /** He adds a photo to his draft and leaves: the phone keeps it. Then the request opens as `initial`. */
    const addThenOpen = (initial: CreateFormInitial, props: { startedOnOtherRoute?: boolean } = {}) => {
      const draft = renderSaved();
      take(slots('SIGNBOARD')[0]!, 'att-sign');
      draft.unmount();
      expect(createKeys()).toEqual([keyOf('d7')]);
      return { open: () => render(<CreateCustomerForm channels={channels} initial={initial} sessionUserId="u1" {...props} />) };
    };

    it.each([
      ['in review: he had sent it from his other phone', { state: 'SUBMITTED', version: 'sent-from-the-other-phone' }, {}],
      ['withdrawn', { state: 'REJECTED' }, {}],
      ['on a route he has left', { state: 'NEEDS_CORRECTION' }, { startedOnOtherRoute: true }],
    ] as const)('%s', (_why, over, props) => {
      addThenOpen(draftOnFile(over), props).open();
      const said = screen.getByText(REMOVED);
      expect(said.getAttribute('role'), 'a screen reader says it').toBe('status');
      expect(said, 'no good news').toHaveClass('bg-amber-50');
      expect(createKeys()).toEqual([]);
    });

    it('however old it is, and only here: the page above has nothing left to tell', () => {
      const { open } = addThenOpen(draftOnFile({ state: 'SUBMITTED' }));
      age(9 * DAY, keyOf('d7'));
      open();
      expect(screen.getByText(REMOVED)).toBeTruthy();
      expect(screen.queryByText(/kept on the phone for 7 days/)).toBeNull();
      expect(createKeys()).toEqual([]);
    });

    it('nothing is said when his own Submit had arrived with it, though the answer never came', async () => {
      const complete = draftOnFile({ branches: [{ ...draftOnFile().branches[0]!, signboardPhotoAttachmentId: 'att-sign' }] });
      const draft = renderSaved(complete);
      // An e-mail he typed before he chose Cash is not sent: compared with the page, the copy differs.
      fireEvent.click(screen.getByRole('radio', { name: 'Credit' }));
      type('E-mail *', 'accounts@bluesea.om');
      fireEvent.click(screen.getByRole('radio', { name: 'Cash' }));
      take(slots('FREE')[0]!, 'att-extra');
      replies.push(noAnswer);
      fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
      await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
      draft.unmount();
      expect(createKeys()).toEqual([keyOf('d7')]);
      renderSaved({
        ...complete,
        state: 'SUBMITTED',
        version: sent[0]!.body.submissionId as string,
        branches: [{ ...complete.branches[0]!, extraPhotoAttachmentIds: ['att-extra'] }],
      });
      expect(screen.queryByText(REMOVED)).toBeNull();
      expect(createKeys()).toEqual([]);
    });

    describe('his own Submit had arrived, though the answer never came', () => {
      const complete = completeDraft();
      /** He submits his draft and sees no answer: that form, and the id of the send. */
      const submitUnanswered = async (fill: () => void = () => type('Notes', 'Sent with it')) => {
        const draft = renderSaved(complete);
        fill();
        replies.push(noAnswer);
        submit();
        await untilNoAnswer();
        return { draft, id: sent.at(-1)!.body.submissionId as string };
      };
      const inReview = (version: string, notes = 'Sent with it') =>
        renderSaved({ ...complete, state: 'SUBMITTED', version, customer: { ...complete.customer, notes } });
      const said = () => screen.queryByText(REMOVED) !== null;

      it('what he added after it is not in the request: he is told', async () => {
        const { draft, id } = await submitUnanswered();
        type('Contact role', 'Owner');
        await tick();
        draft.unmount();
        inReview(id);
        expect(said()).toBe(true);
        expect(createKeys()).toEqual([]);
      });

      it('…also when he had opened the form once more before it arrived', async () => {
        const { draft, id } = await submitUnanswered();
        type('Contact role', 'Owner');
        await tick();
        draft.unmount();
        const again = renderSaved(complete);
        type('Contact role', 'Owner, and his brother');
        await tick();
        again.unmount();
        expect(stored(keyOf('d7'))).toMatchObject({ sent: [id], lastSent: { id } });
        inReview(id);
        expect(said()).toBe(true);
      });

      it('nothing is said when he added nothing; nor when a Save draft after it was refused, which carried nothing new', async () => {
        const first = await submitUnanswered();
        first.draft.unmount();
        const quiet = inReview(first.id);
        expect(said()).toBe(false);
        expect(createKeys()).toEqual([]);
        quiet.unmount();

        // This copy differs from the page: an e-mail he typed before he chose Cash is not sent.
        const second = await submitUnanswered(() => {
          fireEvent.click(screen.getByRole('radio', { name: 'Credit' }));
          type('E-mail *', 'accounts@bluesea.om');
          fireEvent.click(screen.getByRole('radio', { name: 'Cash' }));
        });
        const LOCKED = 'This request is already submitted and in review.';
        replies.push(answer({ ok: false, code: 'EDIT_LOCKED', message: LOCKED }));
        saveDraft();
        await settleUntil(() => screen.queryByText(LOCKED) !== null);
        second.draft.unmount();
        inReview(second.id, '');
        expect(said()).toBe(false);
        expect(createKeys()).toEqual([]);
      });

      it('nor of a copy from the version before, which did not keep the form as it was sent: it could be untrue', async () => {
        const { draft, id } = await submitUnanswered();
        type('Contact role', 'Owner');
        await tick();
        draft.unmount();
        const { lastSent: _none, ...older } = stored(keyOf('d7'))!;
        window.localStorage.setItem(keyOf('d7'), JSON.stringify(older));
        inReview(id);
        expect(said()).toBe(false);
        expect(createKeys()).toEqual([]);
      });
    });

    it('nor of a copy that holds what the page shows, of one that cannot be read, or of none', () => {
      const { open } = addThenOpen(
        draftOnFile({ state: 'SUBMITTED', branches: [{ ...draftOnFile().branches[0]!, signboardPhotoAttachmentId: 'att-sign' }] })
      );
      const saysNothing = () => {
        const view = open();
        expect(screen.queryByText(REMOVED)).toBeNull();
        expect(createKeys()).toEqual([]);
        view.unmount();
      };
      saysNothing();
      for (const unreadable of ['{oops', JSON.stringify({ savedAt: NOW })]) {
        window.localStorage.setItem(keyOf('d7'), unreadable);
        saysNothing();
      }
      saysNothing();
    });
  });

  it('a request in review is open for what he can still do there: "Try again" of a photo that did not load', async () => {
    renderSaved(draftOnFile({ state: 'SUBMITTED', pendingRole: 'Supervisor' }));
    const starts = vi.fn();
    const photo = photoQueue.register(starts, () => {});
    try {
      act(() => photoQueue.request(photo));
      for (let i = 0; i < photoQueue.MAX_FAILURES; i += 1) {
        act(() => photoQueue.done(photo, false));
        await tick(photoQueue.PACE_MAX_MS);
      }
      const before = starts.mock.calls.length;
      const again = screen.getByRole('button', { name: 'Try again' });
      expect(again).toBeEnabled();
      act(() => again.click()); // not fireEvent, which goes through a disabled fieldset
      expect(starts.mock.calls.length).toBe(before + 1);
    } finally {
      photoQueue.resetPhotoQueueForTests();
    }
  });
});

describe('5(c) for this form: a copy is kept seven days from its last change', () => {
  const leave = () => {
    const view = renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    take(slots('SHOP')[0]!, 'att-shop');
    view.unmount();
  };

  const OLD = 'An unsent copy of this form saved on this phone 8 days ago was removed: unsent work is kept on the phone for 7 days.';

  it('an eight-day-old copy is removed, and said with the customer it was; the form opens blank', () => {
    leave();
    age(8 * DAY);
    renderNew();
    expect(box('Legal name *')).toHaveValue('');
    expect(shows('SHOP')).toEqual(['empty']);
    expect(restoredBanner()).toBeNull();
    expect(screen.getByText(`${OLD} It was “Blue Sea Cafe”, with 1 photo.`)).toBeTruthy();
    expect(createKeys()).toEqual([]);
  });

  it.each([
    [
      'its GPS point and photos',
      () => {
        type('Legal name *', 'Blue Sea Cafe');
        capture(0, { lat: 23.5881, lng: 58.3829, accuracy: 9 });
        take(slots('SHOP')[0]!, 'att-shop');
        take(slots('SIGNBOARD')[0]!, 'att-sign');
      },
      ' It was “Blue Sea Cafe”, with 1 GPS point and 2 photos.',
    ],
    ['its name alone', () => type('Legal name *', 'Blue Sea Cafe'), ' It was “Blue Sea Cafe”.'],
    ['two photos and no name', () => ['CR', 'SHOP'].forEach((kind) => take(slots(kind)[0]!, `att-${kind}`)), ' It had no name yet, with 2 photos.'],
    // Nothing in it says which shop it was: only that there was one.
    ['a note and no more', () => type('Notes', 'Closed Fridays'), ''],
  ])('what the line says of it: %s', (_what, fill, says) => {
    const view = renderNew();
    fill();
    view.unmount();
    age(8 * DAY);
    renderNew();
    expect(screen.getByText(`${OLD}${says}`)).toBeTruthy();
  });

  // It is not asked about any more (the check is for a copy that comes back), and it may have
  // arrived: entered again, the customer would be there twice.
  it('an old one whose send got no answer: he is told to look first', async () => {
    const LOOK = ' A send of it got no answer and may have arrived: look in Work and in Customers before you enter it again.';
    const view = renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
    view.unmount();
    age(8 * DAY);
    const again = renderNew();
    expect(screen.getByText(`${OLD} It was “Blue Sea Cafe”.${LOOK}`)).toBeTruthy();
    expect(sent).toHaveLength(1);
    again.unmount();

    // Also when he had emptied the boxes since.
    const empty = renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
    type('Legal name *', '');
    empty.unmount();
    age(8 * DAY);
    renderNew();
    expect(screen.getByText(`${OLD}${LOOK}`)).toBeTruthy();
  });

  it('the empty copy that the old form left goes without a word', () => {
    window.localStorage.setItem(NEW_KEY, JSON.stringify({ legalName: '  ', notes: '', savedAt: NOW - 8 * DAY, unanswered: [] }));
    renderNew();
    expect(screen.queryByText(/was removed/)).toBeNull();
    expect(createKeys()).toEqual([]);
  });

  it('so does one of a saved request whose last save had arrived, though the answer never came', async () => {
    const view = renderSaved();
    type('Notes', 'Closed Fridays');
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
    view.unmount();
    age(8 * DAY, keyOf('d7'));
    const { customer } = draftOnFile();
    renderSaved(draftOnFile({ version: sent[0]!.body.submissionId as string, customer: { ...customer, notes: 'Closed Fridays' } }));
    expect(screen.queryByText(/was removed/)).toBeNull();
    expect(createKeys()).toEqual([]);
  });

  it('six days: restored. Opening it does not make it younger; a change to it does', async () => {
    leave();
    age(6 * DAY);
    const savedAt = stored()!.savedAt;
    const again = reopenNew();
    expect(box('Legal name *')).toHaveValue('Blue Sea Cafe');
    await tick(5_000);
    window.dispatchEvent(new Event('pagehide'));
    expect(stored()!.savedAt, 're-opened, not changed').toBe(savedAt);
    again.unmount();
    expect(stored()!.savedAt).toBe(savedAt);

    reopenNew();
    type('Notes', 'Still working on it');
    await tick();
    expect(Date.now() - stored()!.savedAt).toBeLessThan(1_000);
  });

  it('an expired copy over a saved draft is removed the same way', () => {
    const first = renderSaved();
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    first.unmount();
    age(9 * DAY, keyOf('d7'));
    renderSaved();
    expect(shows('SIGNBOARD')).toEqual(['empty']);
    expect(screen.getByText(/saved on this phone 9 days ago was removed: unsent work is kept on the phone for 7 days\.$/)).toBeTruthy();
    expect(createKeys()).toEqual([]);
  });
});

describe('a send that got no answer, then a reload (item 22), with the whole form on the phone', () => {
  /** Typed, photographed, sent with no answer. Returns the id of that send. */
  const sendUnanswered = async () => {
    type('Legal name *', 'Blue Sea Cafe');
    take(slots('SHOP')[0]!, 'att-shop');
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
    return sent[0]!.body.submissionId as string;
  };
  const receipt = (data: unknown) => answer({ ok: true, data });

  it('it landed as a draft, and nothing was added since: the copy goes and the draft opens', async () => {
    const first = renderNew();
    const id = await sendUnanswered();
    expect(stored()).toMatchObject({ unanswered: [id], lastSent: { id } });
    first.unmount();

    replies.push(receipt({ editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true }));
    renderNew();
    expect(screen.getByText('Your last send got no answer — checking whether it arrived…')).toBeTruthy();
    await settleUntil(() => nav.hardReplace.mock.calls.length > 0);
    expect(sent[1]!.url).toBe(`/api/forms/customer-create?submissionId=${id}`);
    expect(nav.hardReplace).toHaveBeenCalledWith('/customers/new?edit=d9', 'shut');
    expect(createKeys(), 'the draft on the server holds everything').toEqual([]);
    await tick(5_000);
    expect(createKeys()).toEqual([]);
  });

  it('it landed as a draft, and he had added a photo since: the copy moves under the draft, as grown on that send', async () => {
    const first = renderNew();
    const id = await sendUnanswered();
    take(slots('SIGNBOARD')[0]!, 'att-sign'); // after the send that got no answer
    first.unmount();

    replies.push(receipt({ editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true }));
    const reloaded = renderNew();
    await settleUntil(() => nav.hardReplace.mock.calls.length > 0);
    expect(nav.hardReplace).toHaveBeenCalledWith('/customers/new?edit=d9', 'shut');
    expect(createKeys()).toEqual([keyOf('d9')]);
    expect(stored(keyOf('d9'))).toMatchObject({ legalName: 'Blue Sea Cafe', base: id, unanswered: [] });
    await tick(5_000);
    expect(stored(NEW_KEY), 'nothing refills the never-saved slot').toBeNull();
    reloaded.unmount();

    // The draft's page (it holds what that send carried) puts the signboard photo back.
    renderSaved(
      draftOnFile({
        editId: 'd9',
        version: id,
        customer: { ...draftOnFile().customer, crNumber: '', channelId: '', subChannelId: '', primaryPhone: '', contactPerson: '', crPhotoAttachmentId: null },
        branches: [{ ...draftOnFile().branches[0]!, address: '', gpsLat: null, gpsLng: null, gpsAccuracy: null, gpsCapturedAt: null, dayOfVisit: null }],
      })
    );
    expect(shows('SHOP')).toEqual(['att-shop']);
    expect(shows('SIGNBOARD')).toEqual(['att-sign']);
    expect(within(restoredBanner()!).getByText('Restored what you added on this phone after your last Save draft.')).toBeTruthy();
  });

  it('it did not land: the form is all there is, and it is all there', async () => {
    const first = renderNew();
    await sendUnanswered();
    first.unmount();
    replies.push(receipt(null));
    renderNew();
    await settleUntil(() => screen.queryByText(/checking whether it arrived/) === null);
    chooseContinue();
    expect(shows('SHOP')).toEqual(['att-shop']);
    expect(restoredBanner()).not.toBeNull();
    expect(screen.queryByText(/Your last send/)).toBeNull();
    await tick();
    expect(stored()).toMatchObject({ unanswered: [] });
  });

  it('no signal to ask: says the send may have arrived, in words that no longer tell him to take the photos again', async () => {
    const first = renderNew();
    const id = await sendUnanswered();
    first.unmount();
    replies.push(noAnswer);
    renderNew();
    await settleUntil(
      () =>
        screen.queryByText(
          'Your last send got no answer and may have arrived — when you have signal, check Work before you send this form again.'
        ) !== null
    );
    chooseContinue();
    expect(shows('SHOP')).toEqual(['att-shop']);
    expect(stored()).toMatchObject({ unanswered: [id] });
  });

  it('it had been submitted: the copy goes, the banner too, and the form is locked', async () => {
    const first = renderNew();
    await sendUnanswered();
    first.unmount();
    replies.push(receipt({ editId: 'e1', state: 'SUBMITTED', submittedAt: '2026-11-10T07:42:00.000Z', replayed: true }));
    renderNew();
    await settleUntil(() => screen.queryByText(/^Your last send arrived after all\. ✓ Already received at/) !== null);
    expect(restoredBanner()).toBeNull();
    expect(createKeys()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Sent ✓' })).toBeTruthy();
  });

  /** What he reads beside the button, and whether it is the red box. */
  const besideTheButton = () => {
    const bar = screen.getByRole('button', { name: 'Sent ✓' }).closest<HTMLElement>('.sticky')!;
    const red = within(bar).getByRole('alert').textContent;
    return { red: red || null, green: within(bar).getByRole('status').textContent || null };
  };
  const NOT_IN_IT =
    'Your last send arrived after all. What you added after it is not in the request, and this phone does not keep it: write it down now.';
  const submitted = { editId: 'e1', state: 'SUBMITTED', submittedAt: null, replayed: true };

  // The boxes are off: this page is the last place that shows him what he has to enter again. And he
  // was far down the form by then: at the top nobody read it, while the button said "Sent ✓".
  it('it had been submitted, and he had added a photo since: he is told that it is not in it, in red beside the button', async () => {
    const first = renderNew();
    await sendUnanswered();
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    first.unmount();
    replies.push(receipt(submitted));
    renderNew();
    await settleUntil(() => screen.queryByText(NOT_IN_IT) !== null);
    expect(besideTheButton()).toEqual({ red: NOT_IN_IT, green: null });
    expect(screen.queryByText(/checking whether/)).toBeNull();
    expect(shows('SIGNBOARD')).toEqual(['att-sign']);
    expect(box('Legal name *')).toHaveValue('Blue Sea Cafe');
    expect(box('Legal name *')).toBeDisabled();
    expect(createKeys()).toEqual([]);
  });

  it('…and with nothing added it is the good news, there too', async () => {
    const first = renderNew();
    await sendUnanswered();
    first.unmount();
    replies.push(receipt(submitted));
    renderNew();
    await settleUntil(() => screen.queryByRole('button', { name: 'Sent ✓' }) !== null);
    expect(besideTheButton()).toEqual({
      red: null,
      green: 'Your last send arrived after all. ✓ Already received — it is waiting for approval. Nothing more to do.',
    });
  });

  it('…he had withdrawn it since: that is no good news either', async () => {
    const first = renderNew();
    await sendUnanswered();
    first.unmount();
    replies.push(receipt({ ...submitted, state: 'REJECTED' }));
    renderNew();
    await settleUntil(() => screen.queryByRole('button', { name: 'Sent ✓' }) !== null);
    expect(besideTheButton()).toEqual({
      red: 'Your last send arrived after all. Already received, and rejected since — it was not applied.',
      green: null,
    });
  });

  describe('he goes on with the form while the app still asks about that send', () => {
    /** "Continue", and he works on. The answer comes when the test lets it. */
    const goOnMeanwhile = async (data: unknown) => {
      const first = renderNew();
      await sendUnanswered();
      first.unmount();
      const says = later(receipt(data));
      renderNew();
      await settleUntil(() => sent.length === 2);
      chooseContinue();
      return says;
    };
    const goingUp = (slot: { props: SlotProps }, up: boolean) => act(() => slot.props.onBusyChange?.(up));
    const isIn = (kind: string, id: string) =>
      act(() => {
        slots(kind)[0]!.props.onChange?.({ attachmentId: id });
        slots(kind)[0]!.props.onBusyChange?.(false);
      });

    it('it had been submitted, and a photo is going up when he hears it: he is told when the photo is in, and that it is not in the request', async () => {
      const says = await goOnMeanwhile(submitted);
      goingUp(slots('SIGNBOARD')[0]!, true);
      await says();
      await tick(5_000);
      expect(screen.queryByRole('button', { name: 'Sent ✓' }), 'not yet').toBeNull();
      expect(screen.getByText(`Your last send arrived after all. ${PHOTO_UPLOADING_MESSAGE}`)).toBeTruthy();
      isIn('SIGNBOARD', 'att-sign');
      await tick(300);
      expect(besideTheButton()).toEqual({ red: NOT_IN_IT, green: null });
    });

    it('it is a draft, and a photo is going up: its page comes when that is in, and has it', async () => {
      const says = await goOnMeanwhile({ editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true });
      goingUp(slots('SIGNBOARD')[0]!, true);
      await says();
      await tick(5_000);
      expect(nav.hardReplace, 'it would cut the photo off').not.toHaveBeenCalled();
      isIn('SIGNBOARD', 'att-sign');
      await tick(300);
      expect(nav.hardReplace.mock.calls).toEqual([['/customers/new?edit=d9', 'shut']]);
      expect(stored(keyOf('d9'))).toMatchObject({ branches: [{ signboardPhotoId: 'att-sign' }] });
      expect(stored(NEW_KEY)).toBeNull();
    });

    // On another page by then, the draft would come over what he does there.
    it('it is a draft, and he leaves the form while that photo is going up: nothing is opened, and all of it waits for the next form', async () => {
      const says = await goOnMeanwhile({ editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true });
      const photo = slots('SIGNBOARD')[0]!;
      goingUp(photo, true);
      await says();
      await tick(1_000);
      cleanup();
      const kept = stored(NEW_KEY);
      expect(kept).not.toBeNull();
      act(() => photo.props.onBusyChange?.(false));
      await tick(5_000);
      expect(nav.hardReplace).not.toHaveBeenCalled();
      expect(stored(NEW_KEY)).toEqual(kept);
      expect(stored(keyOf('d9'))).toBeNull();
    });

    it('…nor when he leaves it just as the photo is in', async () => {
      const says = await goOnMeanwhile({ editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true });
      goingUp(slots('SIGNBOARD')[0]!, true);
      await says();
      await tick(1_000);
      isIn('SIGNBOARD', 'att-sign');
      cleanup();
      await tick(5_000);
      expect(nav.hardReplace).not.toHaveBeenCalled();
      expect(stored(NEW_KEY)).toMatchObject({ branches: [{ signboardPhotoId: 'att-sign' }] });
    });

    // hardReplace waits by itself (lib/navigate.ts): a photo of another customer, no signal.
    it('it is a draft, and its page has to wait: he reads what became of his send, and why he is still here', async () => {
      nav.hardReplace.mockImplementation((url: string) => setPageLoad({ url, waitsFor: 'signal' }));
      const says = await goOnMeanwhile({ editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true });
      await says();
      await settleUntil(() => screen.queryByText('Your last send arrived after all: it is saved as a draft.') !== null);
      expect(screen.getByText('No signal. The page opens when there is signal again.')).toBeTruthy();
      expect(screen.queryAllByRole('textbox'), 'nothing typed here would be kept').toEqual([]);
      expect(screen.getAllByRole('button').map((b) => (b as HTMLButtonElement).disabled)).toEqual([true, true]);
      // He tapped a link meanwhile and is still here: he can open it himself.
      act(() => setPageLoad(null));
      fireEvent.click(screen.getByRole('button', { name: 'Open the draft' }));
      expect(nav.hardReplace.mock.calls).toEqual([['/customers/new?edit=d9', 'shut'], ['/customers/new?edit=d9', 'shut']]);
    });
  });

  // Submit, no answer; "Save draft" to be safe, none again. The first had arrived, and the second is
  // the same form: he was told that what he had added was not in the request.
  it.each([
    ['it had been submitted', 'SUBMITTED'],
    ['it is a draft', 'DRAFT'],
  ])('two sends without an answer and nothing added between them are one for him: %s', async (_what, state) => {
    const first = renderNew();
    fillCash();
    const [one, two] = state === 'SUBMITTED' ? [submit, saveDraft] : [saveDraft, submit];
    for (const send of [one, two]) {
      replies.push(noAnswer);
      send();
      await untilNoAnswer();
      await tick();
    }
    expect(sent.map((x) => x.body.submissionId)).toHaveLength(new Set(sent.map((x) => x.body.submissionId)).size);
    first.unmount();
    replies.push(receipt(null), receipt({ editId: 'd9', state, submittedAt: null, replayed: true }));
    renderNew();
    await settleUntil(() => nav.hardReplace.mock.calls.length + screen.queryAllByRole('button', { name: 'Sent ✓' }).length > 0);
    if (state === 'SUBMITTED') expect(besideTheButton().red).toBeNull();
    expect(createKeys(), 'nothing of his is left over').toEqual([]);
  });

  it('…but what he added between them is his: it went with the one that did not arrive, and he is told', async () => {
    const first = renderNew();
    fillCash();
    replies.push(noAnswer);
    submit();
    await untilNoAnswer();
    type('Notes', 'The bell is at the back');
    replies.push(noAnswer);
    submit();
    await settleUntil(() => sent.length === 2);
    await untilNoAnswer();
    await tick();
    first.unmount();
    replies.push(receipt(null), receipt(submitted));
    renderNew();
    await settleUntil(() => screen.queryByText(NOT_IN_IT) !== null);
  });

  it.each([
    ['with nothing changed', null],
    ['with a note, which he takes out again when he reads that', 'Ask for the brother'],
  ])('…nor is he told of anything when the second (%s) was refused, because the first had arrived', async (_what, note) => {
    const first = renderNew();
    fillCash();
    replies.push(noAnswer);
    submit();
    await untilNoAnswer();
    if (note) type('Notes', note);
    const REFUSED = 'This request already arrived at 10:42 — see Work. Anything you changed since was not sent.';
    replies.push(answer({ ok: false, code: 'REQUEST_ALREADY_SENT', message: REFUSED }));
    saveDraft();
    await settleUntil(() => screen.queryByText(REFUSED) !== null);
    expect(lateArrival(), 'Work, where it sends him, is drawn again').toBe(true);
    if (note) type('Notes', '');
    await tick();
    first.unmount();
    replies.push(receipt(submitted));
    renderNew();
    await settleUntil(() => screen.queryByRole('button', { name: 'Sent ✓' }) !== null);
    expect(besideTheButton().red).toBeNull();
  });

  // The new copy was written before the old one went: it did not fit, and nobody said so.
  describe('on a phone with no room left', () => {
    /** It takes so many letters more, and no more. */
    const roomFor = (more: number) => {
      const used = () => Object.keys(window.localStorage).reduce((n, k) => n + k.length + (window.localStorage.getItem(k)?.length ?? 0), 0);
      const limit = used() + more;
      const real = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
        if (used() - (this.getItem(k)?.length ?? -k.length) + v.length > limit) throw new DOMException('full', 'QuotaExceededError');
        real.call(this, k, v);
      });
    };
    const landsWithNoRoom = async (more: number) => {
      const first = renderNew();
      await sendUnanswered();
      take(slots('SIGNBOARD')[0]!, 'att-sign');
      first.unmount();
      roomFor(more);
      replies.push(receipt({ editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true }));
      renderNew();
    };

    it('what he added after a save that had arrived takes the place of the old copy', async () => {
      await landsWithNoRoom(60);
      await settleUntil(() => nav.hardReplace.mock.calls.length > 0);
      expect(createKeys()).toEqual([keyOf('d9')]);
      expect(stored(keyOf('d9'))).toMatchObject({ branches: [{ signboardPhotoId: 'att-sign' }] });
    });

    it('…and where it does not even fit then, he is told, and the page does not leave with it', async () => {
      await landsWithNoRoom(-5_000);
      await settleUntil(() => screen.queryByRole('button', { name: 'Sent ✓' }) !== null);
      expect(besideTheButton().red).toBe(`${NOT_IN_IT} ✓ Already saved. It is still a draft — submit it when ready.`);
      await tick();
      expect(nav.hardReplace).not.toHaveBeenCalled();
    });
  });

  it('it had been submitted, and was sent back to him since: what he added goes with him to that request', async () => {
    const first = renderNew();
    const id = await sendUnanswered();
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    first.unmount();
    replies.push(receipt({ editId: 'd9', state: 'NEEDS_CORRECTION', submittedAt: null, replayed: true }));
    renderNew();
    await settleUntil(() => nav.hardReplace.mock.calls.length > 0);
    expect(nav.hardReplace.mock.calls).toEqual([['/customers/new?edit=d9', 'shut']]);
    expect(createKeys()).toEqual([keyOf('d9')]);
    expect(stored(keyOf('d9'))).toMatchObject({ base: id, branches: [{ shopPhotoId: 'att-shop', signboardPhotoId: 'att-sign' }] });
  });

  // "When you have signal, check Work": the draft is there, without what he added after that send.
  describe('he looks in Work, as he is told to, and opens it from there', () => {
    const asSent = (version: string, over: Partial<CreateFormInitial> = {}) => draftOnFile({ editId: 'd9', version, ...over });

    it('what he added since is in it, and the next new customer is blank and asks nothing', async () => {
      const first = renderNew();
      const id = await sendUnanswered();
      take(slots('SIGNBOARD')[0]!, 'att-sign');
      first.unmount();
      const draft = renderSaved(asSent(id));
      expect(shows('SIGNBOARD')).toEqual(['att-sign']);
      expect(restoredBanner()).not.toBeNull();
      expect(createKeys()).toEqual([keyOf('d9')]);
      draft.unmount();
      renderNew();
      expect(screen.queryByText(NEVER_SAVED)).toBeNull();
      expect(box('Legal name *')).toHaveValue('');
      expect(sent).toHaveLength(1);
    });

    it('with nothing added it leaves the phone; another shop that was never saved does not', async () => {
      const first = renderNew();
      const id = await sendUnanswered();
      first.unmount();
      const draft = renderSaved(asSent(id));
      expect(restoredBanner()).toBeNull();
      expect(createKeys()).toEqual([]);
      draft.unmount();
      const next = renderNew();
      type('Legal name *', 'Next Shop');
      next.unmount();
      renderSaved(asSent(id));
      expect(stored(NEW_KEY)).toMatchObject({ legalName: 'Next Shop' });
    });

    it('it was sent back to him since: what he added is in it there as well', async () => {
      const first = renderNew();
      const id = await sendUnanswered();
      take(slots('SIGNBOARD')[0]!, 'att-sign');
      first.unmount();
      renderSaved(asSent(id, { state: 'NEEDS_CORRECTION' }));
      expect(shows('SIGNBOARD')).toEqual(['att-sign']);
      expect(createKeys()).toEqual([keyOf('d9')]);
    });

    // One of each: he had the two open in two tabs.
    it('…but not over what waits there already: he opened it before, and added to it', async () => {
      const first = renderNew();
      const id = await sendUnanswered();
      take(slots('SIGNBOARD')[0]!, 'att-sign');
      const other = window.localStorage.getItem(NEW_KEY)!;
      first.unmount();
      const draft = renderSaved(asSent(id));
      type('Notes', 'Added in Work');
      draft.unmount();
      window.localStorage.setItem(NEW_KEY, other);
      renderSaved(asSent(id));
      expect(box('Notes')).toHaveValue('Added in Work');
      expect(window.localStorage.getItem(NEW_KEY)).toBe(other);
    });

    // Nothing can be put into it there. The new-customer form asks about that send, and tells him.
    it('it is in review by now: what he added stays on the phone, for the next new customer to tell him', async () => {
      const first = renderNew();
      const id = await sendUnanswered();
      take(slots('SIGNBOARD')[0]!, 'att-sign');
      first.unmount();
      const copy = window.localStorage.getItem(NEW_KEY);
      renderSaved(asSent(id, { state: 'SUBMITTED' }));
      expect(window.localStorage.getItem(NEW_KEY)).toBe(copy);
      expect(createKeys()).toEqual([NEW_KEY]);
    });
  });

  // H2 (bug hunt round 1, finding 3) changed this: the send was kept, on the
  // phone too, and the next reload asked about it with the NEXT shop's form on
  // screen (tests below). A discard now forgets it, and says it may have arrived.
  it('"Start a blank form" forgets the discarded form’s send, and says it may have arrived', async () => {
    const first = renderNew();
    await sendUnanswered();
    first.unmount();
    replies.push(noAnswer);
    renderNew();
    await settleUntil(() => screen.queryByText(/may have arrived/) !== null);
    chooseContinue();
    await tapLate('Start a blank form');
    await tapLate('Yes, start blank');
    expect(box('Legal name *')).toHaveValue('');
    await tick();
    expect(stored(), 'nothing unsent, nothing to ask about: no copy').toBeNull();
    expect(screen.getByText(DISCARDED_SEND_IN_DOUBT)).toBeTruthy();
  });

  // Review of the hunt fixes: the discarded form's own "No answer ... Tap Try
  // again" notice stayed under the blank form, and its Try again sent the NEW
  // form, so its words ("you will see 'Already received'") were untrue.
  it('"Start a blank form" also takes away the discarded send’s "No answer" notice and its Try again', async () => {
    const first = renderNew();
    await sendUnanswered();
    first.unmount();
    replies.push(noAnswer);
    renderNew();
    await settleUntil(() => screen.queryByText(/may have arrived/) !== null);
    chooseContinue();
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByText(UNCONFIRMED_MESSAGE) !== null);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    await tapLate('Start a blank form');
    await tapLate('Yes, start blank');
    expect(box('Legal name *')).toHaveValue('');
    expect(screen.queryByText(UNCONFIRMED_MESSAGE)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByText(DISCARDED_SEND_IN_DOUBT)).toBeTruthy();
  });
});

/**
 * H2 (bug hunt round 1, finding 3). Shop A was saved on weak signal and got no
 * answer; the tab reloaded and held A ("Continue" or "Start a new customer")
 * while the reload check asked the server about A's send. "Start a new customer"
 * then kept A's unanswered send, and the check (answering late, or at the next
 * reload) took the NEW shop's form for it: a landed draft opened with shop B laid
 * over request A, so the next save sent B as request A; a landed submit locked
 * B's form as "arrived after all" and deleted B's copy.
 */
describe('H2: "Start a new customer" while a send of the old one is in doubt', () => {
  const sendUnanswered = async (name = 'Shop A') => {
    type('Legal name *', name);
    take(slots('SHOP')[0]!, 'att-shop-a');
    replies.push(noAnswer);
    saveDraft();
    await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
    return sent[0]!.body.submissionId as string;
  };
  const receipt = (data: unknown) => answer({ ok: true, data });

  it('the hold waits for the check: "Start a new customer" is off until it answers, and the landed draft opens as sent', async () => {
    const first = renderNew();
    const id = await sendUnanswered();
    first.unmount();

    const release = later(receipt({ editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true }));
    renderNew();
    await tick(LATE_MS); // Past its first second: the check alone holds it.
    expect(sent.at(-1)!.url).toBe(`/api/forms/customer-create?submissionId=${id}`);
    const start = screen.getByRole('button', { name: 'Start a new customer' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(screen.getByText(SEND_CHECK_WAIT)).toBeTruthy();
    fireEvent.click(start);
    expect(screen.queryByRole('button', { name: 'Yes, discard it' })).toBeNull();

    await release();
    await settleUntil(() => nav.hardReplace.mock.calls.length > 0);
    expect(nav.hardReplace).toHaveBeenCalledWith('/customers/new?edit=d9', 'shut');
    // Shop A as it was sent: nothing of another shop goes under its draft.
    expect(createKeys()).toEqual([]);
  });

  it('once the check has answered "no signal", he may start a new customer: shop B is never taken for A’s draft', async () => {
    const first = renderNew();
    await sendUnanswered();
    first.unmount();
    replies.push(noAnswer);
    const second = renderNew();
    await settleUntil(() => screen.queryByText(SEND_CHECK_WAIT) === null);
    await tapLate('Start a new customer');
    await tapLate('Yes, discard it');
    expect(screen.getByText(DISCARDED_SEND_IN_DOUBT)).toBeTruthy();
    type('Legal name *', 'Shop B');
    take(slots('SHOP')[0]!, 'att-shop-b');
    await tick();
    expect(stored()).toMatchObject({ legalName: 'Shop B', unanswered: [] });
    expect(stored()!.lastSent ?? null).toBeNull();
    second.unmount();

    // A had landed as a draft. The next reload, with signal, does not ask about it.
    const asked = sent.length;
    replies.push(receipt({ editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true }));
    renderNew();
    await tick();
    expect(sent.length, 'no receipt check for the discarded send').toBe(asked);
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(stored(keyOf('d9'))).toBeNull();
    chooseContinue();
    expect(box('Legal name *')).toHaveValue('Shop B');
    expect(shows('SHOP')).toEqual(['att-shop-b']);
  });

  it('…and if A had been submitted, shop B is not locked and its copy is not deleted', async () => {
    const first = renderNew();
    await sendUnanswered();
    first.unmount();
    replies.push(noAnswer);
    const second = renderNew();
    await settleUntil(() => screen.queryByText(SEND_CHECK_WAIT) === null);
    await tapLate('Start a new customer');
    await tapLate('Yes, discard it');
    type('Legal name *', 'Shop B');
    take(slots('SHOP')[0]!, 'att-shop-b');
    await tick();
    second.unmount();

    replies.push(receipt({ editId: 'e1', state: 'SUBMITTED', submittedAt: '2026-11-10T07:42:00.000Z', replayed: true }));
    renderNew();
    await tick();
    expect(screen.queryByText(/arrived after all/)).toBeNull();
    chooseContinue();
    expect(box('Legal name *')).toHaveValue('Shop B');
    expect(screen.queryByRole('button', { name: 'Sent ✓' })).toBeNull();
    expect(stored()).toMatchObject({ legalName: 'Shop B' });
  });

  it('a normal resend is unchanged: Try again on the same form keeps its send and its id', async () => {
    renderNew();
    const id = await sendUnanswered();
    expect(stored()).toMatchObject({ unanswered: [id], lastSent: { id } });
    replies.push(saved('d9'));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settleUntil(() => sent.length === 2);
    expect(sent[1]!.body.submissionId).toBe(id);
  });
});

// The server writes an e-mail in small letters and a credit limit without its zeros. Of a copy that
// differed from the page in that alone he read "Restored what you added on this phone", and a week
// later "Removed from this phone", though he had added nothing.
describe('a copy that holds exactly what arrived is nothing he added', () => {
  const credit = { requestedCreditLimit: null, requestedPaymentTermDays: null };
  const onFile = draftOnFile({ customer: { ...draftOnFile().customer, paymentTerms: 'CREDIT' }, credit });
  /** Save draft got no answer, and had arrived: the page as the server has written it down. */
  const saveUnanswered = async (after: () => void = () => {}): Promise<CreateFormInitial> => {
    const draft = renderSaved(onFile);
    type('E-mail *', 'Accounts@BlueSea.om');
    type('Requested credit limit (OMR) *', '500.000');
    replies.push(noAnswer);
    saveDraft();
    await untilNoAnswer();
    after();
    await tick();
    draft.unmount();
    expect(createKeys()).toEqual([keyOf('d7')]);
    return {
      ...onFile,
      version: sent.at(-1)!.body.submissionId as string,
      customer: { ...onFile.customer, email: 'accounts@bluesea.om' },
      credit: { ...credit, requestedCreditLimit: 500 },
    };
  };
  const saysNothing = () => {
    expect(restoredBanner()).toBeNull();
    expect(screen.queryByText(/on (this|the) phone/)).toBeNull();
    expect(createKeys()).toEqual([]);
  };

  it('he opens the request again: nothing is restored, and the page shows what is saved', async () => {
    renderSaved(await saveUnanswered());
    saysNothing();
    expect(box('E-mail *')).toHaveValue('accounts@bluesea.om');
    expect(box('Requested credit limit (OMR) *')).toHaveValue('500');
    expect(box('Notes')).toBeEnabled();
  });

  it('nor is he told anything when he opens it after its seven days', async () => {
    const arrived = await saveUnanswered();
    age(9 * DAY, keyOf('d7'));
    renderSaved(arrived);
    saysNothing();
  });

  it('what he added after that send is his: it comes back, and past its seven days he is told', async () => {
    const arrived = await saveUnanswered(() => type('Notes', 'Closed Fridays'));
    const again = renderSaved(arrived);
    expect(restoredBanner()).not.toBeNull();
    expect(box('Notes')).toHaveValue('Closed Fridays');
    again.unmount();
    age(9 * DAY, keyOf('d7'));
    renderSaved(arrived);
    expect(screen.getByText(/^An unsent copy of this form saved on this phone 9 days ago was removed/)).toBeTruthy();
  });

  it('it had not arrived: all of it comes back', async () => {
    await saveUnanswered();
    renderSaved(onFile);
    expect(restoredBanner()).not.toBeNull();
    expect(box('E-mail *')).toHaveValue('Accounts@BlueSea.om');
  });
});

// Next draws a page again as it was first drawn. After Save draft the address of a new customer
// names a request that its page was drawn without, and a draft saved again is newer than its page.
describe('the form shows the request that the address names, as it was last saved', () => {
  const NEW_PAGE = '/customers/new';
  const D7_PAGE = '/customers/new?edit=d7';
  const saveNewAsD7 = async () => {
    renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    replies.push(saved('d7'));
    saveDraft();
    await untilSaved();
    expect(address()).toBe(D7_PAGE);
  };

  // Next tells of the new address only when it draws: until then its hook has the old one.
  it.each([
    ['later', 300],
    ['at once', 0],
  ])('Save draft gives no false alarm when Next draws the new address %s: he types on', async (_when, ms) => {
    await saveNewAsD7();
    await tick(ms);
    drawRouter();
    await tick(5_000);
    expect(nav.hardReplace).not.toHaveBeenCalled();
    type('Notes', 'Closed Fridays');
    expect(box('Notes')).toBeEnabled();
    await tick();
    expect(stored(keyOf('d7'))).toMatchObject({ notes: 'Closed Fridays' });
  });

  it('"New customer" in the side menu after Save draft: what is unsent waits under that request, and a blank page is loaded; if he goes Back before it is there, the form is his again', async () => {
    await saveNewAsD7();
    drawRouter();
    type('Notes', 'Closed Fridays');
    expect(unloadIsHeld()).toBe(true);
    window.history.pushState(null, '', NEW_PAGE);
    drawRouter();
    expect(nav.hardReplace.mock.calls).toEqual([[NEW_PAGE, 'shut']]);
    expect(stored(keyOf('d7'))).toMatchObject({ notes: 'Closed Fridays' });
    expect(stored(NEW_KEY)).toBeNull();
    // The next shop is not typed over this one, and he is not asked a second time.
    expect(box('Legal name *')).toBeDisabled();
    expect(unloadIsHeld()).toBe(false);

    window.history.pushState(null, '', D7_PAGE);
    drawRouter();
    expect(box('Legal name *')).toBeEnabled();
    expect(box('Notes')).toHaveValue('Closed Fridays');
    expect(unloadIsHeld()).toBe(true);
    expect(nav.hardReplace).toHaveBeenCalledTimes(1);
  });

  // Back twice while the page loads: Next filed this form under /work, and Work was the form of the
  // draft, open, as it had been before his last save. The next save took off what he had added.
  it('a draft of before his last save is never his form, whatever the address says: the page of that address is loaded', () => {
    savedSinceLoad.set('d7', 'his last save');
    renderFromMemory('/work', completeDraft());
    expect(nav.hardReplace.mock.calls).toEqual([['/work', 'shut']]);
    expect(box('Notes')).toBeDisabled();
  });

  it('Back to a new customer he had saved: not the empty form he began with, its page is loaded; the next shop, never saved, stays on the phone', async () => {
    const next = renderNew();
    type('Legal name *', 'Next Shop');
    next.unmount();
    const copy = window.localStorage.getItem(NEW_KEY);
    const back = renderFromMemory(D7_PAGE, null);
    expect(nav.hardReplace.mock.calls).toEqual([[D7_PAGE, 'shut']]);
    expect(box('Legal name *')).toBeDisabled();
    expect(document.querySelector('fieldset')).toHaveClass('form-opening');
    expect(screen.queryByText(NEVER_SAVED)).toBeNull();
    await tick(5_000);
    window.dispatchEvent(new Event('pagehide'));
    back.unmount();
    expect(window.localStorage.getItem(NEW_KEY)).toBe(copy);
  });

  // From 768 px, where the side menu has "New customer". It was shut from its first drawing and
  // read the phone once, then: it stayed shut for good.
  it('…and "New customer" in the side menu before that page is there: the blank form is right after all, and opens', async () => {
    const next = renderNew();
    type('Legal name *', 'Next Shop');
    next.unmount();
    renderFromMemory(D7_PAGE, null);
    expect(box('Legal name *')).toBeDisabled();
    window.history.pushState(null, '', NEW_PAGE);
    drawRouter();
    await tick();
    expect(screen.getByText(NEVER_SAVED)).toBeTruthy();
    chooseContinue();
    expect(box('Legal name *')).toBeEnabled();
    expect(box('Legal name *')).toHaveValue('Next Shop');
    type('Notes', 'Closed Fridays');
    await tick();
    expect(stored()).toMatchObject({ legalName: 'Next Shop', notes: 'Closed Fridays' });
  });

  it('…with nothing on the phone it is simply open', async () => {
    renderFromMemory(D7_PAGE, null);
    window.history.pushState(null, '', NEW_PAGE);
    drawRouter();
    expect(box('Legal name *')).toBeEnabled();
    expect(document.querySelector('fieldset')).not.toHaveClass('form-opening');
  });

  it('while it is shut for its page it says why, outside the form that is drawn pale', () => {
    renderFromMemory(D7_PAGE, null);
    act(() => setPageLoad({ url: D7_PAGE, waitsFor: 'photo' }));
    const line = screen.getByText('A photo is still going up. The page opens when it is in.');
    expect(line.closest('fieldset')).toBeNull();
    expect(line.closest('[role=status]')).toHaveClass('sticky');
  });

  // The page that he asked for waits until that answer is there (lib/navigate.ts), so he hears it.
  it('a Submit arrives while "New customer" is on its way: he is told, Work does not come over it, and Back shows it as sent', async () => {
    renderNew();
    fillCash();
    replies.push(saved('d7'));
    saveDraft();
    await untilSaved();
    drawRouter();
    const release = later(saved('d7', 'SUBMITTED'));
    submit();
    await settleUntil(() => sent.length === 2);
    window.history.pushState(null, '', NEW_PAGE);
    drawRouter();
    expect(nav.hardReplace.mock.calls).toEqual([[NEW_PAGE, 'shut']]);
    await release();
    await settleUntil(() => screen.queryByText('✓ Submitted for approval. It arrived — nothing more to do.') !== null);
    await tick();
    expect(nav.hardReplace.mock.calls).toEqual([[NEW_PAGE, 'shut']]);
    expect(createKeys()).toEqual([]);
    window.history.pushState(null, '', D7_PAGE);
    drawRouter();
    expect(screen.getByRole('button', { name: 'Sent ✓' })).toBeTruthy();
    expect(box('Legal name *')).toBeDisabled();
  });

  // The older page has no photo of the last save: the next save from it took them off the request.
  it('Back to a draft he had saved again: its page is loaded, and what he added after that save stays on the phone without a word', async () => {
    const page = renderFromMemory(D7_PAGE, draftOnFile());
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    replies.push(saved('d7'));
    saveDraft();
    await untilSaved();
    const version = sent[0]!.body.submissionId as string;
    take(slots('FREE')[0]!, 'att-extra');
    page.unmount();
    const copy = window.localStorage.getItem(keyOf('d7'));
    expect(stored(keyOf('d7'))).toMatchObject({ base: version });

    const back = renderFromMemory(D7_PAGE, draftOnFile());
    expect(nav.hardReplace.mock.calls).toEqual([[D7_PAGE, 'shut']]);
    expect(box('Notes')).toBeDisabled();
    expect(screen.queryByText(/was not restored/)).toBeNull();
    await tick(5_000);
    back.unmount();
    expect(window.localStorage.getItem(keyOf('d7'))).toBe(copy);

    // The page that comes has the photo of the last save, and the one he took after it.
    nav.hardReplace.mockReset();
    renderSaved(completeDraft({ version }));
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(shows('SIGNBOARD')).toEqual(['att-sign']);
    expect(shows('FREE')).toEqual(['att-extra', 'empty']);
  });

  // Back changes the address first; the form goes when Next has drawn the other page.
  it('he goes Back while it says "Saving…", and the answer comes before this form is gone: no page and no address moves', async () => {
    renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    const release = later(saved('d7'));
    saveDraft();
    await settleUntil(() => sent.length === 1);
    window.history.pushState(null, '', '/work');
    await release();
    await untilSaved();
    expect(address()).toBe('/work');
    expect(nav.hardReplace).not.toHaveBeenCalled();
  });

  it('…Back to another request of his: that one keeps its address, and it is its page that loads', async () => {
    renderNew();
    type('Legal name *', 'Blue Sea Cafe');
    const release = later(saved('d7'));
    saveDraft();
    await settleUntil(() => sent.length === 1);
    window.history.pushState(null, '', '/customers/new?edit=d5');
    await release();
    await settleUntil(() => nav.hardReplace.mock.calls.length > 0);
    expect(address()).toBe('/customers/new?edit=d5');
    expect(nav.hardReplace.mock.calls).toEqual([['/customers/new?edit=d5', 'shut']]);
    expect(createKeys(), 'all of it is saved').toEqual([]);
  });
});

describe('while a Submit is on its way nothing can be added to the request', () => {
  it('the boxes and the GPS button are off; a refusal opens them with everything in them, and so does no answer', async () => {
    renderSaved(completeDraft());
    type('Notes', 'Closed Fridays');
    const release = later(refused());
    submit();
    await settleUntil(() => sent.length === 1);
    expect(box('Notes')).toBeDisabled();
    expect(gps()[0]!.props.disabled).toBe(true);
    // It looks as it did: only a form that is still opening fades.
    expect(document.querySelector('fieldset')).not.toHaveClass('form-opening');
    await release();
    await settleUntil(() => screen.queryByText('Enter a valid Oman number.') !== null);
    expect(box('Notes')).toBeEnabled();
    expect(box('Notes')).toHaveValue('Closed Fridays');
    expect(gps()[0]!.props.disabled).toBe(false);
    replies.push(noAnswer);
    submit();
    await untilNoAnswer();
    expect(box('Notes')).toBeEnabled();
  });

  // It is not for him to change here any more, and nothing typed there was kept.
  it.each(['SUBMITTED', 'NEEDS_CORRECTION', 'REJECTED'])('Try again finds that it had arrived (%s): the boxes stay off', async (state) => {
    renderSaved(completeDraft());
    replies.push(noAnswer);
    submit();
    await untilNoAnswer();
    replies.push(saved('d7', state, true));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // At its start: "No answer…" has these words too, and stands there until this one is answered.
    await settleUntil(() => screen.queryByText(/^(✓ )?Already received/) !== null);
    expect(box('Notes')).toBeDisabled();
    expect(gps()[0]!.props.disabled).toBe(true);
    expect(createKeys()).toEqual([]);
    expect(nav.hardReplace).not.toHaveBeenCalled();
  });
});

// He taps Work while it says "Saving…". The answer then wrote the form of before over what he had
// gone on with, took the next shop off the phone, or loaded a page under his hands.
describe('an answer that comes after he has left the form', () => {
  const D7_PAGE = '/customers/new?edit=d7';
  const toWork = (page: { unmount: () => void }) => {
    page.unmount();
    window.history.pushState(null, '', '/work');
  };
  /** Shop A on its way as a draft, and he in Work. */
  const leaveShopA = async (reply: () => Promise<Response>, meanwhile: () => void = () => {}) => {
    const page = renderNew();
    type('Legal name *', 'Shop A');
    const release = later(reply);
    saveDraft();
    await settleUntil(() => sent.length === 1);
    meanwhile();
    toWork(page);
    return release;
  };
  const nothingMoved = () => {
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(address()).toBe('/work');
  };

  it('a refusal: what he has gone on with since is not written over', async () => {
    const release = await leaveShopA(refused());
    replies.push(noAnswer); // The next form asks about that send.
    window.history.pushState(null, '', '/customers/new');
    const again = renderNew();
    await tick();
    chooseContinue();
    type('Notes', 'Closed Fridays');
    toWork(again);
    await release();
    await tick();
    expect(stored()).toMatchObject({ legalName: 'Shop A', notes: 'Closed Fridays' });
    nothingMoved();
  });

  it.each(['DRAFT', 'SUBMITTED'])('a new customer arrived (%s): it leaves the phone, and he stays where he is', async (state) => {
    const release = await leaveShopA(saved('d7', state));
    expect(stored()).toMatchObject({ legalName: 'Shop A' });
    await release();
    await tick();
    expect(createKeys()).toEqual([]);
    nothingMoved();
    // Work and Today, where he is now, list what was before it (components/nmwc/DrawAgain.tsx).
    expect(lateArrival()).toBe(true);
  });

  it('a refusal has changed nothing on Work; and a save that he waited for is told to nobody', async () => {
    const release = await leaveShopA(refused());
    await release();
    await tick();
    expect(lateArrival()).toBe(false);
    window.localStorage.clear();
    window.history.pushState(null, '', '/customers/new');
    renderNew();
    type('Legal name *', 'Shop B');
    replies.push(saved('d8'));
    saveDraft();
    await untilSaved();
    expect(lateArrival()).toBe(false);
  });

  it('what he typed while it said "Saving…" waits under the draft, and the next new customer opens blank', async () => {
    const release = await leaveShopA(saved('d7'), () => type('Notes', 'Typed while saving'));
    const id = sent[0]!.body.submissionId as string;
    await release();
    await tick();
    expect(createKeys()).toEqual([keyOf('d7')]);
    expect(stored(keyOf('d7'))).toMatchObject({ base: id, legalName: 'Shop A', notes: 'Typed while saving' });
    nothingMoved();
    window.history.pushState(null, '', '/customers/new');
    const next = renderNew();
    expect(screen.queryByText(NEVER_SAVED)).toBeNull();
    next.unmount();
    renderSaved(draftOnFile({ version: id, customer: { ...draftOnFile().customer, legalName: 'Shop A' } }));
    expect(box('Notes')).toHaveValue('Typed while saving');
  });

  it('it arrived, but the next shop is on the phone by now: that one stays', async () => {
    const release = await leaveShopA(saved('d7'));
    window.localStorage.removeItem(NEW_KEY);
    window.history.pushState(null, '', '/customers/new');
    const next = renderNew();
    type('Legal name *', 'Shop B');
    toWork(next);
    const copy = window.localStorage.getItem(NEW_KEY);
    await release();
    await tick();
    expect(window.localStorage.getItem(NEW_KEY)).toBe(copy);
    expect(createKeys()).toEqual([NEW_KEY]);
    nothingMoved();
  });

  // The new form asks about that send. Asked before it got there, the server knows of none: taken at
  // its word, the shop was "never saved" from then on, with its photos on a draft in Work.
  it.each([
    ['before the save has arrived', false],
    ['just after, by an answer that was given before', true],
  ])('he opens a new customer while the last one is still on its way, and hears that the server has it not, %s: it is not called never saved for good', async (_when, late) => {
    const release = await leaveShopA(saved('d7'));
    const id = sent[0]!.body.submissionId as string;
    const toldThatItHasNone = later(answer({ ok: true, data: null }));
    window.history.pushState(null, '', '/customers/new');
    const next = renderNew();
    await settleUntil(() => sent.length === 2);
    if (late) await release();
    await toldThatItHasNone();
    await settleUntil(
      () => screen.queryByText('Your last send got no answer and may have arrived — when you have signal, check Work before you send this form again.') !== null
    );
    toWork(next);
    if (!late) {
      expect(stored()).toMatchObject({ legalName: 'Shop A', unanswered: [id] });
      await release();
      await tick();
    }
    expect(createKeys(), 'it arrived, and he has added nothing').toEqual([]);
    nothingMoved();
    // It is a draft in Work. The next new customer is another shop, and nothing is asked about this one.
    renderNew();
    await tick();
    expect(box('Legal name *')).toHaveValue('');
    expect(screen.queryByText(NEVER_SAVED)).toBeNull();
    expect(sent).toHaveLength(2);
  });

  // The answer moved the copy under the draft while the form that wrote it was open: two copies of one
  // shop, and the next "New customer" laid the older one over what he had added to the draft.
  it('it arrives while he has that form open again and goes on in it: all of it is in the draft, and what he adds there stays', async () => {
    const release = await leaveShopA(saved('d7'));
    const id = sent[0]!.body.submissionId as string;
    window.history.pushState(null, '', '/customers/new');
    replies.push(answer({ ok: true, data: null })); // Asked before it got there.
    const again = renderNew();
    await settleUntil(() => screen.queryByText(/may have arrived/) !== null);
    chooseContinue();
    type('Notes', 'Typed before it had arrived');
    await tick();
    await release();
    await tick();
    expect(createKeys()).toEqual([NEW_KEY]);
    type('Notes', 'Typed after it had arrived');
    await tick();
    toWork(again);
    expect(createKeys(), 'one copy, still where that form keeps it').toEqual([NEW_KEY]);

    const asSaved = draftOnFile({ version: id, customer: { ...draftOnFile().customer, legalName: 'Shop A', crNumber: '' } });
    const draft = renderSaved(asSaved);
    expect(box('Notes')).toHaveValue('Typed after it had arrived');
    type('CR number *', '5550001');
    take(slots('SIGNBOARD')[0]!, 'att-sign');
    toWork(draft);
    expect(createKeys()).toEqual([keyOf('d7')]);

    window.history.pushState(null, '', '/customers/new');
    renderNew().unmount();
    expect(sent, 'the next new customer has nothing to ask').toHaveLength(2);
    expect(stored(keyOf('d7'))).toMatchObject({
      crNumber: '5550001',
      notes: 'Typed after it had arrived',
      branches: [{ signboardPhotoId: 'att-sign' }],
    });
  });

  it('…and when he adds nothing there, nothing of it is unsent: no copy is left', async () => {
    const release = await leaveShopA(saved('d7'));
    window.history.pushState(null, '', '/customers/new');
    replies.push(answer({ ok: true, data: null })); // Asked before it got there.
    const again = renderNew();
    await settleUntil(() => screen.queryByText(/may have arrived/) !== null);
    chooseContinue();
    await release();
    await tick();
    toWork(again);
    expect(createKeys()).toEqual([]);
    expect(countDeviceDrafts('u1')).toBe(0);
  });

  // Sign out counted it as unsent, and a week later he read that a send of it had got no answer.
  it.each([
    ['the page has that save in it already', true],
    ['the page was drawn before it', false],
  ])('he opens the draft again before the answer, and adds nothing (%s): no copy of it is left', async (_what, inIt) => {
    const page = renderFromMemory(D7_PAGE, draftOnFile());
    type('Notes', 'Closed Fridays');
    const release = later(saved('d7'));
    saveDraft();
    await settleUntil(() => sent.length === 1);
    toWork(page);
    const version = sent[0]!.body.submissionId as string;
    const again = renderFromMemory(
      D7_PAGE,
      inIt ? draftOnFile({ version, customer: { ...draftOnFile().customer, notes: 'Closed Fridays' } }) : draftOnFile()
    );
    await tick();
    expect(box('Notes')).toHaveValue('Closed Fridays');
    await release();
    await tick();
    toWork(again);
    expect(createKeys()).toEqual([]);
    expect(countDeviceDrafts('u1')).toBe(0);
  });

  it('…also when he leaves it before the answer, and none ever comes', async () => {
    const page = renderFromMemory(D7_PAGE, draftOnFile());
    type('Notes', 'Closed Fridays');
    later(saved('d7'));
    saveDraft();
    await settleUntil(() => sent.length === 1);
    toWork(page);
    const version = sent[0]!.body.submissionId as string;
    // The server has it: the page was drawn with it.
    toWork(renderFromMemory(D7_PAGE, draftOnFile({ version, customer: { ...draftOnFile().customer, notes: 'Closed Fridays' } })));
    expect(createKeys()).toEqual([]);
  });

  it.each([
    ['nothing since: it leaves the phone', null],
    ['and he had gone on with it: that stays', 'Closed Fridays and Saturdays'],
  ])('a draft saved again arrived, %s; Back loads its page', async (_what, more) => {
    const page = renderFromMemory(D7_PAGE, draftOnFile());
    type('Notes', 'Closed Fridays');
    const release = later(saved('d7'));
    saveDraft();
    await settleUntil(() => sent.length === 1);
    toWork(page);
    if (more) {
      const again = renderFromMemory(D7_PAGE, draftOnFile());
      type('Notes', more);
      toWork(again);
    }
    await release();
    await tick();
    expect(stored(keyOf('d7'))?.notes ?? null).toBe(more);
    nothingMoved();
    const copy = window.localStorage.getItem(keyOf('d7'));
    renderFromMemory(D7_PAGE, draftOnFile());
    expect(nav.hardReplace.mock.calls).toEqual([[D7_PAGE, 'shut']]);
    expect(window.localStorage.getItem(keyOf('d7'))).toBe(copy);
  });

  // "After": the first save was on the server and only its answer was slow. He had opened the draft
  // from Work meanwhile.
  it.each([
    ['before', false],
    ['after', true],
  ])('the first save of a new customer is answered %s the second: Back loads the page again, and does not show the draft as it was before that one', async (_when, late) => {
    const release = await leaveShopA(saved('d7'));
    if (!late) await release();
    const asFirstSaved = draftOnFile({
      version: sent[0]!.body.submissionId as string,
      customer: { ...draftOnFile().customer, legalName: 'Shop A' },
    });
    const page = renderFromMemory(D7_PAGE, asFirstSaved);
    type('Notes', 'Closed Fridays');
    replies.push(saved('d7'));
    saveDraft();
    await untilSaved();
    toWork(page);
    if (late) await release();
    await tick();
    nothingMoved();
    renderFromMemory(D7_PAGE, asFirstSaved);
    expect(nav.hardReplace.mock.calls).toEqual([[D7_PAGE, 'shut']]);
    expect(box('Notes')).toBeDisabled();
  });

  // Next gives up the page that he has tapped meanwhile when a page writes its own address anew.
  it('a save of a draft that has its address already does not write it again', async () => {
    renderFromMemory(D7_PAGE, draftOnFile());
    const wrote = vi.spyOn(window.history, 'replaceState');
    replies.push(saved('d7'));
    saveDraft();
    await untilSaved();
    expect(wrote).not.toHaveBeenCalled();
  });

  describe('he opens the draft again while a save of it is still on its way', () => {
    /** That save carried nothing new, so there is no copy that names it. He types on in the draft as it was. */
    const openAgain = async (reply: () => Promise<Response>) => {
      const page = renderFromMemory(D7_PAGE, draftOnFile());
      const release = later(reply);
      saveDraft();
      await settleUntil(() => sent.length === 1);
      toWork(page);
      const again = renderFromMemory(D7_PAGE, draftOnFile());
      type('Notes', 'Closed Fridays');
      return { release, again, id: sent[0]!.body.submissionId as string };
    };

    // The form took itself for up to date. What he added was kept under the version before, and removed
    // the next time, because "this draft was saved again since (from another phone or tab)".
    it('that save is answered while the form is being drawn: the page is older all the same, and is loaded again', async () => {
      window.history.replaceState(null, '', D7_PAGE);
      const TheAnswer = () => {
        savedSinceLoad.set('d7', 'the-save-before');
        return null;
      };
      render(
        <>
          <CreateCustomerForm channels={channels} initial={draftOnFile()} sessionUserId="u1" />
          <TheAnswer />
        </>
      );
      expect(nav.hardReplace.mock.calls).toEqual([[D7_PAGE, 'shut']]);
      expect(box('Notes')).toBeDisabled();
    });

    // The server keeps what reaches it last. The older save came in over the newer one, which had
    // left the phone by then.
    it.each([
      ['its answer', saved('d7')],
      ['no answer', noAnswer],
    ])('he saves it once more: that one goes after the older has %s, and is the last to arrive', async (_what, reply) => {
      const { release } = await openAgain(reply);
      replies.push(saved('d7'));
      saveDraft();
      await tick(5_000);
      expect(sent).toHaveLength(1);
      expect(stored(keyOf('d7'))).toMatchObject({ notes: 'Closed Fridays' });
      await release();
      await untilSaved();
      expect(sent).toHaveLength(2);
      expect(sent[1]!.body).toMatchObject({ editId: 'd7', customer: { notes: 'Closed Fridays' } });
      expect(createKeys()).toEqual([]);
    });

    // Work has itself loaded again in the moment in which the older one arrives (DrawAgain), and cut
    // off the one that had waited for it.
    it('while it waits it counts as on its way: that page load comes after both', async () => {
      const { release } = await openAgain(saved('d7'));
      const second = later(saved('d7'));
      saveDraft();
      await tick();
      const loads = vi.fn();
      const asks = vi.fn(() => void whenClear(loads));
      const off = onLateArrival(asks);
      await release();
      await settleUntil(() => sent.length === 2);
      await tick();
      expect(asks).toHaveBeenCalledTimes(1);
      expect(loads).not.toHaveBeenCalled();
      off();
      await second();
      await untilSaved();
      expect(loads).toHaveBeenCalledTimes(1);
    });

    it('…and a third time: each goes after the one before it, also when he has left the form', async () => {
      const { release: first, again, id } = await openAgain(saved('d7'));
      const second = later(saved('d7'));
      saveDraft();
      await tick();
      toWork(again);
      await first();
      await settleUntil(() => sent.length === 2);
      renderFromMemory(D7_PAGE, draftOnFile({ version: id }));
      expect(box('Notes')).toHaveValue('Closed Fridays');
      type('Notes', 'Closed Fridays and Saturdays');
      replies.push(saved('d7'));
      saveDraft();
      await tick(5_000);
      expect(sent).toHaveLength(2);
      await second();
      await untilSaved();
      expect(sent.map((s) => (s.body.customer as { notes?: string }).notes ?? null)).toEqual([
        null,
        'Closed Fridays',
        'Closed Fridays and Saturdays',
      ]);
      expect(createKeys()).toEqual([]);
    });

    // It was called a save "from another phone or tab", and what he had typed was dropped.
    it('he leaves what he added unsaved: it comes back when that save has arrived', async () => {
      const { release, again, id } = await openAgain(saved('d7'));
      toWork(again);
      await release();
      await tick();
      expect(stored(keyOf('d7'))).toMatchObject({ notes: 'Closed Fridays' });
      renderSaved(draftOnFile({ version: id }));
      expect(box('Notes')).toHaveValue('Closed Fridays');
      expect(screen.queryByText(/was not restored/)).toBeNull();
    });

    it('it was refused, and he opens the draft once more: without signal he reads that nothing was sent, and no word of an earlier try', async () => {
      const page = renderFromMemory(D7_PAGE, draftOnFile());
      const release = later(refused());
      saveDraft();
      await settleUntil(() => sent.length === 1);
      toWork(page);
      await release();
      await tick();
      renderFromMemory(D7_PAGE, draftOnFile());
      vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
      replies.push(noAnswer);
      saveDraft();
      await untilNoAnswer();
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    });

    it('it was a Submit that was on its way: he is told that what he added is not in the request', async () => {
      const page = renderFromMemory(D7_PAGE, completeDraft());
      const release = later(saved('d7', 'SUBMITTED'));
      submit();
      await settleUntil(() => sent.length === 1);
      toWork(page);
      const again = renderFromMemory(D7_PAGE, completeDraft());
      type('Notes', 'Closed Fridays');
      toWork(again);
      await release();
      await tick();
      renderSaved(completeDraft({ version: sent[0]!.body.submissionId as string, state: 'SUBMITTED' }));
      expect(
        screen.getByText(
          'This request cannot be changed here any more. What you had added to it on this phone is not in it, and was removed.'
        )
      ).toBeTruthy();
      expect(createKeys()).toEqual([]);
    });
  });
});

describe('a copy the old form wrote (typed text only) still comes back, in the words it always had', () => {
  it('its text is restored; it becomes a whole-form copy with the next change, keeping its age until then', async () => {
    window.localStorage.setItem(NEW_KEY, JSON.stringify({ legalName: 'Blue Sea Cafe', crNumber: '7654321', savedAt: NOW - DAY, unanswered: [] }));
    reopenNew();
    expect(box('Legal name *')).toHaveValue('Blue Sea Cafe');
    expect(
      screen.getByText(
        'Restored the details you typed on this phone. Branch details, GPS points and photos are not kept on the phone — add them again, then tap Save draft to keep everything.'
      )
    ).toBeTruthy();
    expect(restoredBanner()).toBeNull();
    await tick();
    expect(stored()).toMatchObject({ v: 2, legalName: 'Blue Sea Cafe', savedAt: NOW - DAY });
    take(slots('SHOP')[0]!, 'att-shop');
    expect((stored()!.branches as Array<{ shopPhotoId: string }>)[0]!.shopPhotoId).toBe('att-shop');
    expect(stored()!.savedAt).toBeGreaterThan(NOW - DAY);
  });

  // It has the typed text and no shops: put over the draft, its photos and GPS points were gone.
  it('it is not laid over the draft that its send had made', () => {
    const SEND = '3f1c1d2e-7a4b-4c5d-9e8f-0a1b2c3d4e5f';
    const copy = JSON.stringify({ legalName: 'Blue Sea Cafe', notes: 'Typed since', savedAt: NOW - DAY, unanswered: [SEND] });
    window.localStorage.setItem(NEW_KEY, copy);
    renderSaved(draftOnFile({ version: SEND }));
    expect(shows('SHOP')).toEqual(['att-shop']);
    expect(gps()[0]!.shows).toBe('23.5, 58.3');
    expect(window.localStorage.getItem(NEW_KEY), 'the new-customer form asks about it').toBe(copy);
    expect(createKeys()).toEqual([NEW_KEY]);
  });
});

describe('4(d): leaving with unsent work asks first', () => {
  const confirmSpy = () => vi.spyOn(window, 'confirm').mockReturnValue(false);
  /** The form beside a link of the app, as the bottom bar's are. */
  const withLink = (form: React.ReactNode) =>
    render(
      <>
        <a href="/today" onClick={(e) => e.preventDefault()}>
          Today
        </a>
        {form}
      </>
    );
  const tapToday = () => fireEvent.click(screen.getByRole('link', { name: 'Today' }));

  it('a blank form, and a saved draft with nothing added, are left without a question', () => {
    const confirm = confirmSpy();
    const blank = withLink(<CreateCustomerForm channels={channels} initial={null} sessionUserId="u1" />);
    tapToday();
    expect(unloadIsHeld()).toBe(false);
    blank.unmount();
    withLink(<CreateCustomerForm channels={channels} initial={draftOnFile()} sessionUserId="u1" />);
    tapToday();
    expect(unloadIsHeld()).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('typed text or a photo: a tap on the bottom bar asks, and a reload asks', () => {
    const confirm = confirmSpy();
    withLink(<CreateCustomerForm channels={channels} initial={null} sessionUserId="u1" />);
    type('Legal name *', 'Blue Sea Cafe');
    tapToday();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(LEAVE_NEW_CUSTOMER_QUESTION);
    expect(unloadIsHeld()).toBe(true);
  });

  it('a photo still going up asks too, on a form with nothing else unsent', () => {
    const confirm = confirmSpy();
    withLink(<CreateCustomerForm channels={channels} initial={draftOnFile()} sessionUserId="u1" />);
    act(() => slots('SIGNBOARD')[0]!.props.onBusyChange?.(true));
    tapToday();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(unloadIsHeld()).toBe(true);
    act(() => slots('SIGNBOARD')[0]!.props.onBusyChange?.(false));
    expect(unloadIsHeld()).toBe(false);
  });

  it('once Save draft has it, leaving is free again — until the next thing he adds', async () => {
    const confirm = confirmSpy();
    withLink(<CreateCustomerForm channels={channels} initial={null} sessionUserId="u1" />);
    type('Legal name *', 'Blue Sea Cafe');
    expect(unloadIsHeld()).toBe(true);
    replies.push(saved('d7'));
    saveDraft();
    await settleUntil(() => screen.queryByText('✓ Draft saved. Finish and submit when ready.') !== null);
    expect(unloadIsHeld()).toBe(false);
    tapToday();
    expect(confirm).not.toHaveBeenCalled();
    take(slots('SHOP')[0]!, 'att-shop');
    expect(unloadIsHeld()).toBe(true);
  });

  it('a submitted form, and one in review, never ask', async () => {
    const confirm = confirmSpy();
    const sentForm = withLink(
      <CreateCustomerForm
        channels={channels}
        initial={draftOnFile({ branches: [{ ...draftOnFile().branches[0]!, signboardPhotoAttachmentId: 'att-sign' }] })}
        sessionUserId="u1"
      />
    );
    type('Notes', 'A last note');
    replies.push(saved('d7', 'SUBMITTED'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
    await settleUntil(() => nav.hardReplace.mock.calls.length > 0);
    expect(unloadIsHeld()).toBe(false);
    sentForm.unmount();
    withLink(<CreateCustomerForm channels={channels} initial={draftOnFile({ state: 'SUBMITTED' })} sessionUserId="u1" />);
    tapToday();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('when the phone cannot keep the copy, the form says so and the question says what leaving costs', async () => {
    const confirm = confirmSpy();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Synthetic storage refusal', 'QuotaExceededError');
    });
    withLink(<CreateCustomerForm channels={channels} initial={null} sessionUserId="u1" />);
    const line = 'This phone could not keep a copy of this form. Keep this page open, and tap Save draft often.';
    expect(screen.queryByText(line)).toBeNull();
    type('Legal name *', 'Blue Sea Cafe');
    await tick();
    expect(screen.getByText(line)).toBeTruthy();
    tapToday();
    expect(confirm).toHaveBeenCalledWith(LEAVE_FORM_LOST_QUESTION);
    // Storage works again (he freed some space): the next write clears the line.
    vi.mocked(Storage.prototype.setItem).mockRestore();
    type('Legal name *', 'Blue Sea Cafe LLC');
    await tick();
    expect(screen.queryByText(line)).toBeNull();
    expect(stored()).toMatchObject({ legalName: 'Blue Sea Cafe LLC' });
  });

  it('pull-to-refresh is off while the form can be worked on, and back on a request in review', () => {
    const on = () => document.documentElement.classList.contains(NO_PULL_REFRESH_CLASS);
    const open = renderNew();
    expect(on()).toBe(true);
    open.unmount();
    expect(on()).toBe(false);
    renderSaved(draftOnFile({ state: 'SUBMITTED' }));
    expect(on()).toBe(false);
  });
});
