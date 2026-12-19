'use client';

/**
 * Launch fix: "Nothing to send again" on a request sent back to him. A
 * sent-back update leaves Needs correction only when he sends a later one, and a
 * submit with no change is refused, so one he should NOT send again ("the
 * number on file is right") stayed there for good. Clearing it changes nothing
 * on the request; services/edits.ts clearReturnedEditAction says more.
 *
 * `paper`: a renewed credit paper (owner decisions 2026-12-19), a Manager's own
 * too. Its pages were kept so that he could send them again: clearing it removes
 * the ones it still has, and the question says so. The pages of a paper he has sent
 * again since are on the newer request, and stay there. New photos of another paper
 * are not its own either: they stay on his phone (lib/paper-copies.ts), which the
 * question says too. `form`: the empty form, where this page has it; he goes on there
 * with them.
 *
 * Its own component, as the edit form never imports a server action
 * (tests/unit/submit-wiring-guard.test.ts). A lost answer is retried by tapping
 * again: one already cleared answers ok.
 */
import { useState, useTransition } from 'react';
import { clearReturnedEditAction } from '@/services/edits';
import { ConfirmModal } from '@/components/nmwc/ConfirmModal';
import type { CreditDocumentKind } from '@/lib/credit-documents';
import { DEVICE_DRAFT_MAX_AGE_DAYS, announceRequestClosed } from '@/lib/device-drafts';
import { leaveHeldBy } from '@/lib/leave-guard';
import { hardReplace } from '@/lib/navigate';
import { clearPaperCopy, papersThatStay, type ClearedPapers } from '@/lib/paper-copies';
import { renewedPapersLabel } from '@/lib/renewed-papers';

export function ClearReturned({
  editId,
  then,
  paper,
  form,
}: {
  editId: string;
  then: string;
  paper?: ClearedPapers;
  form?: string;
}) {
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stay, setStay] = useState<CreditDocumentKind[]>([]);

  function ask() {
    // A form beside it with a photo on its way: the page load after this would cut it off.
    const held = leaveHeldBy();
    setError(held);
    if (held) return;
    setStay(paper ? papersThatStay(paper) : []);
    setConfirming(true);
  }

  function clear() {
    setConfirming(false);
    setError(null);
    start(async () => {
      try {
        const res = await clearReturnedEditAction({ editId });
        if (!res.ok) {
          setError(res.message);
          return;
        }
        if (paper) clearPaperCopy(editId, paper);
        // The form beside it, where there is one (renew-papers), writes nothing of it back.
        announceRequestClosed(editId);
        // A document load: Today, Work and this list must not come from the router cache.
        hardReplace(stay.length > 0 && form ? form : then);
      } catch {
        setError('No answer — we cannot tell if it was cleared. Tap again when you have signal.');
      }
    });
  }

  return (
    <div>
      {error && (
        <p role="alert" className="mb-1 text-sm font-medium text-red-600">
          {error}
        </p>
      )}
      <button
        type="button"
        disabled={pending}
        onClick={ask}
        className="min-h-11 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
      >
        {pending ? 'Clearing…' : 'Nothing to send again — clear this'}
      </button>
      <ConfirmModal
        open={confirming}
        title={paper ? 'Clear this renewed paper?' : 'Clear this from Needs correction?'}
        message={
          paper
            ? `Do this when nothing needs sending again, for example when the paper on file is still good. Nothing is sent, the customer is not changed, and the photos still on this request are removed, with the new ones you took for it on this phone. The request stays on record as sent back.${
                stay.length > 0
                  ? ` Your photos of ${renewedPapersLabel(stay.map((kind) => ({ kind })))} are not part of it: they stay on this phone for ${DEVICE_DRAFT_MAX_AGE_DAYS} days, under Renew credit papers of this customer.`
                  : ''
              }`
            : 'Do this when nothing needs sending again, for example when the value on file is already right. Nothing is sent and the customer is not changed. The request stays on record as sent back.'
        }
        confirmLabel="Clear it"
        onConfirm={clear}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
