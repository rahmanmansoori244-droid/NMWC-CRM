/**
 * Owner decisions 2026-12-19: the form that sends renewed credit papers of an
 * existing credit customer (app/(app)/customers/[id]/renew-papers/RenewPapersForm.tsx).
 *
 *   - Each of the four papers stands alone: its name, "On file" or not, and Renew,
 *     which opens its 1 to 4 pages. A chosen paper is sent whole; one that is not
 *     chosen is not sent, whatever pages were taken of it.
 *   - Several go in ONE request. A paper with no page, or a photo still going up,
 *     holds Submit, and the bar says which.
 *   - One that was sent back opens with the papers he still has to send and the
 *     pages it still holds of them; he keeps, removes or adds. A paper he leaves out
 *     stays on his list (owner rule 12), and the form says so.
 *   - It is sent as every field form is (item 22): the same id again after no
 *     answer, a refusal said where it belongs, a document load once it arrived.
 *   - A photo that was not uploaded holds Submit: sent without it, the paper would pass
 *     for a whole one.
 *   - The pages are kept on the phone until they are sent (ids only), so Back, a reload
 *     or a dropped tab does not cost him the photos. Which list they are in, and what is not
 *     put back, is lib/paper-copies.ts (paper-copies.test.ts); here, what he sees of it.
 *     Until they are read nothing on the form can be tapped.
 *
 * The camera slot is mocked (tests/unit/photo-*.test.tsx hold it); which of the
 * four a customer has, and which pages he has sent, is the page's
 * (renew-papers-page.test.tsx).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

type Slot = {
  kind: string;
  initial?: { attachmentId: string; remoteUrl?: string } | null;
  required?: boolean;
  disabled?: boolean;
  attachTo?: unknown;
  onChange?: (p: { attachmentId: string } | null) => void;
  onBusyChange?: (busy: boolean) => void;
  onUnsentChange?: (unsent: boolean) => void;
};
const h = vi.hoisted(() => ({ post: vi.fn(), clear: vi.fn(), slots: [] as unknown[] }));
const nav = vi.hoisted(() => ({ hardReplace: vi.fn() }));
vi.mock('@/lib/navigate', () => nav);
// The real "Nothing to send again" button, with its action answered here.
vi.mock('@/services/edits', () => ({ clearReturnedEditAction: h.clear }));
vi.mock('@/lib/submit-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/submit-client')>()),
  postForm: h.post,
}));
vi.mock('@/components/nmwc/PhotoCaptureSlot', () => ({
  PhotoCaptureSlot: (p: Slot) => {
    h.slots.push(p);
    return (
      <span data-testid="slot">
        {p.initial?.attachmentId ?? 'empty'}
        {/* The phone's camera, as the real slot opens it. */}
        <input type="file" />
      </span>
    );
  },
}));
vi.mock('next/link', () => ({
  default: ({ href, children, className }: ComponentProps<'a'>) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

import { RenewPapersForm } from '@/app/(app)/customers/[id]/renew-papers/RenewPapersForm';
import { ClearReturned } from '@/app/(app)/rejected/ClearReturned';
import {
  announceRequestClosed,
  announceSignOut,
  clearDeviceDrafts,
  countDeviceDrafts,
} from '@/lib/device-drafts';
import type { CreditDocumentKind } from '@/lib/credit-documents';
import {
  LEAVE_FORM_LOST_QUESTION,
  LEAVE_FORM_QUESTION,
  NO_PULL_REFRESH_CLASS,
} from '@/lib/leave-guard';
import { setPageLoad } from '@/lib/page-load';
import type { SentPaperRequest } from '@/lib/paper-copies';
import { forgetLateArrival, lateArrival, savedSinceLoad } from '@/lib/saved-since-load';
import { FIX_FIELDS_MESSAGE, PHOTO_UPLOADING_MESSAGE, UNCONFIRMED_MESSAGE } from '@/lib/submission';

const SLOW = { timeout: 10_000 };
const ID = "Owner's ID card";
const MEMBERSHIP = 'Membership certificate';
const VAT = 'VAT registration certificate';
const TAX = 'Tax card';

const landed = (over: Record<string, unknown> = {}) => ({
  kind: 'answered',
  result: {
    ok: true,
    data: {
      editId: 'e-new',
      state: 'SUBMITTED',
      submittedAt: '2026-12-19T08:00:00.000Z',
      replayed: false,
      ...over,
    },
  },
});
const refused = (message: string, fields?: Record<string, string>) => ({
  kind: 'answered',
  result: { ok: false, code: fields ? 'VALIDATION_FAILED' : 'FORBIDDEN', message, fields },
});

type Props = ComponentProps<typeof RenewPapersForm>;
const props = (over: Partial<Props> = {}): Props => ({
  sessionUserId: 'u1',
  customerId: 'c1',
  onFile: [],
  byManager: false,
  requests: [],
  merged: [],
  ...over,
});
const open = (over: Partial<Props> = {}) => render(<RenewPapersForm {...props(over)} />);
/** It arrived, and the customer's page has loaded (hardReplace is mocked): what is opened next is of a new document. */
const pageLoaded = () => savedSinceLoad.clear();
/**
 * A request he has sent for this customer: its pages, and the papers of it that wait for him.
 * One that waits for none is with the approvers, or approved.
 */
const went = (
  id: string,
  pages: Partial<Record<CreditDocumentKind, string[]>>,
  waitsFor: CreditDocumentKind[] = []
): SentPaperRequest => ({
  id,
  papers: Object.entries(pages).map(([kind, attachmentIds]) => ({
    kind: kind as CreditDocumentKind,
    attachmentIds,
  })),
  waitsFor,
  stands: waitsFor.length === 0,
});

/** One paper's own part of the form. */
const paper = (name: string) => within(screen.getByRole('region', { name }));
const box = (name: string) =>
  screen.getByRole('checkbox', { name: `Renew ${name}` }) as HTMLInputElement;
const choose = (name: string) => fireEvent.click(box(name));
const pagesOf = (name: string) =>
  paper(name)
    .queryAllByTestId('slot')
    .map((s) => s.textContent);

const slots = () => h.slots as Slot[];
/** The empty slot of a paper as it is now, and the slot of one of its pages. */
const emptySlot = (kind: string) =>
  [...slots()].reverse().find((s) => s.kind === kind && !s.initial)!;
const pageSlot = (id: string) =>
  [...slots()].reverse().find((s) => s.initial?.attachmentId === id)!;
function take(kind: string, attachmentId: string) {
  const slot = emptySlot(kind);
  act(() => slot.onBusyChange!(true));
  act(() => {
    slot.onChange!({ attachmentId });
    slot.onBusyChange!(false);
  });
}

const submitButton = () =>
  screen.getByRole('button', { name: /Submit for approval|Submitting|Sent/ }) as HTMLButtonElement;
const bodies = () => h.post.mock.calls.map((c) => c[1] as Record<string, unknown>);

beforeEach(() => {
  h.post.mockReset();
  h.clear.mockReset();
  h.slots = [];
  nav.hardReplace.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
  savedSinceLoad.clear();
  forgetLateArrival();
  setPageLoad(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.className = '';
});

describe('a first paper', () => {
  it('the four papers stand with their names, none open, and Submit says what it waits for', () => {
    open();
    expect(screen.getAllByRole('heading', { level: 2 }).map((t) => t.textContent)).toEqual([
      ID,
      MEMBERSHIP,
      VAT,
      TAX,
    ]);
    for (const name of [ID, MEMBERSHIP, VAT, TAX]) {
      expect(paper(name).getByText('Not on file')).toBeTruthy();
      expect(box(name).checked).toBe(false);
    }
    expect(screen.queryAllByTestId('slot')).toEqual([]);
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByText('Choose the paper to renew.')).toBeTruthy();
  });

  it('Renew opens its pages; with one taken it is sent, named by kind, and he goes back to the customer', async () => {
    h.post.mockResolvedValue(landed());
    open();
    choose(TAX);
    expect(paper(TAX).getByRole('group', { name: 'Tax card: new pages (1 to 4)' })).toBeTruthy();
    expect(
      paper(TAX).getByText('Take every page of the paper: it goes on file when it is approved.')
    ).toBeTruthy();
    // It replaces nothing: there is none on file.
    expect(screen.queryByText(/are replaced/)).toBeNull();
    expect(pagesOf(TAX)).toEqual(['empty']);
    expect(emptySlot('TAX_CARD').required).toBe(true);
    // The page is on no record until he submits: nothing for the slot to attach it to.
    expect(emptySlot('TAX_CARD').attachTo).toBeUndefined();
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByText('Add at least one page of: Tax card.')).toBeTruthy();

    take('TAX_CARD', 'p1');
    expect(pagesOf(TAX)).toEqual(['p1', 'empty']);
    expect(submitButton().disabled).toBe(false);
    fireEvent.click(submitButton());
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/customers/c1'), SLOW);
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.post.mock.calls[0]![0]).toBe('paper-renewal');
    expect(bodies()[0]).toEqual({
      customerId: 'c1',
      papers: [{ kind: 'TAX_CARD', attachmentIds: ['p1'] }],
      submissionId: expect.any(String),
    });
    expect(
      screen.getByText('✓ Submitted for approval. It arrived — nothing more to do.')
    ).toBeTruthy();
    expect(submitButton().textContent).toBe('Sent ✓');
    expect(submitButton().disabled).toBe(true);
  });

  it('takes up to four pages, and offers no fifth', () => {
    open();
    choose(VAT);
    for (const id of ['p1', 'p2', 'p3']) take('VAT_CERT', id);
    expect(pagesOf(VAT)).toEqual(['p1', 'p2', 'p3', 'empty']);
    take('VAT_CERT', 'p4');
    expect(pagesOf(VAT)).toEqual(['p1', 'p2', 'p3', 'p4']);
  });
});

describe('a replacement', () => {
  it('says the paper is on file, and that all its pages on file will be replaced', () => {
    open({ onFile: ['ID_CARD', 'VAT_CERT'] });
    expect(paper(ID).getByText('On file')).toBeTruthy();
    expect(paper(VAT).getByText('On file')).toBeTruthy();
    expect(paper(MEMBERSHIP).getByText('Not on file')).toBeTruthy();
    expect(paper(TAX).getByText('Not on file')).toBeTruthy();
    choose(ID);
    expect(
      paper(ID).getByText(
        'Take every page of the new paper: when it is approved, all pages of this paper on file are replaced.'
      )
    ).toBeTruthy();
    // It starts with none: the pages on file are not the form's to know or to keep.
    expect(pagesOf(ID)).toEqual(['empty']);
  });
});

/** Under a paper he closed again, with pages of it taken here. */
const KEPT =
  'It will not be sent now. The new pages you took of it stay on this phone.';

describe('several papers at once', () => {
  it('go in one request, in the papers’ own order', async () => {
    h.post.mockResolvedValue(landed());
    open({ onFile: ['ID_CARD'] });
    choose(TAX);
    take('TAX_CARD', 't1');
    choose(ID);
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByText(`Add at least one page of: ${ID}.`)).toBeTruthy();
    take('ID_CARD', 'i1');
    take('ID_CARD', 'i2');
    fireEvent.click(submitButton());
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalled(), SLOW);
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(bodies()[0]!.papers).toEqual([
      { kind: 'ID_CARD', attachmentIds: ['i1', 'i2'] },
      { kind: 'TAX_CARD', attachmentIds: ['t1'] },
    ]);
  });

  it('says who decides, and that they are decided together', () => {
    open();
    const salesman = screen.getByText(/It goes to the Manager first, then to the Accountant\./);
    expect(salesman.textContent).toContain(
      'Papers sent together are decided together: if one is not good, the whole request comes back.'
    );
    cleanup();
    // Owner rule 2: a Manager's own has no other check before the Accountant's.
    open({ byManager: true });
    expect(screen.getByText(/It goes straight to the Accountant\./)).toBeTruthy();
    expect(screen.queryByText(/Manager first/)).toBeNull();
  });

  it('one he changes his mind about is not sent, and its pages are back if he chooses it again', async () => {
    h.post.mockResolvedValue(landed());
    open();
    choose(ID);
    take('ID_CARD', 'i1');
    choose(TAX);
    take('TAX_CARD', 't1');
    choose(ID);
    expect(pagesOf(ID)).toEqual([]);
    expect(paper(ID).getByText(KEPT)).toBeTruthy();
    choose(ID);
    expect(pagesOf(ID)).toEqual(['i1', 'empty']);
    choose(ID);
    fireEvent.click(submitButton());
    await waitFor(() => expect(h.post).toHaveBeenCalled(), SLOW);
    expect(bodies()[0]!.papers).toEqual([{ kind: 'TAX_CARD', attachmentIds: ['t1'] }]);
  });
});

