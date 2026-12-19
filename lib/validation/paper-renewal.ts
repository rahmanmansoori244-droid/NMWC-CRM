/**
 * The payload of a renewed credit paper (owner decisions 2026-12-19;
 * services/paper-renewals.ts): which customer, which of the four papers, and the
 * new pages of each. Ids only: no document number, date or name is asked for, so
 * none can be stored or copied into a note.
 *
 * A refusal about one paper is keyed as the new-customer form keys the same
 * paper, `creditDoc.<KIND>` (lib/validation/create.ts), and names it; anything
 * else is the form's own, `_form`.
 *
 * No Prisma at run time, so the form can import it.
 */
import { z } from 'zod';
import {
  CREDIT_DOCUMENT_KINDS,
  CREDIT_DOCUMENT_LABELS,
  MAX_PAGES_PER_DOCUMENT,
  isCreditDocumentKind,
  type CreditDocumentKind,
} from '../credit-documents';
import { submissionIdSchema } from '../submission';
import { cappedArray, reportedIssues } from './fields';

export const NO_PAPER_CHOSEN_MESSAGE = 'Choose at least one paper to renew and add its new pages.';
/** A body the form does not build. */
export const PAPER_RENEWAL_UNREADABLE_MESSAGE =
  'This request could not be read. Reload the page and try again.';

/** The form's slot for a refusal about one paper. */
export const paperErrorKey = (kind: CreditDocumentKind): `creditDoc.${CreditDocumentKind}` =>
  `creditDoc.${kind}`;

/** A refusal about one paper, under its slot and naming it: "Tax card: at most 4 pages." */
export function paperError(kind: CreditDocumentKind, text: string): Record<string, string> {
  return { [paperErrorKey(kind)]: `${CREDIT_DOCUMENT_LABELS[kind]}: ${text}` };
}

const papersSchema = z
  .array(
    z.object({
      kind: z.enum(CREDIT_DOCUMENT_KINDS),
      attachmentIds: cappedArray(
        z.array(z.string().cuid()).min(1, 'add at least one page.'),
        MAX_PAGES_PER_DOCUMENT,
        `at most ${MAX_PAGES_PER_DOCUMENT} pages.`
      ),
    })
  )
  .min(1, NO_PAPER_CHOSEN_MESSAGE)
  // Each paper once, and each page once in the whole request: a page named twice
  // would be claimed once, and the request would hold fewer than it says.
  .superRefine((papers, ctx) => {
    const kinds = new Set<string>();
    const ids = new Set<string>();
    papers.forEach(({ kind, attachmentIds }, i) => {
      if (kinds.has(kind)) {
        ctx.addIssue({ code: 'custom', path: [i, 'kind'], message: PAPER_RENEWAL_UNREADABLE_MESSAGE });
      }
      kinds.add(kind);
      for (const id of attachmentIds) {
        if (ids.has(id)) {
          ctx.addIssue({
            code: 'custom',
            path: [i, 'attachmentIds'],
            message: 'the same page is in this request twice. Remove one of them.',
          });
        }
        ids.add(id);
      }
    });
  });

export const submitPaperRenewalSchema = z.object({
  customerId: z.string().cuid(),
  papers: cappedArray(papersSchema, CREDIT_DOCUMENT_KINDS.length, PAPER_RENEWAL_UNREADABLE_MESSAGE),
  /** The sent-back request this one answers: its good pages may be sent again. */
  returnedEditId: z.string().cuid().optional(),
  submissionId: submissionIdSchema,
});

export type SubmitPaperRenewalInput = z.input<typeof submitPaperRenewalSchema>;

/** The issues that carry this module's own words; zod's say "Required" or "Invalid cuid". */
const OWN_WORDS: ReadonlySet<string> = new Set(['too_small', 'custom']);

/** The paper an issue is about, read off the body as it was sent; null when it names none. */
function paperOf(issue: z.ZodIssue, input: unknown): CreditDocumentKind | null {
  const [list, index, field] = issue.path;
  if (list !== 'papers' || typeof index !== 'number' || field !== 'attachmentIds') return null;
  const kind = (input as { papers: Array<{ kind?: unknown }> }).papers[index]?.kind;
  return typeof kind === 'string' && isCreditDocumentKind(kind) ? kind : null;
}

/** A failed parse as the form's errors: the first thing wrong with each paper, and with the request. */
export function paperRenewalErrors(
  issues: readonly z.ZodIssue[],
  input: unknown
): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of reportedIssues(issues)) {
    const own = OWN_WORDS.has(issue.code);
    const kind = paperOf(issue, input);
    const error = kind
      ? paperError(kind, own ? issue.message : 'a page could not be read. Take it again.')
      : { _form: own ? issue.message : PAPER_RENEWAL_UNREADABLE_MESSAGE };
    for (const [key, text] of Object.entries(error)) fields[key] ??= text;
  }
  return fields;
}
