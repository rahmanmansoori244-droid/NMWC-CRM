/**
 * Qareen (2026-12): which shop of the CRM a shop of the sales dashboard is (lib/engine-shop-code.ts).
 *
 * The wrong shop is worse than none: he would stand at one door and send the photo and the location
 * of another. So what is not certain is left out. Every code is made up.
 */
import { describe, expect, it } from 'vitest';
import { engineCustomerCode, shopOf } from '@/lib/engine-shop-code';

const OWN = 'ZZ4401';
const shops = (...codes: string[]) => codes.map((branchCode) => ({ branchCode }));
/** The code of the shop that is taken, or null. */
const taken = (branchCode: string | null, has: string[], own = OWN) =>
  shopOf(own, { customerNo: 'ZZ4401', branchCode }, shops(...has))?.branchCode ?? null;

describe('a shop with a branch code', () => {
  it.each([
    ['its very code', 'MQ1', ['ZZ4401-01', 'ZZ4401-MQ1'], 'ZZ4401-MQ1'],
    ['a hyphen of its own', 'NZ-2', ['ZZ4401-01', 'ZZ4401-NZ-2'], 'ZZ4401-NZ-2'],
    ['small letters', 'mq1', ['ZZ4401-MQ1'], 'ZZ4401-MQ1'],
    ['spaces around it', ' MQ1 ', ['ZZ4401-MQ1'], 'ZZ4401-MQ1'],
    ['the whole code, customer number and all', 'ZZ4401-MQ1', ['ZZ4401-MQ1'], 'ZZ4401-MQ1'],
    ['a space, which the load left out', 'SU H', ['ZZ4401-01', 'ZZ4401-SUH'], 'ZZ4401-SUH'],
    ['a dot, which the load left out', 'W.K', ['ZZ4401-01', 'ZZ4401-WK'], 'ZZ4401-WK'],
  ])('%s', (_what, asked, has, want) => {
    expect(taken(asked, has)).toBe(want);
  });

  it('its very code goes before one that is only alike', () => {
    expect(taken('W.K', ['ZZ4401-WK', 'ZZ4401-W.K'])).toBe('ZZ4401-W.K');
  });

  it.each([
    ['two are alike: which of them is not known', 'W K', ['ZZ4401-WK', 'ZZ4401-W.K']],
    ['01 is not 1', 'M1', ['ZZ4401-01', 'ZZ4401-M01']],
    ['O is not 0', 'MO', ['ZZ4401-M0']],
    ['only the head office is there', 'MQ1', ['ZZ4401-01']],
    ['the customer has no shop on his route', 'MQ1', []],
  ])('none is taken: %s', (_what, asked, has) => {
    expect(taken(asked, has)).toBeNull();
  });
});

describe('a head office, which the dashboard gives no branch code', () => {
  it.each([[null], [''], ['  ']])('is the shop that is numbered 01 (%j)', (asked) => {
    expect(taken(asked, ['ZZ4401-MQ1', 'ZZ4401-01'])).toBe('ZZ4401-01');
  });

  it('is never another shop of the customer', () => {
    expect(taken(null, ['ZZ4401-02', 'ZZ4401-MQ1'])).toBeNull();
    expect(taken(null, ['ZZ4401-0.1'])).toBeNull();
  });

  it('of a customer made in the app has the code that the CRM gave it', () => {
    const own = 'NMWC-2031-000123';
    expect(taken(null, [`${own}-01`], own)).toBe(`${own}-01`);
    // Its other shops are numbered by the CRM: what the dashboard calls them is not known here.
    expect(taken('MQ1', [`${own}-01`, `${own}-02`], own)).toBeNull();
  });
});

it('a customer number is compared in capitals, without the spaces around it, and is not guessed at', () => {
  expect([' zz4401 ', 'ZZ4401', 'zz-44 01'].map(engineCustomerCode)).toEqual([
    'ZZ4401',
    'ZZ4401',
    'ZZ-44 01',
  ]);
});
