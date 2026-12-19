// @vitest-environment node
/**
 * The clean-up deletes a file for good only when its WHOLE key is one that
 * app/api/photos/presign makes (lib/photo-key.ts). Two ways for that to go wrong,
 * and a case for each: the pattern lets a key through that is not a photo's (a
 * ledger seal), or presign changes its key and the pattern no longer knows it, so
 * every photo from then on is refused and nothing is ever deleted again. For the
 * second, the keys here are made by the real route, for every kind and file type.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { AttachmentKind } from '@prisma/client';

const h = vi.hoisted(() => ({ getSignedUrl: vi.fn() }));
// A cuid, as the database makes one.
vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { id: 'ckuser0000000000000000001', role: 'SALESMAN', username: 'zz' } }) }));
vi.mock('@/lib/r2', () => ({ r2: () => ({ send: vi.fn() }), R2_BUCKET: 'bucket' }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.getSignedUrl }));
vi.mock('@/lib/rate-limit', () => ({
  checkLimit: async () => ({ ok: true, retryAfterSec: 0 }),
  PHOTO_LIMIT: { capacity: 120, refillPerSec: 1 },
}));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { POST } from '@/app/api/photos/presign/route';
import { isPhotoObjectKey } from '@/lib/photo-key';
import { sealObjectKey } from '@/lib/seal/chain';

beforeEach(() => h.getSignedUrl.mockReset().mockResolvedValue('https://r2.example/signed'));

async function presignedKey(kind: string, mimeType: string): Promise<string> {
  const res = await POST(
    new NextRequest('https://nmwc.example/api/photos/presign', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, mimeType, bytes: 1000 }),
    })
  );
  expect(res.status, `${kind} ${mimeType}`).toBe(200);
  return ((await res.json()) as { key: string }).key;
}

const MIMES = ['image/jpeg', 'image/png', 'image/webp'];

describe('every key presign makes is a photo key', () => {
  it.each(Object.values(AttachmentKind).flatMap((kind) => MIMES.map((mime) => [kind, mime] as const)))('%s, %s', async (kind, mime) => {
    const key = await presignedKey(kind, mime);
    expect(isPhotoObjectKey(key), key).toBe(true);
  });
});

describe('nothing else is', () => {
  const GOOD = '2026/08/01/ckuser0000000000000000001/SHOP/00000000-0000-4000-8000-000000000001.jpg';

  it('the example the cases below break is itself good', () => {
    expect(isPhotoObjectKey(GOOD)).toBe(true);
  });

  it('a ledger seal, as lib/seal/chain.ts names it', () => {
    const key = sealObjectKey('a'.repeat(64), 1);
    expect(key).toMatch(/^seals\//);
    expect(isPhotoObjectKey(key)).toBe(false);
  });

  it.each<[string, unknown]>([
    ['under seals/', `seals/${GOOD}`],
    ['under any other prefix', `db/${GOOD}`],
    ['with a leading slash', `/${GOOD}`],
    ['with something after it', `${GOOD}.json`],
    ['with a line break after it', `${GOOD}\n`],
    ['climbing out of its folder', GOOD.replace('SHOP/', 'SHOP/../../../../../../seals/')],
    ['with a kind that is not one', GOOD.replace('SHOP', 'SEAL')],
    ['with the old deleted mark in front', `__deleted__/${GOOD}`],
    ['with a type no photo has', GOOD.replace('.jpg', '.json')],
    ['a folder', '2026/08/01/'],
    ['empty', ''],
    ['missing', null],
    ['undefined', undefined],
  ])('a key %s', (_label, key) => {
    expect(isPhotoObjectKey(key)).toBe(false);
  });
});
