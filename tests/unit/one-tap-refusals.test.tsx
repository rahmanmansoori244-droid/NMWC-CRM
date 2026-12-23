/**
 * The one-tap decisions beside the forms say a refusal out loud (launch browser
 * suite follow-up, 8 Oct): a salesman's Withdraw this request and "Nothing to
 * send again — clear this", and a Manager's Archive. Each showed a refusal, or
 * "No answer — we cannot tell…", as a plain line of red text, so a screen
 * reader said nothing after the tap. Each is now an alert.
 *
 * The real components, with their server actions mocked to what runAction returns.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ withdraw: vi.fn(), clear: vi.fn(), archive: vi.fn(), replace: vi.fn() }));
vi.mock('@/services/creates', () => ({ withdrawCreateAction: h.withdraw }));
vi.mock('@/services/edits', () => ({ clearReturnedEditAction: h.clear }));
vi.mock('@/services/customers', () => ({ archiveCustomerAction: h.archive }));
vi.mock('@/lib/navigate', () => ({ hardReplace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: h.replace, refresh: vi.fn() }) }));

import { WithdrawRequest } from '@/app/(app)/customers/new/WithdrawRequest';
import { ClearReturned } from '@/app/(app)/rejected/ClearReturned';
import { ArchiveCustomerButton } from '@/app/(app)/customers/[id]/ArchiveCustomerButton';
import { onRequestClosed, paperPagesDraftKey } from '@/lib/device-drafts';
import { hardReplace } from '@/lib/navigate';
import type { ClearedPapers } from '@/lib/paper-copies';

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

/** ConfirmModal's confirm: the last button in its dialog. */
const confirm = () => {
  const buttons = within(screen.getByRole('dialog')).getAllByRole('button');
  fireEvent.click(buttons[buttons.length - 1]!);
};

