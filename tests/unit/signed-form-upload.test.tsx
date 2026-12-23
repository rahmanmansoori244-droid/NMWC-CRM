/**
 * Owner decisions 2026-10-11 — the salesman's upload of the customer's signed
 * credit application (app/(app)/customers/new/SignedFormUpload.tsx): his pages
 * and his page's decision token go over the field-form route; Send waits for an
 * upload in flight; a refusal is said; no answer offers Try again with the same
 * pages and token (the server answers a landed one as landed).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { startTransition, useState, type ReactNode } from 'react';
import { CLOCK_AND_FRAMES, LATE_MS } from '../support/late-button';

// Send takes no tap in its first second, and a full run is slow.
vi.setConfig({ testTimeout: 30_000 });

const h = vi.hoisted(() => ({
  post: vi.fn(),
  slots: [] as Array<{ kind: string; initial?: { attachmentId: string } | null; onChange?: (p: unknown) => void; onBusyChange?: (b: boolean) => void; disabled?: boolean }>,
}));
const nav = vi.hoisted(() => ({ hardReplace: vi.fn() }));
vi.mock('@/lib/navigate', () => nav);
vi.mock('@/lib/submit-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/submit-client')>()),
  postForm: h.post,
}));
vi.mock('@/components/nmwc/PhotoCaptureSlot', () => ({
  PhotoCaptureSlot: (p: (typeof h.slots)[number]) => {
    h.slots.push(p);
    return <span data-testid="slot">{p.initial?.attachmentId ?? 'empty'}</span>;
  },
}));

import { CreateCustomerForm, type CreateFormInitial } from '@/app/(app)/customers/new/CreateCustomerForm';
import { SignedFormUpload } from '@/app/(app)/customers/new/SignedFormUpload';
import { announceRequestClosed, announceSignOut, clearDeviceDrafts, countDeviceDrafts } from '@/lib/device-drafts';
import { LEAVE_FORM_QUESTION, NO_PULL_REFRESH_CLASS } from '@/lib/leave-guard';
import { setPageLoad } from '@/lib/page-load';
import { forgetLateArrival, lateArrival, savedSinceLoad } from '@/lib/saved-since-load';

const base = {
  editId: 'e1',
  // Whose phone copy of the pages it is (code review 2026-11-10, finding 4).
  sessionUserId: 'u1',
  decisionToken: '{"v":2}',
  keptPageIds: [] as string[],
  dueText: '14/10/2026, 16:00:00',
  overdue: false,
  sentBackReason: null as string | null,
};
const lastEmpty = () => [...h.slots].reverse().find((s) => !s.initial)!;
const sendButton = () => screen.getByRole('button', { name: /Send signed application|Sending|Uploading|Sent/ });
/** A tap on Send once it takes one: in its first second it takes none (LateButton). */
const send = async () => {
  await waitFor(() => expect(sendButton()).toBeEnabled(), { timeout: 10_000 });
  fireEvent.click(sendButton());
};

