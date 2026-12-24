/**
 * lib/photo-tickets.ts — a photo of a new customer that is still going up: where it goes when it is in,
 * and which page loads wait for it. The form's side is in photo-left-on-its-way.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countDeviceDrafts } from '@/lib/device-drafts';
import { emptyCreateForm, serializeCreateCopy } from '@/lib/create-draft';
import { whenClear } from '@/lib/going-up';
import { boxOf, photoIn, photoIsComing, photoSetsOut, ticketIn, whatBecomesOf, withArrived } from '@/lib/photo-tickets';

type Got = { attachmentId: string } | null;
/** One that sets out; the test says what becomes of it. */
const setsOut = () => {
  const ticket = crypto.randomUUID();
  let end!: (got: Got) => void;
  photoSetsOut(ticket, new Promise<Got>((r) => (end = r)));
  return {
    ticket,
    ends: async (got: Got) => {
      end(got);
      await new Promise((r) => setTimeout(r, 0));
    },
  };
};
const NOW = Date.now();
const copyWith = (box: string | null) =>
  JSON.stringify(serializeCreateCopy({ form: { ...emptyCreateForm(), crPhotoId: box }, savedAt: NOW, unanswered: [] }));
const pageWaits = () => {
  let waits = true;
  whenClear(() => (waits = false))();
  return waits;
};

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

it('a box: its photo, or a ticket with the photo from before behind it', () => {
  const T = crypto.randomUUID();
  expect([ticketIn(boxOf('att-1', T)), photoIn(boxOf('att-1', T))]).toEqual([T, 'att-1']);
  expect([ticketIn(boxOf(null, T)), photoIn(boxOf(null, T))]).toEqual([T, null]);
  expect([ticketIn('att-1'), photoIn('att-1'), boxOf('att-1', null)]).toEqual([null, 'att-1', 'att-1']);
  expect([ticketIn(null), photoIn(null), boxOf(null, null)]).toEqual([null, null, null]);
});

describe('it is in', () => {
  it('it takes the place of its ticket, under whatever key that is by then, and no other copy is touched', async () => {
    const { ticket, ends } = setsOut();
    window.localStorage.setItem('nmwc:create:u1:d7', copyWith(boxOf('att-old', ticket)));
    const others = { 'nmwc:create:u1:new': copyWith(boxOf(null, crypto.randomUUID())), 'nmwc:create:u2:new': copyWith('att-9'), other: ticket };
    Object.entries(others).forEach(([k, v]) => window.localStorage.setItem(k, v));
    await ends({ attachmentId: 'att-1' });
    expect(window.localStorage.getItem('nmwc:create:u1:d7')).toBe(copyWith('att-1'));
    for (const [k, v] of Object.entries(others)) expect(window.localStorage.getItem(k)).toBe(v);
  });

  it('no copy is made for it', async () => {
    const { ends } = setsOut();
    await ends({ attachmentId: 'att-1' });
    expect(window.localStorage).toHaveLength(0);
  });

  it('a form that has not heard of it yet does not write the ticket back, and the next slot gets the photo', async () => {
    const { ticket, ends } = setsOut();
    expect(withArrived(copyWith(boxOf(null, ticket)))).toBe(copyWith(boxOf(null, ticket)));
    await ends({ attachmentId: 'att-1' });
    expect(withArrived(copyWith(boxOf('att-old', ticket)))).toBe(copyWith('att-1'));
    expect(await whatBecomesOf(ticket)).toEqual({ attachmentId: 'att-1' });
  });
});

it('it failed, or went up with an older page: the ticket stays, and nothing is to come', async () => {
  const { ticket, ends } = setsOut();
  window.localStorage.setItem('nmwc:create:u1:new', copyWith(boxOf(null, ticket)));
  expect([photoIsComing(ticket), countDeviceDrafts('u1')]).toEqual([true, 1]);
  await ends(null);
  expect(window.localStorage.getItem('nmwc:create:u1:new')).toBe(copyWith(boxOf(null, ticket)));
  expect([photoIsComing(ticket), countDeviceDrafts('u1')]).toEqual([false, 0]);
  expect(await whatBecomesOf(ticket)).toBeNull();
  expect(await whatBecomesOf(crypto.randomUUID())).toBeNull();
});

describe('a page that the app loads', () => {
  it('waits for it, says so, and comes when it stands in its place', async () => {
    const { ticket, ends } = setsOut();
    window.localStorage.setItem('nmwc:create:u1:new', copyWith(boxOf(null, ticket)));
    let onThePhone: string | null = 'not asked for yet';
    const waits = vi.fn();
    whenClear(() => (onThePhone = window.localStorage.getItem('nmwc:create:u1:new')), waits);
    expect(onThePhone).toBe('not asked for yet');
    expect(waits.mock.calls).toEqual([['photo']]);
    await ends({ attachmentId: 'att-1' });
    expect(onThePhone).toBe(copyWith('att-1'));
  });

  it('does not wait where he has given up what it was taken for, nor where the phone cannot be read', () => {
    const { ticket } = setsOut();
    window.localStorage.setItem('nmwc:create:u1:new', copyWith(boxOf(null, ticket)));
    expect(pageWaits()).toBe(true);
    window.localStorage.removeItem('nmwc:create:u1:new');
    expect(pageWaits()).toBe(false);
    window.localStorage.setItem('nmwc:create:u1:new', copyWith(boxOf(null, ticket)));
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(pageWaits()).toBe(false);
  });
});

it('the phone refuses the write: the forms of this page have it all the same', async () => {
  const { ticket, ends } = setsOut();
  window.localStorage.setItem('nmwc:create:u1:new', copyWith(boxOf(null, ticket)));
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  await ends({ attachmentId: 'att-1' });
  expect(await whatBecomesOf(ticket)).toEqual({ attachmentId: 'att-1' });
});
