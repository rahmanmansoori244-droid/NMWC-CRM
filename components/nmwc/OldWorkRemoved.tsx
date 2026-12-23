'use client';

/**
 * Unsent work that this phone had kept for its seven days leaves it when he opens a form
 * (lib/old-work.ts), and here he is told whose it was. The three pages with a form that keeps
 * its work on the phone stand inside this, all of the page below its header.
 *
 * Around the forms, because React runs the effects of children before those of their parent.
 * By the time this deletes and lists the old copies, the forms inside have read, judged and
 * told their OWN: so each copy is told once, there or here. And one that no form inside deals
 * with is told here: another customer's, the other view of the edit form, the signed pages of
 * a request on a route he has left. All of it is drawn together with the opening of the form:
 * the page moves then, and once he can tap nothing moves any more.
 *
 * The lines are in this state only: never stored, never sent. A reload has nothing to say.
 * So on a page that is about to be loaded again (lib/page-load.ts) nothing is removed: he could
 * not read it here. The page that comes does it.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { DEVICE_DRAFT_MAX_AGE_DAYS } from '@/lib/device-drafts';
import { removeOldWork } from '@/lib/old-work';
import { pageIsGoing } from '@/lib/page-load';

const OldWorkShown = createContext(false);

/** Whether this page tells him of removed work: then it must not leave by itself before he has read it. */
export const useOldWorkShown = (): boolean => useContext(OldWorkShown);

export function OldWorkRemoved({ userId, children }: { userId: string; children: ReactNode }) {
  const [lines, setLines] = useState<readonly string[]>([]);
  // Once: a second run finds nothing, and would take the message away.
  const ranRef = useRef(false);
  useEffect(() => {
    if (ranRef.current || pageIsGoing()) return;
    ranRef.current = true;
    setLines(removeOldWork(userId));
  }, [userId]);

  return (
    <OldWorkShown.Provider value={lines.length > 0}>
      {lines.length > 0 && (
        <div
          role="status"
          className="mx-4 mt-4 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-300 [overflow-wrap:anywhere] sm:mx-6"
        >
          <p className="font-semibold">Removed from this phone</p>
          <p className="mt-1">
            Work is kept on this phone for {DEVICE_DRAFT_MAX_AGE_DAYS} days. This was older, so it was
            removed:
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {lines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
          <p className="mt-1">
            Enter again what you still need. If you had sent it and saw no answer, look in Work and in
            Customers first.
          </p>
        </div>
      )}
      {children}
    </OldWorkShown.Provider>
  );
}
