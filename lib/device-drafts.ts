/**
 * The form copies kept in this browser's localStorage, per user (UXI-002): the
 * enrichment form's `nmwc:draft:<userId>:<customerId>`, with `:<editId>` after it for
 * his correction of a change that was sent back (EnrichmentForm), the
 * new-customer form's `nmwc:create:<userId>:<editId|new>` (CreateCustomerForm),
 * the signed-application pages' `nmwc:create:<userId>:signed:<editId>`
 * (SignedFormUpload) and the renewed credit papers'
 * `nmwc:create:<userId>:papers:<customerId>:<editId|new>` (RenewPapersForm). Each key
 * names the user and the form it belongs to, so one salesman's copy, or one
 * customer's, is never shown in another's form.
 *
 * Launch review (a shared or lost phone): they hold customer names, phones,
 * contacts and addresses, and nothing removed them at Sign out. The next person
 * on that phone could read every one of them in the browser's storage. Sign out
 * now deletes the signing-out user's own copies (SignOutButton); another user's
 * are left alone, so a colleague's unsent work on a shared phone is not lost.
 *
 * Code review 2026-11-10, finding 5: a copy never expired, so a change left
 * unsent came back weeks later inside an unrelated edit; and the edit form wrote
 * one for every customer merely opened, so Sign out counted "unsent forms" that
 * held nothing. A copy is now kept for DEVICE_DRAFT_MAX_AGE_DAYS from the last
 * time its content changed, or from the last Save draft of a customer's form, and
 * the count is of copies that hold unsent work.
 * Past that time it is deleted, and he is told what it was (lib/old-work.ts).
 *
 * Every storage call is guarded: a browser that refuses storage has nothing
 * stored, and must still be able to sign out.
 */
import { createCopyHoldsWork } from './create-draft';
import { draftChangedPaths } from './enrichment-draft';
import { photoIsComing } from './photo-tickets';

export const DEVICE_DRAFT_PREFIXES = ['nmwc:draft:', 'nmwc:create:'] as const;

/**
 * How long unsent work stays on the phone, counted from the last change to it
 * (`savedAt`) — opening the form again does not make a copy younger. Save draft on
 * a customer's form does: no page shows the draft that the server then has, so this
 * copy is his only way back to it. Seven days is what the salesman guide has always
 * said (scripts/build-role-guides.ts: "it stays on your phone for 7 days").
 */
