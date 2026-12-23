/**
 * The new pages of a customer's credit papers that this phone keeps until they are sent
 * (owner decisions 2026-12-19; renew-papers/RenewPapersForm.tsx, rejected/ClearReturned.tsx).
 * Ids only, never a picture, in the browser's storage beside the other forms' copies: seven
 * days, and deleted at Sign out (lib/device-drafts.ts).
 *
 * The customer has ONE list of new papers, whatever form he takes them on: the empty one, or
 * the form of a request that was sent back. That request has a list of its own for the
 * papers it still waits for, and only where they are not as he sent them. Photos of another
 * paper were first kept with the request whose form he took them on, and were lost when it
 * was sent, cleared or answered from anywhere else (second review, 2026-12-19).
 *
 * A paper is sent whole and takes the place of every page on file (owner rule 6). So what is
 * left of one that has gone without it is never put back as a paper: openPaperCopies takes
 * it out and counts it, and the form tells him. That holds however the paper went: with no
 * answer, or from his other phone. So each paper on the phone names the requests that the form
 * he worked on knew of: one it does not name was sent since, and no clock is asked. After a
 * merge it can be an older one, sent for the other of the two customers: told as well, because
 * nothing here can say which was first.
 *
 * A paper that went with no answer, and that he has changed since, is still his work: when that
 * request is sent back, its form has the pages as he left them here, with the one he took off
 * gone and the one he took again in its place. So each paper also names the pages that went
 * with a Submit from this phone. A request with any other page in that paper was sent from his
 * other phone.
 *
 * Random stories were played over these functions to find what still slipped through (2026-12-20).
 */
import { parsePaperPagesCopy, type KeptPaper, type PaperPagesCopy } from './create-draft';
import {
  CREDIT_DOCUMENT_KINDS,
  MAX_PAGES_PER_DOCUMENT,
  type CreditDocumentKind,
} from './credit-documents';
import { deviceDraftExpired, paperPagesDraftKey } from './device-drafts';
import { renewedPaperIds, type RenewedPaper } from './renewed-papers';

/** Whose phone copies, of which customer. */
export type PaperCopiesOf = { userId: string; customerId: string };

/**
 * A renewed-papers request he has sent for this customer, whatever became of it: every page
 * that went with it, and which of its papers still wait for him (lib/returned-work.ts).
 */
export type SentPaperRequest = {
  id: string;
  papers: readonly RenewedPaper[];
  waitsFor: readonly CreditDocumentKind[];
  /** Its papers are with the approvers, or were approved: it did not come back, and no merge closed it. */
  stands: boolean;
};

/** The sent-back request on a form: the papers it still waits for, with the pages it still holds. */
export type ReturnedPapers = { id: string; papers: readonly RenewedPaper[] };

/** So many pages of one paper, to say in words. */
export type PagesOfPaper = { kind: CreditDocumentKind; pages: number };

/** Pages that are on another form: of the request that was sent back, or (null) the empty one. */
export type PagesOnOtherForm = PagesOfPaper & { returned: string | null };

export type OpenedPapers = {
  /** The papers of this form as he left them, where the form does not open with them like that. */
  papers: KeptPaper[];
  /** When that was last changed, the older of the two lists; null when nothing says so. */
  savedAt: number | null;
  /** Pages he never sent, of papers that went without them or were cleared: in no list any more. */
  left: PagesOfPaper[];
  /** New pages he took of a paper on another form. Sent from this one, the paper goes without them. */
  elsewhere: PagesOnOtherForm[];
  /**
   * New pages past their keep time, of any of the customer's lists, and when the oldest was last
   * changed. They are deleted now, so this is the one time he can be told. Null when there were none.
   */
  expired: { kinds: CreditDocumentKind[]; savedAt: number | null } | null;
  /**
   * The phone refused to read the lists, or to put them in order. They are still there, and
   * the form must not write them: it would take what it does not have for gone.
   */
  refused: boolean;
};

/** The customer's own list, beside the ids of the requests that have one. */
const OWN = 'new';

const keyOf = ({ userId, customerId }: PaperCopiesOf, list: string) =>
  paperPagesDraftKey(userId, customerId, list);

// Each of these throws where the browser refuses storage.
const readList = (of: PaperCopiesOf, list: string) =>
  parsePaperPagesCopy(window.localStorage.getItem(keyOf(of, list)));

