/**
 * The mandatory-field gate, in a file of its own since renewed credit papers
 * (owner decisions 2026-12-19): an update's submit and its approval ask it
 * (services/edits.ts), and so does the submit of a renewed paper, which changes
 * no field, about the customer's own details.
 */
import { isRequired, salesmanSubmitGate, type SubmitGate } from './submit-gate';

/**
 * Validate that the would-be customer state (existing record + proposed
 * patches) has every mandatory field populated. Returns a flat map of
 * `path -> human message` suitable for ValidationError. Empty map ⇒ complete.
 *
 * Mandatory fields per PRD §6 / completeness scoring:
 *  Customer: legalName, channelId, subChannelId, primaryPhone, contactPerson,
 *            crNumber, crPhotoId
 *  Branch:   address (≥3 chars), gpsLat, gpsLng, dayOfVisit, shopPhotoId,
 *            signboardPhotoId
 *
 * F05 (auditor recheck 2026-09-27): the branch checks run on `gateBranches`
 * only — a salesman's own route's branches at submit (lib/edit-scope.ts
 * salesmanBranches), the set frozen on the request at approval
 * (gateBranchesForApproval) — never on every branch of the customer: another
 * route's missing GPS blocked a salesman who could neither see nor edit it.
 * A proposed null (a clear) merges as missing.
 *
 * Owner decision 4 (2026-10-07, lib/validation/gate-scope.ts): callers pass only
 * the branches the request changes, and `customerFields` false when it changes
 * no customer-level field — then the customer's fields are not checked at all.
 */
export function collectMissingMandatory(
  customer: {
    legalName: string;
    paymentTerms: 'CASH' | 'CREDIT';
    channelId: string | null;
    subChannelId: string | null;
    primaryPhone: string | null;
    contactPerson: string | null;
    crNumber: string | null;
    crPhotoId: string | null;
  },
  gateBranches: ReadonlyArray<{
    id: string;
    branchCode: string;
    address: string | null;
    gpsLat: number | null;
    gpsLng: number | null;
    dayOfVisit: string | null;
    shopPhotoId: string | null;
    signboardPhotoId: string | null;
  }>,
  customerProposed: Record<string, unknown>,
  branchProposedById: Map<string, Record<string, unknown>>,
  /**
   * 2026-05-11: when the actor is a SALESMAN, fields they cannot edit
   * (legalName always, crNumber on CREDIT) are NOT their responsibility.
   * Skip them from the missing-list so the salesman is never blocked by
   * data only the Steward can fix.
   */
  actorIsSalesman = false,
  /** Go-live: FULL (PRD §6) or CORE — see lib/submit-gate.ts. */
  gate: SubmitGate = salesmanSubmitGate(),
  /** Owner decision 4: whether the request changes a customer-level field. */
  customerFields = true
): Record<string, string> {
  const errors: Record<string, string> = {};
  const merged = (k: keyof typeof customer, fallback: unknown) =>
    customerProposed[k as string] !== undefined ? customerProposed[k as string] : fallback;
  const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
  const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const req = (field: string) => isRequired(field, gate);

  // Lock-aware skips for salesman actor.
  const skipLegalName = actorIsSalesman; // always locked for salesman
  const skipCrNumber = actorIsSalesman && customer.paymentTerms === 'CREDIT';
  // Owner decision 2 (2026-10-07): the CR document follows the CR number.
  const skipCrPhoto = skipCrNumber;

  if (customerFields) {
    if (!skipLegalName && !isStr(merged('legalName', customer.legalName))) {
      errors['customer.legalName'] = 'Legal name is required.';
    }
    if (!isStr(merged('channelId', customer.channelId))) {
      errors['customer.channelId'] = 'Channel is required.';
    }
    if (req('subChannelId') && !isStr(merged('subChannelId', customer.subChannelId))) {
      errors['customer.subChannelId'] = 'Sub-channel is required.';
    }
    if (!isStr(merged('primaryPhone', customer.primaryPhone))) {
      errors['customer.primaryPhone'] = 'Primary phone is required.';
    }
    if (!isStr(merged('contactPerson', customer.contactPerson))) {
      errors['customer.contactPerson'] = 'Contact person is required.';
    }
    if (req('crNumber') && !skipCrNumber && !isStr(merged('crNumber', customer.crNumber))) {
      errors['customer.crNumber'] = 'CR number is required.';
    }
    // Photos are wired via attachPhotoAction, so we read from the live customer
    // (the edit payload does not carry photoId fields).
    if (req('crPhoto') && !skipCrPhoto && !customer.crPhotoId) {
      errors['customer.crPhoto'] = 'CR document photo is required.';
    }
  }

  for (const b of gateBranches) {
    const bp = branchProposedById.get(b.id) ?? {};
    const bMerged = (k: string, fallback: unknown) => (bp[k] !== undefined ? bp[k] : fallback);
    const tag = b.branchCode || b.id;
    const addr = bMerged('address', b.address);
    if (!isStr(addr) || (addr as string).trim().length < 3) {
      errors[`branch.${b.id}.address`] = `Branch ${tag}: address is required.`;
    }
    if (!isNum(bMerged('gpsLat', b.gpsLat)) || !isNum(bMerged('gpsLng', b.gpsLng))) {
      errors[`branch.${b.id}.gps`] = `Branch ${tag}: GPS coordinates are required.`;
    }
    if (req('dayOfVisit') && !isStr(bMerged('dayOfVisit', b.dayOfVisit))) {
      errors[`branch.${b.id}.dayOfVisit`] = `Branch ${tag}: day of visit is required.`;
    }
    if (!b.shopPhotoId) {
      errors[`branch.${b.id}.shopPhoto`] = `Branch ${tag}: shop photo is required.`;
    }
    if (req('signboardPhoto') && !b.signboardPhotoId) {
      errors[`branch.${b.id}.signboardPhoto`] = `Branch ${tag}: signboard photo is required.`;
    }
  }

  return errors;
}
