import { S3Client } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';

let _client: S3Client | null = null;

export function r2(): S3Client {
  if (_client) return _client;
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error('R2 credentials are not configured. See .env.example.');
  }
  _client = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
    // NEW-PHOTO-013: AWS SDK v3 ≥ 3.729 enables "flexible checksums" by
    // default. For PutObject this hoists `x-amz-checksum-crc32=AAAAAA==`
    // (the CRC32 of an empty payload) and `x-amz-sdk-checksum-algorithm=CRC32`
    // into the presigned URL's query string. Cloudflare R2 then verifies the
    // uploaded body against that CRC32 and rejects every PUT — the browser's
    // `fetch` doesn't recompute or send a real CRC32. Browser-PUT photo
    // uploads silently fail with "Upload failed." in PhotoCaptureSlot.tsx.
    //
    // Repro before fix: any photo capture on the customer/branch edit form
    // returns network 400 from R2 with `XAmzContentChecksumMismatch`. The
    // server-side finalize never runs because the PUT step throws.
    //
    // Fix: opt out of automatic checksum calculation so the SDK signs the URL
    // without the bogus pre-computed CRC32. We still sign content-length and
    // host (R2 verifies those server-side). Server-to-server S3 calls in this
    // app (`HeadObjectCommand`, `GetObjectCommand`, `DeleteObjectCommand`) don't send a body, so
    // they're unaffected.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    // NEW-PHOTO-014: force path-style URLs
    // (https://account.r2.cloudflarestorage.com/bucket/key) instead of the
    // S3 SDK's default virtual-host style
    // (https://bucket.account.r2.cloudflarestorage.com/key). Our `connect-src`
    // CSP allows `https://${accountId}.r2.cloudflarestorage.com` — a single
    // wildcard. Bucket-subdomain would need a NESTED wildcard
    // (`*.*.r2.cloudflarestorage.com`), which CSP does not permit. With
    // path-style every signed PUT URL stays on the CSP-allowed host so the
    // browser never blocks the upload before it leaves the page.
    //
    // Repro before fix: photo capture → presign 200 → PUT NETWORK_ERROR
    // "Failed to fetch" with no R2 server-side log entry (CSP block, request
    // never made it out of the browser).
    forcePathStyle: true,
    // REL-05: the SDK's default handler has connectionTimeout and
    // requestTimeout both set to 0 — meaning no timeout at all — and retries
    // three times. An unreachable or slow R2 therefore hangs every caller until
    // the 60-second function limit kills it, and that includes /api/health,
    // which is supposed to be the thing that TELLS you R2 is unreachable.
    //
    // 3s to open a socket and 10s for a response is generous for an object
    // store, and two attempts rather than three keeps the worst case
    // (2 × 13s) inside the function budget.
    //
    // Review of the recheck fixes (2026-09-28): that 10 s was a warning, not a
    // limit. @smithy/node-http-handler only LOGS when requestTimeout passes unless
    // throwOnRequestTimeout is set, so a request R2 accepted and never answered
    // hung until the function was killed, and the 2 × 13 s above never held.
    // (The timeout runs until the response headers arrive; a photo body streaming
    // to a slow browser afterwards is not cut off by it.)
    //
    // Photos of a large customer (2026-11-15): socketTimeout is deliberately unset.
    // @smithy/node-http-handler 4.12.1 starts a socketTimeout of 6000 ms or more only
    // 3 s late and clears it when the headers arrive, so it never guards a body. The
    // photo body's idle limit lives in lib/photo-body.ts (STORE_IDLE_MS).
    requestHandler: new NodeHttpHandler({
      connectionTimeout: 3_000,
      requestTimeout: 10_000,
      throwOnRequestTimeout: true,
    }),
    maxAttempts: 2,
  });
  // Sentry's HTTP integration can change baggage after SigV4 signing. R2 does
  // not need AWS trace propagation, so keep that context out of signed requests.
  _client.middlewareStack.removeByTag('TRACE_CONTEXT_PROPAGATION');
  return _client;
}

/**
 * The bucket production's photos (and the ledger seals, under seals/) live in. UAT
 * uses the same one. lib/photo-gc.ts compares with it before the nightly clean-up
 * deletes a file, so if production ever moves to another bucket, change it here in
 * the same step as R2_BUCKET in Vercel: until then the clean-up refuses to run.
 */
export const PRODUCTION_PHOTO_BUCKET = 'nmwc-photos';

export const R2_BUCKET = process.env.R2_BUCKET ?? PRODUCTION_PHOTO_BUCKET;
