'use client';

/**
 * Launch fix: the salesman withdraws his own new-customer request — a draft he
 * abandoned, or one sent back to him that he will not correct. An open request
 * blocks its CR number and its shop for every salesman, and nothing could end
 * one (services/creates.ts withdrawCreateAction says more).
 *
 * Its own component, beside the form rather than in it: CreateCustomerForm
 * submits over postForm and never imports a server action
 * (tests/unit/submit-wiring-guard.test.ts). This is a one-off decision, not a
 * field submit: a lost answer is retried by tapping again, and a request
 * already withdrawn answers ok.
 */
import { useState, useTransition } from 'react';
import { withdrawCreateAction } from '@/services/creates';
import { ConfirmModal } from '@/components/nmwc/ConfirmModal';
import { NextPageWaits } from '@/components/nmwc/PageOnItsWay';
import { hardReplace } from '@/lib/navigate';
import { announceRequestClosed } from '@/lib/device-drafts';

export function WithdrawRequest({
  editId,
  isDraft,
  atSignedForm = false,
}: {
  editId: string;
  isDraft: boolean;
  /**
   * Owner decisions 2026-10-11: the request waits for the customer's signed
   * credit application. The customer may refuse to sign; withdrawing closes it.
   */
  atSignedForm?: boolean;
}) {
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Done, and Work is on its way. That can take time (lib/navigate.ts), and he taps no second time.
  const [withdrawn, setWithdrawn] = useState(false);

  function withdraw() {
    setConfirming(false);
    setError(null);
    start(async () => {
      try {
        const res = await withdrawCreateAction({ editId });
        if (!res.ok) {
          setError(res.message);
          return;
        }
        // Code review 2026-11-10, finding 4: the forms on this page keep a copy
        // of the request on the phone (what was added after Save draft, the
        // signed-application pages). It is closed for good: they delete it, and
        // write nothing more while Work loads.
        announceRequestClosed(editId);
        setWithdrawn(true);
        // A document load: Work must not show it from the router cache.
        hardReplace('/work');
      } catch {
        setError('No answer — we cannot tell if it was withdrawn. Tap again when you have signal.');
      }
    });
  }

  return (
    <div className="px-4 pb-6 sm:px-6">
      {error && (
        <p role="alert" className="mb-2 text-sm font-medium text-red-600">
          {error}
        </p>
      )}
      <button
        type="button"
        disabled={pending || withdrawn}
        onClick={() => setConfirming(true)}
        className="min-h-11 rounded-md border border-red-300 bg-white px-4 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
      >
        {withdrawn ? 'Withdrawn' : pending ? 'Withdrawing…' : isDraft ? 'Discard this draft' : 'Withdraw this request'}
      </button>
      <div role="status" className="text-sm font-medium text-slate-600">
        {withdrawn && <NextPageWaits signal />}
      </div>
      <p className="mt-1 text-xs text-slate-500">
        {atSignedForm
          ? 'If the customer will not sign the credit application. It frees the CR number and the shop for anyone to add.'
          : 'For a shop you will not add after all. It frees the CR number and the shop for anyone to add.'}
      </p>
      <ConfirmModal
        open={confirming}
        title={isDraft ? 'Discard this draft?' : 'Withdraw this request?'}
        message={
          atSignedForm
            ? 'The customer will not sign? The request is closed for good, nobody approves it any further, and it cannot be sent again. Its CR number and shop are free for a new request.'
            : 'It is closed for good and cannot be sent again. Its CR number and shop are free for a new request.'
        }
        confirmLabel={isDraft ? 'Discard draft' : 'Withdraw request'}
        confirmTone="danger"
        onConfirm={withdraw}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
