/**
 * Qareen (2026-12): what the card "customer data to update" says is missing (lib/shop-gaps.ts).
 *
 * The card, the update form and the server must never say different things: a shop that the card
 * calls complete and the form then refuses, or a chip for something the form does not ask, would
 * send him back to a shop for nothing. So the gate of an update is asked, and this file checks that
 * EVERYTHING it can ask of a salesman has a word here.
 *
 * Every customer and address is made up.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectMissingMandatory } from '@/lib/mandatory-gate';
import { gapsOf, isStandInAddress, shopName, type Gap } from '@/lib/shop-gaps';
import { madeUpCustomer, madeUpShop } from '../support/his-customers';

type Customer = Parameters<typeof gapsOf>[0];
type Shop = Parameters<typeof gapsOf>[1];
const customer = (more: Partial<Customer> = {}) =>
  madeUpCustomer('c', 'ZZ4401', more) as unknown as Customer;
const shop = (more: Partial<Shop> = {}) => madeUpShop('s', 'ZZ4401-01', more) as unknown as Shop;

const NOTHING: Customer = {
  legalName: '',
  paymentTerms: 'CASH',
  channelId: null,
  subChannelId: null,
  primaryPhone: null,
  contactPerson: null,
  crNumber: null,
  crPhotoId: null,
};
const EMPTY = shop({
  address: null,
  gpsLat: null,
  gpsLng: null,
  dayOfVisit: null,
  shopPhotoId: null,
  signboardPhotoId: null,
});
/** How much the gate itself finds missing for a salesman. */
const gateAsks = (c: Customer, s: Shop) =>
  Object.keys(collectMissingMandatory(c, [s], {}, new Map(), true)).length;

afterEach(() => {
  vi.unstubAllEnvs();
});

/** One thing taken away at a time, and the one word for it. */
const ONE_BY_ONE: Array<[Gap, Partial<Customer>, Partial<Shop>]> = [
  ['location', {}, { gpsLat: null }],
  ['location', {}, { gpsLng: null }],
  ['shopPhoto', {}, { shopPhotoId: null }],
  ['address', {}, { address: null }],
  ['address', {}, { address: ' A1 ' }],
  ['phone', { primaryPhone: null }, {}],
  ['contact', { contactPerson: '  ' }, {}],
  ['channel', { channelId: null }, {}],
];
/** What only the strict gate asks (SALESMAN_SUBMIT_GATE=FULL). */
const STRICT: typeof ONE_BY_ONE = [
  ['visitDay', {}, { dayOfVisit: null }],
  ['signboard', {}, { signboardPhotoId: null }],
  ['subChannel', { subChannelId: null }, {}],
  ['crNumber', { crNumber: null }, {}],
  ['crCopy', { crPhotoId: null }, {}],
];

describe('what is missing', () => {
  it('is nothing in a complete record, under both gates', () => {
    expect(gapsOf(customer(), shop())).toEqual([]);
    vi.stubEnv('SALESMAN_SUBMIT_GATE', 'FULL');
    expect(gapsOf(customer(), shop())).toEqual([]);
  });

  it.each(ONE_BY_ONE)('%s, and nothing else (%j %j)', (gap, c, s) => {
    expect(gapsOf(customer(c), shop(s))).toEqual([gap]);
  });

  it.each(STRICT)('%s only when the strict gate asks for it (%j %j)', (gap, c, s) => {
    expect(gapsOf(customer(c), shop(s))).toEqual([]);
    vi.stubEnv('SALESMAN_SUBMIT_GATE', 'FULL');
    expect(gapsOf(customer(c), shop(s))).toEqual([gap]);
  });

  it('comes in one order: the location first', () => {
    const usual: Gap[] = ['location', 'shopPhoto', 'address', 'phone', 'contact', 'channel'];
    expect(gapsOf(NOTHING, EMPTY)).toEqual(usual);
    vi.stubEnv('SALESMAN_SUBMIT_GATE', 'FULL');
    expect(gapsOf(NOTHING, EMPTY)).toEqual([...usual, ...STRICT.map(([gap]) => gap)]);
  });

  it.each(['CORE', 'FULL'])('has a word for all that the gate can ask (%s)', (gate) => {
    vi.stubEnv('SALESMAN_SUBMIT_GATE', gate);
    // A thing the gate learns to ask and this file does not know would show here.
    expect(gapsOf(NOTHING, EMPTY)).toHaveLength(gateAsks(NOTHING, EMPTY));
  });

  it('never holds what is locked for him: the name, and the CR of a credit customer', () => {
    vi.stubEnv('SALESMAN_SUBMIT_GATE', 'FULL');
    const credit = customer({
      legalName: '',
      paymentTerms: 'CREDIT',
      crNumber: null,
      crPhotoId: null,
    });
    expect(gapsOf(credit, shop())).toEqual([]);
  });
});

describe('an address that the import made up for a sheet without one', () => {
  it.each([
    ['Address pending', 'Main'],
    ['Main, ZZR', 'Main'],
    ['X, Main, ZZR', 'Main'],
    ['Fixture Gate, XQ', 'Fixture Gate'],
    [' Main, ZZR ', 'Main '],
  ])('is no address: "%s"', (address, branchName) => {
    expect(isStandInAddress(address, branchName)).toBe(true);
    expect(gapsOf(customer(), shop({ address, branchName }))).toEqual(['address']);
    // The gate takes it for one: that is why it is looked at here.
    expect(gateAsks(customer(), shop({ address, branchName }))).toBe(0);
  });

  it.each([
    ['Main street, Fixture Quarter', 'Main'],
    ['ZZR', 'Main'],
    ['Behind Main, FIXTURE ROAD', 'Main'],
    ['Near the Main, FIXTURE', 'Main'],
    ['Main, Zzr', 'Main'],
    ['Fixture Gate 4', 'Fixture Gate'],
  ])('what somebody wrote is one: "%s"', (address, branchName) => {
    expect(isStandInAddress(address, branchName)).toBe(false);
    expect(gapsOf(customer(), shop({ address, branchName }))).toEqual([]);
  });
});

describe('the name of a shop', () => {
  it.each([
    ['the import’s word for a shop without a name', 'TEAPOT', 'Main', 'TEAPOT'],
    ['no name', 'TEAPOT ', ' ', 'TEAPOT'],
    ['the customer’s name is in it already', 'TEAPOT', 'Teapot by the gate', 'Teapot by the gate'],
    ['a name of its own', 'TEAPOT', 'By the gate', 'TEAPOT — By the gate'],
    [
      'the same two words begin both',
      'TEAPOT CORNER SHOP (GA',
      'Teapot Corner-Gate 4',
      'Teapot Corner-Gate 4',
    ],
    ['only one word is the same', 'TEAPOT CORNER', 'TEAPOT GATE', 'TEAPOT CORNER — TEAPOT GATE'],
    ['a longer word is another word', 'TEAPOT', 'TEAPOTS', 'TEAPOT — TEAPOTS'],
    ['a customer whose name is a sign', '-', 'By the gate', '- — By the gate'],
  ])('%s', (_what, legal, own, want) => {
    expect(shopName(legal, own)).toBe(want);
  });
});
