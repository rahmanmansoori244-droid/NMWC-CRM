/**
 * lib/old-work.ts: unsent work past its seven days leaves the phone, and he is told whose it
 * was. Until now each form deleted the old copies of every other customer as it opened, and
 * said nothing.
 *
 * The words of each kind of copy, the copies that are not worth a word, and that the same
 * copies go as before. Where he reads it: old-work-pages.test.tsx and sign-out-drafts.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A fault in the code that reads a copy, for the one test that asks for it. */
const h = vi.hoisted(() => ({ faulty: false }));
vi.mock('@/lib/enrichment-draft', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/enrichment-draft')>();
  return { ...real, draftChangedPaths: failing(real.draftChangedPaths) };
});
vi.mock('@/lib/create-draft', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/create-draft')>();
  return {
    ...real,
    createCopyHoldsWork: failing(real.createCopyHoldsWork),
    parseCreateCopy: failing(real.parseCreateCopy),
    parsePaperPagesCopy: failing(real.parsePaperPagesCopy),
  };
});
function failing<A extends unknown[], R>(real: (...args: A) => R) {
  return (...args: A): R => {
    if (h.faulty) throw new Error('a fault in reading it');
    return real(...args);
  };
}

import { emptyCreateBranch, emptyCreateForm, serializeCreateCopy, type CreateDraftForm } from '@/lib/create-draft';
import { createDraftKey, paperPagesDraftKey, signedFormDraftKey } from '@/lib/device-drafts';
import { enrichmentBase } from '@/lib/enrichment-draft';
import { draftBranchStates, loadedFormState, type LoadedBranch, type LoadedCustomer } from '@/lib/enrichment-patch';
import { oldWorkOnDevice, removeOldWork } from '@/lib/old-work';

const NOW = new Date('2026-12-22T08:00:00.000Z').getTime();
const DAY = 24 * 3_600_000;
const daysAgo = (n: number) => NOW - n * DAY;
const SEND = '3f1c1d2e-7a4b-4c5d-9e8f-0a1b2c3d4e5f';

/* ── a customer's change ── */
const shop = (id: string, address: string): LoadedBranch => ({
  id,
  address,
  areaDescription: null,
  gpsLat: 23.5,
  gpsLng: 58.3,
  gpsAccuracy: 5,
  gpsCapturedAt: '2026-10-01T08:00:00.000Z',
  dayOfVisit: 'SUN',
  openingHours: null,
  deliveryWindow: null,
  coolersCount: 2,
  standsCount: 0,
  emptyBottlesCount: 0,
  equipmentConfirmed: true,
});
const onFile: LoadedCustomer = {
  legalName: 'Al Noor Trading',
  crNumber: '1234567',
  channelId: 'ch1',
  subChannelId: null,
  primaryPhone: '+96891234567',
  altPhone: null,
  contactPerson: 'Said',
  contactRole: null,
  status: 'ACTIVE',
  notes: null,
  // As the page shows them: by age. By id the second one comes first.
  branches: [shop('cz-first', 'Way 1, Ruwi'), shop('ca-second', 'Way 2, Seeb')],
};
/** The edit form's copy of that customer, with `over` typed into it. */
const change = (over: Record<string, unknown> = {}, savedAt = daysAgo(9)) => {
  const { customer, branches } = loadedFormState(onFile);
  return JSON.stringify({
    ...customer,
    status: undefined, // a salesman's copy has none
    branchStates: draftBranchStates(branches, onFile),
    base: enrichmentBase(onFile),
    savedAt,
    ...over,
  });
};
/** …with something typed into the boxes of its shops. */
const inShops = (typed: Record<string, Record<string, unknown>>) => {
  const states = draftBranchStates(loadedFormState(onFile).branches, onFile);
  return { branchStates: Object.fromEntries(Object.entries(states).map(([id, s]) => [id, { ...s, ...typed[id] }])) };
};

/* ── a new customer ── */
const newCustomer = (
  form: Partial<CreateDraftForm> = {},
  over: Partial<Parameters<typeof serializeCreateCopy>[0]> = {}
) =>
  JSON.stringify(
    serializeCreateCopy({ form: { ...emptyCreateForm(), ...form }, savedAt: daysAgo(12), unanswered: [], ...over })
  );
