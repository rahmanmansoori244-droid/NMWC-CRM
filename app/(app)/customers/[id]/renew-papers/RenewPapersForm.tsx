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
 * A photo that was not uploaded holds Submit. Its pages take the place of every page on
 * file, so a paper sent one page short would pass for a whole one, and the photo would
 * be gone with the page. He sends it again, takes another, or leaves it out.
 *
 * The pages are kept on the phone until they are sent, as the other photo forms keep
 * theirs: Back, a mis-tap, or Android dropping the tab behind the camera must not cost him
 * up to sixteen photos of somebody else's papers. lib/paper-copies.ts says which list each
 * paper is in, and what is not put back. Android drops the photo with the tab, so the list
 * says too that the camera was open or a photo on its way, and the form that opens next
 * tells him that one was not uploaded.
 *
 * Until those lists are read the form is locked. The server draws a sent-back request with
 * the pages that were refused, and a tap on Submit in that moment sent them again, in
 * place of the photo he had taken since (third review, 2026-12-20).
 *
 * `returned`: the request that was sent back and that he corrects: the papers he
 * still has to send, with the pages it still holds of them. Each page stays unless he
 * takes it off or takes it again; the ones he leaves out of a paper he sends are
 * removed when this request arrives. A paper he does not send stays on his list with
 * its pages (owner rule 12, services/paper-renewals.ts).
 */
import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { PageOnItsWay } from '@/components/nmwc/PageOnItsWay';
import { PhotoQueueStatus } from '@/components/nmwc/PhotoQueueStatus';
import { SubmitNoticeBox } from '@/components/nmwc/SubmitNoticeBox';
import {
  CREDIT_DOCUMENT_KINDS,
  CREDIT_DOCUMENT_LABELS,
  MAX_PAGES_PER_DOCUMENT,
  type CreditDocumentKind,
} from '@/lib/credit-documents';
import type { KeptPaper } from '@/lib/create-draft';
import {
  DEVICE_DRAFT_MAX_AGE_DAYS,
  draftAgeText,
  onRequestClosed,
  onSignOut,
} from '@/lib/device-drafts';
import { surfaceUnrenderedErrors } from '@/lib/form-errors';
import {
  LEAVE_FORM_LOST_QUESTION,
  LEAVE_FORM_QUESTION,
  useHoldLeave,
  useLeaveGuard,
  useNoPullToRefresh,
} from '@/lib/leave-guard';
import { hardReplace } from '@/lib/navigate';
import { usePageIsGoing } from '@/lib/page-load';
import {
  dropSentPapers,
  keepPaperCopies,
  keptAsSent,
  openPaperCopies,
  type PagesOfPaper,
  type PagesOnOtherForm,
  type ReturnedPapers,
  type SentPaperRequest,
} from '@/lib/paper-copies';
import { renewedPapersLabel, type RenewedPaper } from '@/lib/renewed-papers';
import { noteLateArrival, savedSinceLoad } from '@/lib/saved-since-load';
import { PHOTO_UPLOADING_MESSAGE, type SubmitReceipt } from '@/lib/submission';
import { SubmissionIds, noticeFor, postForm, type SubmitNotice } from '@/lib/submit-client';
import { paperErrorKey } from '@/lib/validation/paper-renewal';
import {
  CreditDocumentSlots,
  documentPages,
  type DocumentPages,
} from '../../new/CreditDocumentSlots';

/** One of the four on the form. Its pages outlive a change of mind: only a chosen paper is sent. */
type Paper = {
  chosen: boolean;
  pages: DocumentPages;
  /** 'now': the camera is open for it. 'before': a photo of it was lost with the page on an earlier visit. */
  awaited?: 'now' | 'before';
  /** Its pages at the last Submit from this form. The list on the phone keeps those of every one. */
  tried?: string[];
};
type Papers = Record<CreditDocumentKind, Paper>;

/** How many photos of each paper are in some state now. */
type Photos = Partial<Record<CreditDocumentKind, number>>;
const counted = (photos: Photos, kind: CreditDocumentKind, now: boolean): Photos => ({
  ...photos,
  [kind]: Math.max(0, (photos[kind] ?? 0) + (now ? 1 : -1)),
});

const paperKeys: ReadonlySet<string> = new Set(CREDIT_DOCUMENT_KINDS.map(paperErrorKey));

