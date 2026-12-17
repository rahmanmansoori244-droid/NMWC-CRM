import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/db';
import { writeAudit, systemAuditEnvelope } from '../../lib/audit';
import { assertCanAccessAttachment, loadScope } from '../../lib/access';
import { MAX_PAGES_PER_DOCUMENT } from '../../lib/credit-documents';
import { SERVABLE_IMAGE_MIME } from '../../lib/photo-mime';
import { slots, digest, notificationKey, plan, type Slot, type Reading } from './policy';
import { bytesFor, scan, openCache, LIMIT } from './adapter';

const eligible = { deletedAt: null, isTest: false, status: 'ACTIVE' } as const;
const steward = {
  role: 'STEWARD',
  isActive: true,
  isTest: false,
  mustChangePassword: false,
} as const;
const select = {
  id: true,
  crPhotoId: true,
  crNumber: true,
  nmwcCode: true,
  attachments: {
    where: { deletedAt: null, kind: { in: [...slots] } },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      kind: true,
      customerId: true,
      capturedById: true,
      branchId: true,
      branchExtraId: true,
      editId: true,
      r2Key: true,
      hash: true,
      bytes: true,
      mimeType: true,
    },
  },
} satisfies Prisma.CustomerSelect;
type Customer = Prisma.CustomerGetPayload<{ select: typeof select }>;
export function group(c: Customer, slot: Slot) {
  const pages = c.attachments.filter(
    (a) => a.customerId === c.id && a.kind === slot && (slot !== 'CR' || a.id === c.crPhotoId)
  );
  const revision = digest(c.id, slot, c.crNumber, slot === 'CR' ? c.crPhotoId : null, pages);
  return { revision, pages };
}
type Config = {
  actorId: string;
  recipients: string[];
  binary: string;
  send: boolean;
  limit: number;
  cap: number;
  namespace: string;
};
export async function run(config: Config, cache: ReturnType<typeof openCache>) {
  const stats = {
    customers: 0,
    scans: 0,
    cached: 0,
    failed: 0,
    changed: 0,
    candidates: 0,
    inserted: 0,
    deferred: 0,
  };
  const scope = await loadScope(config.actorId);
  let cursor = '';
  const failed: Reading = { dates: [], missing: true, mismatch: false, wrong: false };
  for (;;) {
    const customers = await prisma.customer.findMany({
      where: {
        ...eligible,
        id: { gt: cursor },
        OR: [
          { crPhotoId: { not: null } },
          { attachments: { some: { deletedAt: null, kind: { in: [...slots] } } } },
        ],
      },
      select,
      take: 50,
      orderBy: { id: 'asc' },
    });
    if (!customers.length) break;
    for (const customer of customers) {
      cursor = customer.id;
      stats.customers++;
      for (const slot of slots) {
        const { pages, revision } = group(customer, slot);
        // An absent optional slot is not evidence that a finalized customer is incomplete.
        if (!pages.length && !(slot === 'CR' && customer.crPhotoId)) continue;
        const reads: Reading[] = [];
        let retry = false;
        if (pages.length <= MAX_PAGES_PER_DOCUMENT) {
          for (const page of pages) {
            const key = digest('oman-v3.1', config.namespace, revision, page.id);
            if (cache.waiting(key)) {
              retry = true;
              stats.failed++;
              reads.push(failed);
              continue;
            }
            const hit = cache.get(key);
            if (hit) {
              stats.cached++;
              reads.push(hit);
              continue;
            }
            if (
              !SERVABLE_IMAGE_MIME.some(
                (m) => m === page.mimeType.split(';')[0].trim().toLowerCase()
              ) ||
              page.bytes < 1 ||
              page.bytes > LIMIT
            ) {
              reads.push(failed);
              retry = true;
              continue;
            }
            if (stats.scans >= config.limit) {
              stats.deferred++;
              retry = true;
              break;
            }
            stats.scans++;
            try {
              const actor = await prisma.user.findFirstOrThrow({
                where: { id: config.actorId, ...steward },
                select: { id: true, role: true, username: true },
              });
              const live = await prisma.attachment.findFirstOrThrow({
                where: {
                  id: page.id,
                  customerId: customer.id,
                  customer: eligible,
                  kind: slot,
                  deletedAt: null,
                  r2Key: page.r2Key,
                },
                select: select.attachments.select,
              });
              await assertCanAccessAttachment(actor, live, scope);
              await writeAudit(null, systemAuditEnvelope(actor.id), {
                action: 'PHOTO_VIEW',
                entityType: 'Attachment',
                entityId: live.id,
                after: {
                  kind: live.kind,
                  customerId: live.customerId,
                  branchId: live.branchId,
                  branchExtraId: live.branchExtraId,
                  editId: live.editId,
                },
                reason: 'system: document expiry OCR',
              });
              const bytes = await bytesFor(live.r2Key, live.bytes);
              const reading = await scan(config.binary, slot, customer.crNumber, bytes);
              cache.put(key, reading);
              reads.push(reading);
            } catch {
              cache.defer(key);
              stats.failed++;
              retry = true;
              reads.push(failed);
            }
          }
        } else {
          retry = true;
        }
        if (reads.length < pages.length && pages.length <= MAX_PAGES_PER_DOCUMENT) continue;
        const notice = retry
          ? {
              stage: 'unreadable',
              title: 'Document review · ' + slot,
              body: 'Scan incomplete. Check the original and retry.',
            }
          : plan(slot, reads, new Date());
        if (!notice) continue;
        stats.candidates++;
        if (!config.send) continue;
        const pending = config.recipients.filter(
          (id) => !cache.sent(notificationKey(id, revision, notice.stage))
        );
        if (!pending.length) continue;
        if (stats.inserted >= config.cap) {
          stats.deferred++;
          continue;
        }
        const wrote = await prisma.$transaction(
          async (tx) => {
            const current = await tx.customer.findFirst({
              where: { id: customer.id, ...eligible },
              select,
            });
            if (!current || group(current, slot).revision !== revision) {
              stats.changed++;
              return null;
            }
            const users = await tx.user.findMany({
              where: { ...steward, id: { in: pending } },
              select: { id: true },
            });
            if (users.length !== pending.length) throw new Error('No eligible recipients');
            if (users.length > config.cap - stats.inserted) {
              stats.deferred++;
              return null;
            }
            const inserted = await tx.notification.createMany({
              skipDuplicates: true,
              data: users.map((u) => ({
                id: notificationKey(u.id, revision, notice.stage),
                userId: u.id,
                customerId: current.id,
                kind: 'DOCUMENT_EXPIRY' as const,
                title: notice.title,
                body: current.nmwcCode + ' · ' + notice.body,
                emailedAt: new Date(),
                emailStatus: 'IN_APP_ONLY',
              })),
            });
            return inserted.count;
          },
          { isolationLevel: 'Serializable' }
        );
        if (wrote !== null) {
          for (const id of pending) cache.mark(notificationKey(id, revision, notice.stage));
          stats.inserted += wrote;
        }
      }
    }
  }
  return stats;
}