const gps = { lat: 23.6, lng: 58.4, accuracy: 8, capturedAt: '2026-12-10T08:00:00.000Z' };
const withPhotos = (n: number) => ({
  crPhotoId: n > 0 ? 'att-cr' : null,
  branches: [
    {
      ...emptyCreateBranch(),
      shopPhotoId: n > 1 ? 'att-shop' : null,
      signboardPhotoId: n > 2 ? 'att-sign' : null,
      extraPhotoIds: [null, n > 3 ? 'att-extra' : null],
    },
  ],
});

const pages = (ids: string[], savedAt = daysAgo(10)) => JSON.stringify({ v: 1, savedAt, token: 'as drawn', ids });
const papers = (list: unknown, savedAt = daysAgo(9)) => JSON.stringify({ v: 1, savedAt, papers: list });

const put = (key: string, copy: string) => window.localStorage.setItem(key, copy);
const keys = () => Object.keys(window.localStorage).sort();
const CHANGE = 'nmwc:draft:u1:c1';
const NEW = createDraftKey('u1', null);
const SAVED = createDraftKey('u1', 'e1');
const SIGNED = signedFormDraftKey('u1', 'e1');
const PAPERS = paperPagesDraftKey('u1', 'c1', null);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  h.faulty = false;
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('he reads whose it was, what it held and how old it was', () => {
  it.each([
    ['a customer whose contact and notes he had changed', CHANGE, change({ contactPerson: 'Omar', notes: 'Closed Fridays' }),
      '“Al Noor Trading”: Contact person, Notes (last changed 9 days ago)'],
    ['a change of one shop of several: by its number then and its address, as it may have another number now', CHANGE,
      change(inShops({ 'ca-second': { dayOfVisit: 'MON' } })),
      '“Al Noor Trading”: Branch 2 (Way 2, Seeb): Day of visit (last changed 9 days ago)'],
    ['each shop once, before its first box, and by the address on file where he had changed that', CHANGE,
      change({ notes: 'x', ...inShops({ 'cz-first': { address: 'Way 9, Muttrah', coolers: 3 }, 'ca-second': { stands: 1 } }) }),
      '“Al Noor Trading”: Notes, Branch 2 (Way 2, Seeb): Stands, Branch 1 (Way 1, Ruwi): Address, Coolers (last changed 9 days ago)'],
    ['a customer change from before the copy said what it started from', CHANGE,
      JSON.stringify({ legalName: 'Al Noor Trading', notes: 'Closed Fridays', savedAt: daysAgo(9) }),
      '“Al Noor Trading”: changes you had made (last changed 9 days ago)'],
    ['a correction of a change that was sent back: not which fields, the copy cannot tell his from what he had sent', CHANGE,
      change({ contactPerson: 'Omar', returnedId: 'e-back' }),
      '“Al Noor Trading”: your correction of a change that was sent back (last changed 9 days ago)'],
    // Nothing in it differs from the customer: he had put the refused value back.
    ['a correction that changes nothing on the customer', 'nmwc:draft:u1:c1:e-back', change({ returnedId: 'e-back' }),
      '“Al Noor Trading”: your correction of a change that was sent back (last changed 9 days ago)'],
    ['a customer whose name a Manager had begun to change: by the name on file', CHANGE,
      change({ legalName: 'Al Noor Trading and Partners', status: 'ACTIVE' }),
      '“Al Noor Trading”: Legal name (last changed 9 days ago)'],
    ['a new customer that was never saved', NEW,
      newCustomer({ legalName: 'Blue Sea Cafe', ...withPhotos(4), branches: [{ ...withPhotos(4).branches[0]!, gps }] }),
      'New customer “Blue Sea Cafe”, with 1 GPS point and 4 photos (last changed 12 days ago)'],
    ['one with a point and no photo', NEW,
      newCustomer({ legalName: 'Blue Sea Cafe', branches: [{ ...emptyCreateBranch(), gps }, { ...emptyCreateBranch(), gps }] }),
      'New customer “Blue Sea Cafe”, with 2 GPS points (last changed 12 days ago)'],
    ['one with neither', NEW, newCustomer({ legalName: 'Blue Sea Cafe' }), 'New customer “Blue Sea Cafe” (last changed 12 days ago)'],
    ['one he had only photographed', NEW, newCustomer(withPhotos(2)), 'New customer with no name yet, with 2 photos (last changed 12 days ago)'],
    ['one he had sent and saw no answer', NEW, newCustomer({ legalName: 'Blue Sea Cafe', ...withPhotos(1) }, { unanswered: [SEND] }),
      'New customer “Blue Sea Cafe”, with 1 photo (last changed 12 days ago) A send of it got no answer.'],
    ['what he changed on a request that he had saved, or that had come back', SAVED,
      newCustomer({ legalName: 'Green Valley', ...withPhotos(3) }, { base: 'v1', savedAt: daysAgo(10) }),
      'New customer “Green Valley”: what you changed after it was last saved or sent (last changed 10 days ago)'],
    ['the same, when a Save draft or a Submit of it got no answer', SAVED,
      newCustomer({ legalName: 'Green Valley' }, { base: 'v1', sent: [SEND], savedAt: daysAgo(10) }),
      'New customer “Green Valley”: what you changed after it was last saved or sent (last changed 10 days ago) A send of it got no answer.'],
    // The saved one has its name on the server: "no name yet" would be untrue.
    ['the same, when he had emptied the name box', SAVED, newCustomer({ notes: 'x' }, { base: 'v1', savedAt: daysAgo(10) }),
      'New customer: what you changed after it was last saved or sent (last changed 10 days ago)'],
    ['pages of a signed application', SIGNED, pages(['on-file', 'p-new']),
      'Signed credit application: pages you had added or removed (last changed 10 days ago)'],
    // Kept only while it differs from what is on file: he had taken the page off that was sent back.
    ['a signed application whose only page he had taken off', SIGNED, pages([]),
      'Signed credit application: pages you had added or removed (last changed 10 days ago)'],
  ])('%s', (_what, key, copy, line) => {
    put(key, copy);
    expect(oldWorkOnDevice('u1')).toEqual([line]);
    expect(keys(), 'listed for Sign out, not deleted').toEqual([key]);
    expect(removeOldWork('u1')).toEqual([line]);
    expect(keys()).toEqual([]);
    expect(removeOldWork('u1'), 'told once').toEqual([]);
  });

  it('the newest first, whatever they are', () => {
    put(CHANGE, change({ notes: 'x' }, daysAgo(20)));
    put(NEW, newCustomer({ legalName: 'Blue Sea Cafe' }));
    put(SIGNED, pages(['p-new'], daysAgo(8)));
    const told = removeOldWork('u1');
    expect(told.map((line) => /last changed (\d+) days ago/.exec(line)![1])).toEqual(['8', '12', '20']);
  });
});