describe('a request that was sent back', () => {
  const returned = {
    id: 'e-back',
    papers: [
      { kind: 'ID_CARD' as const, attachmentIds: ['i1', 'i2'] },
      { kind: 'TAX_CARD' as const, attachmentIds: ['t1'] },
    ],
  };

  it('opens with its papers chosen and its pages there, each kept unless he removes it', async () => {
    h.post.mockResolvedValue(landed());
    open({ onFile: ['ID_CARD'], returned });
    expect([ID, MEMBERSHIP, VAT, TAX].map((name) => box(name).checked)).toEqual([
      true,
      false,
      false,
      true,
    ]);
    expect(pagesOf(ID)).toEqual(['i1', 'i2', 'empty']);
    expect(pagesOf(TAX)).toEqual(['t1', 'empty']);
    // Its own unfiled photo, which the photo route shows the one who took it.
    expect(pageSlot('i1').initial).toEqual({ attachmentId: 'i1', remoteUrl: '/api/photos/i1' });

    act(() => pageSlot('i2').onChange!(null));
    expect(pagesOf(ID)).toEqual(['i1', 'empty']);
    take('ID_CARD', 'i3');
    fireEvent.click(submitButton());
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/customers/c1'), SLOW);
    expect(bodies()[0]).toEqual({
      customerId: 'c1',
      papers: [
        { kind: 'ID_CARD', attachmentIds: ['i1', 'i3'] },
        { kind: 'TAX_CARD', attachmentIds: ['t1'] },
      ],
      returnedEditId: 'e-back',
      submissionId: expect.any(String),
    });
  });

  it('a page taken again stands in its own place', async () => {
    h.post.mockResolvedValue(landed());
    open({ returned });
    act(() => pageSlot('i1').onChange!({ attachmentId: 'i1-again' }));
    expect(pagesOf(ID)).toEqual(['i1-again', 'i2', 'empty']);
    // The other paper he will send another day.
    choose(TAX);
    fireEvent.click(submitButton());
    await waitFor(() => expect(h.post).toHaveBeenCalled(), SLOW);
    expect(bodies()[0]).toMatchObject({
      papers: [{ kind: 'ID_CARD', attachmentIds: ['i1-again', 'i2'] }],
      returnedEditId: 'e-back',
    });
  });

  it('every page of a paper removed holds Submit until he takes one or leaves the paper out', () => {
    open({ returned });
    act(() => pageSlot('t1').onChange!(null));
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByText('Add at least one page of: Tax card.')).toBeTruthy();
    choose(TAX);
    expect(submitButton().disabled).toBe(false);
  });

  it('a paper he leaves out stays on his list; one he only began here does not', () => {
    // Clear takes the whole request, so it is not offered for one paper of it. Nothing is said of
    // the pages he sent: the list keeps the paper longer than those, and the page says how long.
    const STAYS =
      'It will not be sent now. It stays on your list until you send it or clear the whole request.';
    open({
      returned: {
        id: 'e-back',
        // The pages of the second are gone already: deleted after 30 days, or removed.
        papers: [returned.papers[0]!, { kind: 'TAX_CARD', attachmentIds: [] }],
      },
    });
    expect(screen.queryByText(/will not be sent/)).toBeNull();
    choose(ID);
    expect(paper(ID).getByText(STAYS)).toBeTruthy();
    choose(TAX);
    expect(paper(TAX).getByText(STAYS)).toBeTruthy();
    choose(VAT);
    take('VAT_CERT', 'v1');
    choose(VAT);
    expect(paper(VAT).getByText(KEPT)).toBeTruthy();
    expect(paper(MEMBERSHIP).queryByText(/will not be sent/)).toBeNull();
    // Chosen again, its pages are there again and nothing is said.
    choose(ID);
    expect(pagesOf(ID)).toEqual(['i1', 'i2', 'empty']);
    expect(paper(ID).queryByText(/will not be sent/)).toBeNull();
    // With a page he took again here: that one is on the phone, not on the request.
    act(() => pageSlot('i2').onChange!({ attachmentId: 'i2-again' }));
    choose(ID);
    expect(
      paper(ID).getByText(
        `${STAYS} The new pages you took of it stay on this phone.`
      )
    ).toBeTruthy();
    cleanup();
    window.localStorage.clear();
    open({ returned: { id: 'e-back', papers: [returned.papers[0]!] } });
    choose(ID);
    expect(
      paper(ID).getByText(
        'It will not be sent now. It stays on your list until you send it or clear it.'
      )
    ).toBeTruthy();
  });

  // The server draws it with the pages that were refused. A tap on Submit before the phone's
  // list was read sent those, and the photo he had taken since was deleted as left over.
  it('nothing can be tapped until what the phone kept of it is back', async () => {
    h.post.mockResolvedValue(landed());
    window.localStorage.setItem(
      'nmwc:create:u1:papers:c1:e-back',
      JSON.stringify({
        v: 1,
        savedAt: Date.now(),
        papers: [
          { kind: 'ID_CARD', chosen: true, ids: ['i-new'] },
          { kind: 'TAX_CARD', chosen: false, ids: ['t1'] },
        ],
      })
    );
    const form = (
      <RenewPapersForm
        {...props({
          returned,
          requests: [went('e-back', { ID_CARD: ['i1', 'i2'], TAX_CARD: ['t1'] }, ['ID_CARD', 'TAX_CARD'])],
        })}
      />
    );
    const page = document.createElement('div');
    page.innerHTML = renderToString(form);
    document.body.append(page);
    // Every box, page and button of the form is in it, and it shows that it is shut.
    expect(page.querySelector('fieldset')!.disabled).toBe(true);
    expect(page.querySelector('fieldset')).toHaveClass('form-opening');
    expect(page.querySelector('fieldset')).toHaveAttribute('aria-busy', 'true');
    const button = within(page).getByRole('button', { name: /Submit for approval/ });
    expect(button.closest('fieldset')).toBe(page.querySelector('fieldset'));

    // As in a browser: hydration is not awaited, and he taps on until something is sent.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = false;
    const root = hydrateRoot(page, form);
    try {
      await waitFor(() => {
        button.click();
        expect(h.post).toHaveBeenCalled();
      }, SLOW);
      expect(bodies()[0]).toMatchObject({
        papers: [{ kind: 'ID_CARD', attachmentIds: ['i-new'] }],
        returnedEditId: 'e-back',
      });
      await waitFor(() => expect(nav.hardReplace).toHaveBeenCalled(), SLOW);
      // Shut again, as it was sent: that looks as before.
      expect(page.querySelector('fieldset')!.disabled).toBe(true);
      expect(page.querySelector('fieldset')).not.toHaveClass('form-opening');
      expect(page.querySelector('fieldset')).not.toHaveAttribute('aria-busy');
    } finally {
      root.unmount();
      page.remove();
      env.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });
});

