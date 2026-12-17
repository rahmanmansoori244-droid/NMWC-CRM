// @vitest-environment node
/**
 * The document-expiry worker's notification kind DOCUMENT_EXPIRY, step one of
 * two (the rule TEMIX_DAILY_SUMMARY followed: tests/unit/temix-daily-summary-alert.test.ts).
 *
 *  - The enum value is added by an enum-only migration with the standard header,
 *    and is the last value in the schema.
 *  - The inbox reads it: a label, a colour and a link to the customer.
 *  - It is not e-mailed and asks nobody to act.
 *  - The writer is OFF: policy.ts's switch ships false, main.ts refuses notify
 *    mode while it is, and no application source writes the kind.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Role } from '@prisma/client';
import { stripComments } from '../support/strip-comments';
import { hrefFor } from '@/lib/notification-links';
import { EMAIL_KINDS, MUST_ACT_KINDS, SETTLED_ON_DECISION_KINDS } from '@/lib/notify-policy';
import { DOCUMENT_EXPIRY_NOTIFY_ENABLED } from '../../scripts/document-expiry/policy';
import { readSettings } from '../../scripts/document-expiry/main';

const MIGRATION = '20261217120000_notification_document_expiry';

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((e) => {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) return e === 'node_modules' || e === '.next' ? [] : walk(p);
    return /\.(ts|tsx)$/.test(e) && !/\.d\.ts$/.test(e) ? [p.replace(/\\/g, '/')] : [];
  });
}

describe('step one: the kind exists and is read', () => {
  it('an enum-only migration with the standard header adds it', () => {
    const sql = readFileSync(`prisma/migrations/${MIGRATION}/migration.sql`, 'utf8');
    const statements = sql
      .replace(/^\s*--.*$/gm, '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    expect(statements).toEqual([
      `ALTER TYPE "NotificationKind" ADD VALUE IF NOT EXISTS 'DOCUMENT_EXPIRY'`,
    ]);
    const header = sql
      .split(/\r?\n/)
      .filter((l) => l.startsWith('--'))
      .join('\n');
    expect(header).toMatch(/Step one of two/);
    expect(header).toMatch(/SKIPPED_KIND/);
    expect(header).toMatch(/enum-only migration/);
    expect(header).toMatch(/delete the DOCUMENT_EXPIRY notification rows/);
  });

  it('the schema lists it last in NotificationKind', () => {
    const schema = readFileSync('prisma/schema.prisma', 'utf8');
    const kinds = /enum NotificationKind \{([\s\S]*?)\}/
      .exec(schema)![1]!
      .split(/\r?\n/)
      .map((l) => l.replace(/\/\/.*$/, '').trim())
      .filter(Boolean);
    expect(kinds.at(-1)).toBe('DOCUMENT_EXPIRY');
    expect(kinds.filter((k) => k === 'DOCUMENT_EXPIRY')).toHaveLength(1);
  });

  it('the inbox labels and colours it and links it to the customer, for the Steward', () => {
    expect(
      hrefFor({ kind: 'DOCUMENT_EXPIRY', editId: null, customerId: 'cust-1' }, Role.STEWARD)
    ).toBe('/customers/cust-1');
    const list = readFileSync('app/(app)/notifications/NotificationList.tsx', 'utf8');
    expect(list).toMatch(/DOCUMENT_EXPIRY: 'Document expiry'/);
    expect(list).toMatch(/DOCUMENT_EXPIRY: 'bg-amber-50 text-amber-800 ring-amber-200'/);
  });

  // The bell still counts it in the red action number (every kind but REQUEST_FYI
  // does): which bell group it belongs in is an owner question, not decided here.
  it('is not e-mailed and is in no must-act list', () => {
    expect(EMAIL_KINDS as readonly string[]).not.toContain('DOCUMENT_EXPIRY');
    expect(MUST_ACT_KINDS as readonly string[]).not.toContain('DOCUMENT_EXPIRY');
    expect(SETTLED_ON_DECISION_KINDS as readonly string[]).not.toContain('DOCUMENT_EXPIRY');
  });
});

describe('the writer is off', () => {
  it('the switch ships false', () => {
    expect(DOCUMENT_EXPIRY_NOTIFY_ENABLED).toBe(false);
  });

  it('notify mode is refused while it is; preview is not affected by it', () => {
    expect(() => readSettings({ EXPIRY_MODE: 'notify' }, [])).toThrow(/switched off in this build/);
    expect(() => readSettings({ EXPIRY_MODE: 'preview' }, [])).toThrow(
      /EXPIRY_DATABASE_URL is missing/
    );
    expect(readSettings({}, [])).toBeNull();
  });

  it('no application source writes the kind; only the inbox and its link name it', () => {
    const READERS = new Set(['app/(app)/notifications/NotificationList.tsx']);
    const named: string[] = [];
    for (const file of ['app', 'components', 'lib', 'services'].flatMap(walk)) {
      const code = stripComments(readFileSync(file, 'utf8'), file);
      if (/DOCUMENT_EXPIRY/.test(code) && !READERS.has(file)) named.push(file);
    }
    expect(named).toEqual([]);
  });
});
