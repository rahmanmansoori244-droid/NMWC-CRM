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
  takenBefore,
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
const papersIn = (key: string) => stored(key)?.papers ?? null;

/** A request he sent: its pages by paper, and the papers that still wait for him. */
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
});
/** The form of a sent-back one, with the pages it still holds (all of them, if not said). */
const formOf = (r: SentPaperRequest, held?: string[]) => ({
  id: r.id,
  papers: r.papers
    .filter((p) => r.waitsFor.includes(p.kind))
    .map((p) => ({ ...p, attachmentIds: p.attachmentIds.filter((id) => !held || held.includes(id)) })),
});

/** An id as the server makes them, of something it got so many minutes ago. */
const idOf = (minutesAgo: number, name: string) =>
  `c${(NOW - minutesAgo * 60_000).toString(36)}${name.padStart(16, '0')}`;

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

  it('a request that moved with its customer, merged into this one: what he took for it comes along', () => {
    const under = (customerId: string) => paperPagesDraftKey('u1', customerId, 'e-back');
    put(under('c-gone'), [paper('ID_CARD', ['i1', 'i3'])], NOW - 3 * HOUR);
    // Not those: another person's on this phone, another request's, another customer's own.
    const others = [
      paperPagesDraftKey('u2', 'c-gone', 'e-back'),
      paperPagesDraftKey('u1', 'c-gone', 'not-e-back'),
      paperPagesDraftKey('u1', 'c-gone', null),
    ];
    for (const key of others) put(key, [paper('ID_CARD', ['x'])]);
    expect(openPaperCopies(me, formOf(back), [back])).toMatchObject({
      papers: [paper('ID_CARD', ['i1', 'i3'])],
      savedAt: NOW - 3 * HOUR,
    });
    expect(Object.keys(window.localStorage).sort()).toEqual([keyOf('e-back'), ...others].sort());
    // What its form has here already is not written over.
    put(under('c-gone'), [paper('ID_CARD', ['i1', 'old'])]);
    expect(openPaperCopies(me, formOf(back), [back]).papers).toEqual([paper('ID_CARD', ['i1', 'i3'])]);
    expect(papersIn(under('c-gone'))).toBeNull();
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
  it('what he had taken of it on the empty form before that is no paper any more; what he took since is', () => {
    const [before, other, went, since] = [idOf(60, 'b'), idOf(50, 'o'), idOf(40, 'w'), idOf(30, 's')];
    const again = sent(idOf(35, 'e'), { VAT_CERT: [went] });
    put(OWN, [paper('VAT_CERT', [before, other]), paper('TAX_CARD', [before.replace('b', 't')])]);
    expect(openPaperCopies(me, undefined, [again])).toMatchObject({
      papers: [paper('TAX_CARD', [before.replace('b', 't')])],
      left: [{ kind: 'VAT_CERT', pages: 2 }],
    });
    expect(papersIn(OWN)).toHaveLength(1);
    // Went on with the form after that: a new paper, as he left it.
    put(OWN, [paper('VAT_CERT', [before, since])]);
    expect(openPaperCopies(me, undefined, [again])).toMatchObject({
      papers: [paper('VAT_CERT', [before, since])],
      left: [],
    });
    // Nobody can tell the time of another kind of id: nothing is taken from him.
    put(OWN, [paper('VAT_CERT', ['a7'])]);
    expect(openPaperCopies(me, undefined, [again]).papers).toEqual([paper('VAT_CERT', ['a7'])]);
    expect([takenBefore(before, went), takenBefore(went, before), takenBefore(before, before)]).toEqual([
      true, false, false,
    ]);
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
    keepPaperCopies(me, undefined, [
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
        paper('ID_CARD', [], { coming: true }),
        paper('VAT_CERT', ['v1'], { chosen: false }),
        paper('TAX_CARD', ['t1']),
      ],
    });
    keepPaperCopies(me, undefined, [none('ID_CARD'), paper('MEMBERSHIP_CERT', []), none('TAX_CARD')]);
    expect(window.localStorage.length).toBe(0);
  });

  it('a request’s form: its papers under the request, where they are not as he sent them; the others with the customer', () => {
    keepPaperCopies(me, formOf(back), [...asSent, none('VAT_CERT')]);
    expect(window.localStorage.length).toBe(0);
    keepPaperCopies(me, formOf(back), [
      paper('ID_CARD', ['i1', 'i3']),
      paper('TAX_CARD', ['t1']),
      paper('VAT_CERT', ['v1']),
    ]);
    expect(papersIn(keyOf('e-back'))).toEqual([paper('ID_CARD', ['i1', 'i3'])]);
    expect(papersIn(OWN)).toEqual([paper('VAT_CERT', ['v1'])]);
    // Left out with no page: that is what he did, and not "as sent".
    keepPaperCopies(me, formOf(back), [none('ID_CARD'), paper('TAX_CARD', ['t1'], { chosen: false })]);
    expect(papersIn(keyOf('e-back'))).toEqual([none('ID_CARD'), paper('TAX_CARD', ['t1'], { chosen: false })]);
    keepPaperCopies(me, formOf(back), [paper('ID_CARD', ['i1', 'i2'], { coming: true }), paper('TAX_CARD', ['t1'])]);
    expect(papersIn(keyOf('e-back'))).toEqual([paper('ID_CARD', ['i1', 'i2'], { coming: true })]);
  });

  it('what the customer’s list has of the request’s papers is not on this form, and stays', () => {
    put(OWN, [paper('ID_CARD', ['n1', 'n2']), paper('VAT_CERT', ['v1'])]);
    keepPaperCopies(me, formOf(back), [...asSent, paper('VAT_CERT', ['v1', 'v2'])]);
    expect(papersIn(OWN)).toEqual([paper('ID_CARD', ['n1', 'n2']), paper('VAT_CERT', ['v1', 'v2'])]);
    keepPaperCopies(me, formOf(back), [...asSent, none('VAT_CERT')]);
    expect(papersIn(OWN)).toEqual([paper('ID_CARD', ['n1', 'n2'])]);
  });

  it('nothing changed: not a minute younger', () => {
    put(OWN, [paper('VAT_CERT', ['v1'])], NOW - DAY);
    put(keyOf('e-back'), [paper('ID_CARD', ['i1', 'i3'])], NOW - DAY);
    const form = [paper('ID_CARD', ['i1', 'i3']), paper('TAX_CARD', ['t1'])];
    keepPaperCopies(me, formOf(back), [...form, paper('VAT_CERT', ['v1'])]);
    expect([stored(OWN)!.savedAt, stored(keyOf('e-back'))!.savedAt]).toEqual([NOW - DAY, NOW - DAY]);
    // One list changed: the other keeps its age.
    keepPaperCopies(me, formOf(back), [...form, paper('VAT_CERT', ['v1', 'v2'])]);
    expect([stored(OWN)!.savedAt, stored(keyOf('e-back'))!.savedAt]).toEqual([NOW, NOW - DAY]);
  });

  it('a phone that cannot keep it says so to the form', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => keepPaperCopies(me, undefined, [paper('VAT_CERT', ['v1'])])).toThrow();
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
