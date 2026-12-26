'use client';

import { useCallback, useId, useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { Role, type CustomerStatus, type DayOfWeek, type PaymentTerms } from '@prisma/client';
import { FormSection } from '@/components/nmwc/FormSection';
import {
  surfaceUnrenderedErrors,
  enrichmentFormRendersError,
  withReloadHintForUnshownBranches,
} from '@/lib/form-errors';
import { GpsCaptureButton, type Gps } from '@/components/nmwc/GpsCaptureButton';
import { GPS_MAX_ACCURACY_M, isGpsTooInaccurate } from '@/lib/gps-accuracy';
import { StepperInput } from '@/components/nmwc/StepperInput';
import { PhotoCaptureSlot } from '@/components/nmwc/PhotoCaptureSlot';
import { PageOnItsWay } from '@/components/nmwc/PageOnItsWay';
import { PhotoQueueStatus } from '@/components/nmwc/PhotoQueueStatus';
import { enrichmentPhotoCount, photoModeFor } from '@/lib/photo-pacing';
import { postForm, noticeFor, SubmissionIds, type SubmitNotice } from '@/lib/submit-client';
import { PHOTO_UPLOADING_MESSAGE, type SubmitReceipt } from '@/lib/submission';
import { SubmitNoticeBox } from '@/components/nmwc/SubmitNoticeBox';
import { hardReplace } from '@/lib/navigate';
import { usePageIsGoing } from '@/lib/page-load';
import { forgetPhoto, noteLateArrival, notePhoto, photoNow, savedSinceLoad } from '@/lib/saved-since-load';
import { draftChangedPaths, draftIsStale, enrichmentBase } from '@/lib/enrichment-draft';
import { isRequired, type SubmitGate } from '@/lib/submit-gate';
import { gateScopeOf } from '@/lib/validation/gate-scope';
import { CR_DOCUMENT_LOCKED_MESSAGE, isFieldLocked } from '@/lib/permissions';
import { LabeledField as Field, groupNamedBy } from '@/components/nmwc/LabeledField';
import {
  DEVICE_DRAFT_MAX_AGE_DAYS,
  deviceDraftExpired,
  draftAgeText,
  editDraftKey,
  moveCorrection,
  onRequestClosed,
  onSignOut,
  unsentEditForms,
} from '@/lib/device-drafts';
import { EDIT_PAYLOAD_VERSION, fieldLabel, type BaseValue } from '@/lib/edit-values';
import {
  buildEnrichmentPatch,
  changedFieldLabels,
  conflictsFrom,
  countedNow,
  countsMoved,
  draftBranchStates,
  labelsForPaths,
  loadedFormState,
  loadedPoint,
  NO_KEPT_FIELDS,
  openConflicts,
  patchDifference,
  resolveConflict,
  restoreBranchStates,
  restoreCustomerBoxes,
  restoreKept,
  sentPaths,
  type Conflicts,
  type FormBranch,
  type FormCustomer,
  type FormGps,
  type FormState,
  type KeptFields,
  type LoadedBranch,
  type LoadedCustomer,
} from '@/lib/enrichment-patch';
import { LateButton } from '../../new/LateButton';

type CustomerWithBranches = Omit<LoadedCustomer, 'branches'> & {
  id: string;
  nmwcCode: string;
  paymentTerms: PaymentTerms;
  crPhotoId: string | null;
  branches: Array<
    LoadedBranch & {
      branchName: string;
      status: CustomerStatus;
      shopPhotoId: string | null;
      signboardPhotoId: string | null;
      region: { name: string };
      route: { code: string };
    }
  >;
};

/** Said over a phone copy put back into the boxes (the words are older than the list of fields under them). */
const RESTORED_LEAD = 'Restored a local draft from your last visit.';

/** Said when a phone copy is dropped because the customer changed on the server since. */
const STALE_DRAFT_MESSAGE =
  'Your offline draft is older than the latest server changes. The form has been refreshed — re-enter anything you still need.';

/** On the form of what he had sent: this phone keeps changes of the customer as it is, too. */
const OTHER_CHANGES = 'This phone also keeps changes that you made starting from the customer as it is.';
/** …and on that one: his correction, which ends when this form arrives (lib/returned-work.ts). */
const OTHER_CORRECTION =
  'You also began to correct what was sent back. Your correction is not in this form. If you submit this form, your correction is removed from this phone.';
const NOT_WAITING_MESSAGE =
  'Your correction was removed from this phone: the change that was sent back is not waiting for you any more.';

/** Why Submit waits after a STALE_FIELDS answer (ruling 1). */
const UNRESOLVED_TITLE =
  'Some details changed after you opened this form. Choose “Keep mine” or “Use this value” for each one above, then submit.';

/**
 * Whether the form's point differs from the base the patch builder compares
 * against (the loaded values, moved by "Use this value"): only such a point is
 * sent, and only it is held to the ±100 m rule (lib/gps-accuracy.ts).
 */
const gpsMoved = (g: FormGps, base: { gpsLat: number | null; gpsLng: number | null }) =>
  g.lat !== base.gpsLat || g.lng !== base.gpsLng;

/** The GPS button takes a Date; a restored draft or a live value carries an ISO string. */
const gpsForButton = (g: FormGps | null): Gps | null =>
  g
    ? {
        lat: g.lat,
        lng: g.lng,
        accuracy: g.accuracy ?? undefined,
        capturedAt: new Date(g.capturedAt),
        isManual: g.isManual,
        manualReason: g.manualReason,
      }
    : null;

// Finding 19: each GPS button is also given the branch's point on file (the
// loaded values, moved by "Use this value"), which its "Keep the saved
// location" puts back — a restored or recaptured point is then one tap from undone.

function without<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

type ChannelWithSubs = {
  id: string;
  key: string;
  label: string;
  subChannels: { id: string; key: string; label: string }[];
};

const DAYS: DayOfWeek[] = ['SAT', 'SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI'];

export function EnrichmentForm({
  customer,
  channels,
  lockName,
  lockCr,
  userRole,
  canSubmit,
  submitHeldTitle = 'Pending edit already in review',
  photosHeld = false,
  dayFromRoutePro = [],
  pendingReplacesDraft = false,
  sessionUserId,
  gate: gateProp,
  returned,
  notWaiting,
}: {
  customer: CustomerWithBranches;
  channels: ChannelWithSubs[];
  /** Salesman cannot change legalName (always true for SALESMAN). */
  lockName: boolean;
  /** Salesman cannot change crNumber when customer is on CREDIT terms. */
  lockCr: boolean;
  userRole: Role;
  canSubmit: boolean;
  /** Why Submit is held when canSubmit is false: a request in review, or his route switched off. */
  submitHeldTitle?: string;
  /**
   * No photo slot takes, replaces or removes a photo: his route is switched off,
   * and services/photos.ts refuses his attach and Remove there. Locked from the
   * start, so no photo goes up only to be refused once it has.
   */
  photosHeld?: boolean;
  /** The branches (their ids) on a route with a plan in RoutePro: Today reads that, not the day set here. */
  dayFromRoutePro?: readonly string[];
  /**
   * Item 22: approving this customer's pending request changes the values this
   * draft started from, which then replaces the draft — a pending update, or a
   * reactivation of a customer that is not ACTIVE (pendingReplacesDraft in
   * lib/submission-replay.ts). False for a pending close, which leaves it alone.
   */
  pendingReplacesDraft?: boolean;
  // UXI-002: scope localStorage drafts by user. A shared device used by two
  // salesmen on the same customer would otherwise inject one user's typing
  // into the other's session.
  sessionUserId: string;
  /** Which fields block a salesman's submit (FULL / CORE) — see lib/submit-gate.ts. */
  gate?: SubmitGate;
  /**
   * Launch fix: his update of this customer that was sent back, when he asked
   * for what he sent — its id, and the boxes with each change of it that still
   * applies (./returned.ts). The form opens on them instead of on the customer
   * as it is.
   */
  returned?: { id: string; prefill: FormState };
  /** The sent-back update he asked for, when it does not wait for him any more: this is the customer as it is. */
  notWaiting?: string;
}) {
  const gate: SubmitGate = gateProp ?? 'FULL';
  const req = (field: string) => isRequired(field, gate);
  const star = (field: string) => (req(field) ? ' *' : '');
  // UAT-07: one id prefix per form instance, so the labels on the inline
  // selects can point at their controls. Branch rows append their own key.
  const uid = useId();
  // A submit on its way: plain state, not useTransition. Next dispatches every
  // server action inside a transition and React settles pending transitions
  // together, so while ANY action was in flight on the page — a stalled photo
  // attach — this form's own `pending` stayed true after its answer:
  // "Submitting…", a disabled "Trying…", and the slots locked with their Retry
  // upload hidden (post-merge review of 30ec23a).
  const [sending, setSending] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [info, setInfo] = useState<string | null>(null);
  // UXI-004: synchronous lock so a rapid double-tap on Submit never fires the
  // request twice. `sending` is state, and flips only on the next render.
  const submitLockRef = useRef(false);
  // Item 22: what happened to the last submit, said beside the button; the
  // submission ids that make a retry safe; and which button the retry repeats.
  const [notice, setNotice] = useState<SubmitNotice | null>(null);
  const idsRef = useRef<SubmissionIds | null>(null);
  const lastWasDraftRef = useRef(false);
  // Set when a retry learns the submit had already arrived: nothing to send.
  const [arrived, setArrived] = useState(false);
  // Item 22: the server values this form started from. The phone draft is stale
  // only when these change on the server — not when a photo bumps updatedAt.
  const baseRef = useRef<string | null>(null);
  if (baseRef.current === null) baseRef.current = enrichmentBase(customer);
  // Phase 2 (F06): the same values, field by field — every field sent carries
  // its value from here as its base (lib/enrichment-patch.ts). The page's
  // values, never the phone draft's; moved only by "Keep mine" / "Use this value".
  const loadedRef = useRef<LoadedCustomer>(customer);

  // The boxes: the customer's, and each branch's by id.
  // The loaded values stay the base (loadedRef): what he sent goes back as his
  // changes from them, never as the base.
  const [values, setValues] = useState<FormCustomer>(
    () => returned?.prefill.customer ?? loadedFormState(customer).customer
  );
  const [branchStates, setBranchStates] = useState<Record<string, FormBranch>>(
    () => returned?.prefill.branches ?? loadedFormState(customer).branches
  );
  const setValue = (key: keyof FormCustomer) => (v: string) => {
    if (submitLockRef.current || arrived) return;
    setValues((c) => ({ ...c, [key]: v }));
  };
  const { legalName, crNumber, channelId, subChannelId, primaryPhone, contactPerson } = values;

  // Ruling 1 (phase 2): the fields a STALE_FIELDS answer named, with the value
  // found live — until he chooses "Keep mine" or "Use this value" for each —
  // and the fields he kept, which the next submit says it knowingly replaces.
  const [conflicts, setConflicts] = useState<Conflicts>({});
  // Every live value of the last STALE_FIELDS answer, answered or not, and
  // those of fields it did not name: the channel's answer takes the sub-channel
  // found with it even when that conflict was answered first (review finding
  // 6), or when it was no conflict at all (post-merge finding 2).
  const staleLiveRef = useRef<Record<string, BaseValue>>({});
  const [kept, setKept] = useState<KeptFields>(NO_KEPT_FIELDS);
  // Bumped by each choice: the phone copy then carries the moved base.
  const [rebaseGen, setRebaseGen] = useState(0);
  const patchOptions = { role: userRole, lockName, lockCr };
  // What a submit of these boxes would send. The one place a patch is built:
  // always from the values the page loaded (loadedRef), never the phone draft's.
  const patchFor = (state: FormState, keptNow: KeptFields) =>
    buildEnrichmentPatch(loadedRef.current, state, { ...patchOptions, kept: keptNow });
  const patch = patchFor({ customer: values, branches: branchStates }, kept);
  // A conflict on a field no longer sent is moot; one still sent would be refused again.
  const unresolved = openConflicts(conflicts, patch);
  // Code review 2026-11-10, finding 5: what this form is changing, by name.
  const changing = changedFieldLabels(patch, customer.branches);
  const shownBranchIds = new Set(customer.branches.map((b) => b.id));
  // Large-customer photos (lib/photo-pacing.ts): more than 40 remote photos on
  // the form load through the tab's paced queue; each slot reads it once.
  const photoMode = photoModeFor(enrichmentPhotoCount(customer));

  // Available sub-channels for chosen channel
  const subChannels = channels.find((c) => c.id === channelId)?.subChannels ?? [];

  // Photo slots are wired server-side the moment a capture finishes
  // (PhotoCaptureSlot → /api/photos/attach), but the mandatory gate below used to
  // read the INITIAL server snapshot only — so after taking the three required
  // photos the Submit button stayed disabled ("Missing: shop photo …") until the
  // salesman reloaded the page. Track the live slot state instead (go-live fix).
  // And open on it: Back shows the page as it was first drawn, without a photo that he
  // has taken here since (lib/saved-since-load.ts). It was "missing", and he took it again.
  const [crPhotoId, setCrPhotoId] = useState(() => photoNow(`cr:${customer.id}`, customer.crPhotoId));
  const [branchPhotos, setBranchPhotos] = useState<
    Record<string, { shop: string | null; signboard: string | null }>
  >(() =>
    Object.fromEntries(
      customer.branches.map((b) => [
        b.id,
        {
          shop: photoNow(`shop:${b.id}`, b.shopPhotoId),
          signboard: photoNow(`signboard:${b.id}`, b.signboardPhotoId),
        },
      ])
    )
  );
  // Each of these is also called when he has left the form with the photo on its way. `sure`: not
  // where he took the photo off and no answer came. The next page says then what the server has.
  function setCrPhoto(id: string | null, sure = true) {
    if (sure) notePhoto(`cr:${customer.id}`, customer.crPhotoId, id);
    else forgetPhoto(`cr:${customer.id}`);
    setCrPhotoId(id);
  }
  function setBranchPhoto(
    b: CustomerWithBranches['branches'][number],
    slot: 'shop' | 'signboard',
    id: string | null,
    sure = true
  ) {
    if (sure) notePhoto(`${slot}:${b.id}`, slot === 'shop' ? b.shopPhotoId : b.signboardPhotoId, id);
    else forgetPhoto(`${slot}:${b.id}`);
    setBranchPhotos((s) => ({ ...s, [b.id]: { ...s[b.id]!, [slot]: id } }));
  }
  /** What a slot opens on. */
  const photoOf = (id: string | null | undefined) =>
    id ? { attachmentId: id, remoteUrl: `/api/photos/${id}`, photoMode } : null;
  // Photos still going up, in every slot — optional ones and retakes included,
  // which the gate below never sees (it reads a photo only once attached).
  // Submit leaves by a document load, and that aborts an upload in flight: the
  // photo was lost while the salesman read "It arrived" (item 22 review).
  const [uploading, setUploading] = useState(0);
  const onPhotoBusy = useCallback((busy: boolean) => setUploading((n) => n + (busy ? 1 : -1)), []);
  // …and no NEW photo once a submit is on its way. Submit is held while a photo
  // uploads, but a photo started after the tap would still be cut off by the
  // page load that follows the answer — silently, beside "It arrived".
  // …nor any while his route is switched off (photosHeld).
  const photosLocked = sending || arrived || photosHeld;

  // Owner decision 2 (2026-10-07): a salesman cannot change the CR document of
  // a CREDIT customer (services/photos.ts refuses it); a Manager or the Steward does.
  const lockCrPhoto = isFieldLocked('crPhoto', { id: sessionUserId, role: userRole, username: '' }, customer);

  // Client-side mandatory-field gate. Mirrors the server check in
  // services/edits.ts so the salesman gets immediate feedback and can't
  // even press "Submit for approval" until everything is filled.
  // Owner decision 4 (2026-10-07, lib/validation/gate-scope.ts): on what this
  // submit changes, as the server holds it — each branch it changes, and the
  // customer's fields only when it changes one of them.
  const gateScope = gateScopeOf(sentPaths(patch));
  const missingMandatory: string[] = [];
  if (userRole === Role.SALESMAN) {
    // 2026-05-11: locked fields are NOT the salesman's responsibility. If the
    // master is missing legalName or CR for this customer, that's a Steward
    // queue item — not a salesman blocker. Don't include them in the
    // "missing — cannot submit" pill.
    if (gateScope.customer) {
      if (!lockName && !legalName.trim()) missingMandatory.push('Legal name');
      if (!channelId) missingMandatory.push('Channel');
      if (req('subChannelId') && !subChannelId) missingMandatory.push('Sub-channel');
      if (!primaryPhone.trim()) missingMandatory.push('Primary phone');
      if (!contactPerson.trim()) missingMandatory.push('Contact person');
      if (req('crNumber') && !lockCr && !crNumber.trim()) missingMandatory.push('CR number');
      if (req('crPhoto') && !lockCrPhoto && !crPhotoId) missingMandatory.push('CR document photo');
    }
    customer.branches.forEach((b, i) => {
      const s = branchStates[b.id];
      const tag = `Branch ${i + 1}`;
      if (!s || !gateScope.branchIds.has(b.id)) return;
      if (!s.address.trim() || s.address.trim().length < 3)
        missingMandatory.push(`${tag} address`);
      if (!s.gps || s.gps.lat == null || s.gps.lng == null)
        missingMandatory.push(`${tag} GPS`);
      else if (
        gpsMoved(s.gps, loadedRef.current.branches.find((x) => x.id === b.id) ?? b) &&
        isGpsTooInaccurate(s.gps.accuracy, s.gps.isManual ? s.gps.manualReason : undefined)
      )
        // The ±100 m standard (lib/gps-accuracy.ts), for a newly captured point only.
        missingMandatory.push(`${tag} GPS within ${GPS_MAX_ACCURACY_M} m`);
      if (req('dayOfVisit') && !s.dayOfVisit) missingMandatory.push(`${tag} day of visit`);
      if (!branchPhotos[b.id]?.shop) missingMandatory.push(`${tag} shop photo`);
      if (req('signboardPhoto') && !branchPhotos[b.id]?.signboard)
        missingMandatory.push(`${tag} signboard photo`);
    });
  }
  // Only a salesman's submit is held to the ±100 m GPS rule (lib/gps-accuracy.ts).
  const gpsGated = userRole === Role.SALESMAN;
  // For every role: a Manager's direct write leaves the same way.
  const submitBlocked =
    !canSubmit ||
    arrived ||
    uploading > 0 ||
    unresolved.length > 0 ||
    (userRole === Role.SALESMAN && missingMandatory.length > 0);
  const submitTitle = !canSubmit
    ? submitHeldTitle
    : uploading > 0
      ? PHOTO_UPLOADING_MESSAGE
      : unresolved.length > 0
        ? UNRESOLVED_TITLE
        : missingMandatory.length > 0
          ? `Missing: ${missingMandatory.join(', ')}`
          : '';

  // ── Local draft auto-save (IndexedDB-lite via localStorage for v1) ───────
  // UXI-002: scope by user. Whether a saved draft may be restored is decided
  // by the server values it started from (item 22, lib/enrichment-draft.ts).
  // Launch fix: the sent-back update the boxes were filled from, if any. That form keeps a
  // copy of its own: with one key for both, each deleted the other's work.
  const returnedId = returned?.id ?? null;
  const draftKey = editDraftKey(sessionUserId, customer.id, returnedId);
  // A page from before his change arrived (lib/saved-since-load.ts): loaded again, and that one says
  // so. Until it is there this form stays shut and leaves the phone alone: a copy that goes here
  // would be told on a page that he does not get to read.
  const [older] = useState(() => canSubmit && savedSinceLoad.has(customer.id));
  useEffect(() => {
    if (older) hardReplace(`${window.location.pathname}${window.location.search}`, 'shut');
  }, [older]);
  /** The other form of this customer, when this phone keeps work of it: what is said at the top, and the way there. */
  const [other, setOther] = useState<{ text: string; open?: 'Open it' | 'Open them'; returned?: string } | null>(null);
  useEffect(() => {
    if (older) return;
    try {
      moveCorrection(sessionUserId, customer.id);
    } catch {
      /* A phone that refuses its storage: said by the restore below. */
    }
    const forms = unsentEditForms(sessionUserId, customer.id);
    if (notWaiting && forms.includes(notWaiting)) {
      // By the page's word, and only of the one he asked for: Back shows an old page, and one
      // drawn before his change was sent back would say so of every correction.
      try {
        window.localStorage.removeItem(editDraftKey(sessionUserId, customer.id, notWaiting));
      } catch {
        return;
      }
      setOther({ text: NOT_WAITING_MESSAGE });
      return;
    }
    if (returnedId) {
      if (forms.includes(null)) setOther({ text: OTHER_CHANGES, open: 'Open them' });
      return;
    }
    const correction = forms.find((id) => id !== null);
    if (correction) setOther({ text: OTHER_CORRECTION, open: 'Open it', returned: correction });
  }, [older, sessionUserId, customer.id, returnedId, notWaiting]);
  // GpsCaptureButton reads its `initial` only when it mounts. A restore replaces
  // the branch GPS after that, so the chip kept showing the old point while the
  // form submitted the restored one — including a typed point and its reason
  // (item 41) the salesman could not see. Bumped on restore to remount them all.
  const [restoreGeneration, setRestoreGeneration] = useState(0);
  // …and per branch, when "Use this value" takes the live point into that
  // branch's box: that button alone remounts. Remounting every branch's lost a
  // capture in flight on another branch (its chip kept the old point while the
  // form sent the new one) and a manual entry typed there but not yet saved
  // (review finding 7). A capture still in flight on the answered branch itself
  // is dropped: the button it belonged to is gone (GpsCaptureButton), and the
  // point he chose stays in the box and on the chip (post-merge finding 1).
  const [gpsGeneration, setGpsGeneration] = useState<Record<string, number>>({});
  // Restore runs ONCE per draft key, on mount. The page's props also change
  // mid-session — the salesman's own CR photo attach revalidates it — and a
  // re-run then re-applied the draft over live typing, remounted the GPS buttons
  // (losing an open manual entry or an in-flight capture), or told the salesman
  // their own draft was stale. A ref, so a StrictMode double run also counts once.
  const restoredForKeyRef = useRef<string | null>(null);
  // Code review 2026-11-10, finding 5: what the restore put back — when the copy
  // was saved and the fields it changes — shown with "Discard these changes".
  // "Restored a local draft" alone, on almost every visit, said nothing; an old
  // unsent change then went out with the next unrelated submit.
  const [restored, setRestored] = useState<{ savedAt: unknown; labels: string[] } | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const restoredAge = restored ? draftAgeText(restored.savedAt) : null;
  // The copy as last written or restored, with its save time: a copy keeps its
  // age until its content changes, so opening the form does not make it younger
  // (lib/device-drafts.ts, the 7-day keep).
  const savedStampRef = useRef<{ content: string; savedAt: number } | null>(null);
  /** The copy the phone keeps of these boxes, without its save time. */
  const phoneDraftBody = (
    c: FormCustomer,
    branches: Readonly<Record<string, FormBranch>>,
    keptNow: KeptFields
  ) => ({
    legalName: c.legalName,
    crNumber: c.crNumber,
    channelId: c.channelId,
    subChannelId: c.subChannelId,
    primaryPhone: c.primaryPhone,
    altPhone: c.altPhone,
    contactPerson: c.contactPerson,
    contactRole: c.contactRole,
    notes: c.notes,
    // OCT-05: preserve permitted status choices without changing the base
    // format or authorizing status transitions for any additional role.
    ...(userRole === Role.MANAGER || userRole === Role.STEWARD ? { status: c.status } : {}),
    branchStates: draftBranchStates(branches, loadedRef.current),
    base: baseRef.current,
    // Launch fix: which boxes it started from (the restore below).
    ...(returnedId ? { returnedId } : {}),
    ...(keptNow.customer.length > 0 || Object.keys(keptNow.branches).length > 0 ? { kept: keptNow } : {}),
  });
  useEffect(() => {
    if (older) return;
    if (restoredForKeyRef.current === draftKey) return;
    restoredForKeyRef.current = draftKey;
    let saved: string | null;
    try {
      saved = typeof window !== 'undefined' ? window.localStorage.getItem(draftKey) : null;
    } catch {
      setNotice({ tone: 'failed', text: 'Could not read the draft on this phone. Keep this page open while you work.', retry: false });
      return;
    }
    const drop = () => {
      try {
        window.localStorage.removeItem(draftKey);
      } catch {
        /* ignore */
      }
    };
    try {
      if (!saved) return;
      const d = JSON.parse(saved);
      // Launch fix: a phone draft is restored only over the boxes it started
      // from — what he sent (tagged with that request), or the customer as it
      // is. One started from what he sent never comes back on a plain visit, so
      // a value he was told not to send cannot ride along with a later edit; and
      // an older one is not put over what he asked to have filled in. Each has a
      // key of its own; the mark is the check on it.
      if ((typeof d.returnedId === 'string' ? d.returnedId : null) !== returnedId) return;
      const age = draftAgeText(d.savedAt);
      // UXI-003: stale-draft guard. If the server values the draft started from
      // have changed since, prefer server data and tell the user. Item 22: by
      // the values, not updatedAt — a photo taken after typing bumps updatedAt,
      // and every such draft used to be thrown away here. Phase 2: a draft with
      // no starting values at all is dropped too (lib/enrichment-draft.ts).
      if (draftIsStale(d, baseRef.current!)) {
        // Finding 5: said only when the copy held a change of his (or nothing
        // says whether it did) — one the old form wrote for a customer he had
        // only opened told him he had lost work he never did.
        const had = draftChangedPaths(d, userRole);
        if (had && had.length > 0) {
          setInfo(
            `${STALE_DRAFT_MESSAGE} It ${age ? `was saved ${age} and ` : ''}had changed: ${labelsForPaths(had, customer.branches).join(', ')}.`
          );
        } else if (had === null || returnedId) {
          // Or a refused value put back to what was on file: his too, and nothing to name.
          setInfo(STALE_DRAFT_MESSAGE);
        }
        drop();
        return;
      }
      // The boxes with the copy put over them, and what that changes from the
      // boxes the page opened on. Phase 2: per branch the page shows, never a
      // branch handed to another route since (it used to be sent, and refused).
      const opening = returned?.prefill ?? loadedFormState(loadedRef.current);
      const next: FormState = {
        customer: restoreCustomerBoxes(opening.customer, d, userRole),
        branches: d.branchStates
          ? restoreBranchStates(opening.branches, d.branchStates, customer.branches)
          : opening.branches,
      };
      const nextKept = d.kept ? restoreKept(d.kept, customer.branches) : NO_KEPT_FIELDS;
      const nextPatch = patchFor(next, nextKept);
      const labels = labelsForPaths(
        patchDifference(nextPatch, patchFor(opening, NO_KEPT_FIELDS)),
        customer.branches
      );
      if (labels.length === 0) {
        // It changes nothing here: not restored, and not announced. It goes, or it
        // would be told a week later as work he had lost.
        drop();
        return;
      }
      // Finding 5: unsent work is kept for seven days from its last change.
      if (deviceDraftExpired(d.savedAt)) {
        setInfo(
          `An unsent draft saved on this phone ${age ?? 'earlier'} was removed: drafts are kept for ${DEVICE_DRAFT_MAX_AGE_DAYS} days. It had changed: ${labels.join(', ')}.`
        );
        drop();
        return;
      }
      setValues(next.customer);
      if (d.branchStates) {
        setBranchStates(next.branches);
        setRestoreGeneration((g) => g + 1);
      }
      if (d.kept) setKept(nextKept);
      if (typeof d.savedAt === 'number' && Number.isFinite(d.savedAt)) {
        savedStampRef.current = {
          content: JSON.stringify(phoneDraftBody(next.customer, next.branches, nextKept)),
          savedAt: d.savedAt,
        };
      }
      setRestored({ savedAt: d.savedAt, labels });
    } catch {
      /* ignore */
    }
    // Once per draft key (the ref above): the boxes and locks it reads are the
    // ones this form mounted with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, customer.branches, userRole, returnedId]);
  // The server draws the old values, and React answers a tap before the restored
  // ones are drawn: a Submit in that moment sent the old ones again, and its
  // success deleted the newer ones from the phone. So the form is shut until the
  // render that has them. An effect of its own: the one above ends in several
  // places, on a phone that refuses its storage too, and the form opens after each.
  // Not where the page is loaded again.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    if (!older) setHydrated(true);
  }, [older]);
  // Nor is it open while the app takes him elsewhere ("Nothing to send again", above this form):
  // nothing that he does here is kept any more.
  const going = usePageIsGoing();
  const shut = !hydrated || (going && !arrived);

  // Set when a submit arrived and the page is leaving: from then on nothing
  // writes the phone copy — not a keystroke's autosave already due, which fired
  // after the removal and brought back what had just arrived, nor a GPS fix
  // landing during the document load (item 22 review; the create form's
  // phoneCopyGoneRef). The pending timer, so a replay that stays can drop it.
  const draftGoneRef = useRef(false);
  const dueRef = useRef<{ timer: ReturnType<typeof setTimeout>; save: () => void } | null>(null);
  const cancelDue = () => {
    if (dueRef.current) clearTimeout(dueRef.current.timer);
    dueRef.current = null;
  };
  // Set while this form is on the page: an answer that comes after he has left it moves nothing.
  const unmountedRef = useRef(false);
  // And once Sign out has deleted it (lib/device-drafts.ts): the form stays on
  // screen until the sign-in page loads, and its autosave wrote the copy back.
  useEffect(
    () =>
      onSignOut(() => {
        draftGoneRef.current = true;
      }),
    []
  );
  // And once he cleared the change that was sent back (ClearReturned, above this form).
  useEffect(
    () =>
      onRequestClosed(returnedId, () => {
        draftGoneRef.current = true;
      }),
    [returnedId]
  );

  // OCT-04: both the debounce and explicit Save draft write this exact phone
  // snapshot. A successful server draft is not proof that local storage worked.
  //
  // Code review 2026-11-10, finding 5: only while the boxes differ from what the
  // page loaded — by the patch a submit would send, built here from this
  // render's own boxes. The copy used to be written half a second after the
  // form opened, changed or not, so every customer merely opened left a "draft"
  // that the next visit "restored". With nothing to send there is nothing to
  // keep: the copy is removed, so a change undone does not come back either.
  // Nor is there on a sent-back change to which he added nothing: this page fills
  // in what he sent every time. "Keep mine" counts as his: it then leaves that out.
  // But a refused value put back to what is on file is his correction, though it sends nothing.
  const nothingOfHis = () => {
    if (!returned) return sentPaths(patch).length === 0;
    return (
      kept.customer.length === 0 &&
      Object.keys(kept.branches).length === 0 &&
      patchDifference(patch, patchFor(returned.prefill, NO_KEPT_FIELDS)).length === 0
    );
  };
  const savePhoneDraft = useCallback(() => {
    if (typeof window === 'undefined' || draftGoneRef.current) return false;
    if (nothingOfHis()) {
      savedStampRef.current = null;
      try {
        window.localStorage.removeItem(draftKey);
      } catch {
        /* Nothing of his is lost with it. */
      }
      return true;
    }
    try {
      const copy = phoneDraftBody(values, branchStates, kept);
      const content = JSON.stringify(copy);
      // Written already, as old as it is: its age runs from the last change to it, not from the last
      // visit. If it has left the phone since, what it holds has arrived, and it is not put back.
      if (savedStampRef.current?.content === content) return true;
      const savedAt = Date.now();
      window.localStorage.setItem(draftKey, JSON.stringify({ ...copy, savedAt }));
      savedStampRef.current = { content, savedAt };
      return true;
    } catch {
      setNotice({ tone: 'failed', text: 'Could not save the draft on this phone. Keep this page open; your entries are still here.', retry: false });
      return false;
    }
    // nothingOfHis and phoneDraftBody read this render's role, locks and returned
    // id (all listed) and two refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, values, branchStates, kept, userRole, lockName, lockCr, returnedId]);

  // Auto-save every change (debounced).
  useEffect(() => {
    // Item 22: a green "saved" no longer describes the form once it changes.
    setNotice((n) => (n?.tone === 'received' ? null : n));
    // Not from the server's values, before the phone's are in: a save of those
    // deleted the copy about to be put back.
    if (!hydrated) return;
    const save = () => {
      dueRef.current = null;
      savePhoneDraft();
    };
    const timer = setTimeout(save, 500);
    dueRef.current = { timer, save };
    return () => clearTimeout(timer);
  }, [hydrated, savePhoneDraft, rebaseGen]);

  // …and at once when the page is hidden (the camera, another app), goes, or he taps a link: that
  // half second may never end. Only what is due, so nothing after a submit that arrived.
  useEffect(() => {
    const now = () => {
      const due = dueRef.current;
      if (!due) return;
      clearTimeout(due.timer);
      due.save();
    };
    const hidden = () => {
      if (document.visibilityState === 'hidden') now();
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', now);
    unmountedRef.current = false;
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', now);
      unmountedRef.current = true;
      now();
    };
  }, []);

  function setBranch(id: string, change: Partial<FormBranch>) {
    if (submitLockRef.current || arrived) return;
    setBranchStates((s) => ({ ...s, [id]: { ...s[id]!, ...change } }));
  }

  /**
   * Finding 5: "Discard these changes" on a restored phone copy. The boxes go
   * back to what the page opened on — the customer as saved (as last seen: a
   * "Keep mine" or "Use this value" moved it), or what he sent when he asked for
   * a sent-back update to be filled in — and the copy leaves the phone. Every
   * branch's GPS chip remounts on its saved point: the chip reads its point only
   * when it mounts (a restore remounts them all the same way).
   */
  function discardRestored() {
    if (submitLockRef.current || arrived) return;
    const opening = returned?.prefill ?? loadedFormState(loadedRef.current);
    setValues(opening.customer);
    setBranchStates(opening.branches);
    setKept(NO_KEPT_FIELDS);
    setConflicts({});
    staleLiveRef.current = {};
    setErrors({});
    setGpsGeneration((g) =>
      Object.fromEntries(customer.branches.map((b) => [b.id, (g[b.id] ?? 0) + 1]))
    );
    cancelDue();
    savedStampRef.current = null;
    try {
      window.localStorage.removeItem(draftKey);
    } catch {
      /* The boxes are back either way; the next autosave removes it. */
    }
    setRestored(null);
    setConfirmingDiscard(false);
  }

  /**
   * Ruling 1: his answer to one field a STALE_FIELDS reply named. Nothing
   * moves until he answers, field by field; lib/enrichment-patch.ts
   * resolveConflict says what each answer does.
   */
  function choose(slot: string, choice: 'mine' | 'theirs') {
    if (submitLockRef.current || arrived) return;
    if (!conflicts[slot]) return;
    const live: Record<string, BaseValue> = { ...conflicts[slot] };
    const answered = [slot];
    // "Use this value" on the channel takes the channel and sub-channel saved
    // now as one pair (review finding 6): the sub-channel found live in the
    // same answer, whose own conflict, if still open, this answers too. From
    // the ref, not `conflicts`: a sub-channel conflict answered first has left
    // it, and without its live value the box would empty and send null over
    // the live sub-channel that answer had just taken as its base — a clear.
    // "Keep mine" on the channel takes the saved sub-channel too, as its base
    // only (resolveConflict): without it a sub-channel then picked for his
    // channel went against the one the page loaded and was refused as stale a
    // second time (post-merge finding 2). Not while the sub-channel waits for
    // its own answer, which moves its base itself — and a "Keep mine" there
    // must still find the saved value moved, to tell the approver.
    const pairSub = 'customer.subChannelId';
    if (slot === 'customer.channelId' && pairSub in staleLiveRef.current) {
      if (choice === 'theirs') {
        live[pairSub] = staleLiveRef.current[pairSub];
        answered.push(pairSub);
      } else if (!conflicts[pairSub]) {
        live[pairSub] = staleLiveRef.current[pairSub];
      }
    }
    const next = resolveConflict(
      choice,
      live,
      loadedRef.current,
      { customer: values, branches: branchStates },
      kept,
      patchOptions
    );
    loadedRef.current = next.loaded;
    // The phone copy now starts from these values (the autosave runs on rebaseGen).
    baseRef.current = enrichmentBase(next.loaded);
    // Back shows this page with the values of before, and would take the copy for the older one.
    savedSinceLoad.set(customer.id, 'a value saved since');
    setValues(next.state.customer);
    setBranchStates(next.state.branches);
    setKept(next.kept);
    setConflicts((c) => answered.reduce((acc, s) => without(acc, s), c));
    setErrors((e) => answered.reduce((acc, s) => without(acc, s), e));
    if (choice === 'theirs' && slot.startsWith('branch.') && slot.endsWith('.gps')) {
      const id = slot.slice('branch.'.length, -'.gps'.length);
      setGpsGeneration((g) => ({ ...g, [id]: (g[id] ?? 0) + 1 }));
    }
    setRebaseGen((g) => g + 1);
  }

  /**
   * It arrived: nothing writes the copy back, and it goes. With the customer as it is, his
   * corrections of him go too: this request answers the one that was sent back
   * (lib/returned-work.ts). Only where this form said so: one that it does not know of is told
   * when he opens it.
   */
  function dropArrived() {
    draftGoneRef.current = true;
    cancelDue();
    const corrections = other?.returned ? unsentEditForms(sessionUserId, customer.id).filter((id) => id !== null) : [];
    for (const key of [draftKey, ...corrections.map((id) => editDraftKey(sessionUserId, customer.id, id))]) {
      try {
        if (typeof window !== 'undefined') window.localStorage.removeItem(key);
      } catch {
        /* Storage cleanup must not hide the server's receipt, nor prevent the navigation. */
      }
    }
  }

  /** Save draft was received: the phone keeps the copy from now on, however old his last change is (lib/device-drafts.ts). */
  function keepSevenDaysMore(): boolean {
    savedStampRef.current = null;
    return savePhoneDraft();
  }

  /** Whether the phone's copy is still the one this form wrote. He may have opened the form again, and gone on. */
  function copyIsThisForms(): boolean {
    try {
      const now = JSON.parse(window.localStorage.getItem(draftKey) ?? '') as Record<string, unknown>;
      delete now.savedAt;
      return JSON.stringify(now) === savedStampRef.current?.content;
    } catch {
      return false;
    }
  }

  async function submit(isDraft: boolean) {
    // Try again repeats a Submit too, and its button is not the one disabled
    // while a photo is going up; a success here would leave and abort it. The
    // line beside the button says why nothing happens.
    if (!isDraft && uploading > 0) return;
    // Ruling 1: a field still in conflict would only be refused again. A draft
    // is never checked for it — nothing is written from one.
    if (!isDraft && unresolved.length > 0) return;
    // UXI-004: synchronous lock so a fast double-tap on the Submit button
    // can't fire two parallel requests before `sending` renders.
    if (submitLockRef.current || arrived) return;
    submitLockRef.current = true;
    setSending(true);
    setErrors({});
    setInfo(null);
    // The notice stays while this try is in flight — its Try again reads
    // "Trying…" under the thumb — and each outcome below replaces it.
    lastWasDraftRef.current = isDraft;

    // Phase 2 (F06, F20): only what was touched, each with the value the page
    // loaded; an emptied box is null. EL-01: a salesman's never has a status.
    const body = { v: EDIT_PAYLOAD_VERSION, customerId: customer.id, isDraft, ...patch };
    idsRef.current ??= new SubmissionIds();
    // The same payload after no answer keeps its id, so a retry is never written twice.
    const submissionId = idsRef.current.idFor(body);

    try {
      // Item 22: over fetch, not the server action (lib/submit-client.ts says
      // why). The answer is the action's own `{ ok, data?, code, message,
      // fields? }` (PROD-006, lib/errors.ts runAction) — or what is known
      // when there was none.
      const outcome = await postForm<SubmitReceipt>('customer-edit', { ...body, submissionId });
      const ids = idsRef.current!;
      ids.settle(outcome);
      const landed = outcome.kind === 'answered' && outcome.result.ok ? outcome.result.data.state : null;
      // Also while he is still here: "Already received" loads no page, and Back shows the one of before.
      if (landed && landed !== 'DRAFT') savedSinceLoad.set(customer.id, submissionId);
      if (unmountedRef.current) {
        // He has left this form: no page of his moves any more. What went is off the phone, unless
        // he has gone on with it since: then it is his work, and the next form says what it finds.
        if (landed && copyIsThisForms()) {
          if (landed === 'DRAFT') keepSevenDaysMore();
          else window.localStorage.removeItem(draftKey);
        }
        // Where he is now can list what waits for him as it was before. No page shows such a draft.
        if (landed && landed !== 'DRAFT') noteLateArrival();
        return;
      }
      // null for a first-time success and for field errors, which say
      // themselves; every other outcome is said beside the button.
      setNotice(noticeFor(outcome, { doubt: ids.doubt }));
      if (outcome.kind !== 'answered') return;
      const result = outcome.result;
      if (!result.ok) {
        // Ruling 1: fields changed after the page opened, with the values now
        // saved. His typing stays; each waits for his choice.
        const stale =
          result.code === 'STALE_FIELDS' && result.fields && result.current
            ? conflictsFrom(result.fields, result.current)
            : null;
        if (stale) {
          setConflicts(stale);
          // All of `current`, not only the slots it named: beside a stale
          // channel the server sends the sub-channel saved now, which is no
          // conflict of its own (services/edits.ts staleFieldsError).
          staleLiveRef.current = { ...result.current };
        }
        if (result.fields) {
          // A key with no slot on this form still surfaces, at the top — with
          // "reload" when it names a branch this page does not show (ruling 11).
          // A conflict is shown in the list of them.
          const fields = withReloadHintForUnshownBranches(result.fields, shownBranchIds);
          setErrors(
            surfaceUnrenderedErrors(
              fields,
              (k) => enrichmentFormRendersError(k, shownBranchIds) || !!stale?.[k]
            )
          );
        }
        return;
      }
      const res = result.data;
      // It is on the server now: what was restored is no longer only on the phone.
      setRestored(null);
      setConfirmingDiscard(false);
      // Flush before acknowledging a first or replayed DRAFT, including a
      // response that beats the 500 ms debounce and an immediate page leave.
      if (isDraft && res.state === 'DRAFT') {
        cancelDue();
        if (!keepSevenDaysMore()) {
          setNotice({ tone: 'failed', text: 'Draft received by the server. Could not save it on this phone; keep this page open to preserve your entries.', retry: false });
          return;
        }
      }
      if (res.replayed) {
        // It had already arrived: said above, beside the button. Stay — there
        // is nothing to send, and moving on would hide the answer.
        if (res.state === 'SUBMITTED' || res.state === 'APPROVED') {
          // A replay of Submit freezes the form even though it stays visible.
          dropArrived();
          setArrived(true);
        }
        return;
      }
      if (isDraft) {
        // Owner decision (item 22): the draft stays on this phone, as the
        // guide promises — no longer deleted by a successful save.
        setNotice({
          tone: 'received',
          // When approving what is pending replaces this draft
          // (lib/enrichment-draft.ts) — say so now, not after. A pending
          // close does not; see pendingReplacesDraft in lib/submission-replay.ts.
          text:
            !savedStampRef.current
              ? // With nothing changed, or nothing added to what he had sent, no copy is on the phone (savePhoneDraft).
                '✓ Draft saved.'
              : pendingReplacesDraft
                ? '✓ Draft saved on this phone. If the changes already waiting are approved first, they replace it.'
                : `✓ Draft saved. It stays on this phone for ${DEVICE_DRAFT_MAX_AGE_DAYS} days, or until you submit.`,
        });
        return;
      }
      dropArrived();
      // Item 22: said beside the button BEFORE moving on — on weak signal the
      // next page can take a while, or fail to load, and the salesman must
      // already know that this arrived.
      setArrived(true);
      setNotice({
        tone: 'received',
        text:
          res.state === 'APPROVED'
            ? `✓ Saved (auto-approved as ${userRole}).`
            : '✓ Submitted for approval. It arrived — nothing more to do.',
      });
      // UXI-005: replace, not push, so Back doesn't return to a stale,
      // fully-populated form that encourages a duplicate submit. A document
      // load (lib/navigate.ts): revalidatePath in a route handler does not
      // clear the browser's router cache (a server action's did), so a
      // client navigation — or Back afterwards — showed the old values.
      // `sending` ends as soon as this returns, long before the next page is
      // in: `arrived`, not `sending`, is what keeps the bar locked.
      hardReplace(`/customers/${customer.id}`);
    } finally {
      submitLockRef.current = false;
      setSending(false);
    }
  }

  return (
    <>
    <fieldset
      disabled={sending || arrived || shut}
      aria-busy={shut || undefined}
      className={`m-0 min-w-0 space-y-4 border-0 p-4 sm:p-6${shut ? ' form-opening' : ''}`}
    >
      {other && !arrived && (
        <div role="status" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-300">
          <p>{other.text}</p>
          {other.open && (
            <Link
              href={
                other.returned
                  ? `/customers/${customer.id}/edit?returned=${other.returned}`
                  : `/customers/${customer.id}/edit`
              }
              className="mt-1 inline-flex min-h-11 items-center font-medium underline underline-offset-2"
            >
              {other.open}
            </Link>
          )}
        </div>
      )}
      {/* Each of these says what was taken off this phone. */}
      {info && (
        <div role="status" className="rounded-md bg-amber-50 px-3 py-2 text-base font-medium text-amber-900 ring-1 ring-amber-300">
          {info}
        </div>
      )}
      {/* Finding 5: what the phone copy put back, how old it is, and the way out.
          Inside the fieldset, so its buttons are off while a submit is on its
          way. Gone once nothing differs from the page any more. */}
      {restored && !nothingOfHis() && (
        <div
          role="status"
          className="rounded-md bg-emerald-50 px-3 py-2 text-emerald-800 ring-1 ring-emerald-200"
        >
          <p className="text-base font-medium">{RESTORED_LEAD}</p>
          <p className="mt-1 text-sm [overflow-wrap:anywhere]">
            {restoredAge ? `Saved on this phone ${restoredAge}. ` : ''}It changes:{' '}
            {restored.labels.join(', ')}.
          </p>
          {confirmingDiscard ? (
            <div className="mt-2">
              <p className="text-sm font-medium">
                Discard them? The form goes back to {returned ? 'what you sent' : 'the customer as saved'}.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <LateButton
                  key="yes"
                  onClick={discardRestored}
                  className="min-h-11 rounded-md border border-red-300 bg-white px-3 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                >
                  Yes, discard
                </LateButton>
                <button
                  type="button"
                  onClick={() => setConfirmingDiscard(false)}
                  className="min-h-11 rounded-md border border-emerald-300 bg-white px-3 text-sm font-semibold text-emerald-900 hover:bg-emerald-100"
                >
                  Keep them
                </button>
              </div>
            </div>
          ) : (
            // Late, as "Yes, discard" is: the form opens with this one where "Legal name" was, and
            // on its lower edge the next tap met that one.
            <LateButton
              key="ask"
              onClick={() => setConfirmingDiscard(true)}
              className="mt-2 min-h-11 rounded-md border border-emerald-300 bg-white px-3 text-sm font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-60"
            >
              Discard these changes
            </LateButton>
          )}
        </div>
      )}
      {errors._form && (
        <div className="rounded-md bg-red-50 px-3 py-2 text-base font-medium text-red-700 ring-1 ring-red-200">
          {errors._form}
        </div>
      )}
      {unresolved.length > 0 && (
        <ConflictList
          slots={unresolved}
          conflicts={conflicts}
          branches={customer.branches}
          channels={channels}
          onChoose={choose}
        />
      )}

      <FormSection
        title="Identity"
        description={
          lockName && lockCr
            ? 'Legal name and CR are locked — only the Steward can change them. Fill the rest below.'
            : lockName
              ? 'Legal name is locked (Steward-only). The CR is editable.'
              : undefined
        }
        locked={lockName && lockCr}
        defaultOpen={true}
      >
        <div className="grid gap-3">
          <Field
            label="Legal name *"
            error={errors['customer.legalName']}
            value={legalName}
            onChange={setValue('legalName')}
            disabled={lockName}
          />
          <Field
            label="CR number"
            error={errors['customer.crNumber']}
            value={crNumber}
            onChange={setValue('crNumber')}
            disabled={lockCr}
          />
          <Field label="NMWC code" value={customer.nmwcCode} onChange={() => {}} disabled mono />
          <div {...groupNamedBy(`${uid}-crphoto`)}>
            <p id={`${uid}-crphoto`} className="mb-1 block text-sm font-medium text-slate-700">
              CR document photo{lockCrPhoto ? '' : star('crPhoto')}
            </p>
            <div className="w-48">
              <PhotoCaptureSlot
                kind="CR"
                required={req('crPhoto') && !lockCrPhoto}
                initial={photoOf(crPhotoId)}
                attachTo={{ kind: 'customer', customerId: customer.id, slot: 'CR' }}
                onChange={(p, sure) => setCrPhoto(p?.attachmentId ?? null, sure)}
                onBusyChange={onPhotoBusy}
                // Owner decision 2: shown, never captured, replaced or removed.
                disabled={photosLocked || lockCrPhoto}
              />
            </div>
            {lockCrPhoto && <p className="mt-1 text-sm text-slate-600">{CR_DOCUMENT_LOCKED_MESSAGE}</p>}
          </div>
          <div>
            <label htmlFor={`${uid}-notes`} className="mb-1 block text-sm font-medium text-slate-700">Notes</label>
            <textarea
              id={`${uid}-notes`}
              value={values.notes}
              onChange={(e) => setValue('notes')(e.currentTarget.value)}
              maxLength={5000}
              className="block w-full rounded-md border-slate-300 px-3 py-2.5 text-base shadow-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-500"
              rows={3}
            />
          </div>
        </div>
      </FormSection>

      <FormSection title="Channel & classification">
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <label htmlFor={`${uid}-channel`} className="mb-1 block text-sm font-medium text-slate-700">Channel *</label>
            <select
              id={`${uid}-channel`}
              value={channelId}
              onChange={(e) => {
                // A new channel empties the sub-channel, and the submit sends that
                // (null) unless one of the new channel's is picked (F16).
                const next = e.currentTarget.value;
                if (submitLockRef.current || arrived) return;
                setValues((c) => ({ ...c, channelId: next, subChannelId: '' }));
              }}
              className="block w-full rounded-md border-slate-300 px-3 py-2.5 text-base shadow-sm"
            >
              <option value="">— Pick a channel —</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${uid}-subchannel`} className="mb-1 block text-sm font-medium text-slate-700">
              Sub-channel{star('subChannelId')}
            </label>
            <select
              id={`${uid}-subchannel`}
              value={subChannelId}
              onChange={(e) => setValue('subChannelId')(e.currentTarget.value)}
              disabled={!channelId}
              className="block w-full rounded-md border-slate-300 px-3 py-2.5 text-base shadow-sm disabled:bg-slate-100"
            >
              <option value="">— Pick a sub-channel —</option>
              {subChannels.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
          {/* EL-01 mirror: salesmen cannot flip customer-level status from
              this form. Status changes go through the dedicated
              close-shop / reactivation actions on the customer profile. */}
          {userRole !== Role.SALESMAN && (
            <div>
              <label htmlFor={`${uid}-status`} className="mb-1 block text-sm font-medium text-slate-700">Status</label>
              <select
                id={`${uid}-status`}
                value={values.status}
                onChange={(e) => setValue('status')(e.currentTarget.value as CustomerStatus)}
                className="block w-full rounded-md border-slate-300 px-3 py-2.5 text-base shadow-sm"
              >
                <option value="ACTIVE">Active</option>
                <option value="CLOSED">Closed</option>
                <option value="SUSPENDED">Suspended</option>
              </select>
            </div>
          )}
        </div>
      </FormSection>

      <FormSection title="Contact">
        <div className="grid gap-3 md:grid-cols-2">
          <Field
            label="Primary phone *"
            type="tel"
            autoComplete="off"
            placeholder="+968 9XXX XXXX"
            value={primaryPhone}
            onChange={setValue('primaryPhone')}
            error={errors['customer.primaryPhone']}
          />
          <Field
            label="Alt phone"
            type="tel"
            autoComplete="off"
            placeholder="+968 …"
            value={values.altPhone}
            onChange={setValue('altPhone')}
            error={errors['customer.altPhone']}
          />
          <Field
            label="Contact person *"
            value={contactPerson}
            onChange={setValue('contactPerson')}
            error={errors['customer.contactPerson']}
          />
          <Field label="Contact role" value={values.contactRole} onChange={setValue('contactRole')} />
        </div>
      </FormSection>

      {/* Says nothing unless photos are paced or did not load (lib/photo-pacing.ts). */}
      <PhotoQueueStatus />

      {customer.branches.map((b, idx) => {
        const s = branchStates[b.id];
        if (!s) return null;
        // What the page loaded for it (moved by a conflict choice): decides the "Counted" box.
        const lb = loadedRef.current.branches.find((x) => x.id === b.id) ?? b;
        return (
          <FormSection
            key={b.id}
            title={`Branch ${idx + 1}: ${b.branchName}`}
            description={`${b.region.name} · ${b.route.code}`}
          >
            <div className="grid gap-4">
              <div className="grid gap-3 md:grid-cols-2">
                <Field
                  label="Address *"
                  value={s.address}
                  onChange={(v) => setBranch(b.id, { address: v })}
                  textarea
                />
                <Field
                  label="Landmark / area description"
                  value={s.areaDescription}
                  onChange={(v) => setBranch(b.id, { areaDescription: v })}
                  textarea
                />
              </div>

              <div {...groupNamedBy(`${uid}-gps-${b.id}`, errors[`branch.${b.id}.gps`])}>
                <p id={`${uid}-gps-${b.id}`} className="mb-1 block text-sm font-medium text-slate-700">
                  Location * (required to submit)
                </p>
                <GpsCaptureButton
                  key={`${restoreGeneration}:${gpsGeneration[b.id] ?? 0}`}
                  disabled={sending || arrived || going}
                  initial={gpsForButton(s.gps)}
                  saved={gpsForButton(loadedPoint(loadedRef.current.branches.find((x) => x.id === b.id) ?? b))}
                  onCapture={(g) => setBranch(b.id, { gps: g })}
                  enforceAccuracy={gpsGated}
                  required
                />
                {errors[`branch.${b.id}.gps`] && (
                  <p id={`${uid}-gps-${b.id}-error`} className="mt-1 text-sm font-medium text-red-600">
                    {errors[`branch.${b.id}.gps`]}
                  </p>
                )}
              </div>

              <div className="grid gap-3 md:grid-cols-3">
                <div>
                  <label htmlFor={`${uid}-day-${b.id}`} className="mb-1 block text-sm font-medium text-slate-700">
                    Day of visit{star('dayOfVisit')}
                  </label>
                  <select
                    id={`${uid}-day-${b.id}`}
                    value={s.dayOfVisit}
                    onChange={(e) =>
                      setBranch(b.id, { dayOfVisit: e.currentTarget.value as DayOfWeek | '' })
                    }
                    aria-describedby={
                      dayFromRoutePro.includes(b.id) ? `${uid}-day-${b.id}-hint` : undefined
                    }
                    className="block w-full rounded-md border-slate-300 px-3 py-2.5 text-base shadow-sm"
                  >
                    <option value="">—</option>
                    {DAYS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                  {dayFromRoutePro.includes(b.id) && (
                    <p id={`${uid}-day-${b.id}-hint`} className="mt-1 text-xs text-slate-500">
                      On {userRole === Role.SALESMAN ? 'your' : 'this'} route the visit day comes
                      from RoutePro.
                    </p>
                  )}
                </div>
                <Field
                  label="Opening hours"
                  placeholder="08:00 – 22:00"
                  value={s.openingHours}
                  onChange={(v) => setBranch(b.id, { openingHours: v })}
                />
                <Field
                  label="Delivery window"
                  placeholder="10:00 – 14:00"
                  value={s.deliveryWindow}
                  onChange={(v) => setBranch(b.id, { deliveryWindow: v })}
                />
              </div>

              <div {...groupNamedBy(`${uid}-equipment-${b.id}`)}>
                <p
                  id={`${uid}-equipment-${b.id}`}
                  className="mb-2 block text-sm font-semibold uppercase tracking-wide text-slate-500"
                >
                  Equipment at the shop
                </p>
                <div className="grid gap-2 lg:grid-cols-3">
                  <StepperInput
                    name={`coolers-${b.id}`}
                    label="Coolers"
                    value={s.coolers}
                    onChange={(n) => setBranch(b.id, { coolers: n, confirmed: true })}
                  />
                  <StepperInput
                    name={`stands-${b.id}`}
                    label="Stands"
                    value={s.stands}
                    onChange={(n) => setBranch(b.id, { stands: n, confirmed: true })}
                  />
                  <StepperInput
                    name={`bottles-${b.id}`}
                    label="Empty bottles"
                    value={s.bottles}
                    onChange={(n) => setBranch(b.id, { bottles: n, confirmed: true })}
                    max={1000}
                  />
                </div>
                {/* F21: a stored 0 is also the column's default, so a real zero is
                    said by this tick (Branch.equipmentConfirmed); entering a count
                    is counting, so each stepper ticks it too. Owner decision 3: a
                    salesman only ever sets it; once it is on file, he sees it said. */}
                {userRole === Role.SALESMAN && lb.equipmentConfirmed ? (
                  <p className="mt-2 text-sm font-medium text-emerald-700">✓ Equipment counted</p>
                ) : (
                  <label className="mt-2 flex min-h-11 items-center gap-3 text-base text-slate-700">
                    <input
                      type="checkbox"
                      className="h-5 w-5 shrink-0 rounded border-slate-300 disabled:opacity-60"
                      checked={countedNow(lb, s)}
                      // A count that moved says it was counted: unticking would not hold.
                      disabled={countsMoved(lb, s)}
                      onChange={(e) => setBranch(b.id, { confirmed: e.currentTarget.checked })}
                    />
                    Counted at the shop (tick even if there is none)
                  </label>
                )}
              </div>

              <div {...groupNamedBy(`${uid}-photos-${b.id}`)}>
                <p
                  id={`${uid}-photos-${b.id}`}
                  className="mb-2 block text-sm font-semibold uppercase tracking-wide text-slate-500"
                >
                  Photos
                </p>
                <p className="mb-2 text-xs text-slate-500">
                  Tap each slot to capture from your camera.{' '}
                  {req('signboardPhoto')
                    ? 'Required: shop front, signboard. CR document (in Identity section above) and 2 free photos optional.'
                    : 'Required: shop front. Signboard, CR document (in Identity section above) and 2 free photos are optional but count towards completeness.'}
                </p>
                <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                  <PhotoCaptureSlot
                    kind="SHOP"
                    required
                    capturedLat={s.gps?.lat}
                    capturedLng={s.gps?.lng}
                    initial={photoOf(branchPhotos[b.id]?.shop)}
                    attachTo={{ kind: 'branch', branchId: b.id, slot: 'SHOP' }}
                    onChange={(p, sure) => setBranchPhoto(b, 'shop', p?.attachmentId ?? null, sure)}
                    onBusyChange={onPhotoBusy}
                    disabled={photosLocked}
                  />
                  <PhotoCaptureSlot
                    kind="SIGNBOARD"
                    required={req('signboardPhoto')}
                    capturedLat={s.gps?.lat}
                    capturedLng={s.gps?.lng}
                    initial={photoOf(branchPhotos[b.id]?.signboard)}
                    attachTo={{ kind: 'branch', branchId: b.id, slot: 'SIGNBOARD' }}
                    onChange={(p, sure) => setBranchPhoto(b, 'signboard', p?.attachmentId ?? null, sure)}
                    onBusyChange={onPhotoBusy}
                    disabled={photosLocked}
                  />
                  <PhotoCaptureSlot
                    kind="FREE"
                    capturedLat={s.gps?.lat}
                    capturedLng={s.gps?.lng}
                    attachTo={{ kind: 'branch', branchId: b.id, slot: 'FREE' }}
                    onBusyChange={onPhotoBusy}
                    disabled={photosLocked}
                  />
                  <PhotoCaptureSlot
                    kind="FREE"
                    capturedLat={s.gps?.lat}
                    capturedLng={s.gps?.lng}
                    attachTo={{ kind: 'branch', branchId: b.id, slot: 'FREE' }}
                    onBusyChange={onPhotoBusy}
                    disabled={photosLocked}
                  />
                </div>
              </div>
            </div>
          </FormSection>
        );
      })}

      {/* B-25: sticky bar — Submit on the LEFT (left-thumb in market when
          phone is held in left hand holding the customer profile sheet),
          Save Draft on the right. gap-3 prevents fat-finger confusion, and
          mb-3 above the bar gives a 12px safe-zone over the previous content. */}
      <div className="mb-3" />
      <div className="sticky bottom-[var(--nmwc-tabbar-h,0px)] -mx-4 mt-4 flex flex-col border-t border-slate-200 bg-white p-4 shadow-[0_-2px_8px_rgba(0,0,0,0.04)] sm:-mx-6 sm:p-6">
        <SubmitNoticeBox
          notice={notice}
          busy={sending}
          onRetry={() => submit(lastWasDraftRef.current)}
        />
        {canSubmit && !arrived && uploading > 0 && (
          <p className="mb-2 text-sm font-medium text-slate-600">{PHOTO_UPLOADING_MESSAGE}</p>
        )}
        {canSubmit && !arrived && unresolved.length > 0 && (
          <p className="mb-2 text-sm font-medium text-amber-800">{UNRESOLVED_TITLE}</p>
        )}
        {/* Finding 5: what Submit (or Save draft) is about to send, from the
            real difference with what the page loaded — so a change he did not
            mean to make, or one a phone copy brought back, is seen before it goes. */}
        {!arrived && changing.length > 0 && (
          <p className="mb-2 text-sm text-slate-700 [overflow-wrap:anywhere]">
            You are changing: {changing.join(', ')}.
          </p>
        )}
        <div className="flex items-center justify-start gap-3">
          <button
            type="button"
            disabled={sending || submitBlocked}
            onClick={() => submit(false)}
            className="rounded-md bg-brand-600 px-5 py-2.5 text-base font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            title={submitTitle}
          >
            {arrived ? 'Sent ✓' : sending ? 'Submitting…' : 'Submit for approval ▶'}
          </button>
          {/* Off once it arrived, as on the create form: a tap while the next
              page loads (or after a replayed answer, which stays) wrote a stray
              DRAFT and swapped "It arrived" for "…until you submit". */}
          <button
            type="button"
            disabled={sending || arrived}
            onClick={() => submit(true)}
            className="rounded-md border border-slate-300 bg-white px-4 py-2.5 text-base font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {sending ? 'Saving…' : 'Save draft'}
          </button>
        </div>
      </div>

      {userRole === Role.SALESMAN && missingMandatory.length > 0 && canSubmit && (
        <div className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-200">
          <strong className="font-semibold">Cannot submit yet — missing:</strong>{' '}
          {missingMandatory.join(', ')}. Save as a draft and finish the rest before submitting.
        </div>
      )}
    </fieldset>
    {(older || (going && !arrived)) && <PageOnItsWay />}
    </>
  );
}

/**
 * Ruling 1 (phase 2): the fields a STALE_FIELDS answer named, each with the
 * value saved now and the two choices. One list at the top, for every field —
 * the form gives most fields no error line of their own (the phase-2 cut: no
 * new error slots); a field that has one also shows the server's words there.
 * The value shown is only ever one of the sender's own fields, on a branch he
 * may edit (services/edits.ts staleFieldsError).
 */
function ConflictList({
  slots,
  conflicts,
  branches,
  channels,
  onChoose,
}: {
  slots: readonly string[];
  conflicts: Conflicts;
  branches: ReadonlyArray<{ id: string }>;
  channels: ChannelWithSubs[];
  onChoose: (slot: string, choice: 'mine' | 'theirs') => void;
}) {
  return (
    <section
      aria-label="Changed after you opened this form"
      className="rounded-md bg-amber-50 px-3 py-3 text-amber-900 ring-1 ring-amber-200"
    >
      <h2 className="text-base font-semibold">Changed after you opened this form</h2>
      <p className="mt-0.5 text-sm">
        Nothing was sent. For each one: keep what you entered, or use the value saved now.
      </p>
      <ul className="mt-2 divide-y divide-amber-200">
        {slots.map((slot) => (
          <li key={slot} className="py-2">
            <p className="text-sm font-semibold">{conflictLabel(slot, branches)}</p>
            <p className="text-sm [overflow-wrap:anywhere]">
              Now: {nowText(slot, conflicts[slot] ?? {}, channels)}
            </p>
            {/* New ones for each question that is left: answered, one goes, and the next moves up
                under the finger. A second tap must not answer that one. */}
            <div key={slots.length} className="mt-2 flex flex-wrap gap-2">
              <LateButton
                onClick={() => onChoose(slot, 'mine')}
                className="min-h-11 rounded-md border border-amber-300 bg-white px-3 text-sm font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60"
              >
                Keep mine
              </LateButton>
              <LateButton
                onClick={() => onChoose(slot, 'theirs')}
                className="min-h-11 rounded-md border border-amber-300 bg-white px-3 text-sm font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60"
              >
                Use this value
              </LateButton>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 'Contact person', or 'Branch 2: Location'. */
function conflictLabel(slot: string, branches: ReadonlyArray<{ id: string }>): string {
  const m = /^branch\.([^.]+)\.(.+)$/.exec(slot);
  if (!m) return fieldLabel(slot);
  const n = branches.findIndex((b) => b.id === m[1]) + 1;
  const what = m[2] === 'gps' ? 'Location' : m[2] === 'equipment' ? 'Equipment' : fieldLabel(slot);
  return `Branch ${n}: ${what}`;
}

/** The value saved now, as a person reads it. */
function nowText(slot: string, live: Readonly<Record<string, BaseValue>>, channels: ChannelWithSubs[]): string {
  const prefix = slot.slice(0, slot.lastIndexOf('.') + 1);
  const at = (f: string) => live[`${prefix}${f}`] ?? null;
  if (slot.startsWith('branch.') && slot.endsWith('.gps')) {
    const lat = at('gpsLat');
    const lng = at('gpsLng');
    if (typeof lat !== 'number' || typeof lng !== 'number') return 'empty';
    const acc = at('gpsAccuracy');
    return `${lat.toFixed(5)}, ${lng.toFixed(5)}${typeof acc === 'number' ? ` (±${Math.round(acc)}m)` : ''}`;
  }
  if (slot.startsWith('branch.') && slot.endsWith('.equipment')) {
    const n = (f: string) => (typeof at(f) === 'number' ? at(f) : 0);
    return `${n('coolersCount')} coolers · ${n('standsCount')} stands · ${n('emptyBottlesCount')} empty bottles · ${
      at('equipmentConfirmed') === true ? 'counted' : 'not counted'
    }`;
  }
  const v = live[slot] ?? null;
  if (v === null || v === '') return 'empty';
  if (slot === 'customer.channelId') {
    return channels.find((c) => c.id === v)?.label ?? 'a channel no longer offered';
  }
  if (slot === 'customer.subChannelId') {
    return (
      channels.flatMap((c) => c.subChannels).find((s) => s.id === v)?.label ?? 'a sub-channel no longer offered'
    );
  }
  return String(v);
}
