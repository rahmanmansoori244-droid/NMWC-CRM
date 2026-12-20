/**
 * lib/paper-copies.ts (owner decisions 2026-12-19): the new pages of credit papers that a
 * phone keeps until they are sent. The second review of that day found photos lost, or a
 * page left over offered as a whole paper, whenever the request whose form he stood on came
 * to its end in another way than its own answer. So the customer has one list of new papers,
 * and a sent-back request one of the papers it still waits for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeptPaper } from '@/lib/create-draft';
import type { CreditDocumentKind } from '@/lib/credit-documents';
import {
  DEVICE_DRAFT_MAX_AGE_DAYS,
  paperPagesDraftKey,
  sweepExpiredDeviceDrafts,
} from '@/lib/device-drafts';
import {
  clearPaperCopy,
  dropSentPapers,
  keepPaperCopies,
  openPaperCopies,
  otherPhotosStay,
  type SentPaperRequest,
} from '@/lib/paper-copies';

const NOW = new Date('2026-12-19T16:00:00Z').getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const me = { userId: 'u1', customerId: 'c1' };

const OWN = paperPagesDraftKey('u1', 'c1', null);
const keyOf = (editId: string) => paperPagesDraftKey('u1', 'c1', editId);
const paper = (kind: CreditDocumentKind, ids: string[], over: Partial<KeptPaper> = {}): KeptPaper => ({
  kind,
  chosen: true,
  ids,
  ...over,
});
const put = (key: string, papers: KeptPaper[], savedAt: unknown = NOW - HOUR) =>
  window.localStorage.setItem(key, JSON.stringify({ v: 1, savedAt, papers }));
const stored = (key: string) => {
  const raw = window.localStorage.getItem(key);
  return raw === null ? null : (JSON.parse(raw) as { savedAt: number; papers: KeptPaper[] });
};
/** Its papers, without what the form knew of and what he took off. */
const papersIn = (key: string) =>
  stored(key)?.papers.map((p) => {
    delete p.knew;
    delete p.off;
    return p;
  }) ?? null;

/**
 * A request he sent: its pages by paper, and the papers that still wait for him. One that
 * waits for none is with the approvers, or approved.
 */