/** Every list of this customer on this phone that can be read. */
function readLists(of: PaperCopiesOf): Map<string, PaperPagesCopy> {
  const prefix = keyOf(of, '');
  const lists = new Map<string, PaperPagesCopy>();
  for (const key of Object.keys(window.localStorage)) {
    if (!key.startsWith(prefix)) continue;
    const list = key.slice(prefix.length);
    const copy = readList(of, list);
    if (copy) lists.set(list, copy);
  }
  return lists;
}

/** A list with nothing in it goes. */
function writeList(of: PaperCopiesOf, list: string, { papers, savedAt }: PaperPagesCopy): void {
  if (papers.length === 0) window.localStorage.removeItem(keyOf(of, list));
  else window.localStorage.setItem(keyOf(of, list), JSON.stringify({ v: 1, savedAt, papers }));
}

const oldest = (a: number | null, savedAt: unknown): number | null =>
  typeof savedAt === 'number' && Number.isFinite(savedAt) ? Math.min(a ?? savedAt, savedAt) : a;

/** Of two lists that become one. An unknown age stays unknown, and the list is kept. */
const newest = (a: unknown, b: unknown): unknown =>
  typeof a === 'number' && typeof b === 'number' ? Math.max(a, b) : undefined;

/**
 * A customer that was merged into this one has no form any more, and what he took for it is
 * this one's now. A paper that he took for both waits there until this one's is off the list.
 * One of this customer's without work (tookOff) holds nothing up: the other takes its place.
 */
function bringMerged(from: PaperCopiesOf, of: PaperCopiesOf): void {
  for (const [list, copy] of readLists(from)) {
    const here = readList(of, list);
    const brought: KeptPaper[] = [];
    const waiting: KeptPaper[] = [];
    for (const p of copy.papers) {
      const mine = here?.papers.find((x) => x.kind === p.kind);
      if (mine && holdsWork(mine)) waiting.push(p);
      else brought.push({ ...p, tried: triedOf(mine, p) });
    }
    const staying = here?.papers.filter((x) => !brought.some((p) => p.kind === x.kind)) ?? [];
    writeList(of, list, {
      papers: [...staying, ...brought],
      savedAt: here ? newest(here.savedAt, copy.savedAt) : copy.savedAt,
    });
    writeList(from, list, { ...copy, papers: waiting });
  }
}

/**
 * Reads the phone's lists for the form that opens, and first puts them in order: what has
 * gone with a request is no unsent work any more, and a page left over from it is no paper.
 *
 * `requests` is what the page knew when it was drawn, and Back shows an old page. So a list
 * of a request it does not name is left alone: that one was sent since. `merged` are the
 * customers that were merged into this one.
 */
