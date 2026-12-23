/**
 * Benchmark item 22, driven through the real forms (jsdom): a submit with no
 * answer offers Try again, and Try again sends the SAME request — same form,
 * same submission id, same draft-or-submit — so the server can answer "Already
 * received" instead of writing it twice. The structural guard
 * (submit-wiring-guard.test.ts) could not see a form that kept a fresh id per
 * submit, swapped the close and reactivate routes, or retried a Save draft as a
 * Submit; these can.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act, within } from '@testing-library/react';
import { startTransition, useEffect, type ComponentProps } from 'react';

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => null, useRouter: () => router }));
// The photo and GPS widgets talk to the camera, R2 and geolocation; a photo
// here is simply "already attached". Its two buttons stand for an upload that
// starts and one that ends — the onBusyChange contract, which
// photo-slot-busy.test.tsx pins on the real slot.
//
// Code review 2026-11-10, finding 4: a photo taken on the new-customer form is
// unsent work now, kept in the phone copy. The two tests about a visit with
// nothing on the form switch the "already attached" photo off.
const slotMock = vi.hoisted(() => ({ attached: true }));
vi.mock('@/components/nmwc/PhotoCaptureSlot', () => ({
  PhotoCaptureSlot: ({
    kind,
    onChange,
    onBusyChange,
    disabled,
  }: {
    kind: string;
    onChange?: (p: { attachmentId: string }) => void;
    onBusyChange?: (busy: boolean) => void;
    disabled?: boolean;
  }) => {
    useEffect(() => {
      if (slotMock.attached) onChange?.({ attachmentId: 'att-evidence' });
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return (
      <span data-slot={kind} data-locked={disabled ? 'yes' : 'no'}>
        photo
        <button type="button" onClick={() => onBusyChange?.(true)}>{`start ${kind} upload`}</button>
        <button type="button" onClick={() => onBusyChange?.(false)}>{`finish ${kind} upload`}</button>
      </span>
    );
  },
}));
vi.mock('@/components/nmwc/GpsCaptureButton', () => ({ GpsCaptureButton: () => <span>gps</span> }));
// A document load after a submit (lib/navigate.ts); jsdom cannot spy on location.replace.
const nav = vi.hoisted(() => ({ hardReplace: vi.fn() }));
vi.mock('@/lib/navigate', () => nav);
// "Keep mine" and "Use this value" take no tap in their first second (LateButton; it has its own
// tests in enrichment-phone-copy.test.tsx). Here they are plain: nothing here is about that second.
vi.mock('@/app/(app)/customers/new/LateButton', () => ({
  LateButton: (p: ComponentProps<'button'>) => <button type="button" {...p} />,
}));

import { BranchStatusActions } from '@/components/nmwc/BranchStatusActions';
import { EnrichmentForm } from '@/app/(app)/customers/[id]/edit/EnrichmentForm';
import { enrichmentBase } from '@/lib/enrichment-draft';
import { CreateCustomerForm, type CreateFormInitial } from '@/app/(app)/customers/new/CreateCustomerForm';
import {
  FIX_FIELDS_MESSAGE,
  OFFLINE_AFTER_EARLIER_MESSAGE,
  OFFLINE_AFTER_UNCONFIRMED_MESSAGE,
  OFFLINE_MESSAGE,
  PHOTO_UPLOADING_MESSAGE,
  submissionIdSchema,
} from '@/lib/submission';
import { FORM_OUTDATED_MESSAGE, STALE_FIELDS_MESSAGE } from '@/lib/errors';
import { STALE_FIELD_MESSAGE, classifyAgainstLive } from '@/lib/edit-values';
import { RELOAD_FOR_BRANCH_HINT } from '@/lib/form-errors';
import { savedSinceLoad } from '@/lib/saved-since-load';

/** A real v4 id: a comparison of two missing ids (undefined === undefined) proves nothing. */
const isSubmissionId = (v: unknown) => submissionIdSchema.safeParse(v).success;

type Sent = { url: string; method: string; body: Record<string, unknown> };
let sent: Sent[] = [];
let replies: Array<() => Promise<Response>> = [];
const answer = (body: unknown) => async () =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const noAnswer = async (): Promise<Response> => {
  throw new TypeError('Failed to fetch');
};

beforeEach(() => {
  sent = [];
  replies = [];
  slotMock.attached = true;
  for (const f of Object.values(router)) f.mockReset();
  nav.hardReplace.mockReset();
  window.localStorage.clear();
  savedSinceLoad.clear();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    sent.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : {} });
    const next = replies.shift();
    if (!next) throw new Error('no reply queued');
    return next();
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** No network interface at all: postForm reports "offline" (nothing left the phone). */
const goOffline = () => {
  vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
  replies.push(noAnswer);
};

/**
 * Some other server action still in flight on the page. Next dispatches one
 * inside startTransition and holds the router state on a promise until it is
 * answered, and React 19 settles pending transitions together: while it waits,
 * no useTransition on the page reads "not pending" (post-merge review of
 * 30ec23a — a stalled photo attach did this). Returns the release.
 */
const holdAnAction = () => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  act(() => {
    startTransition(async () => {
      await held;
    });
  });
  return () =>
    act(async () => {
      release();
      await held;
    });
};

/** Under fake timers, where waitFor cannot poll: let the submit's continuation run. */
const settleUntil = async (done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
  expect(done()).toBe(true);
};

