/**
 * Unsent work past its keep time (DEVICE_DRAFT_MAX_AGE_DAYS): taking it off this phone, and
 * the words that say what it was.
 *
 * Each form, as it opened, deleted this user's old copies of every OTHER customer and said
 * nothing: a new customer with its GPS point and photos was gone, and nothing told him. The
 * same copies still go at the same moment (docs/compliance/DATA-RETENTION-SCHEDULE.md), with
 * a line for each: whose it was, what it held and how old it was. OldWorkRemoved shows them,
 * and Sign out asks with them.
 *
 * A line says no more than the copy knows. So none says that he did not send it: after a
 * Submit with no answer, the copy of a customer's change or of signed pages cannot tell.
 *
 * What is returned here is for the screen and nothing else. It names customers whose time on
 * this phone is over: never store it, log it, send it or put it in an address.
 */
import {
  createCopyHoldsWork,
  createFormSummary,
  parseCreateCopy,
  parsePaperPagesCopy,
  type CreateCopy,
} from './create-draft';
import { CREDIT_DOCUMENT_LABELS } from './credit-documents';
import { deviceDraftExpired, draftAgeText, isPaperList, ownKeys } from './device-drafts';
import { draftChangedPaths, valuesOfBase } from './enrichment-draft';
import { labelsForPaths } from './enrichment-patch';

type OldCopy = { key: string; raw: string; copy: Readonly<Record<string, unknown>>; savedAt: number };

/** This user's copies past their keep time. One that cannot be read has no age to judge: left for Sign out. */
function oldCopies(userId: string, now: number): OldCopy[] {
  return ownKeys(userId).flatMap((key) => {
    try {
      const raw = window.localStorage.getItem(key) ?? '';
      const copy = JSON.parse(raw) as OldCopy['copy'] | null;
      if (!copy || !deviceDraftExpired(copy.savedAt, now)) return [];
      return [{ key, raw, copy, savedAt: copy.savedAt as number }];
    } catch {
      return [];
    }
  });
}

/**
 * Deletes them, and returns a line for each that held work, the newest first. Run as a form
 * opens: names, phones and addresses of work abandoned on other customers do not stay on the
 * phone for good. Another user's are left alone.
 *
 * And so are his lists of renewed papers. They hold photo ids and no name, and the form
 * of their customer deletes them and tells him (lib/paper-copies.ts). Deleted here, they
 * went without a word whenever he opened any other form first (third review, 2026-12-20).
 */
export function removeOldWork(userId: string, now: number = Date.now()): string[] {
  const gone = oldCopies(userId, now).filter(({ key }) => {
    if (isPaperList(key)) return false;
    try {
      window.localStorage.removeItem(key);
      return true;
    } catch {
      return false; // It is still there, so it is not said to be gone.
    }
  });
  return linesOf(gone, now);
}

/** The same lines, with those of his lists of renewed papers, and nothing deleted: for Sign out, which deletes them all. */
export function oldWorkOnDevice(userId: string, now: number = Date.now()): string[] {
  return linesOf(oldCopies(userId, now), now);
}

const linesOf = (copies: readonly OldCopy[], now: number): string[] =>
  [...copies].sort((a, b) => b.savedAt - a.savedAt).flatMap((c) => lineOf(c, now) ?? []);

/** What a copy held, and what is said after its age. */
type Held = { what: string; after?: string };

/** Null for a copy that held no work: a customer he only opened, a paper he only ticked. */
function lineOf(old: OldCopy, now: number): string | null {
  const kind = kindOf(old.key);
  let held: Held | null = { what: IN_GENERAL[kind] };
  try {
    held = HELD[kind](old);
  } catch {
    /* A fault here must not keep the form from opening: he is told in general. */
  }
  return held && `${held.what} (last changed ${draftAgeText(old.savedAt, now)})${held.after ? ` ${held.after}` : ''}`;
}

type Kind = 'change' | 'neverSaved' | 'addedToSaved' | 'signedPages' | 'renewedPapers';

function kindOf(key: string): Kind {
  if (key.startsWith('nmwc:draft:')) return 'change';
  if (isPaperList(key)) return 'renewedPapers';
  const slot = key.split(':')[3];
  return slot === 'new' ? 'neverSaved' : slot === 'signed' ? 'signedPages' : 'addedToSaved';
}

/** True of any copy of its kind. */
const IN_GENERAL: Record<Kind, string> = {
  change: 'A customer: changes you had made',
  neverSaved: 'New customer',
  addedToSaved: 'New customer: what you changed after it was last saved or sent',
  signedPages: 'Signed credit application: pages you had added or removed',
  renewedPapers: 'Renewed papers: photos you had taken',
};

/** No more boxes than this in a line: ten shops, each changed all over, made one of 2,500 characters. */
const BOXES = 6;
const NO_ANSWER = 'A send of it got no answer.';