beforeEach(() => {
  h.post.mockReset();
  h.slots = [];
  nav.hardReplace.mockReset();
  window.localStorage.clear();
  savedSinceLoad.clear();
  forgetLateArrival();
  setPageLoad(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.className = '';
});

/** Send is off that long in any case. From then on only what a case is about holds it. */
const pastItsFirstSecond = () => act(() => new Promise<void>((r) => setTimeout(r, LATE_MS + 100)));

describe('SignedFormUpload', () => {
  it('says what to do and by when; Send waits for a page', async () => {
    render(<SignedFormUpload {...base} />);
    const what = screen.getByText(/Your supervisor prints the credit application/).textContent!;
    // Review (2026-10-11): the pages up to the signed one, not "every page" — the
    // printout's documents annex has no page limit, this upload has.
    expect(what).toContain('take a clear photo of each page up to and including the page with the signature and stamp');
    expect(what).toContain('The “Photos & documents” pages after it are already in the CRM: leave them out.');
    expect(what).not.toMatch(/every page/);
    expect(screen.getByText(/Upload it by 14\/10\/2026, 16:00:00\./)).toBeTruthy();
    await pastItsFirstSecond();
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
    expect(h.slots.every((s) => s.kind === 'CREDIT_FORM')).toBe(true);
  });

  it('an overdue one says so; a Finance Manager send-back shows his reason', () => {
    render(<SignedFormUpload {...base} overdue sentBackReason="The stamp is not readable." />);
    expect(screen.getByText(/Overdue — it was due 14\/10\/2026, 16:00:00\./)).toBeTruthy();
    expect(screen.getByText('Sent back by the Finance Manager:').parentElement!.textContent).toContain(
      'The stamp is not readable.'
    );
  });

  it('sends his pages and the token over the field-form route, then goes to Work by a document load', async () => {
    h.post.mockResolvedValue({ kind: 'answered', result: { ok: true, data: { editId: 'e1', pages: 2, replayed: false } } });
    render(<SignedFormUpload {...base} keptPageIds={['kept-1']} />);
    await pastItsFirstSecond();
    expect((sendButton() as HTMLButtonElement).disabled).toBe(false);
    // A new page is taken; while it uploads, Send waits.
    const empty = lastEmpty();
    empty.onBusyChange!(true);
    await waitFor(() => expect((sendButton() as HTMLButtonElement).disabled).toBe(true));
    empty.onChange!({ attachmentId: 'new-1' });
    empty.onBusyChange!(false);
    await send();
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/work'), { timeout: 10_000 });
    expect(h.post).toHaveBeenCalledWith('credit-form', {
      editId: 'e1',
      attachmentIds: ['kept-1', 'new-1'],
      decisionToken: '{"v":2}',
    });
  });

  it('a refusal is said and nothing moves; no answer offers Try again with the same pages and token', async () => {
    h.post.mockResolvedValueOnce({
      kind: 'answered',
      result: { ok: false, code: 'VALIDATION_FAILED', message: 'Validation failed', fields: { signedForm: 'A page of the signed application was removed. Take it again.' } },
    });
    render(<SignedFormUpload {...base} keptPageIds={['kept-1']} />);
    await send();
    expect(await screen.findByText('A page of the signed application was removed. Take it again.', {}, { timeout: 10_000 })).toBeTruthy();
    expect(nav.hardReplace).not.toHaveBeenCalled();
    // The refusal can be on screen a render before the transition ends: Send is
    // still "Sending…" (disabled) then, and a click on it is lost. Send again only
    // once it is enabled again, as a salesman would.
    h.post.mockResolvedValueOnce({ kind: 'unconfirmed' });
    await send();
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    h.post.mockResolvedValueOnce({ kind: 'answered', result: { ok: true, data: { editId: 'e1', pages: 1, replayed: true } } });
    fireEvent.click(retry);
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/work'), { timeout: 10_000 });
    const bodies = h.post.mock.calls.map((c) => c[1]);
    expect(bodies[1]).toEqual(bodies[2]);
  });

  it('a page taken off the list is not sent', async () => {
    h.post.mockResolvedValue({ kind: 'answered', result: { ok: true, data: { editId: 'e1', pages: 1, replayed: false } } });
    render(<SignedFormUpload {...base} keptPageIds={['kept-1', 'kept-2']} />);
    h.slots.find((s) => s.initial?.attachmentId === 'kept-1')!.onChange!(null);
    await waitFor(() => expect(screen.queryByText('kept-1')).toBeNull());
    await send();
    await waitFor(() => expect(h.post).toHaveBeenCalled());
    expect(h.post.mock.calls[0]![1]).toMatchObject({ attachmentIds: ['kept-2'] });
  });
});

// He taps Send, and Work a moment later. Work was then loaded once more under his hands, whatever he
// had begun there; and Back shows the page as it was first drawn, with the card open.
describe('SignedFormUpload — an answer that comes after he has left the page', () => {
  const PAGE = '/customers/new?edit=e1';
  const inReview: CreateFormInitial = {
    editId: 'e1',
    version: 'v1',
    state: 'SUBMITTED',
    decisionReason: null,
    pendingRole: 'Signed application',
    customer: {
      legalName: 'Blue Sea Cafe',
      paymentTerms: 'CREDIT',
      crNumber: '7654321',
      channelId: '',
      subChannelId: '',
      primaryPhone: '+96891234567',
      altPhone: '',
      contactPerson: 'Said',
      contactRole: '',
      notes: '',
      crPhotoAttachmentId: null,
      email: '',
    },
    credit: { requestedCreditLimit: 500, requestedPaymentTermDays: 30 },
    guaranteeAttachmentIds: [],
    creditDocuments: { ID_CARD: [], MEMBERSHIP_CERT: [], VAT_CERT: [], TAX_CARD: [] },
    branches: [],
  };
  /** The page as Next has it in memory: the card, and the request's own form below it. */
  const open = () =>
    render(
      <>
        <SignedFormUpload {...base} keptPageIds={['kept-1']} />
        <CreateCustomerForm channels={[]} initial={inReview} sessionUserId="u1" signedFormOpen />
      </>
    );
  beforeEach(() => window.history.replaceState(null, '', PAGE));
  afterEach(() => window.history.replaceState(null, '', '/'));

  /** Send, and he is in Work before the answer. */
  const sendAndLeave = async () => {
    let answer!: (outcome: unknown) => void;
    h.post.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const page = open();
    await send();
    page.unmount();
    window.history.pushState(null, '', '/work');
    return (outcome: unknown) => act(async () => answer(outcome));
  };

  // React held back every page that he tapped until the answer was there, up to half a minute, and
  // then he was on Work: not on the page he had tapped.
  it('he can leave while it says "Sending…": the page that he taps is there at once', async () => {
    let go!: () => void;
    // As next/link does it: the page is drawn in a transition.
    function Router({ card }: { card: ReactNode }) {
      const [at, setAt] = useState('card');
      go = () => startTransition(() => setAt('Customers'));
      return at === 'card' ? card : <h1>{at}</h1>;
    }
    h.post.mockReturnValueOnce(new Promise(() => {}));
    render(<Router card={<SignedFormUpload {...base} keptPageIds={['kept-1']} />} />);
    await send();
    expect(sendButton()).toHaveTextContent('Sending…');
    act(() => go());
    expect(screen.getByRole('heading', { name: 'Customers' })).toBeTruthy();
  });

  // The same list, whatever was in it by then, went with the first answer.
  it('he is back on the card and has added a page: only the pages that went leave the phone', async () => {
    const answer = await sendAndLeave();
    window.localStorage.setItem(
      'nmwc:create:u1:signed:e1',
      JSON.stringify({ v: 1, savedAt: 1, token: '{"v":2}', ids: ['kept-1', 'added-since'] })
    );
    await answer({ kind: 'answered', result: { ok: true, data: { editId: 'e1', pages: 1, replayed: false } } });
    expect(JSON.parse(window.localStorage.getItem('nmwc:create:u1:signed:e1')!)).toEqual({
      v: 1,
      savedAt: 1,
      token: '{"v":2}',
      ids: ['added-since'],
    });
    expect(nav.hardReplace).not.toHaveBeenCalled();
  });

  it('…and they were not the ones that had arrived: he has not read it, so the list waits for the page of the request, which Back loads', async () => {
    const answer = await sendAndLeave();
    const list = JSON.stringify({ v: 1, savedAt: 1, token: '{"v":2}', ids: ['kept-1', 'added'] });
    window.localStorage.setItem('nmwc:create:u1:signed:e1', list);
    await answer({ kind: 'answered', result: { ok: false, code: 'SIGNED_FORM_ALREADY_SENT', message: 'Your pages already arrived.' } });
    expect(window.localStorage.getItem('nmwc:create:u1:signed:e1')).toBe(list);
    expect(lateArrival()).toBe(true);
    window.history.pushState(null, '', PAGE);
    open();
    expect(nav.hardReplace.mock.calls).toEqual([[PAGE, 'shut']]);
  });

  it('while the page is about to be loaded again the card takes nothing: a photo taken now would be cut off', async () => {
    open();
    await waitFor(() => expect(sendButton()).toBeEnabled(), { timeout: 10_000 });
    act(() => setPageLoad({ url: PAGE, waitsFor: 'signal' }));
    expect(sendButton()).toBeDisabled();
    expect(screen.getAllByTestId('slot')[0]!.closest('fieldset')).toBeDisabled();
  });

  it('the tab in which he had sent the request itself: that is no Send of these pages, and the card is open', async () => {
    savedSinceLoad.set('e1', 'the id of his Submit');
    render(<SignedFormUpload {...base} keptPageIds={['kept-1']} />);
    await waitFor(() => expect(sendButton()).toBeEnabled(), { timeout: 10_000 });
    expect(sendButton()).toHaveTextContent('Send signed application');
  });

  it('they arrived: he stays where he is, and Back does not offer to send them once more', async () => {
    const answer = await sendAndLeave();
    await answer({ kind: 'answered', result: { ok: true, data: { editId: 'e1', pages: 1, replayed: false } } });
    expect(nav.hardReplace).not.toHaveBeenCalled();
    // Work, where he is now, still asks for the signed application (components/nmwc/DrawAgain.tsx).
    expect(lateArrival()).toBe(true);
    window.history.pushState(null, '', PAGE);
    open();
    expect(nav.hardReplace.mock.calls).toEqual([[PAGE, 'shut']]);
    // Not only in its first second, in which it never takes a tap.
    await act(() => new Promise((r) => setTimeout(r, 1_100)));
    expect(screen.getByRole('button', { name: 'Sent — loading…' })).toBeDisabled();
  });

  it('they were refused: Back shows the card as it was, and he can send again', async () => {
    const answer = await sendAndLeave();
    await answer({ kind: 'answered', result: { ok: false, code: 'FORBIDDEN', message: 'Not on your route.' } });
    window.history.pushState(null, '', PAGE);
    open();
    expect(nav.hardReplace).not.toHaveBeenCalled();
    await waitFor(() => expect(sendButton()).toBeEnabled(), { timeout: 10_000 });
    expect(sendButton()).toHaveTextContent('Send signed application');
  });
});

/**
 * Code review 2026-11-10, finding 4: the pages lived only in the page's memory.
 * A reload before Send — Android dropping the tab behind the camera, a pull down
 * at the top of the page — showed an empty list, with up to six pages already
 * uploaded. The list of page ids is now kept on the phone, per salesman and
 * request, for this visit of the step.
 */
describe('SignedFormUpload — the pages survive a reload (finding 4)', () => {
  const KEY = 'nmwc:create:u1:signed:e1';
  const DAY = 24 * 60 * 60 * 1000;
  const shown = () => screen.getAllByTestId('slot').map((e) => e.textContent);
  const stored = () => {
    const raw = window.localStorage.getItem(KEY);
    return raw === null ? null : (JSON.parse(raw) as { v: number; savedAt: number; token: string; ids: string[] });
  };
  /** A page taken in the empty slot: busy, attached, done. */
  const addPage = (id: string) =>
    act(() => {
      const empty = lastEmpty();
      empty.onBusyChange!(true);
      empty.onChange!({ attachmentId: id });
      empty.onBusyChange!(false);
    });
  const age = (ms: number) => window.localStorage.setItem(KEY, JSON.stringify({ ...stored()!, savedAt: Date.now() - ms }));
  const unloadIsHeld = () => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it('nothing is written for a step merely opened', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(<SignedFormUpload {...base} keptPageIds={['kept-1']} />);
    expect(setItem).not.toHaveBeenCalled();
    expect(stored()).toBeNull();
    expect(countDeviceDrafts('u1')).toBe(0);
  });

  it('each page is kept the moment it is in; a reload shows them all, says so, and Send sends them', async () => {
    const first = render(<SignedFormUpload {...base} />);
    addPage('p1');
    expect(stored()).toMatchObject({ v: 1, token: '{"v":2}', ids: ['p1'] });
    addPage('p2');
    addPage('p3');
    expect(stored()!.ids).toEqual(['p1', 'p2', 'p3']);
    expect(countDeviceDrafts('u1')).toBe(1);
    first.unmount(); // the tab is gone

    h.slots = [];
    render(<SignedFormUpload {...base} />);
    expect(shown()).toEqual(['p1', 'p2', 'p3', 'empty']);
    expect(screen.getByText('Restored 3 pages you had added on this phone (saved just now). Check them, then send.')).toBeTruthy();

    h.post.mockResolvedValue({ kind: 'answered', result: { ok: true, data: { editId: 'e1', pages: 3, replayed: false } } });
    await send();
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/work'), { timeout: 10_000 });
    expect(h.post).toHaveBeenCalledWith('credit-form', { editId: 'e1', attachmentIds: ['p1', 'p2', 'p3'], decisionToken: '{"v":2}' });
    // They are on the request now: the phone's list is gone.
    expect(stored()).toBeNull();
  });

  // The note and the pages push Send down as the card opens, to where his thumb was tapping on.
  // (Its second runs from the opening of the card: first-tap.test.tsx.)
  it('Send takes no tap in its first second, whether pages were put back or not', async () => {
    vi.useFakeTimers(CLOCK_AND_FRAMES);
    try {
      h.post.mockResolvedValue({ kind: 'unconfirmed' });
      const tapsInOneSecond = async () => {
        const tap = () => act(async () => sendButton().click());
        await tap();
        await act(() => vi.advanceTimersByTimeAsync(1_000));
        await tap();
        expect(h.post).not.toHaveBeenCalled();
        await act(() => vi.advanceTimersByTimeAsync(LATE_MS - 1_000));
        await tap();
        expect(h.post).toHaveBeenCalledTimes(1);
        h.post.mockClear();
      };
      const first = render(<SignedFormUpload {...base} keptPageIds={['kept-1']} />);
      await tapsInOneSecond();
      addPage('p1');
      first.unmount();
      h.slots = [];
      render(<SignedFormUpload {...base} keptPageIds={['kept-1']} />);
      expect(screen.getByText(/^Restored 1 page you had added/)).toBeTruthy();
      await tapsInOneSecond();
    } finally {
      vi.useRealTimers();
    }
  });

  it('pages kept from a sent-back upload, one taken off and one added: the list comes back as he left it', () => {
    const first = render(<SignedFormUpload {...base} keptPageIds={['kept-1', 'kept-2']} />);
    act(() => h.slots.find((x) => x.initial?.attachmentId === 'kept-1')!.onChange!(null));
    addPage('p9');
    expect(stored()!.ids).toEqual(['kept-2', 'p9']);
    first.unmount();
    h.slots = [];
    render(<SignedFormUpload {...base} keptPageIds={['kept-1', 'kept-2']} />);
    expect(shown()).toEqual(['kept-2', 'p9', 'empty']);
    expect(screen.getByText('Restored 1 page you had added on this phone (saved just now). Check them, then send.')).toHaveClass('bg-emerald-50');
  });

  it('a page only taken off comes back taken off, in other words', () => {
    const first = render(<SignedFormUpload {...base} keptPageIds={['kept-1', 'kept-2']} />);
    act(() => h.slots.find((x) => x.initial?.attachmentId === 'kept-1')!.onChange!(null));
    first.unmount();
    h.slots = [];
    render(<SignedFormUpload {...base} keptPageIds={['kept-1', 'kept-2']} />);
    expect(shown()).toEqual(['kept-2', 'empty']);
    expect(screen.getByText('Restored the pages as you left them on this phone (saved just now). Check them, then send.')).toBeTruthy();
  });

  it('a list put back to what is on file leaves no copy', () => {
    render(<SignedFormUpload {...base} keptPageIds={['kept-1']} />);
    addPage('p1');
    expect(stored()).not.toBeNull();
    act(() => [...h.slots].reverse().find((x) => x.initial?.attachmentId === 'p1')!.onChange!(null));
    expect(stored()).toBeNull();
    expect(countDeviceDrafts('u1')).toBe(0);
  });

  it('another visit of the step (sent back since, or its documents changed): the pages are not put back, and he is told', () => {
    const first = render(<SignedFormUpload {...base} />);
    addPage('p1');
    first.unmount();
    h.slots = [];
    render(<SignedFormUpload {...base} decisionToken='{"v":2,"cycle":3}' keptPageIds={['kept-1']} />);
    expect(shown()).toEqual(['kept-1', 'empty']);
    expect(
      screen.getByText('The pages you had added on this phone were not restored, because this request changed since. Take them again.')
    ).toHaveClass('bg-amber-50');
    expect(screen.getByText(/^The pages you had added/)).toHaveAttribute('role', 'status');
    expect(stored()).toBeNull();
  });

  it('the same when he had only taken a page off: there is none to take again, he is told to check them', () => {
    const first = render(<SignedFormUpload {...base} keptPageIds={['kept-1', 'kept-2']} />);
    act(() => h.slots.find((x) => x.initial?.attachmentId === 'kept-1')!.onChange!(null));
    first.unmount();
    h.slots = [];
    render(<SignedFormUpload {...base} decisionToken='{"v":2,"cycle":3}' keptPageIds={['kept-1', 'kept-2']} />);
    expect(shown()).toEqual(['kept-1', 'kept-2', 'empty']);
    expect(
      screen.getByText('What you changed in these pages on this phone was not restored, because this request changed since. Check the pages before you send.')
    ).toBeTruthy();
    expect(screen.queryByText(/Take them again/)).toBeNull();
    expect(stored()).toBeNull();
  });

  it('kept seven days from the last page: an eight-day-old list is removed, and said', () => {
    const first = render(<SignedFormUpload {...base} />);
    addPage('p1');
    first.unmount();
    age(8 * DAY);
    h.slots = [];
    const old = render(<SignedFormUpload {...base} />);
    expect(shown()).toEqual(['empty']);
    expect(
      screen.getByText('Pages added on this phone 8 days ago were removed: unsent work is kept on the phone for 7 days. Take them again.'),
      'not in the green of good news'
    ).toHaveClass('bg-amber-50');
    expect(stored()).toBeNull();
    old.unmount();

    // Six days: still there, and opening it does not make it younger.
    h.slots = [];
    const again = render(<SignedFormUpload {...base} />);
    addPage('p1');
    again.unmount();
    age(6 * DAY);
    const savedAt = stored()!.savedAt;
    h.slots = [];
    render(<SignedFormUpload {...base} />);
    expect(shown()).toEqual(['p1', 'empty']);
    expect(stored()!.savedAt).toBe(savedAt);
    addPage('p2');
    expect(stored()!.savedAt).toBeGreaterThan(savedAt);
  });

  it('eight days after he had only taken a page off, there is no page to take again: he is told to check them', () => {
    const first = render(<SignedFormUpload {...base} keptPageIds={['kept-1', 'kept-2']} />);
    act(() => h.slots.find((x) => x.initial?.attachmentId === 'kept-1')!.onChange!(null));
    first.unmount();
    age(8 * DAY);
    h.slots = [];
    const old = render(<SignedFormUpload {...base} keptPageIds={['kept-1', 'kept-2']} />);
    expect(shown()).toEqual(['kept-1', 'kept-2', 'empty']);
    expect(
      screen.getByText('What you changed in these pages on this phone 8 days ago was removed: unsent work is kept on the phone for 7 days. Check the pages before you send.')
    ).toBeTruthy();
    expect(screen.queryByText(/Take them again/)).toBeNull();
    old.unmount();

    // One taken again in its place is a page he had added.
    h.slots = [];
    const again = render(<SignedFormUpload {...base} keptPageIds={['kept-1', 'kept-2']} />);
    act(() => h.slots.find((x) => x.initial?.attachmentId === 'kept-1')!.onChange!({ attachmentId: 'p-retake' }));
    again.unmount();
    age(8 * DAY);
    h.slots = [];
    render(<SignedFormUpload {...base} keptPageIds={['kept-1', 'kept-2']} />);
    expect(screen.getByText(/^Pages added on this phone 8 days ago were removed: .* Take them again\.$/)).toBeTruthy();
  });

  it('never another salesman\'s pages, nor another request\'s', () => {
    const mine = render(<SignedFormUpload {...base} />);
    addPage('p1');
    mine.unmount();
    const copy = window.localStorage.getItem(KEY);

    h.slots = [];
    const other = render(<SignedFormUpload {...base} sessionUserId="u2" />);
    expect(shown()).toEqual(['empty']);
    other.unmount();
    h.slots = [];
    const otherRequest = render(<SignedFormUpload {...base} editId="e2" />);
    expect(shown()).toEqual(['empty']);
    addPage('p-of-e2');
    otherRequest.unmount();
    expect(window.localStorage.getItem(KEY), 'left alone').toBe(copy);
    expect(JSON.parse(window.localStorage.getItem('nmwc:create:u1:signed:e2')!).ids).toEqual(['p-of-e2']);
  });

  it('a damaged list is read defensively: only ids, none twice, no more than six', () => {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ v: 1, savedAt: Date.now(), token: '{"v":2}', ids: ['p1', 'p1', '../../x', 7, 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'] })
    );
    render(<SignedFormUpload {...base} />);
    // Six pages: the step is full, so no empty slot is offered.
    expect(shown()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
  });

  it('a send with no answer keeps the list; a refusal keeps it too', async () => {
    render(<SignedFormUpload {...base} />);
    addPage('p1');
    h.post.mockResolvedValueOnce({ kind: 'unconfirmed' });
    await send();
    await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    expect(stored()!.ids).toEqual(['p1']);
    h.post.mockResolvedValueOnce({
      kind: 'answered',
      result: { ok: false, code: 'VALIDATION_FAILED', message: 'x', fields: { signedForm: 'A page of the signed application was removed. Take it again.' } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('A page of the signed application was removed. Take it again.', {}, { timeout: 10_000 })).toBeTruthy();
    expect(stored()!.ids).toEqual(['p1']);
    expect(nav.hardReplace).not.toHaveBeenCalled();
  });

  // The server answered "it is there" with the pages of the first try, and the card said "Sent". The
  // Finance Manager had one page of two, and nobody had told the salesman.
  it('no answer, though it had arrived; he adds a page and sends again: he is told that this one was not sent, and the step is over', async () => {
    render(<SignedFormUpload {...base} />);
    addPage('p1');
    h.post.mockResolvedValueOnce({ kind: 'unconfirmed' });
    await send();
    await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 });
    addPage('p2');
    const REFUSED = 'Your pages already arrived at 14:40 — see Work. What you added or changed since was NOT sent.';
    const broughtIntoView: (string | null)[] = [];
    // jsdom has none.
    Element.prototype.scrollIntoView = function (this: Element) {
      broughtIntoView.push(this.textContent);
    };
    h.post.mockResolvedValueOnce({ kind: 'answered', result: { ok: false, code: 'SIGNED_FORM_ALREADY_SENT', message: REFUSED } });
    await send();
    expect((await screen.findByText(REFUSED, {}, { timeout: 10_000 })).getAttribute('role')).toBe('alert');
    await waitFor(() => expect(broughtIntoView, 'the card is shorter now, and he looked at its end').toEqual([REFUSED]));
    expect(h.post.mock.calls[1]![1].attachmentIds).toEqual(['p1', 'p2']);
    // He sees which one it is, and cannot send it from here.
    expect(shown()).toEqual(['p1', 'p2']);
    expect(screen.queryByRole('button', { name: /Send|Sent|Try again/ })).toBeNull();
    expect(screen.getByRole('heading').textContent).toBe('Signed credit application');
    expect(stored()).toBeNull();
    await waitFor(() => expect(unloadIsHeld(), 'nothing more to lose here').toBe(false));
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(lateArrival(), 'Work, where it sends him, is drawn again').toBe(true);
  });

  it('it arrived, and Work has to wait for a photo of another customer: that is said', async () => {
    nav.hardReplace.mockImplementation((url: string) => setPageLoad({ url, waitsFor: 'photo' }));
    h.post.mockResolvedValue({ kind: 'answered', result: { ok: true, data: { editId: 'e1', pages: 1, replayed: false } } });
    render(<SignedFormUpload {...base} keptPageIds={['kept-1']} />);
    await send();
    expect(await screen.findByText('A photo is still going up. The page opens when it is in.', {}, { timeout: 10_000 })).toBeTruthy();
    expect(sendButton()).toHaveTextContent('Sent — loading…');
  });

  it('a withdrawn request and Sign out remove the list, and nothing writes it back', () => {
    const first = render(<SignedFormUpload {...base} />);
    addPage('p1');
    act(() => announceRequestClosed('e2')); // another request's
    expect(stored()).not.toBeNull();
    act(() => announceRequestClosed('e1'));
    expect(stored()).toBeNull();
    addPage('p2');
    expect(stored()).toBeNull();
    first.unmount();

    h.slots = [];
    render(<SignedFormUpload {...base} />);
    addPage('p1');
    expect(stored()).not.toBeNull();
    act(() => {
      announceSignOut();
      clearDeviceDrafts('u1');
    });
    expect(stored()).toBeNull();
    addPage('p2');
    expect(stored()).toBeNull();
  });

  it('leaving with unsent pages, or a page still going up, asks first; with none it does not', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(
      <>
        <a href="/work" onClick={(e) => e.preventDefault()}>
          Work
        </a>
        <SignedFormUpload {...base} keptPageIds={['kept-1']} />
      </>
    );
    const tapWork = () => fireEvent.click(screen.getByRole('link', { name: 'Work' }));
    tapWork();
    expect(confirm).not.toHaveBeenCalled();
    expect(unloadIsHeld()).toBe(false);

    act(() => lastEmpty().onBusyChange!(true));
    expect(unloadIsHeld(), 'a page is going up').toBe(true);
    act(() => {
      lastEmpty().onChange!({ attachmentId: 'p1' });
      h.slots.forEach((x) => x.onBusyChange!(false));
    });
    tapWork();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(LEAVE_FORM_QUESTION);
    expect(unloadIsHeld()).toBe(true);
  });

  it('pull-to-refresh is off on the page while the step is open', () => {
    const view = render(<SignedFormUpload {...base} />);
    expect(document.documentElement.classList.contains(NO_PULL_REFRESH_CLASS)).toBe(true);
    view.unmount();
    expect(document.documentElement.classList.contains(NO_PULL_REFRESH_CLASS)).toBe(false);
  });

  it('when the phone cannot keep the list, the step says so', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Synthetic storage refusal', 'QuotaExceededError');
    });
    render(<SignedFormUpload {...base} />);
    const line = 'This phone could not keep a list of these pages. Keep this page open until you have sent them.';
    expect(screen.queryByText(line)).toBeNull();
    addPage('p1');
    expect(screen.getByText(line)).toBeTruthy();
  });
});