describe('close / reactivate', () => {
  it('no answer, then Try again: the same route and the same id; "Already received" closes the form', async () => {
    render(<BranchStatusActions branchId="b1" status="ACTIVE" />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark closed' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Shop shut for good.' } });
    replies.push(noAnswer);
    fireEvent.click(screen.getByRole('button', { name: 'Submit closure' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByRole('alert').textContent).toMatch(/cannot tell if it arrived/);

    replies.push(
      answer({
        ok: true,
        data: { editId: 'e1', state: 'SUBMITTED', submittedAt: '2026-09-25T06:42:00.000Z', replayed: true },
      })
    );
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^✓ Already received at/));

    expect(sent.map((s) => s.url)).toEqual(['/api/forms/branch-close', '/api/forms/branch-close']);
    expect(sent[0]!.body).toMatchObject({ branchId: 'b1', reason: 'Shop shut for good.', attachmentId: 'att-evidence' });
    expect(isSubmissionId(sent[0]!.body.submissionId)).toBe(true);
    expect(sent[1]!.body.submissionId).toBe(sent[0]!.body.submissionId);
    expect(screen.queryByRole('button', { name: 'Submit closure' })).toBeNull(); // form closed
    expect(router.refresh).toHaveBeenCalled();
  });

  it('a reactivation goes to the reactivation route', async () => {
    render(<BranchStatusActions branchId="b1" status="CLOSED" />);
    fireEvent.click(screen.getByRole('button', { name: 'Request reactivation' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Open again, same owner.' } });
    replies.push(answer({ ok: true, data: { editId: 'e2', state: 'SUBMITTED', submittedAt: null, replayed: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Request reactivation' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('✓ Reactivation request sent for approval.'));
    expect(sent.map((s) => s.url)).toEqual(['/api/forms/branch-reactivate']);
  });
});

describe('the customer update form', () => {
  const customer = {
    id: 'cust1',
    nmwcCode: 'N-1',
    legalName: 'Al Noor',
    paymentTerms: 'CASH' as const,
    crNumber: null,
    channelId: null,
    subChannelId: null,
    primaryPhone: '+96891234567',
    altPhone: null,
    contactPerson: 'Said',
    contactRole: null,
    status: 'ACTIVE' as const,
    notes: null,
    crPhotoId: null,
    updatedAt: new Date('2026-09-25T06:00:00.000Z'),
    branches: [
      {
        id: 'b1',
        branchName: 'Main',
        address: 'Way 1, Ruwi',
        areaDescription: null,
        gpsLat: 23.5,
        gpsLng: 58.3,
        gpsAccuracy: 5,
        gpsCapturedAt: new Date('2026-09-24T08:00:00.000Z'),
        dayOfVisit: 'SUN' as const,
        openingHours: null,
        deliveryWindow: null,
        coolersCount: 0,
        standsCount: 0,
        emptyBottlesCount: 0,
        equipmentConfirmed: false,
        status: 'ACTIVE' as const,
        shopPhotoId: 'att-shop',
        signboardPhotoId: null,
        region: { name: 'Muscat' },
        route: { code: 'C4' },
      },
    ],
  };
  const renderForm = () =>
    render(
      <EnrichmentForm
        customer={customer}
        channels={[]}
        lockName
        lockCr={false}
        userRole="MANAGER"
        canSubmit
        sessionUserId="u1"
        gate="CORE"
      />
    );
  const draftKey = 'nmwc:draft:u1:cust1';

  it('Try again after an unanswered Save draft repeats the SAVE, with its id — and the phone copy stays', async () => {
    renderForm();
    // Code review 2026-11-10, finding 5: nothing is written for a form merely
    // opened, so he types a note. Let the autosave write it first: were the save
    // to delete the copy after it, nothing would write it back and the check
    // below would see that.
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Closed Fridays' } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(window.localStorage.getItem(draftKey)).not.toBeNull();
    replies.push(noAnswer);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });

    replies.push(answer({ ok: true, data: { editId: 'd1', state: 'DRAFT', submittedAt: null, replayed: false } }));
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^✓ Draft saved\. It stays on this phone/));

    expect(sent.map((s) => s.url)).toEqual(['/api/forms/customer-edit', '/api/forms/customer-edit']);
    expect(sent.map((s) => s.body.isDraft)).toEqual([true, true]);
    expect(isSubmissionId(sent[0]!.body.submissionId)).toBe(true);
    expect(sent[1]!.body.submissionId).toBe(sent[0]!.body.submissionId);
    // The owner's call: a saved draft stays on the phone.
    expect(window.localStorage.getItem(draftKey)).not.toBeNull();
    const stored = JSON.parse(window.localStorage.getItem(draftKey)!);
    // …and records the server values it started from, which decide later
    // whether it is stale (lib/enrichment-draft.ts).
    expect(stored.base).toBe(enrichmentBase(customer));
  });

  it('a draft typed before a photo bumped updatedAt is restored — the server values it started from are unchanged', () => {
    // Finding 5: a copy is kept for seven days, so the photo was taken just now
    // and the draft typed a minute before it — not in September.
    const photographed = { ...customer, updatedAt: new Date() };
    window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        contactPerson: 'Said (typed offline)',
        savedAt: photographed.updatedAt.getTime() - 60_000, // older than the photo's bump
        base: enrichmentBase(photographed),
      })
    );
    render(
      <EnrichmentForm
        customer={photographed}
        channels={[]}
        lockName
        lockCr={false}
        userRole="MANAGER"
        canSubmit
        sessionUserId="u1"
        gate="CORE"
      />
    );
    expect(screen.getByDisplayValue('Said (typed offline)')).toBeTruthy();
    expect(screen.getByText('Restored a local draft from your last visit.')).toBeTruthy();
  });

  it('a draft whose server values changed since is dropped, with the reason', () => {
    window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        contactPerson: 'Said (typed offline)',
        savedAt: customer.updatedAt.getTime() + 60_000,
        base: enrichmentBase({ ...customer, contactPerson: 'Someone else' }),
      })
    );
    renderForm();
    expect(screen.queryByDisplayValue('Said (typed offline)')).toBeNull();
    expect(screen.getByText(/older than the latest server changes/)).toBeTruthy();
  });

  it('a first-time submit is said beside the button before it moves on, by a document load (no stale cache, forward or Back)', async () => {
    renderForm();
    // Let the autosave write the phone copy first — else the "cleared" check
    // below passes whether or not the submit clears it (post-merge review).
    // Finding 5: only a changed form has a copy, so he types a note.
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Closed Fridays' } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(window.localStorage.getItem(draftKey)).not.toBeNull();
    replies.push(
      answer({ ok: true, data: { editId: 'e1', state: 'APPROVED', submittedAt: '2026-09-25T06:42:00.000Z', replayed: false } })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('✓ Saved (auto-approved as MANAGER).'));
    expect(screen.getByRole('button', { name: 'Sent ✓' })).toBeTruthy();
    // One document load: fresh data now, and no router cache left for Back to
    // show the customer as it was before the submit (post-merge review).
    expect(nav.hardReplace).toHaveBeenCalledWith('/customers/cust1');
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(draftKey)).toBeNull();
  });

  it('a changed payload after no answer gets a NEW id — the old one could swallow the change', async () => {
    renderForm();
    replies.push(noAnswer);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByRole('button', { name: 'Try again' });
    fireEvent.change(screen.getByDisplayValue('Said'), { target: { value: 'Said Al Harthy' } });
    replies.push(answer({ ok: true, data: { editId: 'd1', state: 'DRAFT', submittedAt: null, replayed: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.body.submissionId).not.toBe(sent[0]!.body.submissionId);
  });

  it('after "No answer", a changed form sent while offline keeps the doubt about the earlier send', async () => {
    renderForm();
    replies.push(noAnswer);
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
    await screen.findByRole('button', { name: 'Try again' });
    fireEvent.change(screen.getByDisplayValue('Said'), { target: { value: 'Said Al Harthy' } });
    goOffline();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(OFFLINE_AFTER_EARLIER_MESSAGE));
    expect(screen.getByRole('alert').textContent).not.toMatch(/^No signal — nothing was sent/);
  });

  it('a field error is said beside the button — the red notice of the last try does not just vanish', async () => {
    renderForm();
    replies.push(noAnswer);
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    replies.push(
      answer({ ok: false, code: 'VALIDATION_FAILED', message: 'x', fields: { 'customer.primaryPhone': 'Enter a valid Oman number.' } })
    );
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(FIX_FIELDS_MESSAGE));
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByText('Enter a valid Oman number.')).toBeTruthy();
  });

  // What the page passes for each pending kind is pendingReplacesDraft
  // (submission-replay.test.ts); a reactivation of a customer that is not ACTIVE
  // passes true, and reads as the test after this one.
  it('with only a close pending, "Draft saved" promises nothing about replacing it', async () => {
    render(
      <EnrichmentForm
        customer={customer}
        channels={[]}
        lockName
        lockCr={false}
        userRole="MANAGER"
        canSubmit={false}
        pendingReplacesDraft={false}
        sessionUserId="u1"
        gate="CORE"
      />
    );
    // With nothing changed no copy is on the phone, and it says only that the draft is saved.
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Closed Fridays' } });
    replies.push(answer({ ok: true, data: { editId: 'd1', state: 'DRAFT', submittedAt: null, replayed: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        '✓ Draft saved. It stays on this phone for 7 days, or until you submit.'
      )
    );
  });

  it('…and with nothing changed it says only that: no copy is on the phone, so nothing replaces it', async () => {
    render(
      <EnrichmentForm
        customer={customer}
        channels={[]}
        lockName
        lockCr={false}
        userRole="MANAGER"
        canSubmit={false}
        pendingReplacesDraft
        sessionUserId="u1"
        gate="CORE"
      />
    );
    replies.push(answer({ ok: true, data: { editId: 'd1', state: 'DRAFT', submittedAt: null, replayed: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('✓ Draft saved.'));
  });

  it('with changes to this customer already pending, "Draft saved" says approval of them replaces it', async () => {
    render(
      <EnrichmentForm
        customer={customer}
        channels={[]}
        lockName
        lockCr={false}
        userRole="MANAGER"
        canSubmit={false}
        pendingReplacesDraft
        sessionUserId="u1"
        gate="CORE"
      />
    );
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Closed Fridays' } });
    replies.push(answer({ ok: true, data: { editId: 'd1', state: 'DRAFT', submittedAt: null, replayed: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        '✓ Draft saved on this phone. If the changes already waiting are approved first, they replace it.'
      )
    );
  });

  // Item 22 review: Submit leaves by a document load, which aborts an upload in
  // flight — the photo was lost while the salesman read "It arrived".
  it('Submit waits while any photo is still uploading — optional slots too, for every role', async () => {
    renderForm(); // a MANAGER: no mandatory gate at all, and a direct write that leaves at once
    const submitBtn = () => screen.getByRole('button', { name: 'Submit for approval ▶' });
    expect(submitBtn()).toBeEnabled();
    // The CR photo, then the second FREE slot too — neither of which the gate reads.
    fireEvent.click(screen.getByRole('button', { name: 'start CR upload' }));
    expect(submitBtn()).toBeDisabled();
    fireEvent.click(screen.getAllByRole('button', { name: 'start FREE upload' })[1]!);
    expect(submitBtn()).toBeDisabled();
    expect(submitBtn().title).toBe(PHOTO_UPLOADING_MESSAGE);
    expect(screen.getByText(PHOTO_UPLOADING_MESSAGE)).toBeTruthy();
    // Save draft does not leave the page: it stays usable.
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
    fireEvent.click(submitBtn());
    fireEvent.click(screen.getByRole('button', { name: 'finish CR upload' }));
    expect(submitBtn()).toBeDisabled(); // counted, not a flag: the FREE photo is still going up
    fireEvent.click(submitBtn());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(sent).toHaveLength(0);
    expect(nav.hardReplace).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: 'finish FREE upload' })[1]!);
    expect(submitBtn()).toBeEnabled();
    expect(screen.queryByText(PHOTO_UPLOADING_MESSAGE)).toBeNull();
    replies.push(answer({ ok: true, data: { editId: 'e1', state: 'APPROVED', submittedAt: null, replayed: false } }));
    fireEvent.click(submitBtn());
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledTimes(1));
    expect(sent).toHaveLength(1);
  });

  it('every slot holds it: the CR photo, shop, signboard and both FREE', () => {
    renderForm();
    const submitBtn = () => screen.getByRole('button', { name: 'Submit for approval ▶' });
    const starts = screen.getAllByRole('button', { name: /^start \w+ upload$/ });
    const finishes = screen.getAllByRole('button', { name: /^finish \w+ upload$/ });
    expect(starts.map((b) => b.textContent)).toEqual([
      'start CR upload',
      'start SHOP upload',
      'start SIGNBOARD upload',
      'start FREE upload',
      'start FREE upload',
    ]);
    starts.forEach((start, i) => {
      fireEvent.click(start);
      expect(submitBtn(), start.textContent!).toBeDisabled();
      fireEvent.click(finishes[i]!);
      expect(submitBtn(), start.textContent!).toBeEnabled();
    });
  });

  it('Try again of a Submit waits for a photo too — it leaves the page the same way', async () => {
    renderForm();
    replies.push(noAnswer);
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
    await screen.findByRole('button', { name: 'Try again' });
    fireEvent.click(screen.getByRole('button', { name: 'start SIGNBOARD upload' }));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(sent).toHaveLength(1);
    expect(screen.getByText(PHOTO_UPLOADING_MESSAGE)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'finish SIGNBOARD upload' }));
    replies.push(answer({ ok: true, data: { editId: 'e1', state: 'APPROVED', submittedAt: null, replayed: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledTimes(1));
    expect(sent[1]!.body.submissionId).toBe(sent[0]!.body.submissionId);
  });

  it('once a submit arrived, Save draft is off — a tap while the next page loads wrote a stray draft', async () => {
    renderForm();
    replies.push(answer({ ok: true, data: { editId: 'e1', state: 'SUBMITTED', submittedAt: null, replayed: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalled());
    // hardReplace is mocked, so the form stays — as the real one does until the
    // next document is in; the transition has ended by then.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(sent).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toBe('✓ Submitted for approval. It arrived — nothing more to do.');
  });

  // His route switched off: services/photos.ts refuses his attach and Remove, so
  // every slot — CR included — is locked from the start; a draft still saves.
  it('on a switched-off route (photosHeld) every slot is locked from the start', async () => {
    render(
      <EnrichmentForm
        customer={customer}
        channels={[]}
        lockName
        lockCr={false}
        userRole="SALESMAN"
        canSubmit={false}
        submitHeldTitle="Your route is inactive — ask your supervisor."
        photosHeld
        sessionUserId="u1"
        gate="CORE"
      />
    );
    const locks = () => [...document.querySelectorAll('[data-slot]')].map((e) => e.getAttribute('data-locked'));
    expect(locks()).toHaveLength(5);
    expect(new Set(locks())).toEqual(new Set(['yes']));
    expect(screen.getByRole('button', { name: 'Save draft' })).not.toBeDisabled();
  });

  it('no slot takes a new photo while a submit is on its way, or once it has arrived', async () => {
    // Submit is held while a photo uploads — but a photo STARTED after the tap
    // would be cut off by the page load that follows the answer (item 22 review).
    renderForm();
    const locks = () => [...document.querySelectorAll('[data-slot]')].map((e) => e.getAttribute('data-locked'));
    expect(locks()).toHaveLength(5);
    expect(new Set(locks())).toEqual(new Set(['no']));
    let reply!: (r: Response) => void;
    replies.push(() => new Promise<Response>((resolve) => (reply = resolve)));
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    try {
      await waitFor(() => expect(new Set(locks())).toEqual(new Set(['yes'])));
    } finally {
      // Always answer: a send left pending would outlive this test.
      await act(async () => {
        reply(await answer({ ok: true, data: { editId: 'e1', state: 'SUBMITTED', submittedAt: null, replayed: false } })());
      });
    }
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalled());
    expect(new Set(locks())).toEqual(new Set(['yes']));
  });

  it('after a replayed "Already received", Save draft is off too — the form stays, with nothing to send', async () => {
    renderForm();
    replies.push(noAnswer);
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    replies.push(
      answer({ ok: true, data: { editId: 'e1', state: 'SUBMITTED', submittedAt: '2026-09-25T06:42:00.000Z', replayed: true } })
    );
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^✓ Already received at/));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(sent).toHaveLength(2);
  });

  it('an autosave already due when the submit arrives does not write the phone copy back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      renderForm();
      // Finding 5: a form merely opened has no copy; a typed note makes one.
      fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Closed Fridays' } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(window.localStorage.getItem(draftKey)).not.toBeNull();
      fireEvent.change(screen.getByDisplayValue('Said'), { target: { value: 'Said Al Harthy' } }); // arms the 500 ms autosave
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      replies.push(answer({ ok: true, data: { editId: 'e1', state: 'APPROVED', submittedAt: null, replayed: false } }));
      fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
      await settleUntil(() => nav.hardReplace.mock.calls.length > 0);
      expect(window.localStorage.getItem(draftKey)).toBeNull();
      // The page is leaving: the save due at 500 ms must not bring it back.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(window.localStorage.getItem(draftKey)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a replayed "Already received" drops the autosave already due and locks the received snapshot', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      renderForm();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      replies.push(noAnswer);
      fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
      await settleUntil(() => screen.queryByRole('button', { name: 'Try again' }) !== null);
      // A change undone: the payload, and so its id, are the same — but the
      // autosave is armed, as by any keystroke.
      fireEvent.change(screen.getByDisplayValue('Said'), { target: { value: 'Said X' } });
      fireEvent.change(screen.getByDisplayValue('Said X'), { target: { value: 'Said' } });
      replies.push(
        answer({ ok: true, data: { editId: 'e1', state: 'SUBMITTED', submittedAt: '2026-09-25T06:42:00.000Z', replayed: true } })
      );
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await settleUntil(() => /^✓ Already received at/.test(screen.getByRole('status').textContent ?? ''));
      expect(sent[1]!.body.submissionId).toBe(sent[0]!.body.submissionId);
      expect(window.localStorage.getItem(draftKey)).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(window.localStorage.getItem(draftKey)).toBeNull();
      // OCT-02: the received form stays visible but is no longer editable.
      // Even a programmatic event must not revive the submitted phone draft.
      expect(screen.getByDisplayValue('Said')).toBeDisabled();
      fireEvent.change(screen.getByDisplayValue('Said'), { target: { value: 'Synthetic later value' } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(screen.getByDisplayValue('Said')).toBeDisabled();
      expect(window.localStorage.getItem(draftKey)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // The buttons read useTransition's `pending`: after the answer, Submit still
  // said "Submitting…", Save draft "Saving…", Try again "Trying…" (disabled),
  // and the slots stayed locked — hiding the Retry upload they asked him to tap.
  it('an answer frees the buttons and the photos at once, while some other server action is still in flight', async () => {
    renderForm();
    const locks = () => [...document.querySelectorAll('[data-slot]')].map((e) => e.getAttribute('data-locked'));
    const release = holdAnAction();
    try {
      replies.push(noAnswer);
      fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
      await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/cannot tell if it arrived/));
      await waitFor(() => expect(screen.getByRole('alert').querySelector('button')!.textContent).toBe('Try again'));
      expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Submit for approval ▶' })).toBeEnabled();
      expect(new Set(locks())).toEqual(new Set(['no']));

      // …and a try that is answered, too.
      replies.push(answer({ ok: true, data: { editId: 'd1', state: 'DRAFT', submittedAt: null, replayed: false } }));
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^✓ Draft saved/));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled());
      expect(screen.getByRole('button', { name: 'Submit for approval ▶' })).toBeEnabled();
      expect(new Set(locks())).toEqual(new Set(['no']));
    } finally {
      await release();
    }
  });

  /* ── Phase 2 (F06, F20, F21, rulings 1 and 11): what the form sends ── */

  const saved = (state = 'APPROVED') =>
    answer({ ok: true, data: { editId: 'e1', state, submittedAt: null, replayed: false } });
  const submitBtn = () => screen.getByRole('button', { name: 'Submit for approval ▶' });
  const renderAs = (role: 'SALESMAN' | 'MANAGER', c: ComponentProps<typeof EnrichmentForm>['customer'] = customer) =>
    render(
      <EnrichmentForm
        customer={c}
        channels={[]}
        lockName
        lockCr={false}
        userRole={role}
        canSubmit
        sessionUserId="u1"
        gate="CORE"
      />
    );

  it('phase 2: the notes alone post patch v2 — that field, the value the page loaded, no branch', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Closed Fridays' } });
    replies.push(saved());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(sent).toHaveLength(1));
    const { submissionId, ...body } = sent[0]!.body;
    expect(isSubmissionId(submissionId)).toBe(true);
    expect(body).toEqual({
      v: 2,
      customerId: 'cust1',
      isDraft: false,
      customer: { notes: 'Closed Fridays' },
      customerBase: { notes: null },
      branches: [],
    });
  });

  it('phase 2 (F20): emptying the alt phone posts it as null — a clear the old form could not send', async () => {
    renderAs('MANAGER', { ...customer, altPhone: '+96899887766' });
    fireEvent.change(screen.getByLabelText('Alt phone'), { target: { value: '' } });
    replies.push(saved());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body.customer).toEqual({ altPhone: null });
    expect(sent[0]!.body.customerBase).toEqual({ altPhone: '+96899887766' });
  });

  it('phase 2: a restored draft sends only what differs from the page — never a branch the page does not show', async () => {
    const b1 = {
      address: 'Way 1, Ruwi',
      areaDescription: '',
      gps: { lat: 23.5, lng: 58.3, accuracy: 5, capturedAt: '2026-09-24T08:00:00.000Z' },
      dayOfVisit: 'SUN',
      openingHours: '',
      deliveryWindow: '',
      coolers: 0,
      stands: 0,
      bottles: 0,
    };
    window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        legalName: 'Al Noor',
        crNumber: '',
        channelId: '',
        subChannelId: '',
        primaryPhone: '+96891234567',
        altPhone: '',
        contactPerson: 'Said (typed offline)',
        contactRole: '',
        notes: '',
        // Written before a route handover: b-gone is no longer this salesman's.
        branchStates: { b1, 'b-gone': { ...b1, address: 'Another route now' } },
        // Recent: a copy is kept for seven days (finding 5).
        savedAt: Date.now() - 60_000,
        base: enrichmentBase(customer),
      })
    );
    renderForm();
    expect(screen.getByDisplayValue('Said (typed offline)')).toBeTruthy();
    replies.push(saved());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body).toMatchObject({
      customer: { contactPerson: 'Said (typed offline)' },
      customerBase: { contactPerson: 'Said' },
      branches: [],
    });
    expect(Object.keys(sent[0]!.body.customer as object)).toEqual(['contactPerson']);
  });

  it('phase 2: a draft saved before item 22, with no starting values, is dropped with the reason', () => {
    window.localStorage.setItem(draftKey, JSON.stringify({ contactPerson: 'Said (typed offline)', savedAt: Date.now() }));
    renderForm();
    expect(screen.queryByDisplayValue('Said (typed offline)')).toBeNull();
    expect(screen.getByText(/older than the latest server changes/)).toBeTruthy();
  });

  const staleContact = () =>
    answer({
      ok: false,
      code: 'STALE_FIELDS',
      message: STALE_FIELDS_MESSAGE,
      fields: { 'customer.contactPerson': STALE_FIELD_MESSAGE },
      current: { 'customer.contactPerson': 'Omar' },
    });
  const conflictList = () => screen.queryByRole('region', { name: 'Changed after you opened this form' });

  it('ruling 1: STALE_FIELDS keeps his typing, shows the value saved now, and holds Submit until he chooses', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Contact person *'), { target: { value: 'Said Al Harthy' } });
    replies.push(staleContact());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(conflictList()).not.toBeNull());
    const list = conflictList()!;
    expect(within(list).getByText('Contact person')).toBeTruthy();
    expect(within(list).getByText('Now: Omar')).toBeTruthy();
    expect(screen.getByDisplayValue('Said Al Harthy')).toBeTruthy();
    expect(screen.getByText(STALE_FIELD_MESSAGE)).toBeTruthy(); // beside the field
    expect(screen.getByRole('alert').textContent).toBe(STALE_FIELDS_MESSAGE);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(submitBtn()).toBeDisabled();
    // Nothing moved by itself: a Save draft still carries the base the page loaded.
    replies.push(answer({ ok: true, data: { editId: 'd1', state: 'DRAFT', submittedAt: null, replayed: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.body).toMatchObject({ isDraft: true, customerBase: { contactPerson: 'Said' } });
    expect(sent[1]!.body).not.toHaveProperty('customerOverrides');
    expect(conflictList()).not.toBeNull();
    expect(submitBtn()).toBeDisabled();
  });

  it('ruling 1: "Keep mine" sends his value over the one saved now, knowingly — a new id, and the phone copy moves its base', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Contact person *'), { target: { value: 'Said Al Harthy' } });
    replies.push(staleContact());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(conflictList()).not.toBeNull());
    fireEvent.click(within(conflictList()!).getByRole('button', { name: 'Keep mine' }));
    expect(conflictList()).toBeNull();
    expect(screen.queryByText(STALE_FIELD_MESSAGE)).toBeNull();
    expect(submitBtn()).toBeEnabled();
    // The phone copy now starts from the value he saw, so a reload restores it
    // while that value is still the saved one.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    const copy = JSON.parse(window.localStorage.getItem(draftKey)!);
    expect(copy.base).toBe(enrichmentBase({ ...customer, contactPerson: 'Omar' }));
    expect(copy.kept).toEqual({ customer: ['contactPerson'], branches: {} });

    replies.push(saved('SUBMITTED'));
    fireEvent.click(submitBtn());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.body).toMatchObject({
      v: 2,
      customer: { contactPerson: 'Said Al Harthy' },
      customerBase: { contactPerson: 'Omar' },
      customerOverrides: ['contactPerson'],
    });
    expect(sent[1]!.body.submissionId).not.toBe(sent[0]!.body.submissionId);
  });

  it('ruling 1: after "Keep mine", a reload restores the draft while that value is still saved — and still says it replaces it', async () => {
    const first = renderForm();
    fireEvent.change(screen.getByLabelText('Contact person *'), { target: { value: 'Said Al Harthy' } });
    replies.push(staleContact());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(conflictList()).not.toBeNull());
    fireEvent.click(within(conflictList()!).getByRole('button', { name: 'Keep mine' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    first.unmount();
    // The page reloads with the value saved now.
    savedSinceLoad.clear();
    renderAs('MANAGER', { ...customer, contactPerson: 'Omar' });
    expect(screen.getByText('Restored a local draft from your last visit.')).toBeTruthy();
    expect(screen.getByDisplayValue('Said Al Harthy')).toBeTruthy();
    replies.push(saved());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.body).toMatchObject({
      customer: { contactPerson: 'Said Al Harthy' },
      customerBase: { contactPerson: 'Omar' },
      customerOverrides: ['contactPerson'],
    });
  });

  it('ruling 1: "Use this value" takes the value saved now into the box, and the field is no longer sent', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Contact person *'), { target: { value: 'Said Al Harthy' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Closed Fridays' } });
    replies.push(staleContact());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(conflictList()).not.toBeNull());
    fireEvent.click(within(conflictList()!).getByRole('button', { name: 'Use this value' }));
    expect(screen.getByDisplayValue('Omar')).toBeTruthy();
    replies.push(saved());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.body).toMatchObject({ customer: { notes: 'Closed Fridays' }, customerBase: { notes: null } });
    expect(sent[1]!.body.customer).not.toHaveProperty('contactPerson');
  });

  it('ruling 1: a conflicting field typed back to what the page loaded is no longer in conflict', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Contact person *'), { target: { value: 'Said Al Harthy' } });
    replies.push(staleContact());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(conflictList()).not.toBeNull());
    fireEvent.change(screen.getByLabelText('Contact person *'), { target: { value: 'Said' } });
    expect(conflictList()).toBeNull();
    expect(submitBtn()).toBeEnabled();
  });

  // Review finding 6. Whichever the sub-channel's own answer was, and whether
  // it came first: the page-load sub-channel of another channel never returns,
  // and nothing clears the live one.
  for (const subFirst of [null, 'Use this value', 'Keep mine'] as const) {
    it(`"Use this value" on the channel takes the channel and sub-channel saved now as one pair${
      subFirst ? ` — after "${subFirst}" on the sub-channel` : ''
    }`, async () => {
      const channels = ['A', 'B', 'C'].map((k) => ({
        id: `ch${k}`,
        key: k,
        label: `Channel ${k}`,
        subChannels: [{ id: `sub${k}`, key: `${k}1`, label: `Sub ${k}1` }],
      }));
      render(
        <EnrichmentForm
          customer={{ ...customer, channelId: 'chA', subChannelId: 'subA' }}
          channels={channels}
          lockName
          lockCr={false}
          userRole="MANAGER"
          canSubmit
          sessionUserId="u1"
          gate="CORE"
        />
      );
      fireEvent.change(screen.getByLabelText('Channel *'), { target: { value: 'chC' } });
      fireEvent.change(screen.getByLabelText('Sub-channel'), { target: { value: 'subC' } });
      fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Closed Fridays' } });
      // Meanwhile a Steward moved it to B / B1: both fields come back stale.
      replies.push(
        answer({
          ok: false,
          code: 'STALE_FIELDS',
          message: STALE_FIELDS_MESSAGE,
          fields: { 'customer.channelId': STALE_FIELD_MESSAGE, 'customer.subChannelId': STALE_FIELD_MESSAGE },
          current: { 'customer.channelId': 'chB', 'customer.subChannelId': 'subB' },
        })
      );
      fireEvent.click(submitBtn());
      await waitFor(() => expect(conflictList()).not.toBeNull());
      const item = (label: string) => within(within(conflictList()!).getByText(label).closest('li')!);
      if (subFirst) fireEvent.click(item('Sub-channel').getByRole('button', { name: subFirst }));
      fireEvent.click(item('Channel').getByRole('button', { name: 'Use this value' }));
      // One answer for the pair: no sub-channel conflict left to answer on its own.
      expect(conflictList()).toBeNull();
      expect(screen.getByLabelText('Channel *')).toHaveValue('chB');
      expect(screen.getByLabelText('Sub-channel')).toHaveValue('subB');
      replies.push(saved());
      fireEvent.click(submitBtn());
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]!.body).toMatchObject({ customer: { notes: 'Closed Fridays' }, customerBase: { notes: null } });
      expect(Object.keys(sent[1]!.body.customer as object)).toEqual(['notes']);
      expect(sent[1]!.body).not.toHaveProperty('customerOverrides');
    });
  }

  // Post-merge review of phase 2, finding 2. Loaded A / A1; an import moved the
  // customer to B and cleared the sub-channel; he picks C, which empties the
  // sub-channel box. His null equals the saved one, so only the channel is
  // stale — and the answer carries the saved sub-channel beside it.
  const threeChannels = ['A', 'B', 'C'].map((k) => ({
    id: `ch${k}`,
    key: k,
    label: `Channel ${k}`,
    subChannels: [{ id: `sub${k}`, key: `${k}1`, label: `Sub ${k}1` }],
  }));
  const renderOnA = () =>
    render(
      <EnrichmentForm
        customer={{ ...customer, channelId: 'chA', subChannelId: 'subA' }}
        channels={threeChannels}
        lockName
        lockCr={false}
        userRole="MANAGER"
        canSubmit
        sessionUserId="u1"
        gate="CORE"
      />
    );
  const conflictItem = (label: string) => within(within(conflictList()!).getByText(label).closest('li')!);

  for (const [choice, channelAfter, picked, expected] of [
    [
      'Use this value',
      'chB',
      'subB',
      { customer: { subChannelId: 'subB' }, customerBase: { subChannelId: null } },
    ],
    [
      'Keep mine',
      'chC',
      'subC',
      {
        customer: { channelId: 'chC', subChannelId: 'subC' },
        customerBase: { channelId: 'chB', subChannelId: null },
        customerOverrides: ['channelId'],
      },
    ],
  ] as const) {
    it(`post-merge finding 2: after "${choice}" on a channel that alone was stale, a sub-channel picked next goes against the one saved — no second conflict`, async () => {
      renderOnA();
      fireEvent.change(screen.getByLabelText('Channel *'), { target: { value: 'chC' } });
      replies.push(
        answer({
          ok: false,
          code: 'STALE_FIELDS',
          message: STALE_FIELDS_MESSAGE,
          fields: { 'customer.channelId': STALE_FIELD_MESSAGE },
          current: { 'customer.channelId': 'chB', 'customer.subChannelId': null },
        })
      );
      fireEvent.click(submitBtn());
      await waitFor(() => expect(conflictList()).not.toBeNull());
      // The sub-channel is no conflict: nothing asks him about it.
      expect(within(conflictList()!).queryByText('Sub-channel')).toBeNull();
      fireEvent.click(conflictItem('Channel').getByRole('button', { name: choice }));
      expect(conflictList()).toBeNull();
      expect(screen.getByLabelText('Channel *')).toHaveValue(channelAfter);
      expect(screen.getByLabelText('Sub-channel')).toHaveValue('');
      fireEvent.change(screen.getByLabelText('Sub-channel'), { target: { value: picked } });
      replies.push(saved());
      fireEvent.click(submitBtn());
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]!.body).toMatchObject(expected);
      expect(Object.keys(sent[1]!.body.customer as object)).toEqual(Object.keys(expected.customer));
      if (!('customerOverrides' in expected)) expect(sent[1]!.body).not.toHaveProperty('customerOverrides');
      // As the server judges it against the saved null: a change, not stale again.
      const base = (sent[1]!.body.customerBase as Record<string, string | null>).subChannelId;
      expect(classifyAgainstLive('customer.subChannelId', base, picked, null)).toBe('CHANGE');
    });
  }

  it('post-merge finding 2: "Keep mine" on the channel leaves a sub-channel conflict beside it to its own answer, which still says what it replaces', async () => {
    renderOnA();
    fireEvent.change(screen.getByLabelText('Channel *'), { target: { value: 'chC' } });
    fireEvent.change(screen.getByLabelText('Sub-channel'), { target: { value: 'subC' } });
    replies.push(
      answer({
        ok: false,
        code: 'STALE_FIELDS',
        message: STALE_FIELDS_MESSAGE,
        fields: { 'customer.channelId': STALE_FIELD_MESSAGE, 'customer.subChannelId': STALE_FIELD_MESSAGE },
        current: { 'customer.channelId': 'chB', 'customer.subChannelId': 'subB' },
      })
    );
    fireEvent.click(submitBtn());
    await waitFor(() => expect(conflictList()).not.toBeNull());
    fireEvent.click(conflictItem('Channel').getByRole('button', { name: 'Keep mine' }));
    expect(within(conflictList()!).queryByText('Channel')).toBeNull();
    expect(submitBtn()).toBeDisabled();
    fireEvent.click(conflictItem('Sub-channel').getByRole('button', { name: 'Keep mine' }));
    expect(conflictList()).toBeNull();
    replies.push(saved());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.body).toMatchObject({
      customer: { channelId: 'chC', subChannelId: 'subC' },
      customerBase: { channelId: 'chB', subChannelId: 'subB' },
      customerOverrides: ['channelId', 'subChannelId'],
    });
  });

  it('FORM_OUTDATED: says to reload, at the top and beside the button, with no Try again', async () => {
    renderForm();
    replies.push(
      answer({ ok: false, code: 'FORM_OUTDATED', message: FORM_OUTDATED_MESSAGE, fields: { _form: FORM_OUTDATED_MESSAGE } })
    );
    fireEvent.click(submitBtn());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(FORM_OUTDATED_MESSAGE));
    expect(screen.getAllByText(FORM_OUTDATED_MESSAGE)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('phase 2: an error with no line of its own is said at the top; one with a line, beside it; an unseen branch says reload', async () => {
    renderForm();
    replies.push(
      answer({
        ok: false,
        code: 'VALIDATION_FAILED',
        message: 'x',
        fields: {
          'customer.notes': 'Notes are too long.',
          'customer.contactPerson': 'Contact person must be at least 2 characters.',
          'branch.b9.gps': 'Branch MCT-0012: GPS coordinates are required.',
        },
      })
    );
    fireEvent.click(submitBtn());
    await waitFor(() => expect(screen.getByText('Contact person must be at least 2 characters.')).toBeTruthy());
    expect(screen.getByText(/^Notes are too long\./).textContent).toBe(
      `Notes are too long. · Branch MCT-0012: GPS coordinates are required. ${RELOAD_FOR_BRANCH_HINT}`
    );
  });

  const COUNTED = 'Counted at the shop (tick even if there is none)';

  it('F21: entering a count ticks "Counted", which a count then holds on; the submit sends both', async () => {
    renderForm();
    const tick = screen.getByRole('checkbox', { name: COUNTED });
    expect(tick).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Increase Coolers' }));
    expect(tick).toBeChecked();
    expect(tick).toBeDisabled();
    replies.push(saved());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body.branches).toEqual([
      { branchId: 'b1', coolersCount: 1, equipmentConfirmed: true, base: { coolersCount: 0, equipmentConfirmed: false } },
    ]);
  });

  it('F21: a salesman ticks "Counted" with nothing there to count; once it is on file he sees it said, with nothing to untick', async () => {
    renderAs('SALESMAN');
    fireEvent.click(screen.getByRole('checkbox', { name: COUNTED }));
    replies.push(answer({ ok: true, data: { editId: 'd1', state: 'DRAFT', submittedAt: null, replayed: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body.branches).toEqual([
      { branchId: 'b1', equipmentConfirmed: true, base: { equipmentConfirmed: false } },
    ]);
    cleanup();
    renderAs('SALESMAN', { ...customer, branches: [{ ...customer.branches[0]!, equipmentConfirmed: true }] });
    expect(screen.getByText('✓ Equipment counted')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: COUNTED })).toBeNull();
  });

  it('F21, owner decision 3: a Manager can take "Counted" back', async () => {
    renderAs('MANAGER', { ...customer, branches: [{ ...customer.branches[0]!, equipmentConfirmed: true }] });
    const tick = screen.getByRole('checkbox', { name: COUNTED });
    expect(tick).toBeChecked();
    fireEvent.click(tick);
    replies.push(saved());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body.branches).toEqual([
      { branchId: 'b1', equipmentConfirmed: false, base: { equipmentConfirmed: true } },
    ]);
  });

  // Review findings 1 and 4: "Counted" is outside the draft's starting values,
  // so a Steward's untick does not make the phone copy stale.
  type Loaded = ComponentProps<typeof EnrichmentForm>['customer'];
  const counted = (c: Loaded): Loaded => ({
    ...c,
    branches: [{ ...c.branches[0]!, equipmentConfirmed: true }],
  });
  const autosaved = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });

  it('an untouched "Counted" carried in the phone copy does not come back over an untick made since', async () => {
    // A salesman's form needs a channel to submit under CORE.
    const onFile: Loaded = { ...customer, channelId: 'ch1' };
    const visit = renderAs('SALESMAN', counted(onFile));
    expect(screen.getByText('✓ Equipment counted')).toBeTruthy();
    // He types a note and leaves without touching "Counted"; the autosave wrote
    // the copy, "Counted" carried along in it. (Finding 5: a form he did not
    // change at all leaves no copy any more.)
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Closed Fridays' } });
    await autosaved();
    expect(JSON.parse(window.localStorage.getItem(draftKey)!).branchStates.b1).toMatchObject({
      confirmed: true,
      confirmedLoaded: true,
    });
    visit.unmount();
    // A Steward takes "Counted" back, and he opens the form again.
    renderAs('SALESMAN', onFile);
    expect(screen.getByText('Restored a local draft from your last visit.')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: COUNTED })).not.toBeChecked();
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Closed Fridays' } });
    replies.push(saved('SUBMITTED'));
    fireEvent.click(submitBtn());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body).toMatchObject({ customer: { notes: 'Closed Fridays' }, branches: [] });
  });

  it("a Manager's untick survives a reload before the submit", async () => {
    const visit = renderAs('MANAGER', counted(customer));
    fireEvent.click(screen.getByRole('checkbox', { name: COUNTED }));
    await autosaved();
    visit.unmount();
    renderAs('MANAGER', counted(customer));
    expect(screen.getByText('Restored a local draft from your last visit.')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: COUNTED })).not.toBeChecked();
    replies.push(saved());
    fireEvent.click(submitBtn());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body.branches).toEqual([
      { branchId: 'b1', equipmentConfirmed: false, base: { equipmentConfirmed: true } },
    ]);
  });
});