// Ten shops, all changed, made one line of 2,500 characters: the form began two screens further down.
describe('a line stays a line', () => {
  const everywhere = { dayOfVisit: 'MON', openingHours: '8 to 5', deliveryWindow: '9 to 11', coolers: 7, stands: 3 };
  it('six boxes, and how many more', () => {
    put(CHANGE, change({ contactPerson: 'Omar', notes: 'x', ...inShops({ 'cz-first': everywhere }) }));
    expect(removeOldWork('u1')).toEqual([
      '“Al Noor Trading”: Contact person, Notes, Branch 1 (Way 1, Ruwi): Day of visit, Opening hours, Delivery window, Coolers and 1 more (last changed 9 days ago)',
    ]);
    put(CHANGE, change({ contactPerson: 'Omar', ...inShops({ 'cz-first': everywhere }) }));
    expect(removeOldWork('u1')[0], 'six are all said').toMatch(/Delivery window, Coolers, Stands \(last/);
  });

  it('a long name and a long address are cut, on one row; a shop with no address has its number alone', () => {
    const long: LoadedCustomer = {
      ...onFile,
      legalName: 'Al Noor Trading and Contracting Company LLC, Muscat',
      branches: [shop('b1', 'Building 12, Way 4521,\nAl Khuwair, Muscat'), shop('b2', ' ')],
    };
    const { customer, branches } = loadedFormState(long);
    const states = draftBranchStates(branches, long);
    for (const id of ['b1', 'b2']) states[id] = { ...states[id]!, dayOfVisit: 'MON' };
    put(CHANGE, JSON.stringify({ ...customer, status: undefined, branchStates: states, base: enrichmentBase(long), savedAt: daysAgo(9) }));
    put(NEW, newCustomer({ legalName: 'Al Noor Trading and Contracting Company LLC, Muscat' }));
    expect(removeOldWork('u1')).toEqual([
      '“Al Noor Trading and Contracting Company…”: Branch 1 (Building 12, Way 4521, Al Khu…): Day of visit, Branch 2: Day of visit (last changed 9 days ago)',
      'New customer “Al Noor Trading and Contracting Company…” (last changed 12 days ago)',
    ]);
  });
});

describe('he is not told of a copy that held no work; it goes all the same', () => {
  it.each([
    ['a customer he had only opened', CHANGE, change()],
    ['a customer whose phone he had typed another way', CHANGE, change({ primaryPhone: '9123 4567' })],
    ['a blank new customer', NEW, newCustomer()],
    ['the old form’s empty copy of one', NEW, JSON.stringify({ legalName: '  ', notes: '', savedAt: daysAgo(30), unanswered: [] })],
  ])('%s', (_what, key, copy) => {
    put(key, copy);
    expect(oldWorkOnDevice('u1')).toEqual([]);
    expect(removeOldWork('u1')).toEqual([]);
    expect(keys()).toEqual([]);
  });

  it('but of a blank new customer that he had sent he is told: it may have arrived', () => {
    put(NEW, newCustomer({}, { unanswered: [SEND] }));
    expect(removeOldWork('u1')).toEqual([
      'New customer with no name yet (last changed 12 days ago) A send of it got no answer.',
    ]);
  });
});

describe('which copies go', () => {
  it('his own past seven days, of each form; none that is younger, of unknown age, somebody else’s or no form’s', () => {
    const stay: Record<string, string> = {
      'nmwc:draft:u1:six-days': change({ notes: 'x' }, daysAgo(6)),
      'nmwc:draft:u1:seven-days': change({ notes: 'x' }, daysAgo(7)),
      [createDraftKey('u1', 'e-young')]: newCustomer({ legalName: 'Blue Sea Cafe' }, { savedAt: daysAgo(1) }),
      'nmwc:draft:u1:no-age': JSON.stringify({ notes: 'x' }),
      'nmwc:draft:u1:age-in-words': JSON.stringify({ notes: 'x', savedAt: 'long ago' }),
      'nmwc:draft:u1:not-json': '{oops',
      'nmwc:draft:u1:a-list': '[1]',
      // A colleague's on the same phone, and a user whose id only starts the same.
      'nmwc:draft:u2:old': change({ notes: 'x' }),
      'nmwc:create:u10:new': newCustomer({ legalName: 'Old Cafe' }),
      'nmwc:sidebar': JSON.stringify({ savedAt: daysAgo(30) }),
      // Photo ids and no name: the form of that customer deletes them and tells him (lib/paper-copies.ts).
      [PAPERS]: papers([{ kind: 'TAX_CARD', chosen: true, ids: ['t1'] }]),
    };
    const go: Record<string, string> = {
      'nmwc:draft:u1:over-seven-days': change({ notes: 'x' }, daysAgo(7) - 1),
      'nmwc:draft:u1:only-opened': change(),
      [NEW]: JSON.stringify({ legalName: 'Old Cafe', savedAt: daysAgo(8) }),
      [SAVED]: newCustomer({ legalName: 'Green Valley' }, { base: 'v1' }),
      [SIGNED]: pages(['p1']),
    };
    for (const [k, v] of Object.entries({ ...stay, ...go })) put(k, v);
    expect(removeOldWork('u1')).toHaveLength(4);
    // Nothing of what is told is written anywhere.
    expect(keys()).toEqual(Object.keys(stay).sort());
    for (const [k, v] of Object.entries(stay)) expect(window.localStorage.getItem(k), k).toBe(v);
    expect(window.sessionStorage.length).toBe(0);
    expect(removeOldWork('')).toEqual([]);
  });

  it('one that the phone does not let go is not said to be gone; the others go', () => {
    put(CHANGE, change({ notes: 'x' }));
    put(NEW, newCustomer({ legalName: 'Blue Sea Cafe' }));
    const real = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) {
      if (key === CHANGE) throw new DOMException('refused', 'SecurityError');
      real.call(this, key);
    });
    expect(removeOldWork('u1')).toEqual(['New customer “Blue Sea Cafe” (last changed 12 days ago)']);
    expect(keys()).toEqual([CHANGE]);
  });

  it('a phone that refuses its storage: nothing goes, nothing is told, and nothing breaks', () => {
    put(CHANGE, change({ notes: 'x' }));
    vi.spyOn(Storage.prototype, 'key').mockImplementation(() => {
      throw new DOMException('refused', 'SecurityError');
    });
    expect(removeOldWork('u1')).toEqual([]);
    expect(oldWorkOnDevice('u1')).toEqual([]);
  });
});

