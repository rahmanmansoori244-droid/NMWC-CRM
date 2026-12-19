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
 * payload, Try again after no answer, and a document load once it arrived.
 *
 * A photo that did not get on holds Submit. Its pages take the place of every page on
 * file, so a paper sent one page short would pass for a whole one, and the photo would
 * be gone with the page. He sends it again, takes another, or leaves it out.
 *
 * The pages are kept on the phone until they are sent, as the other photo forms keep
 * theirs (lib/create-draft.ts parsePaperPagesCopy): Back, a mis-tap, or Android dropping
 * the tab behind the camera must not cost him up to sixteen photos of somebody else's
 * papers. Only the ids are kept, never a picture, and a page that has gone with a
 * request since is not put back (`sentPages`). Kept seven days, and removed once sent,
 * cleared, or at Sign out (lib/device-drafts.ts). New pages of a paper that a cleared
 * request did not wait for go to the empty form (clearPaperPagesCopy).
 *
 * `returned`: the request that was sent back and that he corrects: the papers he
 * still has to send, with the pages it still holds of them. Each page stays unless he
 * takes it off or takes it again; the ones he leaves out of a paper he sends are
 * removed when this request arrives. A paper he does not send stays on his list with
 * its pages (owner rule 12, services/paper-renewals.ts).
 */
import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { PhotoQueueStatus } from '@/components/nmwc/PhotoQueueStatus';
import { SubmitNoticeBox } from '@/components/nmwc/SubmitNoticeBox';
import {
  CREDIT_DOCUMENT_KINDS,
  CREDIT_DOCUMENT_LABELS,
  MAX_PAGES_PER_DOCUMENT,
  type CreditDocumentKind,
} from '@/lib/credit-documents';
import { parsePaperPagesCopy } from '@/lib/create-draft';
import {
  DEVICE_DRAFT_MAX_AGE_DAYS,
  deviceDraftExpired,
  draftAgeText,
  onRequestClosed,
  onSignOut,
  paperPagesDraftKey,
  sweepExpiredDeviceDrafts,
} from '@/lib/device-drafts';
import { surfaceUnrenderedErrors } from '@/lib/form-errors';
import {
  LEAVE_FORM_LOST_QUESTION,
  LEAVE_FORM_QUESTION,
  useLeaveGuard,
  useNoPullToRefresh,
} from '@/lib/leave-guard';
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

/** Leaving with a photo on the form that did not get on: that one is nowhere but here. */
const LEAVE_UNSENT_QUESTION =
  'Leave this form? The photos that went up are kept and come back when you open it again. The photo that was not sent will be lost.';

function startingPapers(sent: readonly RenewedPaper[]): Papers {
  return Object.fromEntries(
    CREDIT_DOCUMENT_KINDS.map((kind) => {
      const before = sent.find((p) => p.kind === kind);
      return [kind, { chosen: !!before, pages: documentPages(before?.attachmentIds) }];
    })
  ) as Papers;
}

/** What he has on the form, as the phone keeps it: each paper he opened or took a page of. */
const toKeep = (papers: Papers) =>
  CREDIT_DOCUMENT_KINDS.map((kind) => ({
    kind,
    chosen: papers[kind].chosen,
    ids: papers[kind].pages.ids,
  })).filter((p) => p.chosen || p.ids.length > 0);

