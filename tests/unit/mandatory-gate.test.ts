// @vitest-environment node
/**
 * lib/mandatory-gate.ts collectMissingMandatory, moved out of services/edits.ts
 * for renewed credit papers (owner decisions 2026-12-19). What an update's submit
 * and approval get from it is pinned by tests/unit/edit-service.test.ts and
 * edit-approval-service.test.ts; here, the one new way it is asked: a renewed
 * paper is held to the customer's own details and to no shop.
 */
import { describe, it, expect } from 'vitest';
import { collectMissingMandatory } from '@/lib/mandatory-gate';

const customer = {
  legalName: 'Shop One',
  paymentTerms: 'CREDIT' as const,
  channelId: 'ch1' as string | null,
  subChannelId: null,
  primaryPhone: '90000000' as string | null,
  contactPerson: 'Contact One' as string | null,
  crNumber: null,
  crPhotoId: null,
};
/** A salesman's paper: customer fields, no branches, the gate in force. */
const askedByPaper = (over: Partial<typeof customer> = {}, gate: 'CORE' | 'FULL' = 'CORE') =>
  collectMissingMandatory({ ...customer, ...over }, [], {}, new Map(), true, gate, true);

describe('the gate as a renewed paper asks it', () => {
  it('complete details: nothing missing, whatever the shops lack', () => {
    expect(askedByPaper()).toEqual({});
  });

  it('names the channel, the phone and the contact person, keyed as the edit form keys them', () => {
    expect(askedByPaper({ channelId: null, primaryPhone: ' ', contactPerson: null })).toEqual({
      'customer.channelId': 'Channel is required.',
      'customer.primaryPhone': 'Primary phone is required.',
      'customer.contactPerson': 'Contact person is required.',
    });
  });

  it('under the FULL gate the sub-channel too; never the name or the CR of a credit customer, which he cannot edit', () => {
    expect(askedByPaper({ legalName: '' }, 'FULL')).toEqual({ 'customer.subChannelId': 'Sub-channel is required.' });
  });

  it('with customerFields false it asks nothing at all: a paper must say true', () => {
    const bare = { ...customer, channelId: null, primaryPhone: null, contactPerson: null };
    expect(collectMissingMandatory(bare, [], {}, new Map(), true, 'CORE', false)).toEqual({});
  });
});