describe('Sign out, which deletes every copy, names his old photos of renewed papers too', () => {
  it('by the papers they are of; not a paper he only ticked, or a camera he only opened', () => {
    put(PAPERS, papers([
      { kind: 'VAT_CERT', chosen: true, ids: ['v1'] },
      { kind: 'ID_CARD', chosen: true, ids: [] },
      { kind: 'TAX_CARD', chosen: false, ids: ['t1', 't2'] },
    ]));
    put(paperPagesDraftKey('u1', 'c2', null), papers([{ kind: 'TAX_CARD', chosen: true, ids: [], coming: true }]));
    expect(oldWorkOnDevice('u1')).toEqual([
      'Renewed papers: photos of VAT registration certificate, Tax card (last changed 9 days ago)',
    ]);
    // Opening another form neither deletes nor tells them.
    expect(removeOldWork('u1')).toEqual([]);
    expect(keys()).toHaveLength(2);
  });

  // Its pages can all be ones he had sent: with a page taken off, no photo of his is lost.
  it('those he kept while he corrected a request that was sent back: his correction, not photos', () => {
    put(paperPagesDraftKey('u1', 'c1', 'e-back'), papers([{ kind: 'ID_CARD', chosen: true, ids: ['sent-1'] }]));
    expect(oldWorkOnDevice('u1')).toEqual(["Renewed papers: your correction of Owner's ID card (last changed 9 days ago)"]);
  });

  it('a list that cannot be read is told in general', () => {
    put(PAPERS, papers('?'));
    expect(oldWorkOnDevice('u1')).toEqual(['Renewed papers: photos you had taken (last changed 9 days ago)']);
  });
});

