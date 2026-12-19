// @vitest-environment node
/**
 * The payload of a renewed credit paper (owner decisions 2026-12-19,
 * lib/validation/paper-renewal.ts): one to four different papers, one to four
 * pages each, every page once; what is refused is said under the paper it is
 * about, keyed as the new-customer form keys the same paper. Every array is
 * refused on its length before an element is read (submit-body-bounds.test.ts
 * has the reason).
 */
import { describe, it, expect } from 'vitest';
import { CREDIT_DOCUMENT_KINDS, MAX_PAGES_PER_DOCUMENT } from '@/lib/credit-documents';
import { tooManyDocumentPagesMessage } from '@/lib/validation/create';
import {
  NO_PAPER_CHOSEN_MESSAGE,
  PAPER_RENEWAL_UNREADABLE_MESSAGE,
  paperError,
  paperErrorKey,
  paperRenewalErrors,
  submitPaperRenewalSchema,
} from '@/lib/validation/paper-renewal';
import { fastestMs } from '../support/seeded-strings';

const CUSTOMER = 'ckcustomer00000000000000001';
const SEND = '3f1c1d2e-7a4b-4c5d-9e8f-0a1b2c3d4e5f';
const page = (n: number) => `ckpage${String(n).padStart(19, '0')}`;
const pages = (n: number, from = 1) => Array.from({ length: n }, (_, i) => page(from + i));

const body = (over: Record<string, unknown> = {}) => ({
  customerId: CUSTOMER,
  papers: [{ kind: 'TAX_CARD', attachmentIds: [page(1)] }],
  submissionId: SEND,
  ...over,
});
/** The form errors of a body that is refused. */
function errorsOf(input: unknown): Record<string, string> {
  const r = submitPaperRenewalSchema.safeParse(input);
  expect(r.success, JSON.stringify(input)?.slice(0, 120)).toBe(false);
  return r.success ? {} : paperRenewalErrors(r.error.issues, input);
}

describe('what is accepted', () => {
  it('one paper of one page, up to all four papers of four pages, as they were sent', () => {
    const all = CREDIT_DOCUMENT_KINDS.map((kind, i) => ({ kind, attachmentIds: pages(MAX_PAGES_PER_DOCUMENT, i * 10) }));
    for (const papers of [[{ kind: 'TAX_CARD', attachmentIds: [page(1)] }], all, [...all].reverse()]) {
      const r = submitPaperRenewalSchema.safeParse(body({ papers }));
      expect(r.success).toBe(true);
      expect(r.success && r.data.papers).toEqual(papers);
    }
  });

  it('the request it corrects is optional; the submission id is not', () => {
    const r = submitPaperRenewalSchema.safeParse(body({ returnedEditId: 'ckedit00000000000000000001' }));
    expect(r.success && r.data.returnedEditId).toBe('ckedit00000000000000000001');
    expect(submitPaperRenewalSchema.safeParse(body()).success).toBe(true);
    expect(errorsOf(body({ submissionId: undefined }))).toEqual({ _form: PAPER_RENEWAL_UNREADABLE_MESSAGE });
    expect(errorsOf(body({ submissionId: 'again' }))).toEqual({ _form: PAPER_RENEWAL_UNREADABLE_MESSAGE });
  });
});