describe('while a photo is going up', () => {
  it('Submit waits, says so, and no paper can be opened or closed', async () => {
    open();
    choose(TAX);
    const slot = emptySlot('TAX_CARD');
    act(() => slot.onBusyChange!(true));
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByText(PHOTO_UPLOADING_MESSAGE)).toBeTruthy();
    // Closed now, its slot would be gone: the page would come in on a paper he cannot see.
    for (const name of [ID, MEMBERSHIP, VAT, TAX]) expect(box(name).disabled).toBe(true);
    act(() => {
      slot.onChange!({ attachmentId: 't1' });
      slot.onBusyChange!(false);
    });
    expect(box(TAX).disabled).toBe(false);
    expect(submitButton().disabled).toBe(false);
  });

  it('Try again waits for it too: a request that arrives would cut the photo off', async () => {
    h.post.mockResolvedValue({ kind: 'unconfirmed' });
    open();
    choose(TAX);
    take('TAX_CARD', 't1');
    fireEvent.click(submitButton());
    await screen.findByText(UNCONFIRMED_MESSAGE, {}, SLOW);
    await waitFor(() => expect(submitButton().disabled).toBe(false), SLOW);
    act(() => emptySlot('TAX_CARD').onBusyChange!(true));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(h.post).toHaveBeenCalledTimes(1);
  });
});

describe('what the server answers', () => {
  function withOnePage() {
    open();
    choose(TAX);
    take('TAX_CARD', 't1');
  }

  it('a refusal about one paper is said under that paper', async () => {
    h.post.mockResolvedValue(
      refused('Validation failed', {
        'creditDoc.TAX_CARD': 'Tax card: a page was removed. Take it again.',
      })
    );
    withOnePage();
    fireEvent.click(submitButton());
    expect(
      await paper(TAX).findByText('Tax card: a page was removed. Take it again.', {}, SLOW)
    ).toBeTruthy();
    // It describes the pages: a screen reader says it with them.
    const group = paper(TAX).getByRole('group');
    const says = document.getElementById(group.getAttribute('aria-describedby')!)!;
    expect(says.textContent).toBe('Tax card: a page was removed. Take it again.');
    expect(nav.hardReplace).not.toHaveBeenCalled();
    // Nothing is lost: he fixes the page and sends again.
    await waitFor(() => expect(submitButton().disabled).toBe(false), SLOW);
    expect(pagesOf(TAX)).toEqual(['t1', 'empty']);
  });

  it('details still missing are said beside the button, with the way to complete them', async () => {
    h.post.mockResolvedValue(
      refused("The customer's own details must be complete before a renewed paper can be sent.", {
        'customer.primaryPhone': 'Primary phone is required.',
        'customer.contactPerson': 'Contact person is required.',
      })
    );
    withOnePage();
    fireEvent.click(submitButton());
    // Once, in the bar his thumb is on. "Fix what is marked in red" would send him
    // looking on a form where nothing is.
    const said = await screen.findAllByText(/Primary phone is required\./, {}, SLOW);
    expect(said.map((p) => p.textContent)).toEqual([
      'Not sent. Primary phone is required. Contact person is required.',
    ]);
    expect(said[0]!.closest('[role="alert"]')).not.toBeNull();
    expect(screen.queryByText(FIX_FIELDS_MESSAGE)).toBeNull();
    const link = () => screen.queryByRole('link', { name: "Complete the customer's details first" });
    expect(link()!.getAttribute('href')).toBe('/customers/c1/edit');
    // Completed on another phone, and sent again: the way there goes with the refusal.
    h.post.mockResolvedValue(landed({ replayed: true }));
    await waitFor(() => expect(submitButton().disabled).toBe(false), SLOW);
    fireEvent.click(submitButton());
    await waitFor(() => expect(submitButton().textContent).toBe('Sent ✓'), SLOW);
    expect(link()).toBeNull();
  });

  it('a refusal of the whole request is said beside the button, with no way to the details', async () => {
    const message =
      'This customer is on cash terms. Credit papers are renewed only for a customer on credit.';
    h.post.mockResolvedValue(refused(message, { _form: message }));
    withOnePage();
    fireEvent.click(submitButton());
    await waitFor(() => expect(screen.getAllByText(message).length).toBeGreaterThan(0), SLOW);
    expect(screen.queryByRole('link', { name: /Complete/ })).toBeNull();
    await waitFor(() => expect(submitButton().disabled).toBe(false), SLOW);
  });

  it('a refusal with no fields at all is said beside the button', async () => {
    const message = 'This customer is not on your route.';
    h.post.mockResolvedValue(refused(message));
    withOnePage();
    fireEvent.click(submitButton());
    expect(await screen.findByText(message, {}, SLOW)).toBeTruthy();
  });

  it('no answer: Try again sends the same request with the same id, and nothing new', async () => {
    h.post.mockResolvedValueOnce({ kind: 'unconfirmed' });
    withOnePage();
    fireEvent.click(submitButton());
    expect(await screen.findByText(UNCONFIRMED_MESSAGE, {}, SLOW)).toBeTruthy();
    expect(nav.hardReplace).not.toHaveBeenCalled();
    h.post.mockResolvedValueOnce(landed());
    await waitFor(
      () =>
        expect(
          (screen.getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled
        ).toBe(false),
      SLOW
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/customers/c1'), SLOW);
    expect(bodies()).toHaveLength(2);
    expect(bodies()[1]).toEqual(bodies()[0]);
  });

  it('another page after no answer is another request: its id is new', async () => {
    h.post.mockResolvedValue({ kind: 'unconfirmed' });
    withOnePage();
    fireEvent.click(submitButton());
    await screen.findByText(UNCONFIRMED_MESSAGE, {}, SLOW);
    await waitFor(() => expect(submitButton().disabled).toBe(false), SLOW);
    take('TAX_CARD', 't2');
    fireEvent.click(submitButton());
    await waitFor(() => expect(h.post).toHaveBeenCalledTimes(2), SLOW);
    expect(bodies()[1]!.papers).toEqual([{ kind: 'TAX_CARD', attachmentIds: ['t1', 't2'] }]);
    expect(bodies()[1]!.submissionId).not.toBe(bodies()[0]!.submissionId);
  });

  it('one that had already arrived says so and stays: moving on would hide it', async () => {
    h.post.mockResolvedValue(landed({ replayed: true }));
    withOnePage();
    fireEvent.click(submitButton());
    await waitFor(() => expect(submitButton().textContent).toBe('Sent ✓'), SLOW);
    expect(screen.getByRole('status').textContent).toMatch(/received/i);
    expect(nav.hardReplace).not.toHaveBeenCalled();
    // And nothing more goes from here.
    expect(submitButton().disabled).toBe(true);
    expect(box(TAX).closest('fieldset')!.disabled).toBe(true);
  });

  it('a double tap sends one', async () => {
    let answer!: (v: unknown) => void;
    h.post.mockReturnValue(new Promise((r) => (answer = r)));
    withOnePage();
    // Both taps before the screen can show the first: the button is not disabled yet.
    const button = submitButton();
    act(() => {
      button.click();
      button.click();
    });
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(submitButton().textContent).toBe('Submitting…');
    await act(async () => answer(landed()));
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledTimes(1), SLOW);
  });
});

describe('leaving, and the phone', () => {
  /** Taps the link to another page of the app; true when nothing held it back. */
  const tapAway = () => fireEvent.click(screen.getByRole('link', { name: 'Work' }));
  const withLink = (over: Partial<Props> = {}) =>
    render(
      <>
        {/* The tab bar's link. The page itself is never left in this test. */}
        <a href="/work" onClick={(e) => e.preventDefault()}>
          Work
        </a>
        <RenewPapersForm {...props(over)} />
      </>
    );
  const reloadAsks = () => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it('asks first when a page was taken here, and says it is kept on the phone', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    withLink();
    tapAway();
    choose(TAX);
    tapAway();
    // Nothing taken yet: nothing to lose.
    expect(confirm).not.toHaveBeenCalled();
    expect(reloadAsks()).toBe(false);
    take('TAX_CARD', 't1');
    tapAway();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(LEAVE_FORM_QUESTION);
    expect(reloadAsks()).toBe(true);
  });

  it('says the pages are lost when the phone could not keep them, and tells him before he leaves', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    withLink();
    choose(TAX);
    expect(screen.queryByText(/This phone could not keep/)).toBeNull();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    take('TAX_CARD', 't1');
    expect(
      screen.getByText(
        'This phone could not keep a list of these pages. Keep this page open until you have sent them.'
      )
    ).toBeTruthy();
    tapAway();
    expect(confirm).toHaveBeenCalledWith(LEAVE_FORM_LOST_QUESTION);
    // Room again: the next change is kept, and the warning goes.
    vi.mocked(Storage.prototype.setItem).mockRestore();
    take('TAX_CARD', 't2');
    expect(screen.queryByText(/This phone could not keep/)).toBeNull();
    tapAway();
    expect(confirm).toHaveBeenLastCalledWith(LEAVE_FORM_QUESTION);
  });

  it('with a photo that was not uploaded, says which are kept and which is lost', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    withLink();
    choose(TAX);
    act(() => emptySlot('TAX_CARD').onUnsentChange!(true));
    tapAway();
    expect(confirm).toHaveBeenCalledWith(
      'Leave this form? The photos that were uploaded are kept and come back when you open it again. The photo that was not uploaded will be lost.'
    );
    expect(reloadAsks()).toBe(true);
    // Left out: nothing on the form can be lost any more.
    act(() => emptySlot('TAX_CARD').onUnsentChange!(false));
    tapAway();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('asks while a photo is going up', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    withLink();
    choose(TAX);
    act(() => emptySlot('TAX_CARD').onBusyChange!(true));
    tapAway();
    // It says that a photo still uploading is lost.
    expect(confirm).toHaveBeenCalledWith(LEAVE_FORM_QUESTION);
  });

  it('the pages of a sent-back request are not lost: they are still on it', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    withLink({
      returned: { id: 'e-back', papers: [{ kind: 'ID_CARD', attachmentIds: ['i1', 'i2'] }] },
    });
    act(() => pageSlot('i2').onChange!(null));
    tapAway();
    expect(confirm).not.toHaveBeenCalled();
    take('ID_CARD', 'i3');
    tapAway();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('asks no more once it arrived', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    h.post.mockResolvedValue(landed({ replayed: true }));
    withLink();
    choose(TAX);
    take('TAX_CARD', 't1');
    fireEvent.click(submitButton());
    // The guard goes with an effect, a moment after the button says it: one run in a hundred
    // tapped in between.
    await waitFor(() => expect(reloadAsks()).toBe(false), SLOW);
    expect(submitButton().textContent).toBe('Sent ✓');
    tapAway();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('a pull down at the top does not reload it, until it arrived', async () => {
    h.post.mockResolvedValue(landed({ replayed: true }));
    open();
    expect(document.documentElement.classList.contains(NO_PULL_REFRESH_CLASS)).toBe(true);
    choose(TAX);
    take('TAX_CARD', 't1');
    fireEvent.click(submitButton());
    await waitFor(
      () => expect(document.documentElement.classList.contains(NO_PULL_REFRESH_CLASS)).toBe(false),
      SLOW
    );
  });

});

describe('a photo that was not uploaded', () => {
  const HOLDS = (names: string) =>
    `Not uploaded: a photo of ${names}. Choose what to do in the red box.`;
  const unsent = (kind: string, now: boolean) => act(() => emptySlot(kind).onUnsentChange!(now));

  it('holds Submit and says which paper: sent without it, the paper would pass for a whole one', () => {
    open();
    choose(TAX);
    take('TAX_CARD', 't1');
    expect(submitButton().disabled).toBe(false);
    unsent('TAX_CARD', true);
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByText(HOLDS('Tax card'))).toBeTruthy();
    // A screen reader hears why on the button itself.
    const why = document.getElementById(submitButton().getAttribute('aria-describedby')!)!;
    expect(why.textContent).toBe(HOLDS('Tax card'));
    choose(ID);
    unsent('ID_CARD', true);
    expect(screen.getByText(HOLDS(`${ID} and Tax card`))).toBeTruthy();
    unsent('TAX_CARD', false);
    expect(screen.getByText(HOLDS(ID))).toBeTruthy();
    unsent('ID_CARD', false);
    // The paper he opened still has no page.
    expect(screen.getByText(`Add at least one page of: ${ID}.`)).toBeTruthy();
    choose(ID);
    expect(submitButton().disabled).toBe(false);
  });

  it('the same for a page taken again: two of one paper are counted, not forgotten with the first', () => {
    open({ returned: { id: 'e-back', papers: [{ kind: 'ID_CARD', attachmentIds: ['i1', 'i2'] }] } });
    act(() => pageSlot('i1').onUnsentChange!(true));
    act(() => pageSlot('i2').onUnsentChange!(true));
    act(() => pageSlot('i1').onUnsentChange!(false));
    expect(submitButton().disabled).toBe(true);
    act(() => pageSlot('i2').onUnsentChange!(false));
    expect(submitButton().disabled).toBe(false);
  });

  it('its paper cannot be closed over it; another one can', () => {
    open();
    choose(TAX);
    choose(ID);
    unsent('TAX_CARD', true);
    expect(box(TAX).disabled).toBe(true);
    expect(box(ID).disabled).toBe(false);
    unsent('TAX_CARD', false);
    expect(box(TAX).disabled).toBe(false);
  });

  it('Try again waits for it too', async () => {
    h.post.mockResolvedValue({ kind: 'unconfirmed' });
    open();
    choose(TAX);
    take('TAX_CARD', 't1');
    fireEvent.click(submitButton());
    await screen.findByText(UNCONFIRMED_MESSAGE, {}, SLOW);
    unsent('TAX_CARD', true);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(h.post).toHaveBeenCalledTimes(1);
  });
});

