/**
 * OBSOLETE (2026-12-19): it says so and stops. It sends nothing to Cloudflare, and
 * nothing needs it any more. The code that was here is in the git history (142701b).
 *
 * Senior-audit operational follow-up #3 (2026-05-10) configured R2 bucket versioning
 * and a lifecycle rule that permanently expired objects tagged `gc-marked=true` after
 * 7 days. It was written for the photo-gc of that day (B-02), which tagged a removed
 * photo instead of deleting it and left the deleting to this rule. Neither half can
 * work on Cloudflare R2: R2 does not implement object tagging (its S3 compatibility
 * page, checked 2026-12-19), so no object ever carried the tag; and it answered
 * PutBucketVersioning with NotImplemented when this script tried. Since the owner's
 * decision of 2026-12-19 photo-gc deletes the file itself
 * (app/api/cron/photo-gc/route.ts), and no bucket rule takes part.
 *
 * It was not harmless. With an admin token it REPLACED the bucket's whole lifecycle
 * configuration, rules set by hand included. Without one it advised adding the rule
 * by tag in the dashboard; R2 has no tags, so a rule made that way could expire every
 * file, live photos and seals included.
 */
export {};

console.error(
  'This script does nothing any more, and nothing needs it: the app deletes removed photos\n' +
    'itself (docs/OPERATIONS.md §5n).\n' +
    'Do not add a rule that deletes files to the photo bucket by hand either. R2 has no tags to\n' +
    'pick files by, so such a rule could delete every photo and every ledger seal.'
);
process.exitCode = 1;
