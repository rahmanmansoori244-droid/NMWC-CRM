'use client';

import { logoutAction } from '@/app/actions/auth';
import {
  DEVICE_DRAFT_MAX_AGE_DAYS,
  announceSignOut,
  clearDeviceDrafts,
  countDeviceDrafts,
} from '@/lib/device-drafts';
import { cut, oldWorkOnDevice } from '@/lib/old-work';

/**
 * No more old copies than this are named, each in so many characters. Chrome shows 24 rows of 80
 * and drops the rest, "Sign out?" with it: five lines of three rows still fit beside fresh work.
 */
const NAMED = 5;
const LINE = 180;

/**
 * Asked only when there is something to lose. "Device", not "phone": Managers
 * and Stewards keep copies too, mostly on a desktop browser.
 *
 * `n`: the forms he can still open and send. `old`: a line for each copy past its keep time
 * (lib/old-work.ts). Those were deleted here without a word, and for old photos of a renewed
 * paper, whose customer he does not open again, this is the only place to tell him.
 */
export function signOutDraftsQuestion(n: number, old: readonly string[] = []): string {
  const [what, it] = n === 1 ? ['1 unsent form is', 'it'] : [`${n} unsent forms are`, 'them'];
  const fresh = `${what} saved on this device. Signing out deletes ${it}, so the next person to use this device cannot read ${it}.`;
  if (old.length === 0) return `${fresh} Sign out?`;
  const lead =
    n > 0
      ? `${fresh}\n\nAlso deleted, because work is kept on this device for ${DEVICE_DRAFT_MAX_AGE_DAYS} days and this is older:`
      : `Signing out deletes old work from this device. Work is kept for ${DEVICE_DRAFT_MAX_AGE_DAYS} days, and this is older:`;
  const named = old.slice(0, NAMED).map((line) => `• ${cut(line, LINE)}`);
  if (old.length > NAMED) named.push(`• and ${old.length - NAMED} more`);
  // "No" would else look like a way to save it: its form removes it as it opens.
  return `${lead}\n${named.join('\n')}\n\nThis older work cannot be opened or sent any more. Sign out?`;
}

/**
 * Sign out (TopBar, /profile): logoutAction, after this user's form copies are
 * deleted from the browser (lib/device-drafts.ts). In onSubmit, which runs
 * before the form's action; a prevented submit never reaches it. The forms on
 * screen are told first, so none writes its copy back while logoutAction is on
 * its way. A tap before hydration posts the form natively and signs out without
 * deleting them.
 */
export function SignOutButton({ userId, className }: { userId: string; className: string }) {
  return (
    <form
      action={logoutAction}
      onSubmit={(e) => {
        const n = countDeviceDrafts(userId);
        const old = oldWorkOnDevice(userId);
        if (n + old.length > 0 && !window.confirm(signOutDraftsQuestion(n, old))) {
          e.preventDefault();
          return;
        }
        announceSignOut();
        clearDeviceDrafts(userId);
      }}
    >
      <button type="submit" className={className}>
        Sign out
      </button>
    </form>
  );
}