describe('the pages on the phone', () => {
  const NEW = 'nmwc:create:u1:papers:c1:new';
  const BACK = 'nmwc:create:u1:papers:c1:e-back';
  const HOUR = 3_600_000;
  const stored = (key: string) => {
    const raw = window.localStorage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as { savedAt: number; papers: unknown[] });
  };
  const put = (key: string, papers: unknown[], savedAt: unknown = Date.now() - 2 * HOUR) =>
    window.localStorage.setItem(key, JSON.stringify({ v: 1, savedAt, papers }));
  const returned = {
    id: 'e-back',
    papers: [
      { kind: 'ID_CARD' as const, attachmentIds: ['i1', 'i2'] },
      { kind: 'TAX_CARD' as const, attachmentIds: ['t1'] },
    ],
  };
  const note = () => screen.queryByText(/^(Restored|Photos of)/)?.textContent ?? null;
  const leftNote = () => screen.queryByText(/^Not sent, and not in the form/)?.textContent ?? null;
  /** Opens the phone's camera for a paper's empty slot; the file box it opened for. */
  const camera = (name: string) => {
    const box = paper(name).getAllByTestId('slot').at(-1)!.querySelector('input')!;
    fireEvent.click(box);
    return box;
  };
  /** `back` as a request that waits for both its papers. */
  const waiting = went('e-back', { ID_CARD: ['i1', 'i2'], TAX_CARD: ['t1'] }, [
    'ID_CARD',
    'TAX_CARD',
  ]);

  it('each page is kept the moment it is taken, as an id, and is there again after Back', async () => {
    h.post.mockResolvedValue(landed());
    const first = open();
    expect(window.localStorage.length).toBe(0);
    choose(TAX);
    take('TAX_CARD', 't1');
    choose(ID);
    take('ID_CARD', 'i1');
    take('ID_CARD', 'i2');
    expect(stored(NEW)).toEqual({
      v: 1,
      savedAt: expect.any(Number),
      papers: [
        { kind: 'ID_CARD', chosen: true, ids: ['i1', 'i2'], knew: [] },
        { kind: 'TAX_CARD', chosen: true, ids: ['t1'], knew: [] },
      ],
    });
    expect(window.sessionStorage.length).toBe(0);
    // Sign out asks before it deletes them.
    expect(countDeviceDrafts('u1')).toBe(1);
    first.unmount();

    // Back draws the page as it was first loaded, before he took anything: what it says
    // he has sent is as old as that, and must not cost him the pages.
    open();
    expect(note()).toBe(
      'Restored 3 pages you had added on this phone (saved just now). Check the papers, then submit.'
    );
    expect(pagesOf(ID)).toEqual(['i1', 'i2', 'empty']);
    expect(pagesOf(TAX)).toEqual(['t1', 'empty']);
    expect(pageSlot('i1').initial).toEqual({ attachmentId: 'i1', remoteUrl: '/api/photos/i1' });
    expect(box(VAT).checked).toBe(false);
    fireEvent.click(submitButton());
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalled(), SLOW);
    expect(bodies()[0]!.papers).toEqual([
      { kind: 'ID_CARD', attachmentIds: ['i1', 'i2'] },
      { kind: 'TAX_CARD', attachmentIds: ['t1'] },
    ]);
    // It arrived: nothing unsent is left on the phone, and the note goes.
    expect(window.localStorage.length).toBe(0);
    expect(note()).toBeNull();
  });

  it('a paper he closed again comes back so, with its pages; one he only ticked does not come back', () => {
    const first = open();
    choose(VAT);
    choose(TAX);
    take('TAX_CARD', 't1');
    choose(TAX);
    first.unmount();
    open();
    expect(box(VAT).checked).toBe(false);
    expect(box(TAX).checked).toBe(false);
    expect(paper(TAX).getByText(KEPT)).toBeTruthy();
    choose(TAX);
    expect(pagesOf(TAX)).toEqual(['t1', 'empty']);
  });

  it('back to how it opened, nothing is kept', () => {
    open();
    choose(TAX);
    take('TAX_CARD', 't1');
    expect(stored(NEW)).not.toBeNull();
    act(() => pageSlot('t1').onChange!(null));
    choose(TAX);
    expect(window.localStorage.length).toBe(0);
  });

  it('a paper that has gone since is not unsent work; one that has not is', () => {
    // Sent without an answer, then the phone was put away: it had arrived, and was decided.
    put(NEW, [
      { kind: 'ID_CARD', chosen: true, ids: ['i1', 'i2'] },
      { kind: 'TAX_CARD', chosen: true, ids: ['t1'] },
    ]);
    const first = open({ requests: [went('e-old', { ID_CARD: ['i1', 'i2'] })] });
    expect(note()).toBe(
      'Restored 1 page you had added on this phone (saved 2 hours ago). Check the papers, then submit.'
    );
    expect(leftNote()).toBeNull();
    // Not ticked: "Add at least one page" would have him replace the paper that just went.
    expect(box(ID).checked).toBe(false);
    expect(pagesOf(TAX)).toEqual(['t1', 'empty']);
    expect(submitButton().disabled).toBe(false);
    first.unmount();
    // That one too: the form opens as on any day, and the list is gone from the phone.
    open({ requests: [went('e-old', { ID_CARD: ['i1', 'i2'] }), went('e-2', { TAX_CARD: ['t1'] })] });
    expect(note()).toBeNull();
    expect([ID, TAX].map((name) => box(name).checked)).toEqual([false, false]);
    expect(window.localStorage.length).toBe(0);
  });

  it('a page he took for it after it had gone is no paper: alone it would replace the whole one', () => {
    put(NEW, [{ kind: 'VAT_CERT', chosen: true, ids: ['v1', 'v2', 'v3'] }]);
    const first = open({ requests: [went('e-old', { VAT_CERT: ['v1', 'v2'] })] });
    expect(note()).toBeNull();
    expect(leftNote()).toBe(
      'Not sent, and not in the form: 1 page of VAT registration certificate. The paper was sent or cleared without it. A paper is always sent whole: if you send it again, check that all its pages are in the form.'
    );
    expect(box(VAT).checked).toBe(false);
    expect(screen.getByText('Choose the paper to renew.')).toBeTruthy();
    first.unmount();
    put(NEW, [
      { kind: 'VAT_CERT', chosen: true, ids: ['v1', 'v3', 'v4'] },
      { kind: 'TAX_CARD', chosen: true, ids: ['t1', 't2'] },
    ]);
    open({ requests: [went('e-old', { VAT_CERT: ['v1'], TAX_CARD: ['t1'] })] });
    expect(leftNote()).toBe(
      'Not sent, and not in the form: 2 pages of VAT registration certificate, 1 page of Tax card. These papers were sent or cleared without them. A paper is always sent whole: if you send one again, check that all its pages are in the form.'
    );
  });

  it('nor is a photo he took again after a Submit without an answer, once that paper is on file', async () => {
    h.post.mockResolvedValue({ kind: 'unconfirmed' });
    const old = went('e-old', { VAT_CERT: ['v1'] });
    const first = open({ requests: [old] });
    choose(TAX);
    take('TAX_CARD', 't1');
    take('TAX_CARD', 't2');
    fireEvent.click(submitButton());
    await screen.findByText(UNCONFIRMED_MESSAGE, {}, SLOW);
    // It had arrived. He takes both off and the first one again, and the phone drops the page.
    act(() => pageSlot('t1').onChange!(null));
    act(() => pageSlot('t2').onChange!(null));
    take('TAX_CARD', 't3');
    first.unmount();
    const again = open({ requests: [old] });
    expect(pagesOf(TAX)).toEqual(['t3', 'empty']);
    // This form knows that a VAT certificate was sent before: a newer one is his to send.
    choose(VAT);
    take('VAT_CERT', 'v2');
    again.unmount();
    open({ requests: [old, went('e-tax', { TAX_CARD: ['t1', 't2'] })] });
    expect(box(TAX).checked).toBe(false);
    expect(leftNote()).toMatch(/^Not sent, and not in the form: 1 page of Tax card\./);
    expect(pagesOf(VAT)).toEqual(['v2', 'empty']);
    expect(note()).toMatch(/^Restored 1 page/);
  });

  it('what he took for a customer that was merged into this one is on this one’s form', () => {
    put('nmwc:create:u1:papers:c-gone:new', [{ kind: 'VAT_CERT', chosen: true, ids: ['v1', 'v2'] }]);
    open({ merged: ['c-gone'] });
    expect(note()).toMatch(/^Restored 2 pages you had added on this phone/);
    expect(pagesOf(VAT)).toEqual(['v1', 'v2', 'empty']);
    expect(Object.keys(window.localStorage)).toEqual([NEW]);
  });

  it('photos of another paper, taken while he corrects one, are there however that one ends', () => {
    const first = open({ returned, requests: [waiting] });
    choose(VAT);
    take('VAT_CERT', 'v1');
    take('VAT_CERT', 'v2');
    first.unmount();
    // Sent from the empty form, cleared on his other phone, or a Clear whose answer was lost.
    open({ requests: [went('e-back', { ID_CARD: ['i1', 'i2'], TAX_CARD: ['t1'] })] });
    expect(note()).toBe(
      'Restored 2 pages you had added on this phone (saved just now). Check the papers, then submit.'
    );
    expect(pagesOf(VAT)).toEqual(['v1', 'v2', 'empty']);
    expect(submitButton().disabled).toBe(false);
  });

  it('what he left out of a request stays when the others have gone', async () => {
    h.post.mockResolvedValue(landed());
    const first = open({ returned, requests: [waiting] });
    act(() => pageSlot('i1').onChange!({ attachmentId: 'i1-again' }));
    choose(ID);
    choose(VAT);
    take('VAT_CERT', 'v1');
    choose(VAT);
    fireEvent.click(submitButton());
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalled(), SLOW);
    expect(bodies()[0]!.papers).toEqual([{ kind: 'TAX_CARD', attachmentIds: ['t1'] }]);
    first.unmount();
    pageLoaded();

    // The request waits for the ID card still, and the page he took again is there: the
    // one that was refused does not stand in its place with Submit open.
    open({
      returned: { id: 'e-back', papers: [returned.papers[0]!] },
      requests: [
        went('e-back', { ID_CARD: ['i1', 'i2'], TAX_CARD: ['t1'] }, ['ID_CARD']),
        went('e-new', { TAX_CARD: ['t1'] }),
      ],
    });
    expect(pagesOf(ID)).toEqual(['i1-again', 'i2', 'empty']);
    expect(box(ID).checked).toBe(true);
    expect(box(VAT).checked).toBe(false);
    expect(paper(VAT).getByText(KEPT)).toBeTruthy();
    expect(box(TAX).checked).toBe(false);
  });

  it('new pages of a paper that are on another form: said, with the way to them', () => {
    put(NEW, [{ kind: 'ID_CARD', chosen: true, ids: ['n1', 'n2'] }]);
    const first = open({ returned, requests: [waiting] });
    expect(note()).toBeNull();
    expect(pagesOf(ID)).toEqual(['i1', 'i2', 'empty']);
    expect(paper(ID).getByText(/^You also took/).textContent).toBe(
      'You also took 2 pages of this paper that are not here. If you send the paper from here, they are removed. Show them'
    );
    expect(paper(ID).getByRole('link', { name: 'Show them' }).getAttribute('href')).toBe(
      '/customers/c1/renew-papers'
    );
    expect(paper(TAX).queryByText(/^You also took/)).toBeNull();
    first.unmount();
    const second = open({ requests: [waiting] });
    expect(pagesOf(ID)).toEqual(['n1', 'n2', 'empty']);
    expect(screen.queryByText(/^You also took/)).toBeNull();
    second.unmount();

    // And the other way round: taken on the request's form, then he opens the empty one.
    window.localStorage.clear();
    const third = open({ returned, requests: [waiting] });
    act(() => pageSlot('i1').onChange!({ attachmentId: 'i1-again' }));
    third.unmount();
    open({ requests: [waiting] });
    expect(note()).toBeNull();
    expect(paper(ID).getByText(/^You also took/).textContent).toBe(
      'You also took 1 page of this paper that is not here. If you send the paper from here, it is removed. Show it'
    );
    expect(paper(ID).getByRole('link', { name: 'Show it' }).getAttribute('href')).toBe(
      '/customers/c1/renew-papers?returned=e-back'
    );
  });

  // Two of his, one of each customer, sent back for the same paper before the two were merged.
  it('on two other forms: each is said, with its own way there', () => {
    const other = went('e-other', { ID_CARD: ['x1'] }, ['ID_CARD']);
    put(BACK, [{ kind: 'ID_CARD', chosen: true, ids: ['i1', 'i2', 'b1'] }]);
    put(BACK.replace('e-back', 'e-other'), [{ kind: 'ID_CARD', chosen: true, ids: ['x1', 'x2', 'x3'] }]);
    open({ requests: [waiting, other] });
    expect(paper(ID).getAllByText(/^You also took/).map((p) => p.textContent!.slice(0, 22))).toEqual([
      'You also took 1 page o',
      'You also took 2 pages ',
    ]);
    expect(paper(ID).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
      '/customers/c1/renew-papers?returned=e-back',
      '/customers/c1/renew-papers?returned=e-other',
    ]);
  });

  it('and not said any more once the request has arrived: nothing goes from here then', async () => {
    h.post.mockResolvedValue(landed({ replayed: true }));
    put(NEW, [{ kind: 'ID_CARD', chosen: true, ids: ['n1'] }]);
    open({ returned, requests: [waiting] });
    expect(paper(ID).getByText(/^You also took 1 page/)).toBeTruthy();
    fireEvent.click(submitButton());
    await waitFor(() => expect(submitButton().textContent).toBe('Sent ✓'), SLOW);
    expect(paper(ID).queryByText(/^You also took/)).toBeNull();
    expect(stored(NEW)).toBeNull();
  });

  // Android drops the page behind the camera, and the photo with it.
  it('a photo that was on its way when the page went is said when it opens again', () => {
    const LOST =
      'The last photo you took of Tax card was not uploaded. Check the pages: if one is missing, or is still the old one, take it again.';
    const lost = () => screen.queryByText(/^The last photo you took/)?.textContent ?? null;
    const ways: Array<() => void> = [
      () => camera(TAX),
      () => act(() => emptySlot('TAX_CARD').onBusyChange!(true)),
      () => act(() => emptySlot('TAX_CARD').onUnsentChange!(true)),
    ];
    for (const onItsWay of ways) {
      const first = open();
      choose(TAX);
      take('TAX_CARD', 't1');
      onItsWay();
      // Here he still sees for himself.
      expect(lost()).toBeNull();
      first.unmount();

      const second = open();
      expect(lost()).toBe(LOST);
      expect(pagesOf(TAX)).toEqual(['t1', 'empty']);
      // He says if the paper is whole without it.
      expect(submitButton().disabled).toBe(false);
      second.unmount();
      // Until a photo of it gets on.
      const third = open();
      expect(lost()).toBe(LOST);
      fireEvent(camera(TAX), new Event('cancel', { bubbles: true }));
      expect(lost()).toBe(LOST);
      take('TAX_CARD', 't2');
      expect(lost()).toBeNull();
      third.unmount();
      const fourth = open();
      expect(lost()).toBeNull();
      fourth.unmount();
      window.localStorage.clear();
    }
  });

  it('a page taken again while another of the paper is still going up: that one gets on, and the lost one is said', () => {
    const first = open();
    choose(TAX);
    take('TAX_CARD', 't1');
    camera(TAX);
    const second = emptySlot('TAX_CARD');
    act(() => second.onBusyChange!(true));
    // The camera again, over the first page.
    fireEvent.click(paper(TAX).getAllByTestId('slot')[0]!.querySelector('input')!);
    act(() => {
      second.onChange!({ attachmentId: 't2' });
      second.onBusyChange!(false);
    });
    first.unmount();
    open();
    expect(pagesOf(TAX)).toEqual(['t1', 't2', 'empty']);
    expect(screen.getByText(/^The last photo you took of Tax card was not uploaded\./)).toBeTruthy();
  });

  it('on a request that was sent back, above all: the refused page stands there again', () => {
    const first = open({ returned, requests: [waiting] });
    fireEvent.click(screen.getAllByTestId('slot')[0]!.querySelector('input')!);
    first.unmount();
    open({ returned, requests: [waiting] });
    expect(pagesOf(ID)).toEqual(['i1', 'i2', 'empty']);
    expect(screen.getByText(/^The last photo you took of Owner's ID card was not uploaded\./)).toBeTruthy();
  });

  it('the camera closed without a photo, a photo left out, or one that got on: nothing is missing', () => {
    const first = open();
    choose(TAX);
    take('TAX_CARD', 't1');
    const box = camera(TAX);
    const whole = { kind: 'TAX_CARD', chosen: true, ids: ['t1'], knew: [] };
    expect(stored(NEW)!.papers).toEqual([{ ...whole, coming: true }]);
    fireEvent(box, new Event('cancel', { bubbles: true }));
    expect(stored(NEW)!.papers).toEqual([whole]);
    camera(TAX);
    act(() => emptySlot('TAX_CARD').onUnsentChange!(true));
    act(() => emptySlot('TAX_CARD').onUnsentChange!(false));
    expect(stored(NEW)!.papers).toEqual([whole]);
    camera(TAX);
    take('TAX_CARD', 't2');
    expect(stored(NEW)!.papers).toEqual([{ ...whole, ids: ['t1', 't2'] }]);
    first.unmount();
  });

  it('a sent-back request: what he added, took off and left out is as he left it', () => {
    const requests = [waiting];
    const first = open({ returned, requests });
    // As it opened: nothing of his own to keep yet.
    expect(window.localStorage.length).toBe(0);
    act(() => pageSlot('i2').onChange!(null));
    take('ID_CARD', 'i3');
    choose(TAX);
    first.unmount();
    expect(window.localStorage.getItem(NEW)).toBeNull();

    const second = open({ returned, requests });
    expect(note()).toBe(
      'Restored 1 page you had added on this phone (saved just now). 1 page you sent is not in the form: you removed or retook it on this phone. Check the papers, then submit.'
    );
    expect(pagesOf(ID)).toEqual(['i1', 'i3', 'empty']);
    expect(box(TAX).checked).toBe(false);
    second.unmount();

    // The request no longer holds its own page (deleted after 30 days): it is not shown as
    // one that can be sent, though his phone still lists it.
    open({
      returned: { id: 'e-back', papers: [{ kind: 'ID_CARD', attachmentIds: [] }, returned.papers[1]!] },
      requests,
    });
    expect(pagesOf(ID)).toEqual(['i3', 'empty']);
    expect(note()).toContain('Restored 1 page');
  });

  it('only a page he took off is said in its own words', () => {
    put(BACK, [{ kind: 'ID_CARD', chosen: true, ids: ['i1'] }]);
    open({ returned, requests: [waiting] });
    expect(note()).toBe(
      'Restored the papers as you left them on this phone (saved 2 hours ago). 1 page you sent is not in the form: you removed or retook it on this phone. Check the papers, then submit.'
    );
    expect(pagesOf(ID)).toEqual(['i1', 'empty']);
  });

  it('sent again from his other phone meanwhile: the pages that went, with the one he took here', () => {
    put(BACK, [{ kind: 'ID_CARD', chosen: true, ids: ['i1', 'n1'] }]);
    const since = (...pages: string[]) => ({
      returned: { id: 'e-2', papers: [{ kind: 'ID_CARD' as const, attachmentIds: pages }] },
      requests: [went('e-2', { ID_CARD: pages }, ['ID_CARD']), went('e-back', { ID_CARD: ['i1', 'i2'] })],
    });
    const first = open(since('i1', 'o1'));
    expect(pagesOf(ID)).toEqual(['i1', 'o1', 'n1', 'empty']);
    expect(note()).toBe(
      'Restored 1 page you had added on this phone (saved 2 hours ago). Check the papers, then submit.'
    );
    first.unmount();
    // It had gone from here: as he left it since. He reads that others went.
    window.localStorage.clear();
    put(BACK, [{ kind: 'ID_CARD', chosen: true, ids: ['n1'], tried: ['i1', 'i2'] }]);
    open(since('i1', 'i2'));
    expect(pagesOf(ID)).toEqual(['n1', 'empty']);
    expect(note()).toBe(
      'Restored 1 page you had added on this phone (saved 2 hours ago). 2 pages you sent are not in the form: you removed or retook them on this phone. Check the papers, then submit.'
    );
  });

  // Sent, no answer, and corrected where it stood. Whatever he does next, the form of the request
  // that comes back has the papers as he left them (fifth and sixth review, 2026-12-20).
  describe('a page that he removes after a Submit without an answer does not come back', () => {
    const since = { ID_CARD: ['i1', 'i2', 'bad'], TAX_CARD: ['t2'] };
    const later = {
      returned: {
        id: 'e-2',
        papers: [
          { kind: 'ID_CARD' as const, attachmentIds: since.ID_CARD },
          { kind: 'TAX_CARD' as const, attachmentIds: since.TAX_CARD },
        ],
      },
      requests: [went('e-2', since, ['ID_CARD', 'TAX_CARD']), went('e-back', { ID_CARD: ['i1', 'i2'], TAX_CARD: ['t1'] })],
    };
    /** Both papers corrected and sent: no answer, and it arrived. */
    const sentOnce = async () => {
      h.post.mockResolvedValue({ kind: 'unconfirmed' });
      const view = open({ returned, requests: [waiting] });
      take('ID_CARD', 'bad');
      act(() => pageSlot('t1').onChange!({ attachmentId: 't2' }));
      fireEvent.click(submitButton());
      await screen.findByText(UNCONFIRMED_MESSAGE, {}, SLOW);
      act(() => pageSlot('bad').onChange!(null));
      return view;
    };

    it('with it off the paper is as the form had opened, and the other paper is taken again', async () => {
      const first = await sentOnce();
      act(() => pageSlot('t2').onChange!({ attachmentId: 't3' }));
      first.unmount();
      open(later);
      expect([pagesOf(ID), pagesOf(TAX)]).toEqual([['i1', 'i2', 'empty'], ['t3', 'empty']]);
      expect(note()).toBe(
        'Restored 1 page you had added on this phone (saved just now). 2 pages you sent are not in the form: you removed or retook them on this phone. Check the papers, then submit.'
      );
      expect(leftNote()).toBeNull();
    });

    it('the phone drops the page behind the next camera', async () => {
      const first = await sentOnce();
      camera(TAX);
      first.unmount();
      open(later);
      expect(pagesOf(ID)).toEqual(['i1', 'i2', 'empty']);
      expect(note()).toMatch(/^Restored the papers as you left them on this phone \(saved just now\)\. 1 page you sent is not in the form/);
      expect(screen.getByText(/^The last photo you took of Tax card was not uploaded/)).toBeTruthy();
    });

    it('he takes the next one at once, or after Back, which shows the form as it was first loaded', async () => {
      const first = await sentOnce();
      take('ID_CARD', 'good');
      first.unmount();
      const second = open({ returned, requests: [waiting] });
      act(() => pageSlot('good').onChange!(null));
      second.unmount();
      const third = open({ returned, requests: [waiting] });
      expect(pagesOf(ID)).toEqual(['i1', 'i2', 'empty']);
      take('ID_CARD', 'best');
      third.unmount();
      open(later);
      expect(pagesOf(ID)).toEqual(['i1', 'i2', 'best', 'empty']);
      expect(leftNote()).toBeNull();
    });
  });

  it('the only page of a new paper removed after such a Submit, and the next photo lost with the page: the request that came back says so', async () => {
    h.post.mockResolvedValue({ kind: 'unconfirmed' });
    const first = open();
    // One that does not go with it: photographed, and not for now.
    choose(VAT);
    take('VAT_CERT', 'v1');
    choose(VAT);
    choose(TAX);
    take('TAX_CARD', 'blurred');
    fireEvent.click(submitButton());
    // On the phone before any answer.
    const whole = { chosen: false, ids: ['v1'], knew: [] };
    await waitFor(
      () => expect(stored(NEW)!.papers).toEqual([{ kind: 'VAT_CERT', ...whole }, { kind: 'TAX_CARD', chosen: true, ids: ['blurred'], knew: [], tried: ['blurred'] }]),
      SLOW
    );
    await screen.findByText(UNCONFIRMED_MESSAGE, {}, SLOW);
    act(() => pageSlot('blurred').onChange!(null));
    camera(TAX);
    first.unmount();

    const back = went('e-1', { TAX_CARD: ['blurred'] }, ['TAX_CARD']);
    open({ returned: { id: 'e-1', papers: back.papers }, requests: [back] });
    expect(pagesOf(TAX)).toEqual(['empty']);
    expect(box(TAX).checked).toBe(true);
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByText(/^The last photo you took of Tax card was not uploaded/)).toBeTruthy();
    expect(note()).toMatch(/1 page you sent is not in the form: you removed or retook it on this phone\./);
  });

  // The phone keeps that the pages of it may have gone. That is no work of his to restore.
  it('the only page of a new paper removed after a Submit that never arrived: nothing is restored, not even the tick', async () => {
    h.post.mockResolvedValue({ kind: 'unconfirmed' });
    const first = open();
    choose(TAX);
    take('TAX_CARD', 'blurred');
    fireEvent.click(submitButton());
    await screen.findByText(UNCONFIRMED_MESSAGE, {}, SLOW);
    act(() => pageSlot('blurred').onChange!(null));
    first.unmount();
    open();
    expect([box(TAX).checked, note(), leftNote()]).toEqual([false, null, null]);
    expect(stored(NEW)!.papers).toMatchObject([{ kind: 'TAX_CARD', ids: [], tried: ['blurred'] }]);
  });

  it('each customer and each user has lists of its own', () => {
    put(NEW, [{ kind: 'TAX_CARD', chosen: true, ids: ['mine'] }]);
    put('nmwc:create:u2:papers:c1:new', [{ kind: 'VAT_CERT', chosen: true, ids: ['theirs'] }]);
    for (const other of [{ customerId: 'c2' }, { sessionUserId: 'u3' }]) {
      const view = open(other);
      expect(note()).toBeNull();
      expect(screen.queryByText(/mine|theirs/)).toBeNull();
      view.unmount();
    }
    expect(stored(NEW)).not.toBeNull();
    expect(stored('nmwc:create:u2:papers:c1:new')).not.toBeNull();
  });

  it('opening it again does not make it younger; a change to it does', () => {
    const savedAt = Date.now() - 6 * 24 * HOUR;
    put(NEW, [{ kind: 'TAX_CARD', chosen: true, ids: ['t1'] }], savedAt);
    open();
    expect(note()).toContain('(saved 6 days ago)');
    expect(stored(NEW)!.savedAt).toBe(savedAt);
    take('TAX_CARD', 't2');
    expect(stored(NEW)!.savedAt).toBeGreaterThan(savedAt + 5 * 24 * HOUR);
  });

  it('after seven days it is not put back: he is told which papers, and it leaves the phone', () => {
    const old = Date.now() - 8 * 24 * HOUR;
    const OTHERS = 'nmwc:create:u1:papers:c7:new';
    put(NEW, [{ kind: 'VAT_CERT', chosen: true, ids: ['v1'] }], old);
    put(BACK, [{ kind: 'ID_CARD', chosen: true, ids: ['i1', 'i3'] }], old);
    // One he abandoned on another customer: that customer's form says so when he opens it.
    put(OTHERS, [{ kind: 'TAX_CARD', chosen: true, ids: ['t7'] }], old);
    const first = open({ requests: [waiting] });
    expect(note()).toBe(
      "Photos of Owner's ID card and VAT registration certificate taken on this phone 8 days ago were removed: unsent work is kept on the phone for 7 days. If you still need them, take them again."
    );
    expect(screen.getByText(/^Photos of/), 'not in the green of good news').toHaveClass('bg-amber-50');
    expect(screen.getByText(/^Photos of/)).toHaveAttribute('role', 'status');
    expect(box(VAT).checked).toBe(false);
    expect(Object.keys(window.localStorage)).toEqual([OTHERS]);
    first.unmount();
    open({ customerId: 'c7' });
    expect(note()).toMatch(/^Photos of Tax card taken on this phone 8 days ago were removed/);
    expect(window.localStorage.length).toBe(0);
  });

  it('eight days after he only ticked a paper there is no photo to speak of', () => {
    put(NEW, [{ kind: 'TAX_CARD', chosen: true, ids: [] }], Date.now() - 8 * 24 * HOUR);
    open();
    expect(note()).toBeNull();
    expect(window.localStorage.length).toBe(0);
  });

  it('the phone refuses its lists once, as the form opens: the form leaves them alone, and says so', async () => {
    const SAID =
      'This phone could not keep a list of these pages. Keep this page open until you have sent them.';
    const taken = [{ kind: 'TAX_CARD', chosen: true, ids: ['t1', 't2'] }];
    put(NEW, taken);
    // It cannot read them.
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => {
      throw new Error('SecurityError');
    });
    const first = open();
    read.mockRestore();
    expect(screen.getByText(SAID)).toBeTruthy();
    choose(VAT);
    take('VAT_CERT', 'v1');
    expect(screen.getByText(SAID)).toBeTruthy();
    // Nor does the sentence under a paper that he closes promise it.
    choose(VAT);
    expect(
      paper(VAT).getByText(
        'It will not be sent now. This phone may not keep the new pages you took of it. If you do not send them now, you may have to take them again.'
      )
    ).toBeTruthy();
    choose(VAT);
    expect(stored(NEW)!.papers).toEqual(taken);
    // Nor when he sends that paper: he has not heard of those two. The next form tells him.
    h.post.mockResolvedValue(landed());
    choose(TAX);
    take('TAX_CARD', 't9');
    fireEvent.click(submitButton());
    await waitFor(() => expect(submitButton().textContent).toBe('Sent ✓'), SLOW);
    expect(stored(NEW)!.papers).toEqual(taken);
    first.unmount();
    pageLoaded();
    const again = open();
    expect(pagesOf(TAX)).toEqual(['t1', 't2', 'empty']);
    expect(screen.queryByText(SAID)).toBeNull();
    again.unmount();

    // It has no room to move a paper to the request it went with.
    const kept = [{ kind: 'TAX_CARD', chosen: true, ids: ['t1', 't9'] }];
    put(NEW, kept);
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('QuotaExceededError');
    });
    const full = open({ requests: [waiting] });
    write.mockRestore();
    expect(screen.getByText(SAID)).toBeTruthy();
    expect(stored(NEW)!.papers).toEqual(kept);
    full.unmount();
    open({ returned, requests: [waiting] });
    expect(pagesOf(TAX)).toEqual(['t1', 't9', 'empty']);
  });

  // He taps Submit and goes on to the next customer. The answer then loaded this customer's page
  // wherever he was, and cut off a photo that was going up there.
  describe('an answer that comes after he has left the form', () => {
    const PAGE = '/customers/c1/renew-papers';
    beforeEach(() => window.history.replaceState(null, '', PAGE));
    afterEach(() => window.history.replaceState(null, '', '/'));
    /** A page of his tax card on its way, and he has left the form. */
    const sendAndLeave = async () => {
      let answer!: (outcome: unknown) => void;
      h.post.mockReturnValueOnce(new Promise((r) => (answer = r)));
      const form = open();
      choose(TAX);
      take('TAX_CARD', 't1');
      fireEvent.click(submitButton());
      await waitFor(() => expect(h.post).toHaveBeenCalledTimes(1), SLOW);
      form.unmount();
      expect(stored(NEW)).not.toBeNull();
      return (outcome: unknown) => act(async () => answer(outcome));
    };
    const shut = () => screen.getByRole('checkbox', { name: `Renew ${TAX}` }).closest('fieldset')!;

    it('it arrived: he stays with the next customer, it is off the phone, and Back loads the page again', async () => {
      const answer = await sendAndLeave();
      const next = open({ customerId: 'c2' });
      choose(VAT);
      take('VAT_CERT', 'v1');
      await answer(landed());
      expect(nav.hardReplace).not.toHaveBeenCalled();
      expect(Object.keys(window.localStorage)).toEqual(['nmwc:create:u1:papers:c2:new']);
      // Work and Today, where he goes next, list what was before it (components/nmwc/DrawAgain.tsx).
      expect(lateArrival()).toBe(true);
      next.unmount();

      // As it was first drawn: open, over a request that is on its way.
      open();
      expect(nav.hardReplace.mock.calls).toEqual([[PAGE, 'shut']]);
      expect(shut()).toBeDisabled();
      expect(shut()).toHaveClass('form-opening');
    });

    // It stayed because another form of these papers was the last one: at Sign out he read "1 unsent
    // form is saved on this device".
    it('it arrived, and he had opened the form again and done nothing there: it is off the phone too', async () => {
      const answer = await sendAndLeave();
      const again = open();
      expect(pagesOf(TAX)).toEqual(['t1', 'empty']);
      again.unmount();
      await answer(landed());
      expect(stored(NEW)).toBeNull();
      expect(countDeviceDrafts('u1')).toBe(0);
    });

    it('…nor when a photo was on its way there when he left it again: that one is his', async () => {
      const answer = await sendAndLeave();
      const again = open();
      act(() => emptySlot('TAX_CARD').onBusyChange!(true));
      again.unmount();
      await answer(landed());
      expect(stored(NEW)!.papers).toMatchObject([{ kind: 'TAX_CARD', ids: ['t1'], coming: true }]);
    });

    it('while the form is shut for its page it says why, outside it', () => {
      savedSinceLoad.set('papers:c1', 'his last send');
      open();
      act(() => setPageLoad({ url: PAGE, waitsFor: 'signal' }));
      const line = screen.getByText('No signal. The page opens when there is signal again.');
      expect(line.closest('fieldset')).toBeNull();
      expect(line.closest('[role=status]')).toHaveClass('sticky');
    });

    it('it arrived, and he had opened the form again and taken one more page: that page stays on the phone, and the next form tells him', async () => {
      const answer = await sendAndLeave();
      const again = open();
      expect(pagesOf(TAX)).toEqual(['t1', 'empty']);
      take('TAX_CARD', 't2');
      again.unmount();
      await answer(landed());
      expect(stored(NEW)!.papers).toMatchObject([{ kind: 'TAX_CARD', ids: ['t1', 't2'] }]);
      pageLoaded();
      open({ requests: [went('e-new', { TAX_CARD: ['t1'] })] });
      expect(leftNote()).toMatch(/^Not sent, and not in the form: 1 page of Tax card\. The paper was sent or cleared without it\./);
      expect(stored(NEW)).toBeNull();
    });

    // Its answer took the paper out of every list on the phone, and looked at one of them only.
    it.each([
      ['sent from the form of the request that came back, one more page taken on the empty form', true, 'i3'],
      ['sent from the empty form, one more page taken on the form of the request that came back', false, 'n1'],
    ])('%s: that page is not taken off the phone without a word', async (_how, fromReturned, sentPage) => {
      const back = { id: 'e-back', papers: [{ kind: 'ID_CARD' as const, attachmentIds: ['i1', 'i2'] }] };
      const its = went('e-back', { ID_CARD: ['i1', 'i2'] }, ['ID_CARD']);
      const [first, second] = [{ returned: back, requests: [its] }, { requests: [its] }];
      let answer!: (outcome: unknown) => void;
      h.post.mockReturnValueOnce(new Promise((r) => (answer = r)));
      const form = open(fromReturned ? first : second);
      if (!fromReturned) {
        choose(ID);
        take('ID_CARD', sentPage);
      }
      fireEvent.click(submitButton());
      await waitFor(() => expect(h.post).toHaveBeenCalledTimes(1), SLOW);
      form.unmount();
      const other = open(fromReturned ? second : first);
      if (fromReturned) choose(ID);
      take('ID_CARD', 'late');
      other.unmount();
      await act(async () => answer(landed()));
      expect(JSON.stringify({ ...window.localStorage })).toContain('late');

      pageLoaded();
      const sentPages = fromReturned ? ['i1', 'i2'] : [sentPage];
      open({ requests: [went('e-back', { ID_CARD: ['i1', 'i2'] }), went('e-new', { ID_CARD: sentPages })] });
      expect(leftNote()).toMatch(/^Not sent, and not in the form: 1 page of Owner's ID card\./);
    });

    it('it was refused: his pages are still there when he opens the form again', async () => {
      const answer = await sendAndLeave();
      await answer(refused('This customer is not on your route.'));
      expect(nav.hardReplace).not.toHaveBeenCalled();
      expect(lateArrival()).toBe(false);
      open();
      expect(pagesOf(TAX)).toEqual(['t1', 'empty']);
      expect(shut()).toBeEnabled();
    });

    it('"Already received", then another page and Back: the page is loaded again', async () => {
      h.post.mockResolvedValue(landed({ replayed: true }));
      const form = open();
      choose(TAX);
      take('TAX_CARD', 't1');
      fireEvent.click(submitButton());
      await waitFor(() => expect(submitButton().textContent).toBe('Sent ✓'), SLOW);
      form.unmount();
      open();
      expect(nav.hardReplace.mock.calls).toEqual([[PAGE, 'shut']]);
    });

    // Told here, it would be gone again with the page a moment later.
    it('a page that is loaded again leaves the phone’s lists alone: old photos are told by the page that comes', () => {
      put(NEW, [{ kind: 'TAX_CARD', chosen: true, ids: ['t1'] }], Date.now() - 8 * 24 * HOUR);
      savedSinceLoad.set('papers:c1', 'his last send');
      const old = open();
      expect(nav.hardReplace).toHaveBeenCalledTimes(1);
      expect(note()).toBeNull();
      old.unmount();
      expect(stored(NEW)).not.toBeNull();
      pageLoaded();
      open();
      expect(note()).toMatch(/^Photos of Tax card taken on this phone 8 days ago were removed/);
    });

    it('a change of the customer’s details that arrived is no paper: the form opens', () => {
      savedSinceLoad.set('c1', 'his last send');
      open();
      expect(nav.hardReplace).not.toHaveBeenCalled();
      expect(shut()).toBeEnabled();
    });
  });

  it('no answer: it stays, and after a reload the same pages can be sent', async () => {
    h.post.mockResolvedValue({ kind: 'unconfirmed' });
    const first = open();
    choose(ID);
    take('ID_CARD', 'i1');
    fireEvent.click(submitButton());
    await screen.findByText(UNCONFIRMED_MESSAGE, {}, SLOW);
    first.unmount();
    open();
    expect(pagesOf(ID)).toEqual(['i1', 'empty']);
    expect(submitButton().disabled).toBe(false);
  });

  it('a refusal leaves it as it is', async () => {
    h.post.mockResolvedValue(refused('This customer is not on your route.'));
    open();
    choose(ID);
    take('ID_CARD', 'i1');
    fireEvent.click(submitButton());
    await screen.findByText('This customer is not on your route.', {}, SLOW);
    expect(stored(NEW)).not.toBeNull();
  });

  it('Sign out deletes it, and a photo that lands afterwards does not write it back', () => {
    open();
    choose(TAX);
    take('TAX_CARD', 't1');
    announceSignOut();
    clearDeviceDrafts('u1');
    take('TAX_CARD', 't2');
    expect(window.localStorage.length).toBe(0);
  });

  /** The form with "Nothing to send again" of the request above it, as the page has them. */
  const withClear = () =>
    render(
      <>
        <ClearReturned
          editId="e-back"
          then="/customers/c1"
          paper={{
            userId: 'u1',
            customerId: 'c1',
            papers: ['ID_CARD', 'TAX_CARD'],
            pages: ['i1', 'i2', 't1'],
          }}
          form="/customers/c1/renew-papers"
        />
        <RenewPapersForm {...props({ returned, requests: [waiting] })} />
      </>
    );
  const clearIt = () =>
    fireEvent.click(
      screen.getByRole('button', { name: 'Nothing to send again — clear this' })
    );
  const confirmClear = () =>
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear it' }));

  it('another request closed elsewhere on the page changes nothing here', () => {
    open({ returned, requests: [waiting] });
    act(() => announceRequestClosed('e-other'));
    take('ID_CARD', 'i3');
    expect(stored(BACK)).not.toBeNull();
  });

  it('cleared beside it: what he took for it goes, his photos of another paper stay, and he is told both', async () => {
    h.clear.mockResolvedValue({ ok: true, data: { editId: 'e-back' } });
    const view = withClear();
    take('ID_CARD', 'i3');
    clearIt();
    expect(screen.getByRole('dialog').textContent).toContain(
      "Owner's ID card and Tax card will not be sent again, and the photos of this request are removed, with any new ones you took for it. Do this when"
    );
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    choose(VAT);
    take('VAT_CERT', 'v1');
    take('VAT_CERT', 'v2');
    clearIt();
    expect(screen.getByRole('dialog').textContent).toContain(
      'with any new ones you took for it. Other photos that you have not sent yet stay on this phone. Do this when'
    );
    confirmClear();
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/customers/c1/renew-papers'), SLOW);
    // Still on screen until the page has gone: it writes nothing back.
    take('ID_CARD', 'i4');
    expect(stored(BACK)).toBeNull();
    view.unmount();

    open({ requests: [went('e-back', { ID_CARD: ['i1', 'i2'], TAX_CARD: ['t1'] })] });
    expect(note()).toBe(
      'Restored 2 pages you had added on this phone (saved just now). Check the papers, then submit.'
    );
    expect(leftNote()).toBeNull();
    expect([ID, MEMBERSHIP, VAT, TAX].map((name) => box(name).checked)).toEqual([
      false,
      false,
      true,
      false,
    ]);
    expect(pagesOf(VAT)).toEqual(['v1', 'v2', 'empty']);
    expect(submitButton().disabled).toBe(false);
  });

  // The page after it can wait for a photo of another customer (lib/navigate.ts).
  it('cleared, and the next page is not there yet: the button does not ask to be tapped again, it says why, and the form takes nothing more', async () => {
    h.clear.mockResolvedValue({ ok: true, data: { editId: 'e-back' } });
    nav.hardReplace.mockImplementation((url: string) => setPageLoad({ url, waitsFor: 'photo' }));
    withClear();
    clearIt();
    confirmClear();
    expect(await screen.findByRole('button', { name: 'Cleared' }, SLOW)).toBeDisabled();
    // Once, though the button and the form both have a line for it.
    expect(screen.getByText('A photo is still going up. The page opens when it is in.').closest('[role=status]')).toHaveClass('sticky');
    expect(box(VAT).closest('fieldset')).toBeDisabled();
  });

  it('Clear waits for a photo that is going up or was not uploaded: the page it leaves would lose it', () => {
    const view = withClear();
    // Said over the button, not only beside Submit below.
    const why = () => view.container.querySelector('p[role="alert"]')?.textContent ?? null;
    // Nothing of it before he taps.
    expect(why()).toBeNull();
    choose(VAT);
    act(() => emptySlot('VAT_CERT').onBusyChange!(true));
    clearIt();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(why()).toBe(PHOTO_UPLOADING_MESSAGE);
    act(() => {
      emptySlot('VAT_CERT').onUnsentChange!(true);
      emptySlot('VAT_CERT').onBusyChange!(false);
    });
    // What he reads is what holds it now, and it goes when nothing does.
    expect(why()).toBe('Not uploaded: a photo of VAT registration certificate. Choose what to do in the red box.');
    clearIt();
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => emptySlot('VAT_CERT').onUnsentChange!(false));
    expect(why()).toBeNull();
    clearIt();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(h.clear).not.toHaveBeenCalled();
  });

  it('Clear waits too when this phone keeps nothing: photos of other papers are only on this page', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const view = withClear();
    const why = () => view.container.querySelector('p[role="alert"]')?.textContent ?? null;
    // Of the request's own papers the question says that they go.
    take('ID_CARD', 'i3');
    clearIt();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    choose(VAT);
    take('VAT_CERT', 'v1');
    clearIt();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(why()).toBe(
      'This phone cannot keep your photos of VAT registration certificate. Send them first, or remove them.'
    );
    act(() => pageSlot('v1').onChange!(null));
    expect(why()).toBeNull();
    clearIt();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('what cannot be read, or asks for more than a paper may have, does no harm', () => {
    for (const raw of ['', '{', 'null', '[]', '{"papers":7}', '{"papers":[null,{"kind":"CR_PHOTO","chosen":true,"ids":["x"]}]}']) {
      window.localStorage.setItem(NEW, raw);
      const view = open();
      expect(note(), raw).toBeNull();
      expect([ID, MEMBERSHIP, VAT, TAX].some((name) => box(name).checked), raw).toBe(false);
      view.unmount();
    }
    put(NEW, [{ kind: 'ID_CARD', chosen: true, ids: ['a', 'b', 'c', 'd', 'e'] }]);
    open();
    expect(pagesOf(ID)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('a phone that keeps nothing still has the form', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    open();
    expect(note()).toBeNull();
    choose(TAX);
    take('TAX_CARD', 't1');
    expect(submitButton().disabled).toBe(false);
  });
});