export function RenewPapersForm({
  sessionUserId,
  customerId,
  onFile,
  byManager,
  sentPages,
  returned,
}: {
  /** Whose phone copy of the pages this is (lib/device-drafts.ts): never another's. */
  sessionUserId: string;
  customerId: string;
  /** Which of the four papers the customer has on file: the kinds, and nothing else of them. */
  onFile: readonly CreditDocumentKind[];
  /** A Manager's own request goes straight to the Accountant (owner rule 2). */
  byManager: boolean;
  /** Every page of a paper he has sent for this customer. The phone's copy puts one back only if `returned` still holds it. */
  sentPages: readonly string[];
  returned?: { id: string; papers: readonly RenewedPaper[] };
}) {
  const uid = useId();
  const [papers, setPapers] = useState(() => startingPapers(returned?.papers ?? []));
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(0);
  // How many photos of each paper did not get on, and stand red in their slots.
  const [unsent, setUnsent] = useState<Partial<Record<CreditDocumentKind, number>>>({});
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
  const onPhotoUnsent = (kind: CreditDocumentKind, now: boolean) =>
    setUnsent((all) => ({ ...all, [kind]: Math.max(0, (all[kind] ?? 0) + (now ? 1 : -1)) }));
  const setPaper = (kind: CreditDocumentKind, change: (p: Paper) => Paper) =>
    setPapers((all) => ({ ...all, [kind]: change(all[kind]) }));

  const chosen = CREDIT_DOCUMENT_KINDS.filter((kind) => papers[kind].chosen);
  const withoutPage = chosen.filter((kind) => papers[kind].pages.ids.length === 0);
  const withUnsent = CREDIT_DOCUMENT_KINDS.filter((kind) => (unsent[kind] ?? 0) > 0);
  /** What Submit waits for, said beside it; null when it can go. */
  const waitsFor =
    uploading > 0
      ? PHOTO_UPLOADING_MESSAGE
      : withUnsent.length > 0
        ? `A photo did not go up: ${renewedPapersLabel(withUnsent.map((kind) => ({ kind })))}. In the red box, send it again, take another, or leave it out.`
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

  // ── The pages on the phone ──
  const draftKey = paperPagesDraftKey(sessionUserId, customerId, returned?.id ?? null);
  // What the page opened with, and what is on the form now.
  const [startedAs] = useState(() => JSON.stringify(toKeep(papers)));
  const content = JSON.stringify(toKeep(papers));
  // Nothing is written before what was kept has been read and put back.
  const [hydrated, setHydrated] = useState(false);
  const [restoredNote, setRestoredNote] = useState<string | null>(null);
  const [storageFailed, setStorageFailed] = useState(false);
  // Sent, cleared or signing out: the copy is gone, and nothing writes it back.
  const goneRef = useRef(false);
  // As last written or put back, with its save time: its age runs from the last change to it.
  const stampRef = useRef<{ content: string; savedAt: number } | null>(null);
  const dropCopy = () => {
    goneRef.current = true;
    try {
      window.localStorage.removeItem(draftKey);
    } catch {
      /* a phone that keeps nothing has nothing to remove */
    }
  };

  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(draftKey);
    } catch {
      raw = null;
    }
    const copy = parsePaperPagesCopy(raw);
    if (copy && deviceDraftExpired(copy.savedAt)) {
      setRestoredNote(
        `Photos taken on this phone ${draftAgeText(copy.savedAt) ?? 'earlier'} were removed: unsent work is kept on the phone for ${DEVICE_DRAFT_MAX_AGE_DAYS} days. Take them again.`
      );
    } else if (copy) {
      const sentAlready = new Set(sentPages.filter((id) => !kept.has(id)));
      const back = copy.papers.map((p) => ({
        ...p,
        ids: p.ids.filter((id) => !sentAlready.has(id)),
      }));
      const count = (list: typeof back) => list.reduce((n, p) => n + p.ids.length, 0);
      const added = back.reduce((n, p) => n + p.ids.filter((id) => !kept.has(id)).length, 0);
      const gone = count(copy.papers) - count(back);
      const next = Object.fromEntries(
        CREDIT_DOCUMENT_KINDS.map((kind) => {
          const p = back.find((x) => x.kind === kind);
          // A fresh empty slot, as after any page that came in.
          return [kind, { chosen: !!p?.chosen, pages: { ids: p?.ids ?? [], emptySlot: 1 } }];
        })
      ) as Papers;
      const restored = JSON.stringify(toKeep(next));
      // All its pages went with a request since, or it is what the page shows anyway.
      const nothingLeft = added === 0 && (gone > 0 || restored === startedAs);
      if (!nothingLeft) {
        setPapers(next);
        if (typeof copy.savedAt === 'number' && Number.isFinite(copy.savedAt)) {
          stampRef.current = { content: restored, savedAt: copy.savedAt };
        }
        const age = draftAgeText(copy.savedAt);
        setRestoredNote(
          `${
            added > 0
              ? `Restored ${added} page${added === 1 ? '' : 's'} you had added on this phone`
              : 'Restored the papers as you left them on this phone'
          }${age ? ` (saved ${age})` : ''}. ${
            gone > 0
              ? `${gone} more ${gone === 1 ? 'was' : 'were'} sent since and ${gone === 1 ? 'is' : 'are'} not here. `
              : ''
          }Check the papers, then submit.`
        );
      }
    }
    sweepExpiredDeviceDrafts(sessionUserId);
    setHydrated(true);
    // Once, on mount (the ref above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Written with every change: the next thing he does is open the camera again. Removed
  // when the form is back to what it opened with.
  useEffect(() => {
    if (!hydrated || arrived || goneRef.current) return;
    try {
      if (content === startedAs) {
        stampRef.current = null;
        window.localStorage.removeItem(draftKey);
      } else {
        const savedAt =
          stampRef.current?.content === content ? stampRef.current.savedAt : Date.now();
        window.localStorage.setItem(
          draftKey,
          JSON.stringify({ v: 1, savedAt, papers: JSON.parse(content) })
        );
        stampRef.current = { content, savedAt };
      }
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }, [hydrated, arrived, content, startedAs, draftKey]);

  // Sign out deletes the copies itself. A sent-back request he clears on this page has no
  // use for its own. Neither is written back while the page is still on screen.
  const returnedId = returned?.id ?? null;
  useEffect(() => {
    const offSignOut = onSignOut(() => {
      goneRef.current = true;
    });
    const offClosed = onRequestClosed(returnedId, dropCopy);
    return () => {
      offSignOut();
      offClosed();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnedId, draftKey]);

  useLeaveGuard(
    !arrived && (taken || uploading > 0 || withUnsent.length > 0),
    storageFailed
      ? LEAVE_FORM_LOST_QUESTION
      : withUnsent.length > 0
        ? LEAVE_UNSENT_QUESTION
        : LEAVE_FORM_QUESTION
  );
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
          const all = Object.entries(result.fields);
          const isDetail = ([key]: [string, string]) => key.startsWith('customer.');
          const details = all.filter(isDetail).map(([, said]) => said);
          const here = Object.fromEntries(all.filter((e) => !isDetail(e)));
          setErrors(surfaceUnrenderedErrors(here, (key) => paperKeys.has(key)));
          if (details.length > 0) {
            // "Fix what is marked in red" would be untrue: nothing on this form is, and
            // the customer's details are completed on another one.
            setDetailsMissing(true);
            setNotice({ tone: 'failed', text: `Not sent. ${details.join(' ')}`, retry: false });
          }
        }
        return;
      }
      dropCopy();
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

      {restoredNote && !arrived && (
        <p className="rounded-md bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800 ring-1 ring-emerald-200">
          {restoredNote}
        </p>
      )}
      {storageFailed && !arrived && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800 ring-1 ring-amber-200">
          This phone could not keep a list of these pages. Keep this page open until you have sent
          them.
        </p>
      )}

      {errors._form && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-base font-medium text-red-700 ring-1 ring-red-200">
          {errors._form}
        </p>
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
                // Not while a photo is going up, or stands in its slot unsent: the slot would be gone with it.
                disabled={uploading > 0 || (unsent[kind] ?? 0) > 0}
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
                  onUnsentChange={(now) => onPhotoUnsent(kind, now)}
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
        {detailsMissing && (
          <Link
            href={`/customers/${customerId}/edit`}
            className="mb-2 inline-flex min-h-11 items-center text-sm font-medium text-red-800 underline underline-offset-2"
          >
            Complete the customer&apos;s details first
          </Link>
        )}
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
