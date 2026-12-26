/**
 * Qareen (2026-12), for the tests of the card "customer data to update": customers of the CRM, and a
 * stand-in for the one read of them (lib/his-shops.ts).
 *
 * The stand-in reads the question WHOLE, as Prisma does: a condition it does not know throws, and
 * only the fields that were asked for come back. So a condition that is taken out of the question
 * shows, and so does a field that somebody forgot to ask for.
 *
 * Every customer, shop, code and place is made up. Nothing is missing in a record but what a test
 * takes away.
 */
import type { HisShop } from '@/lib/shop-gaps';
import { matchesWhere } from './where-eval';

type Row = Record<string, unknown>;

/** The route of the man who asks, in the CRM. */
export const HIS_ROUTE = 'route-fixture-his';
export const HIS_SCOPE = { ownedRouteId: HIS_ROUTE, reports: [], managedRegions: [] };

/** A shop with everything the update form asks for, on his route. `code`: the shop's own, whole. */
export const madeUpShop = (id: string, code: string, more: Row = {}): Row => ({
  id,
  branchCode: code,
  branchName: 'Main',
  address: 'Fixture Street 12',
  gpsLat: 20.5,
  gpsLng: 57.5,
  dayOfVisit: 'SUN',
  shopPhotoId: 'photo-of-the-shop',
  signboardPhotoId: 'photo-of-the-signboard',
  status: 'ACTIVE',
  routeId: HIS_ROUTE,
  route: { isActive: true },
  regionId: 'region-fixture',
  deletedAt: null,
  ...more,
});

/** A customer with everything, and one shop, its head office, unless others are given. */
export const madeUpCustomer = (id: string, code: string, more: Row = {}, shops?: Row[]): Row => ({
  id,
  nmwcCode: code,
  temixCode: null,
  legalName: `Fixture Customer ${id}`,
  status: 'ACTIVE',
  paymentTerms: 'CASH',
  channelId: 'channel',
  subChannelId: 'sub-channel',
  primaryPhone: '+96800000000',
  contactPerson: 'Somebody Made Up',
  crNumber: '0000001',
  crPhotoId: 'photo-of-the-paper',
  deletedAt: null,
  edits: [],
  branches: shops ?? [madeUpShop(`${id}-shop`, `${code}-01`)],
  ...more,
});

type Select = { [field: string]: true | { where?: Row; select: Select } };
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The flat conditions, and those on what a row belongs to (`route: { isActive: true }`). */
const holds = (row: Row, where: Row): boolean =>
  Object.entries(where).every(([field, asked]) =>
    isRow(asked) && isRow(row[field])
      ? holds(row[field], asked)
      : matchesWhere(row, { [field]: asked })
  );

const asAsked = (row: Row, select: Select): Row =>
  Object.fromEntries(
    Object.entries(select).map(([field, want]) => {
      if (!(field in row)) throw new Error(`the made-up customers have no field "${field}"`);
      if (want === true) return [field, row[field]];
      const list = row[field] as Row[];
      const found = list.filter((x) => holds(x, want.where ?? {}));
      return [field, found.map((x) => asAsked(x, want.select))];
    })
  );

export type FindCustomers = { where: Row; select: Select };
/** prisma.customer.findMany. */
export const findCustomers = (all: readonly Row[], { where, select }: FindCustomers): Row[] =>
  all.filter((c) => holds(c, where)).map((c) => asAsked(c, select));

/** What lib/his-shops.ts says of a shop: `n` is in its code, its name and its ids. */
export const foundShop = (
  n: number,
  gaps: NonNullable<HisShop['shop']>['gaps'],
  more: Partial<NonNullable<HisShop['shop']>> = {}
): HisShop => ({
  customerId: `customer-${n}`,
  shop: {
    id: `shop-${n}`,
    code: `ZZ-${n}`,
    name: `Fixture Stall ${n}`,
    gaps,
    waiting: false,
    ...more,
  },
});
/** The same shop as the engine names it. */
export const namedShop = (n: number, more: { distanceM?: number; area?: string } = {}) => ({
  customerNo: `ZZ-${n}`,
  branchCode: null,
  distanceM: null,
  area: null,
  ...more,
});

/** What the look-up of his shops needs of the client beside the customers: it has a limit of its own in the database. */
export const inOneTransaction = {
  $executeRaw: async () => 0,
  $transaction: (steps: Promise<unknown>[]) => Promise.all(steps),
};