export function openPaperCopies(
  of: PaperCopiesOf,
  returned: ReturnedPapers | undefined,
  requests: readonly SentPaperRequest[],
  merged: readonly string[] = []
): OpenedPapers {
  const opened: OpenedPapers = {
    papers: [],
    savedAt: null,
    left: [],
    elsewhere: [],
    expired: null,
    refused: false,
  };
  const sent = new Set(requests.flatMap((r) => renewedPaperIds(r.papers)));
  const unsent = (p: KeptPaper) => p.ids.filter((id) => !sent.has(id));
  const wentWith = (r: SentPaperRequest | undefined, kind: CreditDocumentKind) =>
    r?.papers.find((p) => p.kind === kind)?.attachmentIds ?? [];
  // Its pages now, and those that went from here.
  const stood = (p: KeptPaper) => [...p.ids, ...(p.tried ?? [])];
  // The request that it went with, which was sent back and waits for it. If he corrected it on the
  // form of an older one, the pages of that one tell it too: he may have taken them all off here.
  const backWith = (p: KeptPaper, list: string) => {
    const older = requests.find((r) => r.id === list);
    const pages = [...stood(p), ...wentWith(older, p.kind)];
    return requests.find(
      (r) => r.waitsFor.includes(p.kind) && wentWith(r, p.kind).some((id) => pages.includes(id))
    );
  };
  // That paper has gone with a request that the form he worked on did not know of.
  const goneSince = (p: KeptPaper) =>
    requests.some(
      (r) => r.stands && r.papers.some((x) => x.kind === p.kind) && !p.knew?.includes(r.id)
    );

  let lists: Map<string, PaperPagesCopy>;
  try {
    const gone = merged.map((customerId): PaperCopiesOf => ({ ...of, customerId }));
    // Past their keep time: deleted, whichever of the customer's forms this is. And before a
    // list is joined to a younger one: it would be as young as that.
    for (const [whose, all] of [of, ...gone].map((x) => [x, readLists(x)] as const)) {
      for (const [list, { papers, savedAt }] of all) {
        if (!deviceDraftExpired(savedAt)) continue;
        window.localStorage.removeItem(keyOf(whose, list));
        const kinds = papers.filter((p) => unsent(p).length > 0).map((p) => p.kind);
        if (kinds.length === 0) continue;
        // With each list that goes: the phone may refuse the next one.
        const told = [...(opened.expired?.kinds ?? []), ...kinds];
        opened.expired = {
          kinds: CREDIT_DOCUMENT_KINDS.filter((kind) => told.includes(kind)),
          savedAt: oldest(opened.expired?.savedAt ?? null, savedAt),
        };
      }
    }
    for (const from of gone) bringMerged(from, of);
    lists = readLists(of);
  } catch {
    return { ...opened, refused: true };
  }

  const now = new Map<string, PaperPagesCopy>();
  const misplaced: Array<{ paper: KeptPaper; list: string; savedAt: unknown }> = [];
  for (const [list, { papers, savedAt }] of lists) {
    const request = requests.find((r) => r.id === list);
    const inPlace = (p: KeptPaper) =>
      request
        ? request.waitsFor.includes(p.kind)
        : list !== OWN || (unsent(p).length === p.ids.length && !goneSince(p) && !backWith(p, list));
    now.set(list, { papers: papers.filter(inPlace), savedAt });
    for (const paper of papers) if (!inPlace(paper)) misplaced.push({ paper, list, savedAt });
  }
  const left = new Map<string, CreditDocumentKind>();
  const gained = new Set<string>();
  for (const { paper, list, savedAt } of misplaced) {
    // It went, no answer came, and it stayed here. If it was sent back since, it is that
    // request's paper, with the pages as he has left them since. But if a page went that neither
    // stands on it nor went from here, he sent it from his other phone: then it is as it went, with
    // the new photos he has here. Without that page it would be a page short.
    const back = backWith(paper, list);
    const its = back && now.get(back.id);
    const went = wentWith(back, paper.kind);
    const asLeft = went.every((id) => stood(paper).includes(id));
    const whole: KeptPaper = {
      ...paper,
      // As that form opens: it waits for him.
      chosen: true,
      ids: asLeft ? paper.ids : [...went, ...unsent(paper)],
      // That Submit has its answer now.
      tried: undefined,
    };
    if (
      back &&
      changedFrom(back, whole) &&
      whole.ids.length <= MAX_PAGES_PER_DOCUMENT &&
      !its?.papers.some((p) => p.kind === paper.kind)
    ) {
      now.set(
        back.id,
        its
          ? { papers: [...its.papers, whole], savedAt: newest(its.savedAt, savedAt) }
          : { papers: [whole], savedAt }
      );
      gained.add(back.id);
    } else {
      for (const id of unsent(paper)) left.set(id, paper.kind);
      // One more that was never sent: the photo on its way when the phone dropped the page.
      if (paper.coming) left.set(`coming:${paper.kind}`, paper.kind);
    }
  }
  // One that is in a list as well is not left over.
  for (const { papers } of now.values()) for (const p of papers) for (const id of p.ids) left.delete(id);
  opened.left = CREDIT_DOCUMENT_KINDS.map((kind) => ({
    kind,
    pages: [...left.values()].filter((k) => k === kind).length,
  })).filter((p) => p.pages > 0);

  try {
    // Where a paper went to, before the list it leaves.
    for (const list of gained) writeList(of, list, now.get(list)!);
    for (const [list, copy] of now) {
      if (!gained.has(list) && copy.papers.length < lists.get(list)!.papers.length) {
        writeList(of, list, copy);
      }
    }
  } catch {
    // No room. They are put in order the next time.
    opened.refused = true;
  }

  // This form's: the request's papers from its own list, every other from the customer's.
  const ofRequest = new Set(returned?.papers.map((p) => p.kind));
  const held = new Set(renewedPaperIds(returned?.papers ?? []));
  const own = now.get(OWN);
  const its = returned && now.get(returned.id);
  for (const [copy, isWork] of [
    [its, (p: KeptPaper) => ofRequest.has(p.kind) && changedFrom(returned!, p)],
    [own, (p: KeptPaper) => !ofRequest.has(p.kind) && holdsWork(p)],
  ] as const) {
    const papers = (copy?.papers ?? [])
      // A page he sent that the request does not hold any more was deleted. The page says so.
      .map((p) => ({ ...p, ids: p.ids.filter((id) => held.has(id) || !sent.has(id)) }))
      .filter(isWork);
    if (papers.length === 0) continue;
    opened.savedAt = oldest(opened.savedAt, copy?.savedAt);
    opened.papers.push(...papers);
  }
  for (const [list, { papers }] of now) {
    const request = requests.find((r) => r.id === list);
    if (list !== OWN && !request) continue;
    for (const p of papers) {
      const here = list === (ofRequest.has(p.kind) ? returned?.id : OWN);
      const pages = unsent(p).length;
      if (!here && pages > 0) opened.elsewhere.push({ kind: p.kind, pages, returned: request?.id ?? null });
    }
  }
  return opened;
}

