/**
 * Qareen (2026-12): what the record of a shop lacks, for the card "customer data to update". PURE.
 *
 * It names what the update form is not sent without, and nothing else: the gate itself is asked
 * (lib/mandatory-gate.ts, as for a salesman), so the card, the form and the server never say
 * different things, SALESMAN_SUBMIT_GATE included. The CR of a credit customer is not among them:
 * it is locked for a salesman.
 *
 * One thing the gate takes for an address and the card does not: the stand-in that the import writes
 * when a sheet has none.
 */
import { ADDRESS_PLACEHOLDER } from './import-crm-rule';
import { collectMissingMandatory } from './mandatory-gate';

/** Each by the gate's own name for it, in the order in which they matter (owner to confirm). */
const GATE = {
  location: 'branch.gps',
  shopPhoto: 'branch.shopPhoto',
  address: 'branch.address',
  phone: 'customer.primaryPhone',
  contact: 'customer.contactPerson',
  channel: 'customer.channelId',
  // Only under SALESMAN_SUBMIT_GATE=FULL:
  visitDay: 'branch.dayOfVisit',
  signboard: 'branch.signboardPhoto',
  subChannel: 'customer.subChannelId',
  crNumber: 'customer.crNumber',
  crCopy: 'customer.crPhoto',
} as const;
export type Gap = keyof typeof GATE;
const GAPS = Object.keys(GATE) as Gap[];

type GateCustomer = Parameters<typeof collectMissingMandatory>[0];
type GateShop = Parameters<typeof collectMissingMandatory>[1][number] & { branchName: string };

/**
 * Is this what the import writes when a sheet gives no address (services/imports.ts)? "Address
 * pending", or the shop's name and the code of its region: "Main, MCT". An address of one or two
 * letters stays in front of those: "X, Main, MCT".
 */
export function isStandInAddress(address: string, branchName: string): boolean {
  const text = address.trim();
  if (text === ADDRESS_PLACEHOLDER) return true;
  const tail = `${branchName.trim()}, `;
  const at = text.lastIndexOf(tail);
  return at >= 0 && at <= 4 && /^[A-Z]{2,12}$/.test(text.slice(at + tail.length));
}

/** What this shop of his lacks; [] when the form asks for nothing. */
export function gapsOf(customer: GateCustomer, shop: GateShop): Gap[] {
  const missing = collectMissingMandatory(customer, [shop], {}, new Map(), true);
  return GAPS.filter(
    (gap) =>
      GATE[gap].replace('branch.', `branch.${shop.id}.`) in missing ||
      (gap === 'address' && isStandInAddress(shop.address ?? '', shop.branchName))
  );
}

/** What the CRM has of a shop that the dashboard named: of his own only, never of anybody else's. */
export type HisShop = {
  customerId: string;
  /** Null: the customer is his, but this very shop is not found, not live, or not on his route. */
  shop: {
    id: string;
    /** The customer's code, or the shop's where it is not the head office. */
    code: string;
    name: string;
    gaps: Gap[];
    /** A change of this customer waits for approval: no other can be sent until it is decided. */
    waiting: boolean;
  } | null;
};

const words = (name: string) =>
  name
    .toUpperCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * "ACME" and its shop "ACME SEEB" are one name. So are two that begin with the same two words: the
 * ERP cuts the one and shortens the other ("ACME TRADING CENTRE (SE", "ACME TRADING-SEEB").
 * "Main" is what the import calls a shop without a name.
 */
export function shopName(legalName: string, branchName: string): string {
  const [legal, own] = [legalName.trim(), branchName.trim()];
  if (own === '' || own === 'Main') return legal;
  const [start, all] = [words(legal).slice(0, 2), words(own)];
  const oneName = start.length > 0 && start.every((word, i) => word === all[i]);
  return oneName ? own : `${legal} — ${own}`;
}