describe('what is refused, and where the form shows it', () => {
  it('no paper chosen', () => {
    expect(errorsOf(body({ papers: [] }))).toEqual({ _form: NO_PAPER_CHOSEN_MESSAGE });
  });

  it('a paper with no page, or with a fifth', () => {
    expect(errorsOf(body({ papers: [{ kind: 'TAX_CARD', attachmentIds: [] }] }))).toEqual({
      'creditDoc.TAX_CARD': 'Tax card: add at least one page.',
    });
    expect(errorsOf(body({ papers: [{ kind: 'TAX_CARD', attachmentIds: pages(5) }] }))).toEqual({
      'creditDoc.TAX_CARD': 'Tax card: at most 4 pages.',
    });
    // The words the new-customer form has for the same refusal, and its key.
    expect(paperError('TAX_CARD', 'at most 4 pages.')).toEqual({
      'creditDoc.TAX_CARD': tooManyDocumentPagesMessage('TAX_CARD'),
    });
  });

  it('a page named twice, in one paper or in two: under the paper that repeats it', () => {
    const twice = /: the same page is in this request twice\. Remove one of them\.$/;
    expect(errorsOf(body({ papers: [{ kind: 'ID_CARD', attachmentIds: [page(1), page(1)] }] }))).toEqual({
      'creditDoc.ID_CARD': expect.stringMatching(twice),
    });
    expect(
      errorsOf(
        body({
          papers: [
            { kind: 'ID_CARD', attachmentIds: [page(1), page(2)] },
            { kind: 'VAT_CERT', attachmentIds: [page(2)] },
          ],
        })
      )
    ).toEqual({ 'creditDoc.VAT_CERT': expect.stringMatching(twice) });
  });

  it('each paper that is wrong is named, in its own words', () => {
    expect(
      errorsOf(
        body({
          papers: [
            { kind: 'ID_CARD', attachmentIds: [] },
            { kind: 'VAT_CERT', attachmentIds: ['not an id', 'nor this'] },
            { kind: 'TAX_CARD', attachmentIds: [page(1)] },
          ],
        })
      )
    ).toEqual({
      'creditDoc.ID_CARD': "Owner's ID card: add at least one page.",
      'creditDoc.VAT_CERT': 'VAT registration certificate: a page could not be read. Take it again.',
    });
  });

  it('two things wrong in one place: the first is said', () => {
    expect(errorsOf(body({ papers: [{ kind: 'TAX_CARD', attachmentIds: ['x', 'x'] }] }))).toEqual({
      'creditDoc.TAX_CARD': 'Tax card: a page could not be read. Take it again.',
    });
    expect(errorsOf(body({ customerId: 'x', papers: [] }))).toEqual({ _form: PAPER_RENEWAL_UNREADABLE_MESSAGE });
  });

  it('the same paper twice, a document that is not one of the four, or a fifth paper: the request cannot be read', () => {
    const one = (kind: string, n: number) => ({ kind, attachmentIds: [page(n)] });
    for (const papers of [
      [one('TAX_CARD', 1), one('TAX_CARD', 2)],
      [one('CREDIT_FORM', 1)],
      [one('GUARANTEE', 1)],
      [one('CR', 1)],
      [one('tax_card', 1)],
      [...CREDIT_DOCUMENT_KINDS.map((k, i) => one(k, i)), one('ID_CARD', 9)],
    ]) {
      expect(errorsOf(body({ papers })), JSON.stringify(papers)).toEqual({ _form: PAPER_RENEWAL_UNREADABLE_MESSAGE });
    }
  });

  it('a body the form did not build says so once, and never repeats what was sent', () => {
    const junk = 'x'.repeat(5000);
    for (const input of [
      null,
      undefined,
      'papers',
      {},
      [],
      body({ customerId: junk + ' ' }),
      body({ papers: junk }),
      body({ papers: [null] }),
      body({ papers: [{ kind: junk, attachmentIds: [page(1)] }] }),
      body({ papers: [{ attachmentIds: [junk + ' '] }] }),
      body({ returnedEditId: 7 }),
    ]) {
      expect(errorsOf(input)).toEqual({ _form: PAPER_RENEWAL_UNREADABLE_MESSAGE });
    }
    // Pages that are no list at all still stand under their paper.
    expect(errorsOf(body({ papers: [{ kind: 'TAX_CARD', attachmentIds: junk }] }))).toEqual({
      'creditDoc.TAX_CARD': 'Tax card: a page could not be read. Take it again.',
    });
  });

  it('the slots are the new-customer form’s', () => {
    expect(CREDIT_DOCUMENT_KINDS.map(paperErrorKey)).toEqual([
      'creditDoc.ID_CARD',
      'creditDoc.MEMBERSHIP_CERT',
      'creditDoc.VAT_CERT',
      'creditDoc.TAX_CARD',
    ]);
  });
});

describe('an array over its limit is refused on its length, before any element is read', () => {
  const MILLION = 1_000_000;
  it.each([
    ['papers', (n: number) => body({ papers: Array.from({ length: n }, () => ({})) }), 4],
    ['pages of one paper', (n: number) => body({ papers: [{ kind: 'ID_CARD', attachmentIds: Array<string>(n).fill('x') }] }), 4],
  ] as const)('%s: one over the limit, and 1,000,000, are one issue, in under 50 ms', (_name, build, limit) => {
    const issues = (n: number) => {
      const r = submitPaperRenewalSchema.safeParse(build(n));
      return r.success ? 0 : r.error.issues.length;
    };
    expect(issues(limit + 1)).toBe(1);
    const big = build(MILLION);
    let count = 0;
    const ms = fastestMs(() => {
      const r = submitPaperRenewalSchema.safeParse(big);
      count = r.success ? 0 : r.error.issues.length;
    });
    expect(count).toBe(1);
    expect(ms).toBeLessThan(50);
  });
});