/** Whether a paper of the request is not as its form opens: chosen, with its pages. */
function changedFrom(returned: Pick<ReturnedPapers, 'papers'>, p: KeptPaper): boolean {
  const held = returned.papers.find((x) => x.kind === p.kind)?.attachmentIds ?? [];
  return !p.chosen || !!p.coming || p.ids.join() !== held.join();
}

/**
 * Whether a paper of the customer's own list is more than the empty form opens with. Not a tick
 * alone. It came back, without a page, for a paper that had gone meanwhile. Nor a photo that was
 * lost, once he has closed that paper: he has read it.
 */
const holdsWork = (p: KeptPaper): boolean => p.ids.length > 0 || (p.chosen && !!p.coming);

/**
 * Whether a page of it that went with a Submit from here is off it since. That Submit may have
 * arrived, and the page must not be there again when the request comes back. So such a paper is
 * kept for that alone, also when it is as the form opens.
 */
const tookOff = (p: KeptPaper): boolean => !!p.tried?.some((id) => !p.ids.includes(id));

/** The pages of a paper that went with a Submit from here: those its older entry names, and its own. */
function triedOf(older: KeptPaper | undefined, p: KeptPaper): string[] | undefined {
  const tried = [...(older?.tried ?? []), ...(p.tried ?? [])];
  return tried.length > 0 ? tried : undefined;
}

const sameWork = (a: KeptPaper, b: KeptPaper | undefined): boolean =>
  a.kind === b?.kind &&
  a.chosen === b.chosen &&
  !!a.coming === !!b.coming &&
  a.ids.join() === b.ids.join() &&
  a.tried?.join() === b.tried?.join();

/**
 * Keeps all four papers as the form has them now, where that is work or tookOff says so. Written
 * only when something changed, so opening it again does not make it younger. Throws when the
 * phone cannot keep it.
 */
export function keepPaperCopies(
  of: PaperCopiesOf,
  returned: ReturnedPapers | undefined,
  requests: readonly SentPaperRequest[],
  papers: readonly KeptPaper[]
): void {
  const write = (
    list: string,
    next: readonly KeptPaper[],
    isWork: (p: KeptPaper) => boolean
  ) => {
    const before = readList(of, list)?.papers ?? [];
    // This form opened with the list, so what that one said of the paper still holds.
    const was = (p: KeptPaper) => before.find((x) => x.kind === p.kind);
    const kept = next
      .map((p) => ({ ...p, tried: triedOf(was(p), p) }))
      .filter((p) => isWork(p) || tookOff(p));
    // As it will be read back, with no page twice.
    const after = parsePaperPagesCopy(JSON.stringify({ papers: kept }))?.papers ?? [];
    if (after.length === before.length && after.every((p, i) => sameWork(p, before[i]))) return;
    writeList(of, list, {
      papers: after.map((p) => ({
        knew: [...new Set([...(was(p)?.knew ?? []), ...requests.map((r) => r.id)])],
        ...p,
      })),
      savedAt: Date.now(),
    });
  };
  const ofRequest = (p: KeptPaper) => !!returned?.papers.some((x) => x.kind === p.kind);
  if (returned) write(returned.id, papers.filter(ofRequest), (p) => changedFrom(returned, p));
  write(
    OWN,
    [
      // What the customer's list has of the request's papers is not on this form, and stays.
      ...(readList(of, OWN)?.papers.filter(ofRequest) ?? []),
      // One without work is closed, as the empty form opens.
      ...papers
        .filter((p) => !ofRequest(p))
        .map((p) => (holdsWork(p) ? p : { ...p, chosen: false, coming: undefined })),
    ],
    holdsWork
  );
}