/** By customer, the form of his papers that was opened last in this tab (its unmountedRef). */
const lastForm = new Map<string, unknown>();

/** Leaving with a photo on the form that was not uploaded: that one is nowhere but here. */
const LEAVE_UNSENT_QUESTION =
  'Leave this form? The photos that were uploaded are kept and come back when you open it again. The photo that was not uploaded will be lost.';

function startingPapers(sent: readonly RenewedPaper[]): Papers {
  return Object.fromEntries(
    CREDIT_DOCUMENT_KINDS.map((kind) => {
      const before = sent.find((p) => p.kind === kind);
      return [kind, { chosen: !!before, pages: documentPages(before?.attachmentIds) }];
    })
  ) as Papers;
}

const pagesText = (n: number) => `${n} page${n === 1 ? '' : 's'}`;

/** "1 page of Tax card", "1 page of Tax card, 2 pages of Membership certificate". */
const pagesOfText = (list: readonly PagesOfPaper[]) =>
  list.map((p) => `${pagesText(p.pages)} of ${CREDIT_DOCUMENT_LABELS[p.kind]}`).join(', ');

export function RenewPapersForm({
  sessionUserId,
  customerId,
  onFile,
  byManager,
  requests,
  merged,
  returned,
}: {
  /** Whose phone copy of the pages this is (lib/device-drafts.ts): never another's. */
  sessionUserId: string;
  customerId: string;
  /** Which of the four papers the customer has on file: the kinds, and nothing else of them. */
  onFile: readonly CreditDocumentKind[];
  /** A Manager's own request goes straight to the Accountant (owner rule 2). */
  byManager: boolean;
  /** Every renewed-papers request he has sent for this customer: none of its pages is unsent work. */
  requests: readonly SentPaperRequest[];
  /** The customers that were merged into this one: what he took for them is this one's now. */
  merged: readonly string[];
  returned?: ReturnedPapers;
}) {
  const uid = useId();
  const [papers, setPapers] = useState(() => startingPapers(returned?.papers ?? []));
  const [sending, setSending] = useState(false);
  const [goingUp, setGoingUp] = useState<Photos>({});
  // The ones that were not uploaded, and stand red in their slots.
  const [unsent, setUnsent] = useState<Photos>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  // The customer's own details are asked for on the edit form, not here.
  const [detailsMissing, setDetailsMissing] = useState(false);
  const [notice, setNotice] = useState<SubmitNotice | null>(null);
  // It is on the server: nothing more can be changed or sent from here.
  const [arrived, setArrived] = useState(false);
  const idsRef = useRef<SubmissionIds | null>(null);
  const submitLockRef = useRef(false);

  const locked = sending || arrived;
  const setPaper = (kind: CreditDocumentKind, change: (p: Paper) => Paper) =>
    setPapers((all) => ({ ...all, [kind]: change(all[kind]) }));
  const onPhotoGoingUp = (kind: CreditDocumentKind, now: boolean) => {
    setGoingUp((all) => counted(all, kind, now));
    // The camera has closed. It may be open again, for another page, before this one is there.
    if (now) setPaper(kind, (p) => (p.awaited === 'now' ? { ...p, awaited: undefined } : p));
  };
  const onPhotoUnsent = (kind: CreditDocumentKind, now: boolean) => {
    setUnsent((all) => counted(all, kind, now));
    // Left out, or sent again, which says so itself.
    if (!now) setPaper(kind, (p) => ({ ...p, awaited: undefined }));
  };
  const onPagesChange = (kind: CreditDocumentKind, update: (pages: DocumentPages) => DocumentPages) =>
    setPaper(kind, (p) => {
      const pages = update(p.pages);
      const gotOn = pages.ids.some((id) => !p.pages.ids.includes(id));
      return { ...p, pages, awaited: gotOn && p.awaited === 'before' ? undefined : p.awaited };
    });

  const chosen = CREDIT_DOCUMENT_KINDS.filter((kind) => papers[kind].chosen);
  const named = (kinds: readonly CreditDocumentKind[]) =>
    renewedPapersLabel(kinds.map((kind) => ({ kind })));
  const withoutPage = chosen.filter((kind) => papers[kind].pages.ids.length === 0);
  const uploading = CREDIT_DOCUMENT_KINDS.some((kind) => (goingUp[kind] ?? 0) > 0);
  const withUnsent = CREDIT_DOCUMENT_KINDS.filter((kind) => (unsent[kind] ?? 0) > 0);
  /** A photo that would be lost with this page, and what to do about it; null when there is none. */
  const photoWaits = uploading
    ? PHOTO_UPLOADING_MESSAGE
    : withUnsent.length > 0
      ? `Not uploaded: a photo of ${named(withUnsent)}. Choose what to do in the red box.`
      : null;
  /** What Submit waits for, said beside it; null when it can go. */
  const waitsFor =
    photoWaits ??
    (chosen.length === 0
      ? 'Choose the paper to renew.'
      : withoutPage.length > 0
        ? `Add at least one page of: ${named(withoutPage)}.`
        : null);
  /** Lost with the page on an earlier visit. He says if the paper is whole without it. */
  const lostBefore = chosen.filter((kind) => papers[kind].awaited === 'before');

  /** The paper as the sent-back request holds it, if it is one he still has to send. */
  const sentBefore = (kind: CreditDocumentKind) => returned?.papers.find((p) => p.kind === kind);

  // Only what he took here can be lost: the pages of a sent-back request are still on it.
  const kept = new Set(returned?.papers.flatMap((p) => p.attachmentIds));
  const withNew = CREDIT_DOCUMENT_KINDS.filter((kind) =>
    papers[kind].pages.ids.some((id) => !kept.has(id))
  );
  const taken = withNew.length > 0;

  // ── The pages on the phone ──
  const of = { userId: sessionUserId, customerId };
  const content = JSON.stringify(
    CREDIT_DOCUMENT_KINDS.map((kind): KeptPaper => {
      const { chosen: isChosen, pages, awaited, tried } = papers[kind];
      const coming = !!awaited || (goingUp[kind] ?? 0) > 0 || (unsent[kind] ?? 0) > 0;
      return { kind, chosen: isChosen, ids: pages.ids, tried, ...(coming ? { coming: true } : {}) };
    })
  );
  // Nothing is tapped or written before what was kept has been read and put back.
  const [hydrated, setHydrated] = useState(false);
  const [restoredNote, setRestoredNote] = useState<string | null>(null);
  // Photos that left the phone after their seven days: no good news.
  const [expiredNote, setExpiredNote] = useState<string | null>(null);
  const [leftNote, setLeftNote] = useState<string | null>(null);
  const [elsewhere, setElsewhere] = useState<readonly PagesOnOtherForm[]>([]);
  const [storageFailed, setStorageFailed] = useState(false);
  // Sent, cleared or signing out: nothing is written back while the page is still on screen.
  const goneRef = useRef(false);
  // Nor at any time when the phone refused its lists as the form opened: he would lose what
  // is in them, and nothing here told him of it. The next form puts them in order, and does.
  const refusedRef = useRef(false);
  // Set while this form is on the page: an answer that comes after he has left it moves nothing.
  const unmountedRef = useRef(false);
  useEffect(() => {
    lastForm.set(customerId, unmountedRef);
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, [customerId]);
  // A page from before his papers arrived (lib/saved-since-load.ts): loaded again. Until then this
  // form stays shut, and leaves the phone's lists as they are.
  const noteKey = `papers:${customerId}`;
  const [older] = useState(() => savedSinceLoad.has(noteKey));
  useEffect(() => {
    if (older) hardReplace(`${window.location.pathname}${window.location.search}`, 'shut');
  }, [older]);
  // Shut as well while the app takes him elsewhere ("Nothing to send again", above this form):
  // nothing that he does here is kept any more.
  const going = usePageIsGoing();
  const shut = !hydrated || (going && !arrived);

  const restoredRef = useRef(false);
  useEffect(() => {
    if (older || restoredRef.current) return;
    restoredRef.current = true;
    const opened = openPaperCopies(of, returned, requests, merged);
    refusedRef.current = opened.refused;
    setStorageFailed(opened.refused);
    if (opened.expired !== null) {
      setExpiredNote(
        `Photos of ${named(opened.expired.kinds)} taken on this phone ${draftAgeText(opened.expired.savedAt) ?? 'earlier'} were removed: unsent work is kept on the phone for ${DEVICE_DRAFT_MAX_AGE_DAYS} days. If you still need them, take them again.`
      );
    }
    const back = opened.papers;
    if (back.length > 0) {
      setPapers((all) => ({
        ...all,
        ...Object.fromEntries(
          back.map(({ kind, chosen: isChosen, ids, coming }): [CreditDocumentKind, Paper] => [
            kind,
            // A fresh empty slot, as after any page that came in.
            { chosen: isChosen, pages: { ids, emptySlot: 1 }, awaited: coming ? 'before' : undefined },
          ])
        ),
      }));
      const added = back.reduce((n, p) => n + p.ids.filter((id) => !kept.has(id)).length, 0);
      // The page above says that the pages he sent are below.
      const gone = back.flatMap(
        ({ kind, ids }) => sentBefore(kind)?.attachmentIds.filter((id) => !ids.includes(id)) ?? []
      ).length;
      const age = draftAgeText(opened.savedAt);
      setRestoredNote(
        `${
          added > 0
            ? `Restored ${pagesText(added)} you had added on this phone`
            : 'Restored the papers as you left them on this phone'
        }${age ? ` (saved ${age})` : ''}. ${
          gone > 0
            ? `${pagesText(gone)} you sent ${gone === 1 ? 'is' : 'are'} not in the form: you removed or retook ${gone === 1 ? 'it' : 'them'} on this phone. `
            : ''
        }Check the papers, then submit.`
      );
    }
    if (opened.left.length > 0) {
      const [one, ...more] = opened.left;
      setLeftNote(
        `Not sent, and not in the form: ${pagesOfText(opened.left)}. ${
          more.length > 0
            ? 'These papers were sent or cleared without them'
            : `The paper was sent or cleared without ${one!.pages === 1 ? 'it' : 'them'}`
        }. A paper is always sent whole: if you send ${more.length > 0 ? 'one' : 'it'} again, check that all its pages are in the form.`
      );
    }
    setElsewhere(opened.elsewhere);
    setHydrated(true);
    // Once, on mount (the ref above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Written with every change: the next thing he does is open the camera again.
  useEffect(() => {
    if (!hydrated || arrived || goneRef.current || refusedRef.current) return;
    try {
      keepPaperCopies(
        { userId: sessionUserId, customerId },
        returned,
        requests,
        JSON.parse(content) as KeptPaper[]
      );
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }, [hydrated, arrived, content, returned, requests, sessionUserId, customerId]);

  // Sign out and Clear delete the lists themselves.
  const returnedId = returned?.id ?? null;
  useEffect(() => {
    const stop = () => {
      goneRef.current = true;
    };
    const offSignOut = onSignOut(stop);
    const offClosed = onRequestClosed(returnedId, stop);
    return () => {
      offSignOut();
      offClosed();
    };
  }, [returnedId]);

  // The camera of a paper was opened, or closed again without a photo. React does not hand
  // the second on from a file box.
  const formRef = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    const form = formRef.current;
    const camera = (e: Event) => {
      const box = e.target;
      if (!(box instanceof HTMLInputElement) || box.type !== 'file') return;
      const of = box.closest('[data-paper]')?.getAttribute('data-paper');
      const kind = CREDIT_DOCUMENT_KINDS.find((k) => k === of);
      if (!kind) return;
      const closed = e.type === 'cancel';
      setPaper(kind, (p) => ({
        ...p,
        awaited: p.awaited === 'before' ? 'before' : closed ? undefined : 'now',
      }));
    };
    form?.addEventListener('click', camera);
    form?.addEventListener('cancel', camera);
    return () => {
      form?.removeEventListener('click', camera);
      form?.removeEventListener('cancel', camera);
    };
  }, []);

  // Clear beside this form loads a page, and a phone that keeps nothing would lose them with it.
  const othersTaken = withNew.filter((kind) => !sentBefore(kind));
  const onlyHere =
    storageFailed && othersTaken.length > 0
      ? `This phone cannot keep your photos of ${named(othersTaken)}. Send them first, or remove them.`
      : null;
  useHoldLeave(arrived ? null : (photoWaits ?? onlyHere));
  useLeaveGuard(
    !arrived && (taken || photoWaits !== null),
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
    // On the phone before any answer, which may never come: what he changes after this did not go.
    for (const kind of chosen) setPaper(kind, (p) => ({ ...p, tried: p.pages.ids }));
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
      goneRef.current = true;
      savedSinceLoad.set(noteKey, submissionId);
      // Not when he has opened his papers again since, and has done something there: a page that
      // he took did not go. The next form puts the lists in order, and tells him (lib/paper-copies.ts).
      const untouched = lastForm.get(customerId) === unmountedRef || keptAsSent(of, body.papers);
      if (!refusedRef.current && untouched) dropSentPapers(of, returned, requests, chosen);
      setArrived(true);
      if (unmountedRef.current) {
        // Where he is now can list what waits for him as it was before.
        noteLateArrival();
        return;
      }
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
    <>
    <fieldset
      ref={formRef}
      disabled={locked || shut}
      aria-busy={shut || undefined}
      className={`m-0 min-w-0 space-y-4 border-0 p-4 sm:p-6${shut ? ' form-opening' : ''}`}
    >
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
        <p
          role="status"
          className="rounded-md bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800 ring-1 ring-emerald-200"
        >
          {restoredNote}
        </p>
      )}
      {[expiredNote, leftNote].map(
        (note, i) =>
          note &&
          !arrived && (
            <p
              key={i}
              role="status"
              className="rounded-md bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800 ring-1 ring-amber-200"
            >
              {note}
            </p>
          )
      )}
      {storageFailed && !arrived && (
        <p
          role="status"
          className="rounded-md bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800 ring-1 ring-amber-200"
        >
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
        // On two other forms, where a merge brought together two requests that wait for this paper.
        const others = arrived ? [] : elsewhere.filter((p) => p.kind === kind);
        const id = `${uid}-${kind}`;
        return (
          <section
            key={kind}
            data-paper={kind}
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
                disabled={uploading || (unsent[kind] ?? 0) > 0}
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
                  ? `It will not be sent now. It stays on your list until you send it or clear ${returned!.papers.length > 1 ? 'the whole request' : 'it'}.`
                  : 'It will not be sent now.'}
                {pages.ids.some((x) => !kept.has(x)) &&
                  (storageFailed
                    ? ' This phone may not keep the new pages you took of it. If you do not send them now, you may have to take them again.'
                    : ' The new pages you took of it stay on this phone.')}
              </p>
            )}
            {others.map((other) => (
              <p key={other.returned} className="text-sm text-slate-600">
                You also took {pagesText(other.pages)} of this paper that{' '}
                {other.pages === 1 ? 'is' : 'are'} not here. If you send the paper from here,{' '}
                {other.pages === 1 ? 'it is' : 'they are'} removed.{' '}
                <Link
                  href={
                    other.returned
                      ? `/customers/${customerId}/renew-papers?returned=${other.returned}`
                      : `/customers/${customerId}/renew-papers`
                  }
                  className="inline-flex min-h-11 items-center font-medium text-brand-700 underline underline-offset-2"
                >
                  Show {other.pages === 1 ? 'it' : 'them'}
                </Link>
              </p>
            ))}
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
                  onPagesChange={(update) => onPagesChange(kind, update)}
                  max={MAX_PAGES_PER_DOCUMENT}
                  required
                  readOnly={false}
                  locked={locked}
                  error={errors[paperErrorKey(kind)]}
                  onBusyChange={(now) => onPhotoGoingUp(kind, now)}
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
        <div id={`${uid}-before`}>
          {!arrived && waitsFor && (
            <p className="mb-2 text-sm font-medium text-slate-600">{waitsFor}</p>
          )}
          {!arrived && lostBefore.length > 0 && (
            <p role="status" className="mb-2 text-sm font-medium text-amber-800">
              The last photo you took of {named(lostBefore)} was not uploaded. Check the pages: if
              one is missing, or is still the old one, take it again.
            </p>
          )}
        </div>
        <div className="flex items-center justify-start gap-3">
          <button
            type="button"
            disabled={locked || waitsFor !== null}
            aria-describedby={`${uid}-before`}
            onClick={submit}
            className="rounded-md bg-brand-600 px-5 py-2.5 text-base font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            {arrived ? 'Sent ✓' : sending ? 'Submitting…' : 'Submit for approval ▶'}
          </button>
        </div>
      </div>
    </fieldset>
    {(older || (going && !arrived)) && <PageOnItsWay />}
    </>
  );
}