const HELD: Record<Kind, (old: OldCopy) => Held | null> = {
  change({ copy }) {
    const paths = draftChangedPaths(copy);
    const correction = typeof copy.returnedId === 'string';
    if (paths?.length === 0 && !correction) return null;
    const base = valuesOfBase(copy.base);
    // The name on file: a Manager may have begun to change it.
    const name = [base?.legalName, copy.legalName].find(
      (n): n is string => typeof n === 'string' && n.trim() !== ''
    );
    const who = name ? quoted(name) : 'A customer';
    // The boxes hold what he had sent as well, and nothing says which part he added.
    if (correction) return { what: `${who}: your correction of a change that was sent back` };
    if (!paths) return { what: `${who}: changes you had made` };
    // The shops as the form numbered them. The list inside `base` is sorted by id.
    const shops = Object.keys(copy.branchStates ?? {}).map((id) => ({ id }));
    // A shop is named once, before its first box, and with its address: by now the form may
    // give it another number.
    let named = '';
    const boxes = labelsForPaths(paths, shops).map((label) => {
      const [branch = '', n] = /^Branch (\d+): /.exec(label) ?? [];
      const box = label.slice(branch.length);
      if (branch === named) return box;
      named = branch;
      const address = base?.branches.find((b) => b.id === shops[Number(n) - 1]?.id)?.address.trim();
      return address ? `Branch ${n} (${cut(address, 30)}): ${box}` : label;
    });
    const more = boxes.length - BOXES;
    return { what: `${who}: ${boxes.slice(0, BOXES).join(', ')}${more > 0 ? ` and ${more} more` : ''}` };
  },

  neverSaved({ raw }) {
    if (!createCopyHoldsWork('new', raw)) return null;
    const copy = parseCreateCopy(raw)!;
    const { name } = createFormSummary(copy.form);
    return {
      what: `New customer ${name ? quoted(name) : 'with no name yet'}${withPointsAndPhotos(copy)}`,
      after: copy.unanswered.length > 0 ? NO_ANSWER : undefined,
    };
  },

  // The saved request has a name on the server, also where he had emptied the box.
  addedToSaved({ raw }) {
    const copy = parseCreateCopy(raw)!;
    const { name } = createFormSummary(copy.form);
    return {
      what: `New customer${name ? ` ${quoted(name)}` : ''}: what you changed after it was last saved or sent`,
      after: copy.sent.length > 0 ? NO_ANSWER : undefined,
    };
  },

  // It holds no name, and pages that were on file beside the new ones. With no page in it he had
  // taken those off: it is kept only while his list differs from what is on file.
  signedPages: () => ({ what: IN_GENERAL.signedPages }),

  renewedPapers({ key, raw }) {
    const copy = parsePaperPagesCopy(raw);
    if (!copy) return { what: IN_GENERAL.renewedPapers };
    const names = copy.papers.filter((p) => p.ids.length > 0).map((p) => CREDIT_DOCUMENT_LABELS[p.kind]);
    // Kept for a request that was sent back, its pages can be the ones he had sent: no photo is lost then.
    const his = key.endsWith(':new') ? 'photos' : 'your correction';
    return names.length > 0 ? { what: `Renewed papers: ${his} of ${names.join(', ')}` } : null;
  },
};

/** On one row, and no longer than `max`: the rest is "…". */
export function cut(text: string, max: number): string {
  const row = text.trim().replace(/\s+/g, ' ');
  return row.length > max ? `${row.slice(0, max - 1).trimEnd()}…` : row;
}
const quoted = (name: string) => `“${cut(name, 40)}”`;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** ", with 1 GPS point and 4 photos", without the one there is none of; nothing when there is neither. */
function withPointsAndPhotos({ form }: CreateCopy): string {
  const { gpsPoints, photos } = createFormSummary(form);
  const held = [gpsPoints > 0 && count(gpsPoints, 'GPS point'), photos > 0 && count(photos, 'photo')].filter(Boolean);
  return held.length > 0 ? `, with ${held.join(' and ')}` : '';
}

/**
 * What the new-customer form adds when the old copy it removed was its own, of a customer that
 * was never saved: which one it was, and that a send of it may have arrived. Nothing when the
 * copy knows neither.
 */
export function whatItWas(copy: CreateCopy): string {
  const { name } = createFormSummary(copy.form);
  const held = withPointsAndPhotos(copy);
  let said = '';
  if (name) said += ` It was ${quoted(name)}${held}.`;
  else if (held) said += ` It had no name yet${held}.`;
  if (copy.unanswered.length > 0) {
    said +=
      ' A send of it got no answer and may have arrived: look in Work and in Customers before you enter it again.';
  }
  return said;
}