const sent = (
  id: string,
  pages: Partial<Record<CreditDocumentKind, string[]>>,
  waitsFor: CreditDocumentKind[] = []
): SentPaperRequest => ({
  id,
  papers: Object.entries(pages).map(([kind, attachmentIds]) => ({
    kind: kind as CreditDocumentKind,
    attachmentIds,
  })),
  waitsFor,
  stands: waitsFor.length === 0,
});
/** Sent back, and then sent again or cleared: it waits for nothing, and nothing of it was approved. */
const ended = (r: SentPaperRequest): SentPaperRequest => ({ ...r, waitsFor: [], stands: false });
/** The form of a sent-back one, with the pages it still holds (all of them, if not said). */
const formOf = (r: SentPaperRequest, held?: string[]) => ({
  id: r.id,
  papers: r.papers
    .filter((p) => r.waitsFor.includes(p.kind))
    .map((p) => ({ ...p, attachmentIds: p.attachmentIds.filter((id) => !held || held.includes(id)) })),
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('what a form opens with', () => {
  const back = sent('e-back', { ID_CARD: ['i1', 'i2'] }, ['ID_CARD']);

  it('nothing on the phone: nothing', () => {
    expect(openPaperCopies(me, undefined, [])).toEqual({
      papers: [],
      savedAt: null,
      left: [],
      elsewhere: [],
      expired: null,
      refused: false,
    });
  });

  it('a new paper is on every form of the customer; the papers of a request are on its own form only', () => {
    put(OWN, [paper('TAX_CARD', ['t1', 't2'])], NOW - 2 * HOUR);
    put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i3'])], NOW - HOUR);
    expect(openPaperCopies(me, undefined, [back])).toMatchObject({
      papers: [paper('TAX_CARD', ['t1', 't2'])],
      savedAt: NOW - 2 * HOUR,
      // The page he took again on its form: sent from here, the ID card goes without it.
      elsewhere: [{ kind: 'ID_CARD', pages: 1, returned: 'e-back' }],
    });
    // Both lists: the older age is the one to tell.
    expect(openPaperCopies(me, formOf(back), [back])).toMatchObject({
      papers: [paper('ID_CARD', ['i1', 'i3']), paper('TAX_CARD', ['t1', 't2'])],
      savedAt: NOW - 2 * HOUR,
      left: [],
      elsewhere: [],
    });
  });

  it('new pages of a paper the request waits for, taken on the empty form: not mixed in, and counted for him', () => {
    put(OWN, [paper('ID_CARD', ['n1', 'n2', 'n3']), paper('TAX_CARD', ['t1'])]);
    expect(openPaperCopies(me, formOf(back), [back])).toMatchObject({
      papers: [paper('TAX_CARD', ['t1'])],
      elsewhere: [{ kind: 'ID_CARD', pages: 3, returned: null }],
    });
    expect(papersIn(OWN)).toHaveLength(2);
  });

  it('of two that were sent back, what he took for one is named on the form of the other', () => {
    const other = sent('e-other', { TAX_CARD: ['t1'], VAT_CERT: ['v1'] }, ['TAX_CARD', 'VAT_CERT']);
    // Only a page he never sent can be lost: the VAT one he only left out.
    put(keyOf('e-other'), [paper('TAX_CARD', ['t1', 't2']), paper('VAT_CERT', ['v1'], { chosen: false })]);
    expect(openPaperCopies(me, formOf(back), [back, other])).toMatchObject({
      papers: [],
      elsewhere: [{ kind: 'TAX_CARD', pages: 1, returned: 'e-other' }],
    });
    expect(openPaperCopies(me, formOf(other), [back, other]).elsewhere).toEqual([]);
  });

  it('a page of the request that it does not hold any more is not put back; his own new one is', () => {
    put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i2', 'i3'])]);
    expect(openPaperCopies(me, formOf(back, ['i1']), [back]).papers).toEqual([
      paper('ID_CARD', ['i1', 'i3']),
    ]);
  });

  it('that a photo was still on its way', () => {
    put(OWN, [paper('VAT_CERT', [], { coming: true })]);
    expect(openPaperCopies(me, undefined, []).papers).toEqual([paper('VAT_CERT', [], { coming: true })]);
  });

  it('only his own, and of this customer', () => {
    for (const key of [paperPagesDraftKey('u2', 'c1', null), paperPagesDraftKey('u1', 'c2', null)]) {
      put(key, [paper('TAX_CARD', ['x'])]);
    }
    const before = JSON.stringify({ ...window.localStorage });
    expect(openPaperCopies(me, undefined, []).papers).toEqual([]);
    expect(JSON.stringify({ ...window.localStorage })).toBe(before);
  });

  it('a browser that refuses storage: nothing, and the form hears it', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    put(OWN, [paper('TAX_CARD', ['t1'])]);
    expect(openPaperCopies(me, undefined, [])).toMatchObject({ papers: [], refused: true });
  });

  it('of a customer merged into this one: what he took for its request, and of a new paper, is this one’s now', () => {
    const there = (list: string | null) => paperPagesDraftKey('u1', 'c-gone', list);
    put(there('e-back'), [paper('ID_CARD', ['i1', 'i3'])], NOW - 3 * HOUR);
    put(there(null), [paper('VAT_CERT', ['v1', 'v2'])], NOW - 2 * HOUR);
    put(OWN, [paper('MEMBERSHIP_CERT', ['m1'])]);
    // Not those: another person's on this phone, and a customer's that was not merged into it.
    const others = [
      paperPagesDraftKey('u2', 'c-gone', 'e-back'),
      paperPagesDraftKey('u2', 'c-gone', null),
      paperPagesDraftKey('u1', 'c2', null),
    ];
    for (const key of others) put(key, [paper('ID_CARD', ['x'])]);
    expect(openPaperCopies(me, formOf(back), [back], ['c-gone'])).toMatchObject({
      papers: [
        paper('ID_CARD', ['i1', 'i3']),
        paper('MEMBERSHIP_CERT', ['m1']),
        paper('VAT_CERT', ['v1', 'v2']),
      ],
      savedAt: NOW - 3 * HOUR,
    });
    expect(Object.keys(window.localStorage).sort()).toEqual([keyOf('e-back'), OWN, ...others].sort());
    // One list now, and as young as the younger of the two.
    expect(stored(OWN)!.savedAt).toBe(NOW - HOUR);
  });

  it('a paper he took for both: the other customer’s waits there, and is said when this one’s has gone', () => {
    const there = paperPagesDraftKey('u1', 'c-gone', null);
    put(there, [paper('VAT_CERT', ['x1', 'x2']), paper('TAX_CARD', ['t1'])]);
    put(OWN, [paper('VAT_CERT', ['v1'])]);
    expect(openPaperCopies(me, undefined, [], ['c-gone'])).toMatchObject({
      papers: [paper('VAT_CERT', ['v1']), paper('TAX_CARD', ['t1'])],
      left: [],
    });
    expect(papersIn(there)).toEqual([paper('VAT_CERT', ['x1', 'x2'])]);
    dropSentPapers(me, undefined, [], ['VAT_CERT']);
    expect(
      openPaperCopies(me, undefined, [sent('e1', { VAT_CERT: ['v1'] })], ['c-gone'])
    ).toMatchObject({
      papers: [paper('TAX_CARD', ['t1'])],
      left: [{ kind: 'VAT_CERT', pages: 2 }],
    });
    expect(papersIn(there)).toBeNull();
  });
});

// "No answer" leaves the paper on the phone, and the request arrived all the same.
describe('a paper that has gone with a request since', () => {
  const VAT = { VAT_CERT: ['v1', 'v2'] };

  it('whole: it is off the phone, with nothing to say', () => {
    put(OWN, [paper('VAT_CERT', ['v1', 'v2']), paper('TAX_CARD', ['t1'])]);
    expect(openPaperCopies(me, undefined, [sent('e1', VAT)])).toMatchObject({
      papers: [paper('TAX_CARD', ['t1'])],
      left: [],
    });
    expect(papersIn(OWN)).toEqual([paper('TAX_CARD', ['t1'])]);
  });

  it('a page he added after it: never offered as a paper, it would replace the whole one; it is counted for him', () => {
    put(OWN, [paper('VAT_CERT', ['v1', 'v2', 'v3'])]);
    expect(openPaperCopies(me, undefined, [sent('e1', VAT)])).toMatchObject({
      papers: [],
      left: [{ kind: 'VAT_CERT', pages: 1 }],
    });
    expect(window.localStorage.length).toBe(0);
    // Told once.
    expect(openPaperCopies(me, undefined, [sent('e1', VAT)]).left).toEqual([]);
  });

  it('sent back meanwhile: the paper is that request’s, with the page he added', () => {
    const back = sent('e1', VAT, ['VAT_CERT']);
    put(OWN, [paper('VAT_CERT', ['v1', 'v2', 'v3']), paper('TAX_CARD', ['t1'])], NOW - 3 * HOUR);
    expect(openPaperCopies(me, undefined, [back])).toMatchObject({
      papers: [paper('TAX_CARD', ['t1'])],
      left: [],
    });
    expect(papersIn(OWN)).toEqual([paper('TAX_CARD', ['t1'])]);
    expect(stored(keyOf('e1'))).toMatchObject({ savedAt: NOW - 3 * HOUR, papers: [paper('VAT_CERT', ['v1', 'v2', 'v3'])] });
    expect(openPaperCopies(me, formOf(back), [back])).toMatchObject({
      papers: [paper('VAT_CERT', ['v1', 'v2', 'v3']), paper('TAX_CARD', ['t1'])],
      elsewhere: [],
    });
  });

  it('sent again from the form of one that had come back, and that came back too: it follows', () => {
    const first = sent('e1', VAT);
    const second = sent('e2', { VAT_CERT: ['v1', 'v2b'] }, ['VAT_CERT']);
    put(keyOf('e1'), [paper('VAT_CERT', ['v1', 'v2b', 'v3'])]);
    expect(openPaperCopies(me, formOf(second), [first, second])).toMatchObject({
      papers: [paper('VAT_CERT', ['v1', 'v2b', 'v3'])],
      left: [],
    });
    expect(papersIn(keyOf('e1'))).toBeNull();
  });

  // He had begun to correct it here, and sent it again from his other phone: the page he took
  // there stood on no form of this phone, and the paper could have gone without it.
  it('sent again from his other phone, and sent back: every page that went is there, with the one he took here', () => {
    const first = sent('e1', VAT);
    const second = sent('e2', { VAT_CERT: ['v1', 'other'] }, ['VAT_CERT']);
    put(keyOf('e1'), [paper('VAT_CERT', ['v1', 'v3'])]);
    expect(openPaperCopies(me, formOf(second), [first, second])).toMatchObject({
      papers: [paper('VAT_CERT', ['v1', 'other', 'v3'])],
      left: [],
    });
    // He had taken a page off here, or closed the paper, and then sent it from there with that page:
    // it is as it went. With no photo of his own here, there is nothing to keep.
    window.localStorage.clear();
    const third = sent('e3', { VAT_CERT: ['v1', 'v2', 'other'] }, ['VAT_CERT']);
    const back = { ...first, waitsFor: ['VAT_CERT' as const], stands: false };
    keepPaperCopies(me, formOf(back), [back], [paper('VAT_CERT', ['v1'], { off: ['v2'], chosen: false })]);
    expect(openPaperCopies(me, formOf(third), [first, third])).toMatchObject({ papers: [], left: [] });
    expect(window.localStorage.length).toBe(0);
    keepPaperCopies(me, formOf(back), [back], [paper('VAT_CERT', ['v1', 'v3'], { off: ['v2'], chosen: false })]);
    expect(openPaperCopies(me, formOf(third), [first, third])).toMatchObject({
      papers: [paper('VAT_CERT', ['v1', 'v2', 'other', 'v3'])],
      left: [],
    });
    // Sent from there with no new page, it cannot be told from one that went from here.
    window.localStorage.clear();
    const same = sent('e4', VAT, ['VAT_CERT']);
    keepPaperCopies(me, formOf(back), [back], [paper('VAT_CERT', ['v1'], { off: ['v2'] })]);
    expect(openPaperCopies(me, formOf(same), [first, same])).toMatchObject({
      papers: [paper('VAT_CERT', ['v1'])],
      left: [],
    });
    // No room on the paper for one more: the pages that went stand, and the one he took is told.
    window.localStorage.clear();
    const full = sent('e2', { VAT_CERT: ['v1', 'o2', 'o3', 'o4'] }, ['VAT_CERT']);
    put(keyOf('e1'), [paper('VAT_CERT', ['v1', 'v3'])]);
    expect(openPaperCopies(me, formOf(full), [first, full])).toMatchObject({
      papers: [],
      left: [{ kind: 'VAT_CERT', pages: 1 }],
    });
    expect(window.localStorage.length).toBe(0);
  });

  // With no answer he does not know that it went, and corrects it where it stands.
  it('corrected here after it had gone, and sent back: it is as he left it, and no page he took off is there again', () => {
    const back = sent('e1', VAT, ['VAT_CERT']);
    const left = (...steps: string[][]) => {
      window.localStorage.clear();
      let [on, off]: string[][] = [[], []];
      for (const ids of [['v1', 'v2'], ...steps]) {
        // As the form says it.
        off = [...off!, ...on!].filter((id) => !ids.includes(id));
        on = ids;
        keepPaperCopies(me, undefined, [], [paper('VAT_CERT', ids, { off })]);
      }
      const opened = openPaperCopies(me, formOf(back), [back]);
      expect(opened).toMatchObject({ left: [], elsewhere: [] });
      return opened.papers.map((p) => p.ids);
    };
    // The second page taken again, and the first; one taken off; one more; a retake taken again.
    expect(left(['v1', 'v3'])).toEqual([['v1', 'v3']]);
    expect(left(['v3', 'v2'])).toEqual([['v3', 'v2']]);
    expect(left(['v1'])).toEqual([['v1']]);
    expect(left(['v1', 'v2', 'v3'])).toEqual([['v1', 'v2', 'v3']]);
    expect(left(['v1', 'v3'], ['v1', 'v4'])).toEqual([['v1', 'v4']]);
  });

  it('each page that went taken again on the request’s form: the form of the newer one has what he took', () => {
    const first = sent('e1', VAT);
    const bad = sent('e2', { VAT_CERT: ['bad'] }, ['VAT_CERT']);
    put(keyOf('e1'), [paper('VAT_CERT', ['good'], { off: ['v1', 'v2', 'bad'] })]);
    expect(openPaperCopies(me, formOf(bad), [first, bad])).toMatchObject({
      papers: [paper('VAT_CERT', ['good'])],
      left: [],
    });
    // Closed here, with no page left on it: there is nothing of his to bring, and it is as it went.
    for (const pages of [['v1', 'v2'], ['v1', 'o2']]) {
      const other = sent('e2', { VAT_CERT: pages }, ['VAT_CERT']);
      window.localStorage.clear();
      put(keyOf('e1'), [paper('VAT_CERT', [], { chosen: false, off: ['v1', 'v2'] })]);
      expect(openPaperCopies(me, formOf(other), [first, other])).toMatchObject({ papers: [], left: [] });
      expect(window.localStorage.length).toBe(0);
    }
  });

  it('what that request’s form has already stays as it is there', () => {
    const back = sent('e1', VAT, ['VAT_CERT']);
    put(OWN, [paper('VAT_CERT', ['v1', 'v2', 'v3', 'v4'])]);
    put(keyOf('e1'), [paper('VAT_CERT', ['v1', 'v3'])]);
    expect(openPaperCopies(me, formOf(back), [back])).toMatchObject({
      papers: [paper('VAT_CERT', ['v1', 'v3'])],
      // v3 is in both: not left over.
      left: [{ kind: 'VAT_CERT', pages: 1 }],
    });
  });

  it('no room on the phone for the move: it stays where it was, the form has it, and hears that it must not write', () => {
    const back = sent('e1', VAT, ['VAT_CERT']);
    put(OWN, [paper('VAT_CERT', ['v1', 'v2', 'v3'])]);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(openPaperCopies(me, formOf(back), [back])).toMatchObject({
      papers: [paper('VAT_CERT', ['v1', 'v2', 'v3'])],
      refused: true,
    });
    expect(papersIn(OWN)).toEqual([paper('VAT_CERT', ['v1', 'v2', 'v3'])]);
  });

  // Another form of his sent it and got no answer, or he sent it from his other phone.
  it('what he had of it on a form that did not know of that is no paper any more; what he takes on one that does is', () => {
    const old = sent('e-old', { VAT_CERT: ['o1'] });
    const went = sent('e-went', { VAT_CERT: ['w1', 'w2'] });
    keepPaperCopies(me, undefined, [old], [paper('VAT_CERT', ['n1']), paper('TAX_CARD', ['t1'])]);
    // Of the one it knew: a newer paper, as he left it.
    expect(openPaperCopies(me, undefined, [old]).papers).toMatchObject([
      paper('VAT_CERT', ['n1']),
      paper('TAX_CARD', ['t1']),
    ]);
    expect(openPaperCopies(me, undefined, [went, old])).toMatchObject({
      papers: [paper('TAX_CARD', ['t1'])],
      left: [{ kind: 'VAT_CERT', pages: 1 }],
    });
    expect(papersIn(OWN)).toEqual([paper('TAX_CARD', ['t1'])]);
    keepPaperCopies(me, undefined, [went, old], [paper('VAT_CERT', ['n2']), paper('TAX_CARD', ['t1'])]);
    expect(openPaperCopies(me, undefined, [went, old])).toMatchObject({
      papers: [paper('VAT_CERT', ['n2']), paper('TAX_CARD', ['t1'])],
      left: [],
    });
  });

  it('nor is what he took anew on the page that had sent it and got no answer, while the paper stands', () => {
    // Both photos off, and the first one taken again: newer than the request, and half a paper.
    keepPaperCopies(me, undefined, [], [paper('VAT_CERT', ['v1', 'v2'])]);
    keepPaperCopies(me, undefined, [], [paper('VAT_CERT', [])]);
    keepPaperCopies(me, undefined, [], [paper('VAT_CERT', ['n1'])]);
    const before = { ...window.localStorage };
    expect(openPaperCopies(me, undefined, [sent('e1', VAT)])).toMatchObject({
      papers: [],
      left: [{ kind: 'VAT_CERT', pages: 1 }],
    });
    // Sent back: nothing was approved. It is his new paper, and the request's form names it.
    Object.assign(window.localStorage, before);
    const back = sent('e1', VAT, ['VAT_CERT']);
    expect(openPaperCopies(me, undefined, [back])).toMatchObject({
      papers: [paper('VAT_CERT', ['n1'])],
      left: [],
    });
    expect(openPaperCopies(me, formOf(back), [back])).toMatchObject({
      papers: [],
      elsewhere: [{ kind: 'VAT_CERT', pages: 1, returned: null }],
    });
    // Cleared: that says his other photos stay, and they do.
    expect(openPaperCopies(me, undefined, [ended(back)]).papers).toMatchObject([paper('VAT_CERT', ['n1'])]);
  });

  it('each paper by the last form he worked on it on: an old page (Back) makes no other paper old', () => {
    const tax = sent('e-tax', { TAX_CARD: ['t1'] });
    const vat = sent('e-vat', VAT);
    // Both are on file, and he begins another tax card.
    keepPaperCopies(me, undefined, [tax, vat], [paper('TAX_CARD', ['n1'])]);
    // Back to a page that knew of neither: it opens with that card. He goes on, and adds a VAT page.
    keepPaperCopies(me, undefined, [], [paper('VAT_CERT', ['w1']), paper('TAX_CARD', ['n1', 'n2'])]);
    expect(openPaperCopies(me, undefined, [tax, vat])).toMatchObject({
      papers: [paper('TAX_CARD', ['n1', 'n2'])],
      left: [{ kind: 'VAT_CERT', pages: 1 }],
    });
  });

  it('what is not on the form is not its to judge: that list keeps what it knew', () => {
    const back = sent('e-back', VAT, ['VAT_CERT']);
    const went = sent('e-went', { VAT_CERT: ['w1'] });
    keepPaperCopies(me, undefined, [back], [paper('VAT_CERT', ['n1'])]);
    // The request's form, loaded later in another tab, writes the customer's list for its tax card.
    keepPaperCopies(me, formOf(back), [back, went], [paper('VAT_CERT', ['v1', 'v2']), paper('TAX_CARD', ['t1'])]);
    expect(openPaperCopies(me, undefined, [ended(back), went])).toMatchObject({
      papers: [paper('TAX_CARD', ['t1'])],
      left: [{ kind: 'VAT_CERT', pages: 1 }],
    });
  });

  it('a photo of it was on its way when the phone dropped the page: one more that was not sent', () => {
    put(OWN, [paper('VAT_CERT', ['v1', 'v2'], { coming: true })]);
    expect(openPaperCopies(me, undefined, [sent('e1', VAT)])).toMatchObject({
      papers: [],
      left: [{ kind: 'VAT_CERT', pages: 1 }],
    });
    // Sent back: its own form says it, beside the paper.
    put(OWN, [paper('VAT_CERT', ['v1', 'v2'], { coming: true })]);
    const back = sent('e1', VAT, ['VAT_CERT']);
    expect(openPaperCopies(me, formOf(back), [back])).toMatchObject({
      papers: [paper('VAT_CERT', ['v1', 'v2'], { coming: true })],
      left: [],
    });
  });

  it('two lists that become one have the age of the younger', () => {
    const back = sent('e1', { ...VAT, TAX_CARD: ['t1'] }, ['VAT_CERT', 'TAX_CARD']);
    put(OWN, [paper('VAT_CERT', ['v1', 'v2', 'v3'])], NOW - 6 * DAY);
    put(keyOf('e1'), [paper('TAX_CARD', ['t2'])], NOW - HOUR);
    openPaperCopies(me, undefined, [back]);
    expect(stored(keyOf('e1'))!.savedAt).toBe(NOW - HOUR);
    expect(papersIn(keyOf('e1'))).toHaveLength(2);
    // Unknown: kept.
    window.localStorage.clear();
    put(OWN, [paper('VAT_CERT', ['v1', 'v2', 'v3'])], null);
    put(keyOf('e1'), [paper('TAX_CARD', ['t2'])], NOW - HOUR);
    openPaperCopies(me, undefined, [back]);
    expect(stored(keyOf('e1'))!.savedAt).toBeUndefined();
    expect(openPaperCopies(me, formOf(back), [back]).papers).toHaveLength(2);
  });
});

describe('the list of a request that does not wait for a paper any more', () => {
  it('sent again or cleared from somewhere else: the page he had taken for it is counted, not offered', () => {
    const answered = sent('e-back', { ID_CARD: ['i1', 'i2'], TAX_CARD: ['t1'] });
    const again = sent('e-new', { ID_CARD: ['n1'] });
    put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i3']), paper('TAX_CARD', ['t1'])]);
    expect(openPaperCopies(me, undefined, [answered, again])).toMatchObject({
      papers: [],
      left: [{ kind: 'ID_CARD', pages: 1 }],
    });
    expect(window.localStorage.length).toBe(0);
  });

  it('one of its two papers: that one goes, the other stays', () => {
    const back = sent('e-back', { ID_CARD: ['i1'], TAX_CARD: ['t1'] }, ['ID_CARD']);
    const again = sent('e-new', { TAX_CARD: ['t1'] });
    put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i3']), paper('TAX_CARD', ['t1'])]);
    expect(openPaperCopies(me, formOf(back), [back, again])).toMatchObject({
      papers: [paper('ID_CARD', ['i1', 'i3'])],
      left: [],
    });
    expect(papersIn(keyOf('e-back'))).toEqual([paper('ID_CARD', ['i1', 'i3'])]);
  });

  // Back shows the page as it was first loaded.
  it('a request the page does not know of keeps its list: it was sent since', () => {
    put(keyOf('e-since'), [paper('ID_CARD', ['i1', 'i3'])]);
    expect(openPaperCopies(me, undefined, [])).toMatchObject({ papers: [], left: [], elsewhere: [] });
    expect(papersIn(keyOf('e-since'))).toEqual([paper('ID_CARD', ['i1', 'i3'])]);
  });
});

describe('past the keep time', () => {
  const old = NOW - (DEVICE_DRAFT_MAX_AGE_DAYS + 1) * DAY;

  it('is not put back: it leaves the phone, and he is told what and since when', () => {
    put(OWN, [paper('TAX_CARD', ['t1']), paper('ID_CARD', ['i1'], { chosen: false })], old);
    expect(openPaperCopies(me, undefined, [])).toMatchObject({
      papers: [],
      expired: { kinds: ['ID_CARD', 'TAX_CARD'], savedAt: old },
    });
    expect(window.localStorage.length).toBe(0);
    // Said once.
    expect(openPaperCopies(me, undefined, []).expired).toBeNull();
  });

  it('one list past it, the other not', () => {
    const back = sent('e-back', { ID_CARD: ['i1'] }, ['ID_CARD']);
    put(OWN, [paper('TAX_CARD', ['t1'])], old);
    put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i3'])]);
    expect(openPaperCopies(me, formOf(back), [back])).toMatchObject({
      papers: [paper('ID_CARD', ['i1', 'i3'])],
      expired: { kinds: ['TAX_CARD'], savedAt: old },
    });
    expect(papersIn(keyOf('e-back'))).not.toBeNull();
  });

  // Each form told of its own list only, and swept the others away with the rest of the
  // phone's old copies: whichever form he opened first decided whether he heard of it.
  it('whichever of the customer’s forms he opens first: he is told of every list', () => {
    const back = sent('e-back', { ID_CARD: ['i1'], VAT_CERT: ['v1'] }, ['ID_CARD', 'VAT_CERT']);
    const opens = [
      { form: undefined, own: old, its: old - DAY },
      { form: formOf(back), own: old - DAY, its: old },
    ];
    for (const { form, own, its } of opens) {
      put(OWN, [paper('TAX_CARD', ['t1'])], own);
      put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i3'])], its);
      // Of two ages the older one is told.
      expect(openPaperCopies(me, form, [back]), form?.id).toMatchObject({
        papers: [],
        elsewhere: [],
        expired: { kinds: ['ID_CARD', 'TAX_CARD'], savedAt: old - DAY },
      });
      expect(window.localStorage.length).toBe(0);
    }
  });

  it('so does what he took for a customer that was merged into this one: it is not as young as this one’s list', () => {
    const there = (list: string | null) => paperPagesDraftKey('u1', 'c-gone', list);
    const opens = () => openPaperCopies(me, undefined, [], ['c-gone']);
    put(there(null), [paper('VAT_CERT', ['v1'])], old);
    put(OWN, [paper('TAX_CARD', ['t1'])]);
    expect(opens()).toMatchObject({
      papers: [paper('TAX_CARD', ['t1'])],
      expired: { kinds: ['VAT_CERT'], savedAt: old },
    });
    expect(Object.keys(window.localStorage)).toEqual([OWN]);
    // Said also when the phone has no room for the younger ones.
    put(there(null), [paper('VAT_CERT', ['v1'])], old);
    put(there('e-back'), [paper('ID_CARD', ['i1'])]);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(opens()).toMatchObject({ papers: [], expired: { kinds: ['VAT_CERT'] }, refused: true });
    expect(Object.keys(window.localStorage).sort()).toEqual([OWN, there('e-back')].sort());
  });

  // Each call to the phone's storage refused in turn, while lists are deleted and joined.
  it('a phone that refuses one call meanwhile: no photo goes without a word', () => {
    const there = (customerId: string) => paperPagesDraftKey('u1', customerId, null);
    const opens = () => openPaperCopies(me, undefined, [], ['c-gone', 'c-two']);
    const real = { ...Object.getOwnPropertyDescriptors(Storage.prototype) };
    for (let refused = 1, calls = 1; calls >= refused; refused += 1) {
      window.localStorage.clear();
      put(there('c-gone'), [paper('TAX_CARD', ['t1'])], old);
      put(keyOf('e-old'), [paper('MEMBERSHIP_CERT', ['m1'])], old);
      put(there('c-two'), [paper('ID_CARD', ['i1'])]);
      put(OWN, [paper('VAT_CERT', ['v1'])]);
      calls = 0;
      for (const name of ['getItem', 'setItem', 'removeItem'] as const) {
        vi.spyOn(Storage.prototype, name).mockImplementation(function (this: Storage, ...args: string[]) {
          calls += 1;
          if (calls === refused) throw new Error('SecurityError');
          return (real[name].value as (...a: string[]) => never).apply(this, args);
        });
      }
      const first = opens();
      vi.restoreAllMocks();
      const next = opens();
      const told = [first, next].flatMap((o) => o.expired?.kinds ?? []);
      expect(told.sort(), `call ${refused}`).toEqual(['MEMBERSHIP_CERT', 'TAX_CARD']);
      expect(next.papers.flatMap((p) => p.ids).sort(), `call ${refused}`).toEqual(['i1', 'v1']);
    }
  });

  it('another form of the app, opened before, leaves them for this one to tell', () => {
    put(OWN, [paper('TAX_CARD', ['t1'])], old);
    expect(sweepExpiredDeviceDrafts('u1')).toBe(0);
    expect(openPaperCopies(me, undefined, []).expired).toEqual({ kinds: ['TAX_CARD'], savedAt: old });
  });

  it('nothing to say of a paper he only ticked, or of pages that were sent', () => {
    put(OWN, [paper('TAX_CARD', []), paper('VAT_CERT', ['v1'])], old);
    expect(openPaperCopies(me, undefined, [sent('e1', { VAT_CERT: ['v1'] })])).toMatchObject({
      papers: [],
      expired: null,
      left: [],
    });
    expect(window.localStorage.length).toBe(0);
  });
});

describe('keeping what is on the form', () => {
  const back = sent('e-back', { ID_CARD: ['i1', 'i2'], TAX_CARD: ['t1'] }, ['ID_CARD', 'TAX_CARD']);
  const asSent = [paper('ID_CARD', ['i1', 'i2']), paper('TAX_CARD', ['t1'])];
  const none = (kind: CreditDocumentKind) => paper(kind, [], { chosen: false });

  it('the empty form: each paper with a page, or with a photo on its way; with none the list goes', () => {
    keepPaperCopies(me, undefined, [], [
      paper('ID_CARD', [], { coming: true }),
      // Only ticked.
      paper('MEMBERSHIP_CERT', []),
      paper('VAT_CERT', ['v1'], { chosen: false }),
      paper('TAX_CARD', ['t1']),
    ]);
    expect(stored(OWN)).toEqual({
      v: 1,
      savedAt: NOW,
      papers: [
        paper('ID_CARD', [], { coming: true, knew: [] }),
        paper('VAT_CERT', ['v1'], { chosen: false, knew: [] }),
        paper('TAX_CARD', ['t1'], { knew: [] }),
      ],
    });
    // Closed again, also the one whose photo was lost: the next form has nothing to restore.
    keepPaperCopies(me, undefined, [], [
      paper('ID_CARD', [], { chosen: false, coming: true }),
      paper('MEMBERSHIP_CERT', []),
      none('TAX_CARD'),
    ]);
    expect(window.localStorage.length).toBe(0);
  });

  it('a request’s form: its papers under the request, where they are not as he sent them; the others with the customer', () => {
    keepPaperCopies(me, formOf(back), [back], [...asSent, none('VAT_CERT')]);
    expect(window.localStorage.length).toBe(0);
    keepPaperCopies(me, formOf(back), [back], [
      paper('ID_CARD', ['i1', 'i3']),
      paper('TAX_CARD', ['t1']),
      paper('VAT_CERT', ['v1']),
    ]);
    expect(papersIn(keyOf('e-back'))).toEqual([paper('ID_CARD', ['i1', 'i3'])]);
    expect(papersIn(OWN)).toEqual([paper('VAT_CERT', ['v1'])]);
    // Left out with no page: that is what he did, and not "as sent".
    keepPaperCopies(me, formOf(back), [back], [none('ID_CARD'), paper('TAX_CARD', ['t1'], { chosen: false })]);
    expect(papersIn(keyOf('e-back'))).toEqual([none('ID_CARD'), paper('TAX_CARD', ['t1'], { chosen: false })]);
    keepPaperCopies(me, formOf(back), [back], [paper('ID_CARD', ['i1', 'i2'], { coming: true }), paper('TAX_CARD', ['t1'])]);
    expect(papersIn(keyOf('e-back'))).toEqual([paper('ID_CARD', ['i1', 'i2'], { coming: true })]);
  });

  it('what the customer’s list has of the request’s papers is not on this form, and stays', () => {
    put(OWN, [paper('ID_CARD', ['n1', 'n2']), paper('VAT_CERT', ['v1'])]);
    keepPaperCopies(me, formOf(back), [back], [...asSent, paper('VAT_CERT', ['v1', 'v2'])]);
    expect(papersIn(OWN)).toEqual([paper('ID_CARD', ['n1', 'n2']), paper('VAT_CERT', ['v1', 'v2'])]);
    keepPaperCopies(me, formOf(back), [back], [...asSent, none('VAT_CERT')]);
    expect(papersIn(OWN)).toEqual([paper('ID_CARD', ['n1', 'n2'])]);
  });

  it('the pages he took off it: those the list named before as well, and not one that is on it again', () => {
    put(OWN, [paper('VAT_CERT', ['v1'], { off: ['v0'] })]);
    keepPaperCopies(me, undefined, [], [paper('VAT_CERT', ['v2'], { off: ['v1'] })]);
    expect(stored(OWN)!.papers).toEqual([paper('VAT_CERT', ['v2'], { knew: [], off: ['v0', 'v1'] })]);
    keepPaperCopies(me, undefined, [], [paper('VAT_CERT', ['v2', 'v0'], { off: ['v1'] })]);
    expect(stored(OWN)!.papers).toEqual([paper('VAT_CERT', ['v2', 'v0'], { knew: [], off: ['v1'] })]);
  });

  it('nothing changed: not a minute younger', () => {
    put(OWN, [paper('VAT_CERT', ['v1'])], NOW - DAY);
    put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i3'])], NOW - DAY);
    const form = [paper('ID_CARD', ['i1', 'i3']), paper('TAX_CARD', ['t1'])];
    keepPaperCopies(me, formOf(back), [back], [...form, paper('VAT_CERT', ['v1'])]);
    expect([stored(OWN)!.savedAt, stored(keyOf('e-back'))!.savedAt]).toEqual([NOW - DAY, NOW - DAY]);
    // One list changed: the other keeps its age.
    keepPaperCopies(me, formOf(back), [back], [...form, paper('VAT_CERT', ['v1', 'v2'])]);
    expect([stored(OWN)!.savedAt, stored(keyOf('e-back'))!.savedAt]).toEqual([NOW, NOW - DAY]);
    // A page taken again is a change too, with as many pages as before.
    keepPaperCopies(me, formOf(back), [back], [...form, paper('VAT_CERT', ['v1', 'v3'])]);
    expect(papersIn(OWN)).toEqual([paper('VAT_CERT', ['v1', 'v3'])]);
  });

  it('a phone that cannot keep it says so to the form', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => keepPaperCopies(me, undefined, [], [paper('VAT_CERT', ['v1'])])).toThrow();
  });
});

