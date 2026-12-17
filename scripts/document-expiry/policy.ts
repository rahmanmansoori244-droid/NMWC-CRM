import { createHash } from 'node:crypto';
import { CREDIT_DOCUMENT_KINDS } from '../../lib/credit-documents';
import { omanDateISO } from '../../lib/tz';
import { z } from 'zod';

/**
 * The notice the worker leaves the Data Steward (NotificationKind DOCUMENT_EXPIRY).
 * OFF in the build that ships the enum value (migration
 * 20261217120000_notification_document_expiry): an older Prisma client throws on
 * a kind it does not know, so the build that READS the value must be
 * production's rollback target before any build WRITES it, exactly as
 * TEMIX_DAILY_SUMMARY was rolled out (lib/temix-daily-policy.ts). While this is
 * false main.ts refuses EXPIRY_MODE=notify; preview mode writes no notice and is
 * not affected. Turning it on is its own one-line commit, deployed only after
 * this build has served production and passed smoke, and only once the owner
 * has approved the feature (docs/DOCUMENT-EXPIRY-WORKER.md).
 */
export const DOCUMENT_EXPIRY_NOTIFY_ENABLED = false;

export const slots = ['CR', ...CREDIT_DOCUMENT_KINDS] as const;
export type Slot = (typeof slots)[number];
const labels: Record<Slot, string> = {
  CR: 'Commercial registration',
  ID_CARD: 'Owner ID',
  VAT_CERT: 'VAT certificate',
  TAX_CARD: 'Tax card',
  MEMBERSHIP_CERT: 'Chamber membership',
};
const iso = z
  .string()
  .regex(/^(19|20|21)\d\d-\d\d-\d\d$/)
  .refine((v) => Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v);
export const resultSchema = z
  .object({
    dates: z.array(iso).max(16),
    wrong: z.boolean(),
    missing: z.boolean(),
    mismatch: z.boolean(),
  })
  .strict();
export type Reading = z.infer<typeof resultSchema>;
export const digest = (...parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export function band(expiry: string, now: Date) {
  const days = (Date.parse(iso.parse(expiry)) - Date.parse(omanDateISO(now))) / 86400000;
  if (days > 60) return null;
  return days < 0
    ? 'overdue'
    : days === 0
      ? 'today'
      : days <= 7
        ? '7 days'
        : days <= 30
          ? '30 days'
          : '60 days';
}
export function plan(slot: Slot, reads: Reading[], now: Date) {
  const dates = [...new Set(reads.flatMap((r) => r.dates))];
  const issues = [];
  if (reads.some((r) => r.wrong)) issues.push('unexpected document type');
  if (reads.some((r) => r.mismatch)) issues.push('possible CR mismatch');
  if (!reads.length) issues.push('attachment unavailable');
  else if (!dates.length) issues.push('no readable expiry');
  else if (dates.length !== 1) issues.push('conflicting expiry dates');
  if (reads.length && reads.every((r) => r.missing)) issues.push('check document number');
  const date = dates.length === 1 && !reads.some((r) => r.wrong) ? dates[0] : null;
  const stage = date ? band(date, now) : null;
  if (!stage && !issues.length) return null;
  const timing =
    stage === 'overdue'
      ? 'printed date passed'
      : stage === 'today'
        ? 'due today'
        : stage
          ? 'due within ' + stage
          : 'review';
  return {
    stage: stage ?? 'review',
    title: labels[slot] + ' · ' + timing,
    body: [date ? 'OCR date ' + date : '', ...issues, 'Verify the current original.']
      .filter(Boolean)
      .join(' · '),
  };
}
export function notificationKey(user: string, revision: string, stage: string) {
  return 'expiry_' + digest(user, revision, stage);
}