// A fault there would stop every form of this salesman from opening, each time he tries.
describe('a copy that cannot be put into words', () => {
  it('goes, and is told in the general words of its kind', () => {
    h.faulty = true;
    put(CHANGE, change({ notes: 'x' }));
    put(NEW, newCustomer({ legalName: 'Blue Sea Cafe' }));
    put(SAVED, newCustomer({ legalName: 'Green Valley' }, { base: 'v1' }));
    put(SIGNED, pages(['p1']));
    put(PAPERS, papers([{ kind: 'TAX_CARD', chosen: true, ids: ['t1'] }]));
    const told = [
      'A customer: changes you had made (last changed 9 days ago)',
      'Signed credit application: pages you had added or removed (last changed 10 days ago)',
      'New customer (last changed 12 days ago)',
      'New customer: what you changed after it was last saved or sent (last changed 12 days ago)',
    ];
    expect(oldWorkOnDevice('u1')).toEqual(
      expect.arrayContaining([...told, 'Renewed papers: photos you had taken (last changed 9 days ago)'])
    );
    expect(removeOldWork('u1').sort()).toEqual([...told].sort());
    expect(keys()).toEqual([PAPERS]);
  });

  it('one without a name anywhere: a customer, no more', () => {
    put(CHANGE, JSON.stringify({ notes: 'x', savedAt: daysAgo(9) }));
    put('nmwc:draft:u1:c2', JSON.stringify({ returnedId: 'e1', legalName: ' ', savedAt: daysAgo(8) }));
    expect(removeOldWork('u1')).toEqual([
      'A customer: your correction of a change that was sent back (last changed 8 days ago)',
      'A customer: changes you had made (last changed 9 days ago)',
    ]);
  });
});
