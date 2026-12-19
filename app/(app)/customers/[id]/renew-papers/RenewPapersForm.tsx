'use client';

/**
 * Owner decisions 2026-12-19: new pages of one or more of a credit customer's four
 * credit papers (lib/renewed-papers.ts), sent for approval as ONE request that is
 * decided as a whole.
 *
 * A chosen paper is sent whole: its 1 to 4 pages take the place of every page of it
 * on file (owner rule 6). Nothing on file is shown here, and the form is told only
 * which papers the customer has: showing a paper, or its dates, is not decided.
 *
 * It submits as every field form does (item 22, lib/submit-client.ts): one id per
 * payload, Try again after no answer, and a document load once it arrived. Unlike
 * the others it keeps no copy on the phone. The photos are pictures of identity
 * documents and are on no record until he sends them, so leaving with new ones on
 * the form asks first (lib/leave-guard.ts).
 *
 * `returned`: the request that was sent back and that he corrects: the papers he
 * still has to send, with the pages it still holds of them. Each page stays unless he
 * takes it off or takes it again; the ones he leaves out of a paper he sends are
 * removed when this request arrives. A paper he does not send stays on his list with
 * its pages (owner rule 12, services/paper-renewals.ts).
 */
import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { PhotoQueueStatus } from '@/components/nmwc/PhotoQueueStatus';
import { SubmitNoticeBox } from '@/components/nmwc/SubmitNoticeBox';
import {
  CREDIT_DOCUMENT_KINDS,
  CREDIT_DOCUMENT_LABELS,
  MAX_PAGES_PER_DOCUMENT,
  type CreditDocumentKind,
} from '@/lib/credit-documents';
import { surfaceUnrenderedErrors } from '@/lib/form-errors';
import { LEAVE_FORM_LOST_QUESTION, useLeaveGuard, useNoPullToRefresh } from '@/lib/leave-guard';
import { hardReplace } from '@/lib/navigate';
import { renewedPapersLabel, type RenewedPaper } from '@/lib/renewed-papers';
import { PHOTO_UPLOADING_MESSAGE, type SubmitReceipt } from '@/lib/submission';
import { SubmissionIds, noticeFor, postForm, type SubmitNotice } from '@/lib/submit-client';
import { paperErrorKey } from '@/lib/validation/paper-renewal';
import {
  CreditDocumentSlots,
  documentPages,
  type DocumentPages,
} from '../../new/CreditDocumentSlots';

/** One of the four on the form. Its pages outlive a change of mind: only a chosen paper is sent. */
type Paper = { chosen: boolean; pages: DocumentPages };
type Papers = Record<CreditDocumentKind, Paper>;

const paperKeys: ReadonlySet<string> = new Set(CREDIT_DOCUMENT_KINDS.map(paperErrorKey));

function startingPapers(sent: readonly RenewedPaper[]): Papers {
  return Object.fromEntries(
    CREDIT_DOCUMENT_KINDS.map((kind) => {
      const before = sent.find((p) => p.kind === kind);
      return [kind, { chosen: !!before, pages: documentPages(before?.attachmentIds) }];
    })
  ) as Papers;
}