describe('the new-customer form', () => {
  const newKey = 'nmwc:create:u1:new';
  const sid = '3f1c1d2e-7a4b-4c5d-9e8f-0a1b2c3d4e5f';
  const renderCreate = () => render(<CreateCustomerForm channels={[]} initial={null} sessionUserId="u1" />);
  const seed = (extra: Record<string, unknown> = {}) =>
    window.localStorage.setItem(newKey, JSON.stringify({ legalName: 'Blue Sea Cafe', crNumber: '7654321', ...extra }));
  // A saved draft with everything filled in, so Submit is enabled (the mocked
  // slots attach their photos on mount).
  const channels = [{ id: 'ch1', key: 'retail', label: 'Retail', subChannels: [{ id: 'sc1', key: 'grocery', label: 'Grocery' }] }];
  const complete: CreateFormInitial = {
    editId: 'd7',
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
        gpsCapturedAt: '2026-09-24T08:00:00.000Z',
        gpsManualReason: null,
        dayOfVisit: 'SUN',
        openingHours: '',
        deliveryWindow: '',
        coolersCount: 0,
        standsCount: 0,
        emptyBottlesCount: 0,
        shopPhotoAttachmentId: 'att-shop',
        signboardPhotoAttachmentId: 'att-sign',
        extraPhotoAttachmentIds: [],
      },
    ],
  };

  it('a send with no answer is remembered on the phone — and the autosave keeps it there', async () => {
    renderCreate();
    fireEvent.change(screen.getByLabelText(/Legal name/), { target: { value: 'Blue Sea Cafe' } });
    replies.push(noAnswer);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByRole('button', { name: 'Try again' });
    // Let the debounced autosave rewrite the copy: it must carry the ids too
    // (post-merge review: read too early, the check passed without them).
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    const stored = JSON.parse(window.localStorage.getItem(newKey)!);
    expect(stored.legalName).toBe('Blue Sea Cafe');
    expect(stored.unanswered).toEqual([sent[0]!.body.submissionId]);
    expect(isSubmissionId(stored.unanswered[0])).toBe(true);
  });

  it('the id is on the phone BEFORE the send — a reload mid-send can still ask', async () => {
    const first = renderCreate();
    fireEvent.change(screen.getByLabelText(/Legal name/), { target: { value: 'Blue Sea Cafe' } });
    let dropSend!: (e: Error) => void;
    replies.push(() => new Promise<Response>((_resolve, reject) => (dropSend = reject))); // the send does not answer
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    const stored = JSON.parse(window.localStorage.getItem(newKey)!);
    expect(stored.unanswered).toEqual([sent[0]!.body.submissionId]);
    // The tab is killed mid-send; the reload asks about that id.
    first.unmount();
    replies.push(answer({ ok: true, data: null }));
    renderCreate();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.url).toBe(`/api/forms/customer-create?submissionId=${sent[0]!.body.submissionId}`);
    // End the dead tab's send (in the app, postForm's timeout always ends one).
    // While the forms used useTransition, one left pending for good kept
    // `pending` true in every later test in this file — Try again read
    // "Trying…" and stayed disabled. The same entanglement with a stalled
    // server action was the post-merge review's defect in the app (see
    // holdAnAction); BranchStatusActions still uses a transition.
    await act(async () => {
      dropSend(new TypeError('Failed to fetch'));
    });
  });

  it('a refused send comes off the list — it did not land', async () => {
    renderCreate();
    fireEvent.change(screen.getByLabelText(/Legal name/), { target: { value: 'Blue Sea Cafe' } });
    replies.push(answer({ ok: false, code: 'VALIDATION_FAILED', message: 'x', fields: { 'customer.legalName': 'Too short.' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(screen.getByText('Too short.')).toBeTruthy());
    expect(JSON.parse(window.localStorage.getItem(newKey) ?? '{}').unanswered ?? []).toEqual([]);
  });

  it('reloaded after a send that got no answer: it asks, and says the send arrived', async () => {
    seed({ unanswered: [sid] });
    replies.push(answer({ ok: true, data: { editId: 'e1', state: 'SUBMITTED', submittedAt: '2026-09-25T06:42:00.000Z', replayed: true } }));
    renderCreate();
    await waitFor(() => expect(screen.getByText(/^Your last send arrived after all\. ✓ Already received at/)).toBeTruthy());
    expect(sent.map((x) => `${x.method} ${x.url}`)).toEqual([`GET /api/forms/customer-create?submissionId=${sid}`]);
    // The request is on the server: the phone copy goes, and nothing is sent again.
    expect(window.localStorage.getItem(newKey)).toBeNull();
    expect(screen.getByRole('button', { name: 'Sent ✓' })).toBeTruthy();
    // …and a typo fixed now does not refill the never-saved copy with this shop.
    fireEvent.change(screen.getByLabelText(/Legal name/), { target: { value: 'Blue Sea Cafe (fixed)' } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(window.localStorage.getItem(newKey)).toBeNull();
  });

  it('reloaded, and the send landed as a DRAFT: opens it by a document load, and nothing refills the phone copy', async () => {
    seed({ unanswered: [sid] });
    replies.push(answer({ ok: true, data: { editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true } }));
    window.history.replaceState(null, '', '/customers/new'); // the draft is opened over this page only
    renderCreate();
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/customers/new?edit=d9', 'shut'));
    window.history.replaceState(null, '', '/');
    // The restore armed an autosave; it must not write the copy back after the
    // removal (post-merge review). Nothing takes a keystroke before the page goes.
    expect(screen.queryAllByRole('textbox')).toEqual([]);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(window.localStorage.getItem(newKey)).toBeNull();
  });

  it('an autosave already due when the check finds the request does not write the copy back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      seed({ unanswered: [sid] });
      let answerCheck!: (r: Response) => void;
      replies.push(() => new Promise<Response>((resolve) => (answerCheck = resolve)));
      renderCreate(); // the restore sets fields, arming the 500 ms autosave
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(sent).toHaveLength(1);
      await act(async () => {
        vi.advanceTimersByTime(499);
        answerCheck(
          new Response(JSON.stringify({ ok: true, data: { editId: 'e1', state: 'SUBMITTED', submittedAt: null, replayed: true } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        // Let the check's continuation run (it drops the copy) — but fire the
        // due timer BEFORE React re-renders, which would otherwise clear it.
        for (let i = 0; i < 50 && window.localStorage.getItem(newKey) !== null; i++) await Promise.resolve();
        expect(window.localStorage.getItem(newKey)).toBeNull();
        vi.advanceTimersByTime(1);
      });
      expect(window.localStorage.getItem(newKey)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a check still waiting when the form goes does nothing to the page he moved to', async () => {
    seed({ unanswered: [sid] });
    let answerCheck!: (r: Response) => void;
    replies.push(() => new Promise<Response>((resolve) => (answerCheck = resolve)));
    const view = renderCreate();
    await waitFor(() => expect(sent).toHaveLength(1));
    view.unmount(); // he tapped Work
    await act(async () => {
      answerCheck(
        new Response(JSON.stringify({ ok: true, data: { editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(newKey)).not.toBeNull();
  });

  it('reloaded, and the send did not land: the usual restore — rebuild what the phone did not keep', async () => {
    seed({ unanswered: [sid] });
    replies.push(answer({ ok: true, data: null }));
    renderCreate();
    await waitFor(() => expect(screen.getByText(/^Restored the details you typed on this phone\. Branch details/)).toBeTruthy());
    // Held until he says it is this shop (code review 2026-11-10, review of finding 4).
    fireEvent.click(screen.getByRole('button', { name: /^Continue / }));
    expect(screen.getByDisplayValue('Blue Sea Cafe')).toBeTruthy();
  });

  it('reloaded with no signal to ask: says the send may have arrived, before inviting a rebuild', async () => {
    seed({ unanswered: [sid] });
    replies.push(noAnswer);
    renderCreate();
    await waitFor(() => expect(screen.getByText(/Your last send got no answer and may have arrived/)).toBeTruthy());
    // Held until he says it is this shop (code review 2026-11-10, review of finding 4).
    fireEvent.click(screen.getByRole('button', { name: /^Continue / }));
    expect(screen.getByDisplayValue('Blue Sea Cafe')).toBeTruthy();
  });

  // Item 22 review: the send kept on the phone is not in this mount's
  // SubmissionIds, and the offline notice read "nothing was sent" over it.
  it('reloaded, the check got no answer, then an offline send: still says the earlier send may have arrived', async () => {
    seed({ unanswered: [sid] });
    replies.push(noAnswer);
    renderCreate();
    await waitFor(() => expect(screen.getByText(/Your last send got no answer and may have arrived/)).toBeTruthy());
    // Held until he says it is this shop (code review 2026-11-10, review of finding 4).
    fireEvent.click(screen.getByRole('button', { name: /^Continue / }));
    goOffline();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(OFFLINE_AFTER_EARLIER_MESSAGE));
    // …and it stays on the phone for the next reload to ask about; this try's own id did not leave.
    expect(JSON.parse(window.localStorage.getItem(newKey)!).unanswered).toEqual([sid]);
  });

  // Item 22 review: `refused || (unread && !triedBefore)` had no test at all —
  // both of these mutants passed every form test.
  it('no answer, then an offline Try again: the send that may have landed stays on the phone', async () => {
    renderCreate();
    fireEvent.change(screen.getByLabelText(/Legal name/), { target: { value: 'Blue Sea Cafe' } });
    replies.push(noAnswer);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    const id = sent[0]!.body.submissionId;
    goOffline();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(OFFLINE_AFTER_UNCONFIRMED_MESSAGE));
    expect(sent[1]!.body.submissionId).toBe(id);
    expect(JSON.parse(window.localStorage.getItem(newKey)!).unanswered).toEqual([id]);
  });

  it('a first Save draft with no signal left nothing to ask about', async () => {
    renderCreate();
    fireEvent.change(screen.getByLabelText(/Legal name/), { target: { value: 'Blue Sea Cafe' } });
    goOffline();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(OFFLINE_MESSAGE));
    expect(JSON.parse(window.localStorage.getItem(newKey) ?? '{}').unanswered ?? []).toEqual([]);
  });

  // Item 22 review: the autosave wrote an empty copy on every visit, and the
  // next one said "Restored the details you typed" over a blank form.
  it('a visit that typed nothing leaves no copy, and the next visit claims no restore', async () => {
    slotMock.attached = false; // nothing typed, and no photo taken either (finding 4)
    const first = renderCreate();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(window.localStorage.getItem(newKey)).toBeNull();
    first.unmount();
    renderCreate();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByText(/^Restored the details you typed/)).toBeNull();
  });

  it('clearing every field removes the copy — the old text does not come back', async () => {
    slotMock.attached = false; // text only: a photo on the form would be unsent work too (finding 4)
    const first = renderCreate();
    fireEvent.change(screen.getByLabelText(/Legal name/), { target: { value: 'Blue Sea Cafe' } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(JSON.parse(window.localStorage.getItem(newKey)!).legalName).toBe('Blue Sea Cafe');
    fireEvent.change(screen.getByLabelText(/Legal name/), { target: { value: '' } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(window.localStorage.getItem(newKey)).toBeNull();
    first.unmount();
    renderCreate();
    expect(screen.queryByText(/^Restored the details you typed/)).toBeNull();
    expect(screen.queryByDisplayValue('Blue Sea Cafe')).toBeNull();
  });

  it('an empty form whose send got no answer keeps its copy — the id still has to be asked about', async () => {
    renderCreate(); // the mount arms the autosave; the send goes before it fires
    replies.push(noAnswer);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByRole('button', { name: 'Try again' });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(JSON.parse(window.localStorage.getItem(newKey)!).unanswered).toEqual([sent[0]!.body.submissionId]);
  });

  it('an empty copy already on the phone (written before this fix) is not announced as restored', async () => {
    window.localStorage.setItem(
      newKey,
      JSON.stringify({ legalName: '  ', crNumber: '', paymentTerms: 'CASH', notes: '', savedAt: 1, unanswered: [] })
    );
    renderCreate();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByText(/^Restored the details you typed/)).toBeNull();
  });

  it.each([
    ['a typed field', { legalName: 'Blue Sea Cafe' }],
    ['Credit chosen, nothing else', { paymentTerms: 'CREDIT' }],
  ])('a copy with %s in it is restored, and says so', async (_l, copy) => {
    window.localStorage.setItem(newKey, JSON.stringify(copy));
    renderCreate();
    await waitFor(() => expect(screen.getByText(/^Restored the details you typed on this phone\. Branch details/)).toBeTruthy());
  });

  it('Submit waits while a photo is still uploading — it is not in the payload yet, and leaving for Work would abort it', async () => {
    render(<CreateCustomerForm channels={channels} initial={complete} sessionUserId="u1" />);
    const submitBtn = () => screen.getByRole('button', { name: 'Submit for approval ▶' });
    await waitFor(() => expect(submitBtn()).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button', { name: 'start FREE upload' })[0]!);
    expect(submitBtn()).toBeDisabled();
    expect(submitBtn().title).toBe(PHOTO_UPLOADING_MESSAGE);
    expect(screen.getByText(PHOTO_UPLOADING_MESSAGE)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
    fireEvent.click(submitBtn());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(sent).toHaveLength(0);
    expect(nav.hardReplace).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: 'finish FREE upload' })[0]!);
    expect(submitBtn()).toBeEnabled();
    replies.push(answer({ ok: true, data: { editId: 'd7', state: 'SUBMITTED', submittedAt: null, replayed: false } }));
    fireEvent.click(submitBtn());
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/work'));
  });

  it('every slot holds it: CR, each credit document, a guarantee kept from before, shop, signboard and both FREE', async () => {
    const credit: CreateFormInitial = {
      ...complete,
      customer: { ...complete.customer, paymentTerms: 'CREDIT', email: 'accounts@bluesea.om' },
      credit: { requestedCreditLimit: 500, requestedPaymentTermDays: 30 },
      guaranteeAttachmentIds: ['att-g1'],
      creditDocuments: { ID_CARD: ['att-i1'], MEMBERSHIP_CERT: ['att-m1'], VAT_CERT: ['att-v1'], TAX_CARD: ['att-t1'] },
    };
    render(<CreateCustomerForm channels={channels} initial={credit} sessionUserId="u1" />);
    const submitBtn = () => screen.getByRole('button', { name: 'Submit for approval ▶' });
    await waitFor(() => expect(submitBtn()).toBeEnabled());
    const kinds = screen.getAllByRole('button', { name: /^start \w+ upload$/ }).map((b) => b.textContent);
    for (const k of ['CR', 'GUARANTEE', 'SHOP', 'SIGNBOARD', 'FREE']) expect(kinds).toContain(`start ${k} upload`);
    expect(kinds.filter((k) => k === 'start FREE upload')).toHaveLength(2);
    // Owner decisions 2026-10-11: each credit document's page on file AND the
    // empty slot for the next one; the guarantee kept from before, with none
    // offered (the guarantee is switched off).
    for (const k of ['ID_CARD', 'MEMBERSHIP_CERT', 'VAT_CERT', 'TAX_CARD']) {
      expect(kinds.filter((x) => x === `start ${k} upload`), k).toHaveLength(2);
    }
    expect(kinds.filter((k) => k === 'start GUARANTEE upload')).toHaveLength(1);
    kinds.forEach((kind, i) => {
      fireEvent.click(screen.getAllByRole('button', { name: /^start \w+ upload$/ })[i]!);
      expect(submitBtn(), `${kind} #${i}`).toBeDisabled();
      fireEvent.click(screen.getAllByRole('button', { name: /^finish \w+ upload$/ })[i]!);
      expect(submitBtn(), `${kind} #${i}`).toBeEnabled();
    });
  });

  it('no slot takes a new photo while a submit is on its way — it could not be in the request that left', async () => {
    render(<CreateCustomerForm channels={channels} initial={complete} sessionUserId="u1" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Submit for approval ▶' })).toBeEnabled());
    const locks = () => [...document.querySelectorAll('[data-slot]')].map((e) => e.getAttribute('data-locked'));
    expect(locks().length).toBeGreaterThan(0);
    expect(new Set(locks())).toEqual(new Set(['no']));
    let reply!: (r: Response) => void;
    replies.push(() => new Promise<Response>((resolve) => (reply = resolve)));
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    try {
      await waitFor(() => expect(new Set(locks())).toEqual(new Set(['yes'])));
    } finally {
      await act(async () => {
        reply(await answer({ ok: true, data: { editId: 'd7', state: 'SUBMITTED', submittedAt: null, replayed: false } })());
      });
    }
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/work'));
    expect(new Set(locks())).toEqual(new Set(['yes']));
  });

  it('Try again of a Submit waits for a photo too', async () => {
    render(<CreateCustomerForm channels={channels} initial={complete} sessionUserId="u1" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Submit for approval ▶' })).toBeEnabled());
    replies.push(noAnswer);
    fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
    await screen.findByRole('button', { name: 'Try again' });
    fireEvent.click(screen.getByRole('button', { name: 'start CR upload' }));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(sent).toHaveLength(1);
    expect(nav.hardReplace).not.toHaveBeenCalled();
  });

  it('an answer frees the buttons and the photos at once, while some other server action is still in flight', async () => {
    render(<CreateCustomerForm channels={channels} initial={complete} sessionUserId="u1" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Submit for approval ▶' })).toBeEnabled());
    const locks = () => [...document.querySelectorAll('[data-slot]')].map((e) => e.getAttribute('data-locked'));
    const release = holdAnAction();
    try {
      replies.push(noAnswer);
      fireEvent.click(screen.getByRole('button', { name: 'Submit for approval ▶' }));
      await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/cannot tell if it arrived/));
      await waitFor(() => expect(screen.getByRole('alert').querySelector('button')!.textContent).toBe('Try again'));
      expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Submit for approval ▶' })).toBeEnabled();
      expect(new Set(locks())).toEqual(new Set(['no']));

      replies.push(answer({ ok: true, data: { editId: 'd7', state: 'DRAFT', submittedAt: null, replayed: false } }));
      fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
      await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^✓ Draft saved/));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled());
      expect(screen.getByRole('button', { name: 'Submit for approval ▶' })).toBeEnabled();
      expect(new Set(locks())).toEqual(new Set(['no']));
    } finally {
      await release();
    }
  });
});