describe('a refused one-tap decision is read out', () => {
  it('Withdraw this request', async () => {
    h.withdraw.mockResolvedValue({ ok: false, code: 'EDIT_LOCKED', message: 'This request is in review, so it cannot be withdrawn now.' });
    render(<WithdrawRequest editId="e1" isDraft={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw this request' }));
    confirm();
    expect((await screen.findByRole('alert')).textContent).toBe('This request is in review, so it cannot be withdrawn now.');
  });

  it('Withdraw with no answer', async () => {
    h.withdraw.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<WithdrawRequest editId="e1" isDraft />);
    fireEvent.click(screen.getByRole('button', { name: 'Discard this draft' }));
    confirm();
    expect((await screen.findByRole('alert')).textContent).toMatch(/^No answer — we cannot tell if it was withdrawn/);
  });

  it('Nothing to send again — clear this', async () => {
    h.clear.mockResolvedValue({ ok: false, code: 'STATE_CHANGED', message: 'This request is no longer waiting on you.' });
    render(<ClearReturned editId="e1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Nothing to send again — clear this' }));
    confirm();
    expect((await screen.findByRole('alert')).textContent).toBe('This request is no longer waiting on you.');
  });

  // This button is given neither the customer nor the user: it knows his correction by the request.
  it('a customer change: the question names the correction on the phone, which goes once the server has cleared it', async () => {
    window.localStorage.clear();
    const correction = 'nmwc:draft:u1:c1:e1';
    const other = 'nmwc:draft:u1:c2:e2';
    window.localStorage.setItem(correction, JSON.stringify({ returnedId: 'e1', notes: 'x', savedAt: Date.now() }));
    window.localStorage.setItem(other, JSON.stringify({ returnedId: 'e2', notes: 'x', savedAt: Date.now() }));
    const clearIt = async () => {
      // An answer shows a moment before the button leaves "Clearing…": wait for it.
      fireEvent.click(
        await screen.findByRole('button', { name: 'Nothing to send again — clear this' }, { timeout: 10_000 })
      );
      expect(screen.getByRole('dialog').querySelector('p')!.textContent).toBe(
        'Do this when nothing needs sending again, for example when the value on file is already right. Nothing is sent and the customer is not changed. The correction you started on this phone is removed. The request stays on record as sent back.'
      );
      confirm();
    };
    render(<ClearReturned editId="e1" />);
    // Refused, or no answer: it may still wait for him, so his correction stays.
    h.clear.mockResolvedValueOnce({ ok: false, code: 'EDIT_LOCKED', message: 'This request was not sent back to you.' });
    await clearIt();
    await screen.findByText('This request was not sent back to you.');
    h.clear.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await clearIt();
    await screen.findByText(/^No answer — we cannot tell if it was cleared/);
    expect(Object.keys(window.localStorage).sort()).toEqual([correction, other]);
    h.clear.mockResolvedValueOnce({ ok: true, data: { editId: 'e1' } });
    await clearIt();
    // On a list: the answer has drawn it anew. A page load there cut off the page he tapped meanwhile.
    expect(await screen.findByRole('button', { name: 'Cleared' }, { timeout: 10_000 })).toBeDisabled();
    expect(hardReplace).not.toHaveBeenCalled();
    expect(Object.keys(window.localStorage)).toEqual([other]);
    window.localStorage.clear();
  });

  it('a customer change of which this phone has no correction: the question speaks of none', () => {
    window.localStorage.clear();
    // The same customer as he is, and another request's correction: neither goes.
    window.localStorage.setItem('nmwc:draft:u1:c1', JSON.stringify({ notes: 'x', savedAt: Date.now() }));
    window.localStorage.setItem('nmwc:draft:u1:c2:e2', JSON.stringify({ returnedId: 'e2', notes: 'x', savedAt: Date.now() }));
    render(<ClearReturned editId="e1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Nothing to send again — clear this' }));
    expect(screen.getByRole('dialog').querySelector('p')!.textContent).toBe(
      'Do this when nothing needs sending again, for example when the value on file is already right. Nothing is sent and the customer is not changed. The request stays on record as sent back.'
    );
    window.localStorage.clear();
  });

  // A renewed credit paper is cleared beside the form that corrects it, which keeps a
  // list of its pages on the phone until this says the request is closed.
  const paper = { userId: 'u1', customerId: 'c1', papers: ['TAX_CARD'] as const, pages: ['t1'] };
  it('a cleared one is announced before the page leaves; a refused one is not', async () => {
    const closed: string[] = [];
    const off = onRequestClosed('e1', () => closed.push(`e1, ${vi.mocked(hardReplace).mock.calls.length} loads`));
    const clearIt = async () => {
      // An answer shows a moment before the button leaves "Clearing…": wait for it.
      fireEvent.click(
        await screen.findByRole('button', { name: 'Nothing to send again — clear this' }, { timeout: 10_000 })
      );
      confirm();
    };
    h.clear.mockResolvedValue({ ok: false, code: 'STATE_CHANGED', message: 'This request is no longer waiting on you.' });
    const view = render(<ClearReturned editId="e1" then="/customers/c1" paper={paper} />);
    await clearIt();
    await screen.findByRole('alert');
    expect(closed).toEqual([]);
    h.clear.mockResolvedValue({ ok: true, data: { editId: 'e1' } });
    await clearIt();
    await waitFor(() => expect(hardReplace).toHaveBeenCalledWith('/customers/c1'));
    expect(closed).toEqual(['e1, 0 loads']);
    view.unmount();
    off();
  });

  // One tap clears every paper the request waits for, so the question names them (2026-12-20).
  it('a renewed paper: the question names what will not be sent, and which photos go', () => {
    const asked = (papers: ClearedPapers['papers']) => {
      const view = render(<ClearReturned editId="e1" then="/customers/c1" paper={{ ...paper, papers }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Nothing to send again — clear this' }));
      const dialog = screen.getByRole('dialog');
      const said = [within(dialog).getByRole('heading').textContent, dialog.querySelector('p')!.textContent];
      view.unmount();
      return said;
    };
    expect(asked(['TAX_CARD'])).toEqual([
      'Clear this renewed paper?',
      'Tax card will not be sent again, and the photos of this request are removed, with any new ones you took for it. Do this when nothing needs sending again, for example when the paper on file is still good. The customer is not changed, and the request stays on record as sent back.',
    ]);
    expect(asked(['ID_CARD', 'VAT_CERT', 'TAX_CARD'])).toEqual([
      'Clear these 3 renewed papers?',
      "Owner's ID card, VAT registration certificate and Tax card will not be sent again, and the photos of this request are removed, with any new ones you took for it. Do this when nothing needs sending again, for example when the papers on file are still good. The customer is not changed, and the request stays on record as sent back.",
    ]);
  });

  it('new photos of another paper stay: he is told before, and goes on with them where the page has the form', async () => {
    const own = paperPagesDraftKey('u1', 'c1', 'e1');
    const empty = paperPagesDraftKey('u1', 'c1', null);
    const onPhone = (key: string, kind: string, ids: string[]) =>
      window.localStorage.setItem(
        key,
        JSON.stringify({ v: 1, savedAt: Date.now(), papers: [{ kind, chosen: true, ids }] })
      );
    const clearIt = async (form?: string) => {
      vi.mocked(hardReplace).mockClear();
      const view = render(<ClearReturned editId="e1" then="/customers/c1" paper={paper} form={form} />);
      fireEvent.click(screen.getByRole('button', { name: 'Nothing to send again — clear this' }));
      const said = screen.getByRole('dialog').textContent!;
      confirm();
      await waitFor(() => expect(hardReplace).toHaveBeenCalledTimes(1));
      view.unmount();
      return { goesTo: vi.mocked(hardReplace).mock.calls[0]![0], said };
    };
    window.localStorage.clear();
    h.clear.mockResolvedValue({ ok: true, data: { editId: 'e1' } });
    // Only its own paper: nothing is left to send.
    onPhone(own, 'TAX_CARD', ['t1', 't2']);
    const alone = await clearIt('/customers/c1/renew-papers');
    expect(alone.goesTo).toBe('/customers/c1');
    expect(alone.said).not.toContain('stay on this phone');
    expect(window.localStorage.length).toBe(0);
    // Another paper's page: on the form, else where he was. On a list nobody else tells him.
    onPhone(own, 'TAX_CARD', ['t2']);
    onPhone(empty, 'VAT_CERT', ['v1']);
    const STAY = ' Other photos that you have not sent yet stay on this phone. ';
    const beside = await clearIt('/customers/c1/renew-papers');
    expect(beside.goesTo).toBe('/customers/c1/renew-papers');
    expect(beside.said).toContain(STAY);
    expect(window.localStorage.getItem(own)).toBeNull();
    expect(window.localStorage.getItem(empty)).toContain('v1');
    const onAList = await clearIt();
    expect(onAList.goesTo).toBe('/customers/c1');
    expect(onAList.said).toContain(STAY);
    window.localStorage.clear();
  });

  it('a refused Clear leaves what his phone has of the request', async () => {
    const own = paperPagesDraftKey('u1', 'c1', 'e1');
    const copy = JSON.stringify({ v: 1, savedAt: Date.now(), papers: [{ kind: 'TAX_CARD', chosen: true, ids: ['t2'] }] });
    window.localStorage.setItem(own, copy);
    h.clear.mockResolvedValue({ ok: false, code: 'EDIT_LOCKED', message: 'This request is no longer waiting on you.' });
    render(<ClearReturned editId="e1" then="/customers/c1" paper={paper} form="/customers/c1/renew-papers" />);
    fireEvent.click(screen.getByRole('button', { name: 'Nothing to send again — clear this' }));
    confirm();
    await screen.findByRole('alert');
    expect(window.localStorage.getItem(own)).toBe(copy);
    expect(hardReplace).not.toHaveBeenCalled();
    window.localStorage.clear();
  });

  it('Archive', async () => {
    h.archive.mockResolvedValue({
      ok: false,
      code: 'VALIDATION_FAILED',
      message: 'Validation failed',
      fields: { reason: 'Reason must be 5–1000 characters.' },
    });
    render(<ArchiveCustomerButton customerId="c1" legalName="Al Noor" />);
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    fireEvent.change(screen.getByLabelText(/^Reason \(kept in the audit log\)/), { target: { value: 'Shop shut for good.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Archive customer' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Reason must be 5–1000 characters.');
    expect(h.replace).not.toHaveBeenCalled();
  });
});