export const DEVICE_DRAFT_MAX_AGE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a copy saved at `savedAt` (the phone's clock, ms) is past its keep
 * time. A copy with no readable save time has an unknown age, and is kept: the
 * forms have always written one, so only a damaged copy lacks it.
 */
export function deviceDraftExpired(savedAt: unknown, now: number = Date.now()): boolean {
  return (
    typeof savedAt === 'number' &&
    Number.isFinite(savedAt) &&
    now - savedAt > DEVICE_DRAFT_MAX_AGE_DAYS * DAY_MS
  );
}

/**
 * A copy's age in words, by the phone's own clock: "just now", "5 minutes ago",
 * "2 hours ago", "3 days ago". Null when the save time is unknown.
 */
export function draftAgeText(savedAt: unknown, now: number = Date.now()): string | null {
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return null;
  const seconds = Math.max(0, now - savedAt) / 1000;
  const ago = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return ago(Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return ago(Math.floor(seconds / 3600), 'hour');
  return ago(Math.floor(seconds / 86_400), 'day');
}

/**
 * The edit form's keys: the customer as it is, and one per change of him that was sent back
 * (the form that has filled in what he had sent). Two forms, so two copies.
 */
export function editDraftKey(userId: string, customerId: string, returnedId: string | null): string {
  return `nmwc:draft:${userId}:${customerId}${returnedId ? `:${returnedId}` : ''}`;
}

/** The new-customer form's key: the never-saved form's one slot, or a saved request's. */
export function createDraftKey(userId: string, editId: string | null): string {
  return `nmwc:create:${userId}:${editId ?? 'new'}`;
}

/** The signed-application pages' key, per request. Under the new-customer prefix, so Sign out clears it. */
export function signedFormDraftKey(userId: string, editId: string): string {
  return `nmwc:create:${userId}:signed:${editId}`;
}

/**
 * The renewed-papers form's keys: the customer's own list, and one per sent-back request he
 * corrects (lib/paper-copies.ts says what is in each). Under the new-customer prefix too:
 * Sign out counts them and clears them.
 */
export function paperPagesDraftKey(
  userId: string,
  customerId: string,
  returnedEditId: string | null
): string {
  return `nmwc:create:${userId}:papers:${customerId}:${returnedEditId ?? 'new'}`;
}

/** The key of a list of renewed papers, up to the customer: his form of them can keep two. */
const PAPER_LIST = /^(nmwc:create:[^:]+:papers:[^:]+):/;
export const isPaperList = (key: string): boolean => PAPER_LIST.test(key);

function keysUnder(prefixes: readonly string[]): string[] {
  const keys: string[] = [];
  try {
    const store = window.localStorage;
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (k && prefixes.some((p) => k.startsWith(p))) keys.push(k);
    }
  } catch {
    return [];
  }
  return keys;
}

/** The keys of this user's copies, of every form. */
export function ownKeys(userId: string): string[] {
  return userId ? keysUnder(DEVICE_DRAFT_PREFIXES.map((p) => `${p}${userId}:`)) : [];
}

/**
 * Whether the copy under `key` holds unsent work. A copy that cannot be read or
 * judged counts: asking once too often before Sign out deletes it is the safe
 * side.
 */
function holdsUnsentWork(key: string): boolean {
  try {
    const d: unknown = JSON.parse(window.localStorage.getItem(key) ?? '');
    if (!d || typeof d !== 'object' || Array.isArray(d)) return true;
    const copy = d as Record<string, unknown>;
    if (deviceDraftExpired(copy.savedAt)) return false;
    if (key.startsWith('nmwc:draft:')) {
      // His correction of a change that was sent back is work whatever it changes: it can be the
      // refused value put back to what is on file.
      if (typeof copy.returnedId === 'string') return true;
      // The edit form: what it changes from the values it started from. None
      // readable (no base) means nothing says it holds no change.
      const changed = draftChangedPaths(copy);
      return changed === null || changed.length > 0;
    }
    // The new-customer form, the signed-application pages and the renewed papers.
    const slot = key.split(':').slice(3).join(':');
    // Of a customer never saved, a photo that was not sent is nothing that could still be sent.
    return createCopyHoldsWork(slot, window.localStorage.getItem(key), photoIsComing);
  } catch {
    return true;
  }
}

/** How many forms with unsent work this user has in this browser. */
export function countDeviceDrafts(userId: string): number {
  const copies = ownKeys(userId).filter(holdsUnsentWork);
  return new Set(copies.map((k) => PAPER_LIST.exec(k)?.[1] ?? k)).size;
}

/**
 * The version before kept both copies of a customer under his one key. A correction found there
 * goes to the key of its own, before a form of his reads or writes. Throws where the browser
 * refuses storage.
 */
export function moveCorrection(userId: string, customerId: string): void {
  const plain = editDraftKey(userId, customerId, null);
  const raw = window.localStorage.getItem(plain) ?? '';
  let of: unknown;
  try {
    of = (JSON.parse(raw) as { returnedId?: unknown } | null)?.returnedId;
  } catch {
    return;
  }
  if (typeof of !== 'string' || of === '') return;
  // Off the old key first: a full phone has no room for both, and left there the plain form
  // would write over it.
  window.localStorage.removeItem(plain);
  try {
    window.localStorage.setItem(editDraftKey(userId, customerId, of), raw);
  } catch (e) {
    window.localStorage.setItem(plain, raw);
    throw e;
  }
}

/**
 * Which forms of this customer hold unsent work on this phone: null for the customer as it is,
 * else the id of the change that was sent back.
 */
export function unsentEditForms(userId: string, customerId: string): (string | null)[] {
  const plain = editDraftKey(userId, customerId, null);
  return ownKeys(userId).flatMap((key) =>
    (key === plain || key.startsWith(`${plain}:`)) && holdsUnsentWork(key)
      ? [key.slice(plain.length + 1) || null]
      : []
  );
}

/** Deletes this user's form copies from this browser; returns how many went. */
export function clearDeviceDrafts(userId: string): number {
  let removed = 0;
  for (const k of ownKeys(userId)) {
    try {
      window.localStorage.removeItem(k);
      removed += 1;
    } catch {
      /* Sign out goes ahead; see above. */
    }
  }
  return removed;
}

/**
 * The keys of his correction of this sent-back change: what he changed in the form that has
 * filled in what he had sent. By the request alone: the button that asks (rejected/
 * ClearReturned.tsx) is given neither the customer nor the user.
 */
export function correctionsOf(returnedId: string): string[] {
  return keysUnder(['nmwc:draft:']).filter((k) => {
    try {
      const d = JSON.parse(window.localStorage.getItem(k) ?? '') as { returnedId?: unknown } | null;
      return d?.returnedId === returnedId;
    } catch {
      return false; // One that cannot be read is not known to be this one's.
    }
  });
}

/**
 * He cleared that change ("Nothing to send again"): his correction goes with it. Left here, it
 * would be told to him a week later as old work, although he gave it up. What he typed into
 * the customer as it is has no mark of the request, and stays.
 */
export function clearCorrectionOf(returnedId: string): void {
  for (const k of correctionsOf(returnedId)) {
    try {
      window.localStorage.removeItem(k);
    } catch {
      /* The phone keeps it; the change is cleared all the same. */
    }
  }
}

/**
 * Sign out is a round trip, and on a slow connection the form stays on screen
 * for seconds after the copies are deleted: an autosave already due, or a photo
 * or GPS fix landing in that time, wrote the copy straight back (launch review).
 * Sign out announces itself first; each form that keeps a copy listens, and from
 * then on writes nothing on that page. A page opened later starts afresh.
 */
const SIGNING_OUT = 'nmwc:signing-out';
let signOut = { from: '', at: 0 };

/** Sign out is on its way: no form writes its copy from now on. */
export function announceSignOut(): void {
  signOut = { from: window.location.href, at: Date.now() };
  window.dispatchEvent(new Event(SIGNING_OUT));
}

/**
 * Whether it still is: a page load now would cut it off (lib/navigate.ts). Not for good. Without a
 * signal it fails, and he is still here.
 */
export const signingOut = (): boolean =>
  window.location.href === signOut.from && Date.now() - signOut.at < 30_000;

/** `stop` runs when Sign out is announced; returns the unsubscribe (an effect's cleanup). */
export function onSignOut(stop: () => void): () => void {
  window.addEventListener(SIGNING_OUT, stop);
  return () => window.removeEventListener(SIGNING_OUT, stop);
}

/**
 * A new-customer request was withdrawn (WithdrawRequest): the forms on that page
 * that keep a copy of it — the request's own form, the signed-application upload
 * — delete it and write nothing more. Announced on the window like Sign out: the
 * withdraw control is its own component beside them, by design.
 */
const REQUEST_CLOSED = 'nmwc:request-closed';

/** This request is closed for good: its copies go, and nothing writes them back. */
export function announceRequestClosed(editId: string): void {
  window.dispatchEvent(new CustomEvent<string>(REQUEST_CLOSED, { detail: editId }));
}

/** `stop` runs when `editId` is announced closed; returns the unsubscribe (an effect's cleanup). */
export function onRequestClosed(editId: string | null, stop: () => void): () => void {
  const heard = (e: Event) => {
    if (editId !== null && (e as CustomEvent<string>).detail === editId) stop();
  };
  window.addEventListener(REQUEST_CLOSED, heard);
  return () => window.removeEventListener(REQUEST_CLOSED, heard);
}