describe('when papers have been sent', () => {
  const back = sent('e-back', { ID_CARD: ['i1', 'i2'], TAX_CARD: ['t1'] }, ['ID_CARD', 'TAX_CARD']);

  it('they go from every list; new pages of a paper he left out stay', () => {
    put(OWN, [paper('TAX_CARD', ['old']), paper('VAT_CERT', ['v1'], { chosen: false })], NOW - DAY);
    put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i3'], { chosen: false }), paper('TAX_CARD', ['t2'])], NOW - DAY);
    put(keyOf('e-other'), [paper('TAX_CARD', ['t8', 't9'])]);
    put(keyOf('e-since'), [paper('TAX_CARD', ['t8', 't9'])]);
    dropSentPapers(me, formOf(back), [back, sent('e-other', { TAX_CARD: ['t8'] }, ['TAX_CARD'])], ['TAX_CARD']);
    expect(stored(OWN)).toMatchObject({ savedAt: NOW - DAY, papers: [paper('VAT_CERT', ['v1'], { chosen: false })] });
    // It still waits for him, and its form opens ready with the page he took again.
    expect(stored(keyOf('e-back'))).toMatchObject({ savedAt: NOW - DAY, papers: [paper('ID_CARD', ['i1', 'i3'])] });
    expect(papersIn(keyOf('e-other'))).toBeNull();
    // Sent back since this page was drawn (Back): nothing on it said that he has photos there.
    expect(papersIn(keyOf('e-since'))).toEqual([paper('TAX_CARD', ['t8', 't9'])]);
  });

  it('a paper he only left out leaves nothing behind: Sign out would call it an unsent form', () => {
    put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i2'], { chosen: false })]);
    dropSentPapers(me, formOf(back), [back], ['TAX_CARD']);
    expect(window.localStorage.length).toBe(0);
  });

  it('a browser that refuses storage has nothing to drop', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    put(OWN, [paper('TAX_CARD', ['t1'])]);
    expect(() => dropSentPapers(me, undefined, [], ['TAX_CARD'])).not.toThrow();
  });
});