export function RenewPapersForm({
  customerId,
  onFile,
  byManager,
  returned,
}: {
  customerId: string;
  /** Which of the four papers the customer has on file: the kinds, and nothing else of them. */
  onFile: readonly CreditDocumentKind[];
  /** A Manager's own request goes straight to the Accountant (owner rule 2). */
  byManager: boolean;
  returned?: { id: string; papers: readonly RenewedPaper[] };
}) {
  const uid = useId();
  const [papers, setPapers] = useState(() => startingPapers(returned?.papers ?? []));
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // The customer's own details are asked for on the edit form, not here.
  const [detailsMissing, setDetailsMissing] = useState(false);
  const [notice, setNotice] = useState<SubmitNotice | null>(null);
  // It is on the server: nothing more can be changed or sent from here.
  const [arrived, setArrived] = useState(false);
  const idsRef = useRef<SubmissionIds | null>(null);
  const submitLockRef = useRef(false);

  const locked = sending || arrived;
  const onPhotoBusy = (busy: boolean) => setUploading((n) => Math.max(0, n + (busy ? 1 : -1)));
  const setPaper = (kind: CreditDocumentKind, change: (p: Paper) => Paper) =>
    setPapers((all) => ({ ...all, [kind]: change(all[kind]) }));

  const chosen = CREDIT_DOCUMENT_KINDS.filter((kind) => papers[kind].chosen);
  const withoutPage = chosen.filter((kind) => papers[kind].pages.ids.length === 0);
  /** What Submit waits for, said beside it; null when it can go. */
  const waitsFor =
    uploading > 0
      ? PHOTO_UPLOADING_MESSAGE
      : chosen.length === 0
        ? 'Choose the paper to renew.'
        : withoutPage.length > 0
          ? `Add at least one page of: ${renewedPapersLabel(withoutPage.map((kind) => ({ kind })))}.`
          : null;

  /** The paper as the sent-back request holds it, if it is one he still has to send. */
  const sentBefore = (kind: CreditDocumentKind) => returned?.papers.find((p) => p.kind === kind);

  // Only what he took here can be lost: the pages of a sent-back request are still on it.
  const kept = new Set(returned?.papers.flatMap((p) => p.attachmentIds));
  const taken = CREDIT_DOCUMENT_KINDS.some((kind) =>
    papers[kind].pages.ids.some((id) => !kept.has(id))
  );
  useLeaveGuard(!arrived && (taken || uploading > 0), LEAVE_FORM_LOST_QUESTION);
  useNoPullToRefresh(!arrived);

  async function submit() {
    // Try again is not held while a photo is going up, and a success would cut it off.
    if (waitsFor !== null) return;
    // A fast double tap must not send two.
    if (submitLockRef.current || arrived) return;
    submitLockRef.current = true;
    setSending(true);
    setErrors({});
    setDetailsMissing(false);
    const body = {
      customerId,
      papers: chosen.map((kind) => ({ kind, attachmentIds: papers[kind].pages.ids })),
      ...(returned ? { returnedEditId: returned.id } : {}),
    };
    idsRef.current ??= new SubmissionIds();
    // The same payload after no answer keeps its id, so a retry is never written twice.
    const submissionId = idsRef.current.idFor(body);
    try {
      const outcome = await postForm<SubmitReceipt>('paper-renewal', { ...body, submissionId });
      const ids = idsRef.current;
      ids.settle(outcome);
      setNotice(noticeFor(outcome, { doubt: ids.doubt }));
      if (outcome.kind !== 'answered') return;
      const result = outcome.result;
      if (!result.ok) {
        if (result.fields) {
          setErrors(surfaceUnrenderedErrors(result.fields, (key) => paperKeys.has(key)));
          setDetailsMissing(Object.keys(result.fields).some((key) => key.startsWith('customer.')));
        }
        return;
      }
      setArrived(true);
      // It had already arrived: said beside the button. Stay, or moving on would hide it.
      if (result.data.replayed) return;
      setNotice({
        tone: 'received',
        text: '✓ Submitted for approval. It arrived — nothing more to do.',
      });
      hardReplace(`/customers/${customerId}`);
    } finally {
      submitLockRef.current = false;
      setSending(false);
    }
  }

  return (
    <fieldset disabled={locked} className="m-0 min-w-0 space-y-4 border-0 p-4 sm:p-6">
      <div className="space-y-1 text-sm text-slate-700">
        <p>
          Choose each paper you have a new copy of, and take a clear photo of every page (1 to{' '}
          {MAX_PAGES_PER_DOCUMENT} pages).
        </p>
        <p>
          {byManager
            ? 'It goes straight to the Accountant.'
            : 'It goes to the Manager first, then to the Accountant.'}{' '}
          Papers sent together are decided together: if one is not good, the whole request comes
          back.
        </p>
      </div>

      {errors._form && (
        <div className="rounded-md bg-red-50 px-3 py-2 text-base font-medium text-red-700 ring-1 ring-red-200">
          <p>{errors._form}</p>
          {detailsMissing && (
            <Link
              href={`/customers/${customerId}/edit`}
              className="inline-flex min-h-11 items-center underline underline-offset-2"
            >
              Complete the customer&apos;s details
            </Link>
          )}
        </div>
      )}

      {CREDIT_DOCUMENT_KINDS.map((kind) => {
        const label = CREDIT_DOCUMENT_LABELS[kind];
        const { chosen: isChosen, pages } = papers[kind];
        const isOnFile = onFile.includes(kind);
        const before = sentBefore(kind);
        const id = `${uid}-${kind}`;
        return (
          <section
            key={kind}
            aria-labelledby={`${id}-name`}
            className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h2 id={`${id}-name`} className="text-base font-semibold text-slate-900">
                {label}
              </h2>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${
                  isOnFile
                    ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                    : 'bg-slate-50 text-slate-600 ring-slate-200'
                }`}
              >
                {isOnFile ? 'On file' : 'Not on file'}
              </span>
            </div>
            <label className="mt-1 flex min-h-11 items-center gap-3 text-base text-slate-700">
              <input
                type="checkbox"
                // Said with the paper's name: there are four of these boxes.
                aria-labelledby={`${id}-renew ${id}-name`}
                className="h-5 w-5 shrink-0 rounded border-slate-300 disabled:opacity-60"
                checked={isChosen}
                // Not while a photo is going up: its slot would be gone, and Submit still held for it.
                disabled={uploading > 0}
                onChange={(e) => {
                  const now = e.currentTarget.checked;
                  setPaper(kind, (p) => ({ ...p, chosen: now }));
                }}
              />
              <span id={`${id}-renew`}>Renew</span>
            </label>
            {!isChosen && (before || pages.ids.length > 0) && (
              <p className="text-sm text-slate-600">
                {before
                  ? `It will not be sent now. It stays on your list${before.attachmentIds.length > 0 ? ', with the pages you sent,' : ''} until you send it or clear it.`
                  : 'The pages you took of it will not be sent.'}
              </p>
            )}
            {isChosen && (
              <div className="mt-1 space-y-2">
                <p className="text-sm text-slate-600">
                  {isOnFile
                    ? 'Take every page of the new paper: when it is approved, all pages of this paper on file are replaced.'
                    : 'Take every page of the paper: it goes on file when it is approved.'}
                </p>
                <CreditDocumentSlots
                  id={`${id}-pages`}
                  caption={`${label}: new pages (1 to ${MAX_PAGES_PER_DOCUMENT})`}
                  kind={kind}
                  pages={pages}
                  onPagesChange={(update) =>
                    setPaper(kind, (p) => ({ ...p, pages: update(p.pages) }))
                  }
                  max={MAX_PAGES_PER_DOCUMENT}
                  required
                  readOnly={false}
                  locked={locked}
                  error={errors[paperErrorKey(kind)]}
                  onBusyChange={onPhotoBusy}
                />
              </div>
            )}
          </section>
        );
      })}

      {/* Says nothing unless a page already sent did not load (lib/photo-pacing.ts). */}
      <PhotoQueueStatus />

      <div className="mb-3" />
      <div className="sticky bottom-[var(--nmwc-tabbar-h,0px)] -mx-4 mt-4 flex flex-col border-t border-slate-200 bg-white p-4 shadow-[0_-2px_8px_rgba(0,0,0,0.04)] sm:-mx-6 sm:p-6">
        <SubmitNoticeBox notice={notice} busy={sending} onRetry={submit} />
        {!arrived && waitsFor && (
          <p className="mb-2 text-sm font-medium text-slate-600">{waitsFor}</p>
        )}
        <div className="flex items-center justify-start gap-3">
          <button
            type="button"
            disabled={locked || waitsFor !== null}
            onClick={submit}
            className="rounded-md bg-brand-600 px-5 py-2.5 text-base font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            {arrived ? 'Sent ✓' : sending ? 'Submitting…' : 'Submit for approval ▶'}
          </button>
        </div>
      </div>
    </fieldset>
  );
}
