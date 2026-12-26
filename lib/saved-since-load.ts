/**
 * What this tab has saved or sent since its page was loaded: the id of the last submission, by the
 * request it was for (the new-customer form) or the customer (the edit form; the form of renewed
 * papers under `papers:<customer id>`). The signed credit application has no such id, and notes the
 * decision token of the page it was sent from.
 *
 * Next keeps every page he has seen as it was first drawn. Back shows that again however old it is,
 * and a link does within half a minute (next.config.ts, staleTimes). Our forms send over fetch,
 * which does not tell Next (lib/navigate.ts). So a draft that he had saved again came back without
 * what that save held, and the next save wrote it over the newer one, photos included. A form that
 * finds its page older than what is noted here has the page loaded again.
 *
 * A page load empties all of this module, and Next's memory. Written in the browser only.
 */
export const savedSinceLoad = new Map<string, string>();

const SUBMISSION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/**
 * Whether an update of this customer was sent from this tab: it waits for approval now, and no other
 * can be sent. `has` does not say it: the edit form also notes, in words, a value taken over in a
 * conflict, and then nothing was sent.
 */
export const sentSinceLoad = (customerId: string): boolean =>
  SUBMISSION.test(savedSinceLoad.get(customerId) ?? '');

/**
 * The same for a photo that goes straight on a customer or his shop. By slot, each photo that a page
 * has shown there and each that the slot got since, the newest last; null for none.
 */
const photos = new Map<string, (string | null)[]>();

/**
 * The photo of a slot whose page shows `drawn`. A page from before shows an older one, or none. But
 * one that this tab does not know was put there by somebody else: the page is right.
 */
export function photoNow(slot: string, drawn: string | null): string | null {
  const known = photos.get(slot);
  return known?.includes(drawn) ? (known.at(-1) ?? null) : drawn;
}

/** Whether a slot that was empty on the page he looks at has got a photo from this tab since. */
export const gotPhotoSinceLoad = (slot: string): boolean => photoNow(slot, null) !== null;

/** The slot, whose page showed `drawn`, has got this photo; or none, where he took it off. */
export function notePhoto(slot: string, drawn: string | null, got: string | null): void {
  const known = photos.get(slot) ?? [];
  photos.set(slot, [...known, ...(known.includes(drawn) ? [] : [drawn]), got]);
}

/** We cannot tell what the slot has now (he took the photo off, and no answer came): by its page then. */
export const forgetPhoto = (slot: string): void => void photos.delete(slot);

/**
 * Something of his has arrived, and no page load shows it: he had left its form before the answer
 * came, or did not wait for the page after it. Work and Today, which list what waits for him, are
 * in Next's memory as they were before: the first of them that he sees has itself loaded again
 * (components/nmwc/DrawAgain.tsx), and that empties the memory, and this.
 */
const LATE_ARRIVAL = 'nmwc:late-arrival';
let late = false;

export function noteLateArrival(): void {
  late = true;
  window.dispatchEvent(new Event(LATE_ARRIVAL));
}

/** Whether there is one that no page shows yet. */
export const lateArrival = (): boolean => late;

/** As a page load leaves it. For the tests: nothing else ends it. */
export function forgetLateArrival(): void {
  late = false;
}

/** `tell` runs at each one; returns the unsubscribe (an effect's cleanup). */
export function onLateArrival(tell: () => void): () => void {
  window.addEventListener(LATE_ARRIVAL, tell);
  return () => window.removeEventListener(LATE_ARRIVAL, tell);
}
