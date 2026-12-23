/**
 * lib/device-drafts.ts — the form copies a phone keeps (code review 2026-11-10,
 * findings 4 and 5): how long one is kept, how its age reads, which ones Sign
 * out counts as unsent work, the two an edited customer can have, and the ones
 * that go when he clears a request. The ones past their keep time: old-work.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEVICE_DRAFT_MAX_AGE_DAYS,
  DEVICE_DRAFT_PREFIXES,
  announceRequestClosed,
  clearCorrectionOf,
  clearDeviceDrafts,
  correctionsOf,
  countDeviceDrafts,
  createDraftKey,
  deviceDraftExpired,
  draftAgeText,
  editDraftKey,
  moveCorrection,
  onRequestClosed,
  paperPagesDraftKey,
  signedFormDraftKey,
  unsentEditForms,
} from '@/lib/device-drafts';
import { emptyCreateBranch, emptyCreateForm, serializeCreateCopy } from '@/lib/create-draft';
import { enrichmentBase } from '@/lib/enrichment-draft';
import { draftBranchStates, loadedFormState, type LoadedCustomer } from '@/lib/enrichment-patch';

const NOW = new Date('2026-11-10T08:00:00.000Z').getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const loaded: LoadedCustomer = {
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
  branches: [
    {
      id: 'b1',
      address: 'Way 1, Ruwi',
      areaDescription: null,
      gpsLat: 23.5,
      gpsLng: 58.3,
      gpsAccuracy: 5,
      gpsCapturedAt: new Date('2026-10-01T08:00:00.000Z'),
      dayOfVisit: 'SUN',
      openingHours: null,
      deliveryWindow: null,
      coolersCount: 2,
      standsCount: 0,
      emptyBottlesCount: 0,
      equipmentConfirmed: true,
    },
  ],
};
/** The edit form's copy: the boxes as loaded, with `over` typed into them. */
const editCopy = (over: Record<string, unknown> = {}, savedAt: number = NOW - HOUR) => {
  const boxes = loadedFormState(loaded);
  const { status: _status, ...text } = boxes.customer;
  return JSON.stringify({
    ...text,
    branchStates: draftBranchStates(boxes.branches, loaded),
    savedAt,
    base: enrichmentBase(loaded),
    ...over,
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('how long a copy is kept', () => {
  it('seven days, as the salesman guide says', () => {
    expect(DEVICE_DRAFT_MAX_AGE_DAYS).toBe(7);
  });

  it('expired only once it is OLDER than that, by the save time and the phone clock', () => {
    expect(deviceDraftExpired(NOW - 7 * DAY, NOW)).toBe(false);
    expect(deviceDraftExpired(NOW - 7 * DAY - 1, NOW)).toBe(true);
    expect(deviceDraftExpired(NOW - 8 * DAY)).toBe(true);
    expect(deviceDraftExpired(NOW - DAY)).toBe(false);
    // A clock set back since: a save time in the future is not old.
    expect(deviceDraftExpired(NOW + DAY, NOW)).toBe(false);
  });

  it.each([undefined, null, '1730000000000', NaN, Infinity, {}])(
    'a copy with no readable save time (%s) has an unknown age: kept, and no age said',
    (savedAt) => {
      expect(deviceDraftExpired(savedAt, NOW)).toBe(false);
      expect(draftAgeText(savedAt, NOW)).toBeNull();
    }
  );
});

describe('a copy\'s age in words', () => {
  it.each([
    [0, 'just now'],
    [59_000, 'just now'],
    [MINUTE, '1 minute ago'],
    [5 * MINUTE + 30_000, '5 minutes ago'],
    [59 * MINUTE, '59 minutes ago'],
    [HOUR, '1 hour ago'],
    [2 * HOUR + 59 * MINUTE, '2 hours ago'],
    [23 * HOUR, '23 hours ago'],
    [DAY, '1 day ago'],
    [3 * DAY + 5 * HOUR, '3 days ago'],
    [40 * DAY, '40 days ago'],
  ])('%d ms → "%s"', (ms, words) => {
    expect(draftAgeText(NOW - ms, NOW)).toBe(words);
  });

  it('a save time ahead of the phone clock reads "just now", never a negative age', () => {
    expect(draftAgeText(NOW + HOUR, NOW)).toBe('just now');
  });
});

describe('Sign out counts only copies that hold unsent work', () => {
  it('an edit-form copy that changes something counts; one that only mirrors the customer does not', () => {
    window.localStorage.setItem('nmwc:draft:u1:changed', editCopy({ notes: 'Closed Fridays' }));
    window.localStorage.setItem('nmwc:draft:u1:mirror', editCopy());
    window.localStorage.setItem('nmwc:draft:u1:mirror-2', editCopy({ primaryPhone: '9123 4567' })); // the same number
    expect(countDeviceDrafts('u1')).toBe(1);
  });

  it('a branch change, a moved point and a status choice each count', () => {
    const boxes = draftBranchStates(loadedFormState(loaded).branches, loaded);
    window.localStorage.setItem(
      'nmwc:draft:u1:coolers',
      editCopy({ branchStates: { b1: { ...boxes.b1, coolers: 3 } } })
    );
    window.localStorage.setItem(
      'nmwc:draft:u1:gps',
      editCopy({ branchStates: { b1: { ...boxes.b1, gps: { lat: 24, lng: 59, accuracy: 3, capturedAt: '2026-11-09T08:00:00.000Z' } } } })
    );
    // A Manager's copy holds the status; a salesman's never does.
    window.localStorage.setItem('nmwc:draft:u1:status', editCopy({ status: 'SUSPENDED' }));
    window.localStorage.setItem('nmwc:draft:u1:status-same', editCopy({ status: 'ACTIVE' }));
    expect(countDeviceDrafts('u1')).toBe(3);
  });

  // The refused value put back to what is on file changes nothing on the customer, and is what he
  // was asked for. Not counted, it was deleted without a question.
  it('his correction of a change that was sent back counts whatever it changes', () => {
    window.localStorage.setItem('nmwc:draft:u1:c1:e1', editCopy({ returnedId: 'e1' }));
    expect(countDeviceDrafts('u1')).toBe(1);
    window.localStorage.setItem('nmwc:draft:u1:c1:e1', editCopy({ returnedId: 'e1' }, NOW - 8 * DAY));
    expect(countDeviceDrafts('u1'), 'past its keep time').toBe(0);
  });

  it('a copy past its keep time is not counted — the form removes it the next time it opens', () => {
    window.localStorage.setItem('nmwc:draft:u1:old', editCopy({ notes: 'Closed Fridays' }, NOW - 8 * DAY));
    window.localStorage.setItem('nmwc:create:u1:new', JSON.stringify({ legalName: 'Blue Sea Cafe', savedAt: NOW - 8 * DAY }));
    expect(countDeviceDrafts('u1')).toBe(0);
    // Sign out still deletes them.
    expect(clearDeviceDrafts('u1')).toBe(2);
  });

  it('a copy that cannot be read or judged is counted: asking once too often is the safe side', () => {
    window.localStorage.setItem('nmwc:draft:u1:no-base', JSON.stringify({ notes: 'Typed long ago' }));
    window.localStorage.setItem('nmwc:draft:u1:bad-base', JSON.stringify({ notes: 'x', base: '[1,2,3]' }));
    window.localStorage.setItem('nmwc:draft:u1:not-json', '{oops');
    window.localStorage.setItem('nmwc:draft:u1:not-an-object', '"text"');
    window.localStorage.setItem('nmwc:draft:u1:a-list', '[]');
    expect(countDeviceDrafts('u1')).toBe(5);
  });

  it('another user\'s copies, and a user id that only starts the same, are not his', () => {
    window.localStorage.setItem('nmwc:draft:u2:c1', editCopy({ notes: 'x' }));
    window.localStorage.setItem('nmwc:draft:u10:c1', editCopy({ notes: 'x' }));
    expect(countDeviceDrafts('u1')).toBe(0);
    expect(countDeviceDrafts('')).toBe(0);
  });
});

// With one key for both, opening the one form deleted what he had typed on the other.
describe('what he changed on the customer as it is, and his correction of a change that was sent back: two copies', () => {
  const PLAIN = editDraftKey('u1', 'c1', null);
  const OF_E1 = editDraftKey('u1', 'c1', 'e1');
  const put = (key: string, copy: string) => window.localStorage.setItem(key, copy);
  const all = () => ({ ...window.localStorage });
  const correction = editCopy({ contactPerson: 'Corrected', returnedId: 'e1' });

  it('the forms of this customer that hold unsent work, and no other’s', () => {
    expect(unsentEditForms('u1', 'c1')).toEqual([]);
    put(PLAIN, editCopy({ notes: 'x' }));
    put(OF_E1, correction);
    put(editDraftKey('u1', 'c1', 'e2'), editCopy({ returnedId: 'e2' }));
    // Past its keep time: that one is told and removed as old work.
    put(editDraftKey('u1', 'c1', 'e3'), editCopy({ returnedId: 'e3' }, NOW - 8 * DAY));
    // A customer whose id begins the same, another customer, and a colleague.
    put(editDraftKey('u1', 'c10', null), editCopy({ notes: 'x' }));
    put(editDraftKey('u1', 'c2', 'e1'), correction);
    put(editDraftKey('u2', 'c1', 'e1'), correction);
    expect(unsentEditForms('u1', 'c1').sort()).toEqual(['e1', 'e2', null]);
    // A customer he had only opened (the old form wrote a copy all the same).
    put(PLAIN, editCopy());
    expect(unsentEditForms('u1', 'c1').sort()).toEqual(['e1', 'e2']);
  });

  it('a correction that the version before kept under the one key goes to its own, as it is; the newer of two stays', () => {
    put(PLAIN, correction);
    moveCorrection('u1', 'c1');
    expect(all()).toEqual({ [OF_E1]: correction });
    moveCorrection('u1', 'c1');
    expect(all()).toEqual({ [OF_E1]: correction });
    // After a step back to that version and forward again there can be one under each: the one under
    // the old key is the younger.
    const later = editCopy({ contactPerson: 'Corrected again', returnedId: 'e1' });
    put(PLAIN, later);
    moveCorrection('u1', 'c1');
    expect(all()).toEqual({ [OF_E1]: later });
  });

  it('what he changed on the customer as it is stays where it is, and what cannot be read', () => {
    for (const copy of [editCopy({ notes: 'x' }), editCopy({ returnedId: '' }), '{oops', 'null', '[]']) {
      put(PLAIN, copy);
      moveCorrection('u1', 'c1');
      expect(all()).toEqual({ [PLAIN]: copy });
    }
  });

  // Left under the old key, the first letter he types on the customer as it is would write over it.
  it('a phone with no room for one more copy: the correction still gets its own key, or stays', () => {
    put(PLAIN, correction);
    const real = Storage.prototype.setItem;
    const room = (limit: number) =>
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        const others = Object.entries({ ...this }).filter(([k]) => k !== key);
        const size = others.reduce((n, [k, v]) => n + k.length + String(v).length, key.length + value.length);
        if (size > limit) throw new DOMException('full', 'QuotaExceededError');
        real.call(this, key, value);
      });
    const full = room(PLAIN.length + correction.length + 10);
    moveCorrection('u1', 'c1');
    expect(all()).toEqual({ [OF_E1]: correction });
    full.mockRestore();

    window.localStorage.clear();
    put(PLAIN, correction);
    room(PLAIN.length + correction.length);
    expect(() => moveCorrection('u1', 'c1')).toThrow('full');
    expect(all()).toEqual({ [PLAIN]: correction });
  });
});

// "Nothing to send again" on a customer change that was sent back (rejected/ClearReturned.tsx).
describe('the correction of a change he has cleared', () => {
  it('leaves the phone, whichever customer it is of; every other copy stays', () => {
    const his = 'nmwc:draft:u1:c1';
    const stay: Record<string, string> = {
      // Another sent-back change, a plain change, and what cannot be read.
      'nmwc:draft:u1:c2': editCopy({ notes: 'x', returnedId: 'e2' }),
      'nmwc:draft:u1:c3': editCopy({ notes: 'x' }),
      'nmwc:draft:u1:not-json': '{oops',
      'nmwc:draft:u1:nothing': 'null',
      // Not an edit form's copy, whatever is in it.
      [createDraftKey('u1', 'e1')]: JSON.stringify({ legalName: 'Blue Sea Cafe', returnedId: 'e1' }),
    };
    for (const [k, v] of Object.entries(stay)) window.localStorage.setItem(k, v);
    expect(correctionsOf('e1')).toEqual([]);
    window.localStorage.setItem(his, editCopy({ notes: 'x', returnedId: 'e1' }));
    expect(correctionsOf('e1')).toEqual([his]);
    clearCorrectionOf('e1');
    expect({ ...window.localStorage }).toEqual(stay);
  });

  it('a browser that refuses storage does not stop him', () => {
    window.localStorage.setItem('nmwc:draft:u1:c1', editCopy({ notes: 'x', returnedId: 'e1' }));
    for (const call of ['key', 'getItem', 'removeItem'] as const) {
      const spy = vi.spyOn(Storage.prototype, call).mockImplementation(() => {
        throw new Error('SecurityError');
      });
      expect(() => correctionsOf('e1'), call).not.toThrow();
      expect(() => clearCorrectionOf('e1'), call).not.toThrow();
      spy.mockRestore();
    }
  });
});

// Code review 2026-11-10, finding 4.
describe('the keys: each names the user and the form it belongs to', () => {
  it('the edit form: one for the customer as it is, one per change that was sent back', () => {
    expect(editDraftKey('u1', 'c1', null)).toBe('nmwc:draft:u1:c1');
    expect(editDraftKey('u1', 'c1', 'ckedit1')).toBe('nmwc:draft:u1:c1:ckedit1');
  });

  it('the new-customer form: one slot for the never-saved form, one per saved request', () => {
    expect(createDraftKey('u1', null)).toBe('nmwc:create:u1:new');
    expect(createDraftKey('u1', 'ckedit1')).toBe('nmwc:create:u1:ckedit1');
    expect(createDraftKey('u2', 'ckedit1')).not.toBe(createDraftKey('u1', 'ckedit1'));
  });

  it('the signed-application pages: per request, and never the request form\'s own key', () => {
    expect(signedFormDraftKey('u1', 'ckedit1')).toBe('nmwc:create:u1:signed:ckedit1');
    expect(signedFormDraftKey('u1', 'ckedit1')).not.toBe(createDraftKey('u1', 'ckedit1'));
    expect(signedFormDraftKey('u1', 'ckedit2')).not.toBe(signedFormDraftKey('u1', 'ckedit1'));
  });

  it('renewed credit papers: per customer, and per sent-back request he corrects', () => {
    expect(paperPagesDraftKey('u1', 'c1', null)).toBe('nmwc:create:u1:papers:c1:new');
    expect(paperPagesDraftKey('u1', 'c1', 'ckedit1')).toBe('nmwc:create:u1:papers:c1:ckedit1');
    expect(paperPagesDraftKey('u1', 'c2', null)).not.toBe(paperPagesDraftKey('u1', 'c1', null));
    // Never the new-customer form's one slot: a list of pages is no form of his.
    expect(paperPagesDraftKey('u1', 'c1', null)).not.toBe(createDraftKey('u1', null));
  });

  it('all under the prefixes Sign out clears', () => {
    for (const k of [
      editDraftKey('u1', 'c1', null),
      editDraftKey('u1', 'c1', 'e'),
      createDraftKey('u1', null),
      createDraftKey('u1', 'e'),
      signedFormDraftKey('u1', 'e'),
      paperPagesDraftKey('u1', 'c1', null),
      paperPagesDraftKey('u1', 'c1', 'e'),
    ]) {
      expect(DEVICE_DRAFT_PREFIXES.some((p) => k.startsWith(`${p}u1:`)), k).toBe(true);
    }
  });
});

describe('Sign out counts the new-customer copies that hold unsent work', () => {
  const copyOf = (form = emptyCreateForm(), over: Record<string, unknown> = {}) =>
    JSON.stringify({ ...serializeCreateCopy({ form, savedAt: NOW - HOUR, unanswered: [] }), ...over });

  it('a never-saved form with something on it; not a blank one', () => {
    window.localStorage.setItem(createDraftKey('u1', null), copyOf());
    expect(countDeviceDrafts('u1')).toBe(0);
    window.localStorage.setItem(createDraftKey('u1', null), copyOf({ ...emptyCreateForm(), legalName: 'Blue Sea Cafe' }));
    expect(countDeviceDrafts('u1')).toBe(1);
    // A photo or a GPS point alone is unsent work too.
    window.localStorage.setItem(
      createDraftKey('u1', null),
      copyOf({ ...emptyCreateForm(), branches: [{ ...emptyCreateBranch(), shopPhotoId: 'att-shop' }] })
    );
    expect(countDeviceDrafts('u1')).toBe(1);
  });

  it('a blank form whose send still has to be asked about', () => {
    window.localStorage.setItem(
      createDraftKey('u1', null),
      copyOf(emptyCreateForm(), { unanswered: ['3f1c1d2e-7a4b-4c5d-9e8f-0a1b2c3d4e5f'] })
    );
    expect(countDeviceDrafts('u1')).toBe(1);
  });

  it('what was added to a saved draft, and signed-application pages — each its own unsent form', () => {
    window.localStorage.setItem(createDraftKey('u1', 'e1'), copyOf({ ...emptyCreateForm(), legalName: 'Blue Sea Cafe' }, { base: 'v1' }));
    window.localStorage.setItem(signedFormDraftKey('u1', 'e1'), JSON.stringify({ v: 1, savedAt: NOW - HOUR, token: 't', ids: ['p1'] }));
    window.localStorage.setItem(signedFormDraftKey('u1', 'e2'), JSON.stringify({ v: 1, savedAt: NOW - 8 * DAY, token: 't', ids: ['p1'] }));
    expect(countDeviceDrafts('u1'), 'the one past its keep time is not counted').toBe(2);
  });

  it('new pages of credit papers; not a paper he only ticked, or a camera he only opened', () => {
    const papers = (list: unknown) => JSON.stringify({ v: 1, savedAt: NOW - HOUR, papers: list });
    const key = paperPagesDraftKey('u1', 'c1', null);
    window.localStorage.setItem(key, papers([{ kind: 'TAX_CARD', chosen: true, ids: [] }, { kind: 'VAT_CERT', chosen: true, ids: [], coming: true }]));
    expect(countDeviceDrafts('u1')).toBe(0);
    window.localStorage.setItem(key, papers([{ kind: 'TAX_CARD', chosen: false, ids: ['t1'] }]));
    expect(countDeviceDrafts('u1')).toBe(1);
    // One form can keep two lists, and is one form to him; of another customer it is another.
    window.localStorage.setItem(paperPagesDraftKey('u1', 'c1', 'e1'), papers([{ kind: 'ID_CARD', chosen: true, ids: ['i1'] }]));
    expect(countDeviceDrafts('u1')).toBe(1);
    // One that cannot be read: asking once too often is the safe side.
    window.localStorage.setItem(paperPagesDraftKey('u1', 'c2', null), papers('?'));
    expect(countDeviceDrafts('u1')).toBe(2);
  });
});

describe('a withdrawn request is announced to the forms that keep a copy of it', () => {
  it('only the forms of that request hear it, and only while they listen', () => {
    const e1 = vi.fn();
    const e2 = vi.fn();
    const none = vi.fn();
    const offE1 = onRequestClosed('e1', e1);
    const offE2 = onRequestClosed('e2', e2);
    // A never-saved form has no request to be withdrawn.
    const offNone = onRequestClosed(null, none);
    announceRequestClosed('e1');
    expect(e1).toHaveBeenCalledTimes(1);
    expect(e2).not.toHaveBeenCalled();
    expect(none).not.toHaveBeenCalled();
    offE1();
    announceRequestClosed('e1');
    expect(e1).toHaveBeenCalledTimes(1);
    offE2();
    offNone();
  });
});
