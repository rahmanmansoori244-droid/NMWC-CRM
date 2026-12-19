/**
 * Whether an R2 key is one this application made for a photo.
 *
 * Photo keys are made in one place, app/api/photos/presign/route.ts:
 *   `${YYYY}/${MM}/${DD}/${userId}/${kind}/${uuid}.${jpg|png|webp}`
 * Everything else in the bucket is not a photo: the ledger seals live beside
 * them under seals/ (lib/seal/store.ts) and must never be deleted. The nightly
 * photo clean-up (app/api/cron/photo-gc) deletes files for good, so it deletes a
 * key only when the WHOLE key has this shape, not when it merely does not start
 * with seals/. tests/unit/photo-key.test.ts holds this to the keys presign makes.
 */
import { AttachmentKind } from '@prisma/client';

const PHOTO_KEY_RE = new RegExp(
  '^[0-9]{4}/[0-9]{2}/[0-9]{2}/[a-z0-9]+/' +
    `(?:${Object.values(AttachmentKind).join('|')})/` +
    '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(?:jpg|png|webp)$'
);

export function isPhotoObjectKey(key: unknown): key is string {
  return typeof key === 'string' && PHOTO_KEY_RE.test(key);
}
