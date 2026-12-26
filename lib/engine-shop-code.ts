/**
 * Qareen (2026-12): which shop of the CRM a shop of the sales dashboard is. PURE.
 *
 * Both systems have the ERP's codes: a customer number and a branch code, blank for the head
 * office. The CRM got its shops from the same codes, through the customer import:
 *   - a head office is numbered <customer>-01 (lib/codes.ts formatBranchCode);
 *   - a branch is <customer>-<branch code> (lib/import-row-fix.ts composeBranchCode).
 * The go-live load wrote branch codes without their spaces and dots (scripts/golive/build-masters.ts)
 * and the dashboard keeps them: so when no shop has the very code, the one that has it without its
 * signs is taken, if it is the only one of that customer.
 *
 * Nothing else is guessed. 01 is not 1 and O is not 0 (lib/import-shop-code.ts): a shop that is not
 * found is left out, and the salesman simply does not see it.
 */
import { formatBranchCode } from './codes';
import { composeBranchCode } from './import-row-fix';
import { capitalCode } from './import-shop-code';

/** As the dashboard names a shop. `branchCode`: null or '' for the head office. */
export type EngineShop = { customerNo: string; branchCode: string | null };

/** The customer number as the CRM keeps one: no spaces around it, a to z in capitals. */
export const engineCustomerCode = (customerNo: string): string => capitalCode(customerNo);

/** A shop code without spaces, dots, hyphens. For comparing two codes of ONE customer, never stored. */
const bare = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * The one of a customer's shops that the dashboard means, or null.
 *
 * `ownCode`: the customer's code in the CRM. It is the ERP's for a customer that was loaded. One made
 * in the app has a code of the CRM's (NMWC-…) and got the ERP's as its Temix code: its shops carry
 * the CRM's code, so only its head office can be told.
 */
export function shopOf<B extends { branchCode: string }>(
  ownCode: string,
  shop: EngineShop,
  branches: readonly B[]
): B | null {
  const code = (shop.branchCode ?? '').trim();
  const wanted = code === '' ? formatBranchCode(ownCode, 1) : composeBranchCode(ownCode, code);
  const exact = branches.find((b) => b.branchCode.toUpperCase() === wanted.toUpperCase());
  if (exact || code === '') return exact ?? null;
  const alike = branches.filter((b) => bare(b.branchCode) === bare(wanted));
  return alike.length === 1 ? alike[0]! : null;
}