describe('when he clears a sent-back request', () => {
  const cleared = { ...me, papers: ['ID_CARD'] as const, pages: ['i1', 'i2'] };

  it('what he took for it goes, and new pages of another paper stay', () => {
    put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i3'])]);
    put(keyOf('e-other'), [paper('VAT_CERT', ['x'])]);
    put(OWN, [paper('TAX_CARD', ['t1'], { chosen: false }), paper('MEMBERSHIP_CERT', ['m1'])], NOW - DAY);
    expect(otherPhotosStay(cleared)).toBe(true);
    clearPaperCopy('e-back', cleared);
    expect(papersIn(keyOf('e-back'))).toBeNull();
    expect(stored(OWN)).toMatchObject({
      savedAt: NOW - DAY,
      papers: [paper('MEMBERSHIP_CERT', ['m1']), paper('TAX_CARD', ['t1'], { chosen: false })],
    });
    expect(papersIn(keyOf('e-other'))).not.toBeNull();
  });

  it('a paper of it that he has sent again since is not cleared with it: the page he added goes on to the newer request', () => {
    // The ID card went again with no answer, he added its back side, and it came back too.
    const older = sent('e-back', { ID_CARD: ['i1', 'i2'], TAX_CARD: ['t1'] });
    const newer = sent('e-new', { ID_CARD: ['i1'] }, ['ID_CARD']);
    put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i3']), paper('TAX_CARD', ['t1', 't2'])], NOW - DAY);
    clearPaperCopy('e-back', { ...me, papers: ['TAX_CARD'], pages: ['i1', 'i2', 't1'] });
    expect(stored(keyOf('e-back'))).toMatchObject({ savedAt: NOW - DAY, papers: [paper('ID_CARD', ['i1', 'i3'])] });
    expect(openPaperCopies(me, formOf(newer), [older, newer])).toMatchObject({
      papers: [paper('ID_CARD', ['i1', 'i3'])],
      left: [],
    });
    expect(papersIn(keyOf('e-back'))).toBeNull();
  });

  it('so do new pages of the same paper, taken on the empty form', () => {
    put(OWN, [paper('ID_CARD', ['n1'])]);
    expect(otherPhotosStay(cleared)).toBe(true);
    clearPaperCopy('e-back', cleared);
    expect(papersIn(OWN)).toEqual([paper('ID_CARD', ['n1'])]);
  });

  it('a paper that went with it and got no answer is the request’s, not one that stays', () => {
    const camera = paper('MEMBERSHIP_CERT', [], { coming: true });
    put(OWN, [paper('ID_CARD', ['i1', 'i2', 'i3']), camera]);
    expect(otherPhotosStay(cleared)).toBe(false);
    clearPaperCopy('e-back', cleared);
    expect(papersIn(OWN)).toEqual([camera]);
  });

  it('only the papers it names: the page he added to another one that went with it stays, and is said', () => {
    // Two papers went together with no answer. The VAT certificate went again from his other phone.
    put(OWN, [paper('VAT_CERT', ['v1', 'v2'])]);
    const tax = { ...me, papers: ['TAX_CARD'] as const, pages: ['v1', 't1'] };
    expect(otherPhotosStay(tax)).toBe(true);
    clearPaperCopy('e-back', tax);
    expect(papersIn(OWN)).toEqual([paper('VAT_CERT', ['v1', 'v2'])]);
    expect(openPaperCopies(me, undefined, [sent('e-back', { VAT_CERT: ['v1'], TAX_CARD: ['t1'] })]).left).toEqual([
      { kind: 'VAT_CERT', pages: 1 },
    ]);
  });

  it('past their keep time, they do not stay; nor on a browser that refuses storage', () => {
    put(OWN, [paper('TAX_CARD', ['t1'])], NOW - 8 * DAY);
    expect(otherPhotosStay(cleared)).toBe(false);
    put(OWN, [paper('TAX_CARD', ['t1'])]);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(otherPhotosStay(cleared)).toBe(false);
    expect(() => clearPaperCopy('e-back', cleared)).not.toThrow();
  });
});