/**
 * These papers are with the approvers now: nothing of them is unsent any more, whichever
 * form he took it on. What he left out stays. A paper of the request on this form that he
 * left out is ticked again, as its form opens: it was only not for now.
 *
 * The list of a request this page does not name stays (openPaperCopies says why). Nothing
 * here said that he had photos there: the next form does.
 */
export function dropSentPapers(
  of: PaperCopiesOf,
  returned: ReturnedPapers | undefined,
  requests: readonly SentPaperRequest[],
  kinds: readonly CreditDocumentKind[]
): void {
  try {
    for (const [list, { papers, savedAt }] of readLists(of)) {
      if (list !== OWN && !requests.some((r) => r.id === list)) continue;
      const rest = papers.filter((p) => !kinds.includes(p.kind));
      writeList(of, list, {
        papers:
          returned && list === returned.id
            ? rest
                .map((p) => ({ ...p, chosen: true }))
                .filter((p) => changedFrom(returned, p) || tookOff(p))
            : rest,
        savedAt,
      });
    }
  } catch {
    /* what has gone is put in order when the form opens again */
  }
}

/**
 * Whether these papers are on the phone just as they were sent. He may have opened the form again
 * since: with nothing done there, nothing of them is unsent.
 */
export function keptAsSent(of: PaperCopiesOf, sent: readonly RenewedPaper[]): boolean {
  try {
    // In every list, whichever form he sent them from: dropSentPapers takes them out of all of them.
    const kept = [...readLists(of).values()].flatMap((list) => list.papers);
    return sent.every(({ kind, attachmentIds }) =>
      kept.every((p) => p.kind !== kind || (!p.coming && p.ids.join() === attachmentIds.join()))
    );
  } catch {
    return false;
  }
}

/** A sent-back request its sender clears: the papers it still waits for, and every page that went with it. */
export type ClearedPapers = PaperCopiesOf & {
  papers: readonly CreditDocumentKind[];
  pages: readonly string[];
};

/** Of the customer's list, what stays: not a paper he clears that went with that request and got no answer. */
const staysAfter =
  ({ papers, pages }: ClearedPapers) =>
  (p: KeptPaper) =>
    !papers.includes(p.kind) || ![...p.ids, ...(p.tried ?? [])].some((id) => pages.includes(id));

/** Whether this phone has photos of the customer's papers that stay when he clears the request. */
export function otherPhotosStay(cleared: ClearedPapers): boolean {
  try {
    const own = readList(cleared, OWN);
    if (!own || deviceDraftExpired(own.savedAt)) return false;
    const notSent = (id: string) => !cleared.pages.includes(id);
    return own.papers.some((p) => staysAfter(cleared)(p) && p.ids.some(notSent));
  } catch {
    return false;
  }
}

/**
 * He cleared that request: what this phone has of the papers it waits for goes. One that he
 * has sent again since can be in its list too, with a page he added after it had gone. That
 * one is the newer request's, and the next form that opens puts it there.
 */
export function clearPaperCopy(editId: string, cleared: ClearedPapers): void {
  try {
    const its = readList(cleared, editId);
    writeList(cleared, editId, {
      savedAt: its?.savedAt,
      papers: its?.papers.filter((p) => !cleared.papers.includes(p.kind)) ?? [],
    });
    const own = readList(cleared, OWN);
    if (own) writeList(cleared, OWN, { ...own, papers: own.papers.filter(staysAfter(cleared)) });
  } catch {
    /* a browser that refuses storage has nothing stored */
  }
}
