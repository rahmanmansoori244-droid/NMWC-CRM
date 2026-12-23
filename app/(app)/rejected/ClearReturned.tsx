'use client';

/**
 * Launch fix: "Nothing to send again" on a request sent back to him. A
 * sent-back update leaves Needs correction only when he sends a later one, and a
 * submit with no change is refused, so one he should NOT send again ("the
 * number on file is right") stayed there for good. Clearing it changes nothing
 * on the request; services/edits.ts clearReturnedEditAction says more.
 *
 * `paper`: a request with renewed credit papers (owner decisions 2026-12-19), a
 * Manager's own too. It can hold several, and one tap clears them all: the question
 * names each one it still waits for. Their pages were kept so that he could send them
 * again: clearing removes the ones it still has, and the question says so. The pages of a
 * paper he has sent again since are on the newer request, and stay there. Other photos
 * he took for this customer are not its own either: they stay on his phone
 * (lib/paper-copies.ts), which the question says too. `form`: the empty form, where this
 * page has it; he goes on there with them.
 *
 * `then`: the page after it, where the button stands on a form. Not on Work and Needs correction:
 * the answer of the action has drawn that list anew, and emptied Next's memory of the others.
 *
 * Without `paper`, a customer change: his correction of what he had sent goes from this phone
 * too (lib/device-drafts.ts clearCorrectionOf), and the question says so when there is one.
 * What he typed into the customer as it is stays.
 *
 * Its own component, as the edit form never imports a server action
 * (tests/unit/submit-wiring-guard.test.ts). A lost answer is retried by tapping
 * again: one already cleared answers ok.
 */
import { useEffect, useState, useTransition } from 'react';
import { clearReturnedEditAction } from '@/services/edits';
import { ConfirmModal } from '@/components/nmwc/ConfirmModal';
import { NextPageWaits } from '@/components/nmwc/PageOnItsWay';
import { announceRequestClosed, clearCorrectionOf, correctionsOf } from '@/lib/device-drafts';
import { leaveHeldBy, onLeaveHoldChange } from '@/lib/leave-guard';
import { hardReplace } from '@/lib/navigate';
import { clearPaperCopy, otherPhotosStay, type ClearedPapers } from '@/lib/paper-copies';
import { renewedPapersLabel } from '@/lib/renewed-papers';

export function ClearReturned({
  editId,
  then,
  paper,
  form,
}: {
  editId: string;
  then?: string;
  paper?: ClearedPapers;
  form?: string;
}) {
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [othersStay, setOthersStay] = useState(false);
  const [correction, setCorrection] = useState(false);
  // Why the form beside it holds the page, from his tap until it does not any more.
  const [held, setHeld] = useState<string | null>(null);
  // Done, and the next page is on its way. That can take time (lib/navigate.ts).
  const [cleared, setCleared] = useState(false);
  useEffect(
    () =>
      onLeaveHoldChange(() => {
        const now = leaveHeldBy();
        setHeld((was) => was && now);
      }),
    []
  );

  function ask() {
    setError(null);
    // A form beside it with a photo on its way: the page load after this would cut it off.
    const why = leaveHeldBy();
    setHeld(why);
    if (why) return;
    setOthersStay(!!paper && otherPhotosStay(paper));
    setCorrection(!paper && correctionsOf(editId).length > 0);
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
        else clearCorrectionOf(editId);
        // The form beside it, where there is one, writes nothing of it back.
        announceRequestClosed(editId);
        setCleared(true);
        // A document load: the form is of before, and so is what it says of the phone.
        const to = othersStay && form ? form : then;
        if (to) hardReplace(to);
      } catch {
        setError('No answer — we cannot tell if it was cleared. Tap again when you have signal.');
      }
    });
  }

  const several = !!paper && paper.papers.length > 1;
  return (
    <div>
      {(error ?? held) && (
        <p role="alert" className="mb-1 text-sm font-medium text-red-600">
          {error ?? held}
        </p>
      )}
      <button
        type="button"
        disabled={pending || cleared}
        onClick={ask}
        className="min-h-11 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
      >
        {cleared ? 'Cleared' : pending ? 'Clearing…' : 'Nothing to send again — clear this'}
      </button>
      <div role="status" className="text-sm font-medium text-slate-600">
        {cleared && <NextPageWaits signal />}
      </div>
      <ConfirmModal
        open={confirming}
        title={
          !paper
            ? 'Clear this from Needs correction?'
            : several
              ? `Clear these ${paper.papers.length} renewed papers?`
              : 'Clear this renewed paper?'
        }
        message={
          paper
            ? `${renewedPapersLabel(paper.papers.map((kind) => ({ kind })))} will not be sent again, and the photos of this request are removed, with any new ones you took for it.${
                othersStay ? ' Other photos that you have not sent yet stay on this phone.' : ''
              } Do this when nothing needs sending again, for example when ${
                several ? 'the papers on file are' : 'the paper on file is'
              } still good. The customer is not changed, and the request stays on record as sent back.`
            : `Do this when nothing needs sending again, for example when the value on file is already right. Nothing is sent and the customer is not changed.${
                correction ? ' The correction you started on this phone is removed.' : ''
              } The request stays on record as sent back.`
        }
        confirmLabel="Clear it"
        onConfirm={clear}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
