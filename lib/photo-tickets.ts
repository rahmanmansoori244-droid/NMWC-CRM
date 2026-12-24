/**
 * A photo of the new-customer form that is still going up. It is on no request before that form names
 * it, and the form can be gone by then: the phone's Back asks nothing. So from the moment he takes it,
 * its box holds a ticket for it, in the form and in the form's copy on the phone (lib/create-draft.ts).
 * When the photo is in, it takes the place of its ticket, wherever that stands by then: the first save
 * gives the copy another key, and a shop above it can have gone. Where the ticket has gone, with a shop
 * he removed or a customer he gave up, the photo goes nowhere.
 *
 *   ~<ticket>~<photo>   <photo> stood in the box before, and stays until the new one is in
 *
 * A ticket stays until its box has told him what became of the photo (components/nmwc/PhotoCaptureSlot.tsx).
 * One that this page knows nothing of is of a photo that went up with an older page, and ended with it.
 *
 * No id has a "~", and no ticket leaves the phone: a save sends the photo that stood there before.
 */
import { goesUp } from './going-up';

export const boxOf = (photo: string | null, ticket: string | null | undefined): string | null =>
  ticket ? `~${ticket}~${photo ?? ''}` : photo;
export const ticketIn = (box: string | null | undefined): string | null =>
  box?.startsWith('~') ? box.split('~')[1]! : null;
export const photoIn = (box: string | null | undefined): string | null =>
  (box?.startsWith('~') ? box.split('~')[2] : box) || null;
/** A box with a ticket, as a copy is read. */
export const TICKETED = /^~[0-9a-f-]{36}~[A-Za-z0-9_-]{0,64}$/;

type Arrived = { attachmentId: string; previewUrl?: string };
/** By ticket, what this page has sent and has not failed; with its `id` once it is in. A page load ends them all, and empties this. */
const photos = new Map<string, { coming: Promise<Arrived | null>; id?: string }>();

/** The copies on this phone that have this ticket. */
function copiesWith(ticket: string): string[] {
  try {
    return Object.keys(window.localStorage).filter(
      (key) => key.startsWith('nmwc:create:') && window.localStorage.getItem(key)?.includes(ticket)
    );
  } catch {
    return [];
  }
}

/** The text of a copy, with each photo that is in by now in the place of its ticket. A form that asks him "which shop?" has not heard of it yet. */
export const withArrived = (raw: string): string =>
  raw.replace(/~([0-9a-f-]{36})~[A-Za-z0-9_-]*/g, (box, ticket: string) => photos.get(ticket)?.id ?? box);

/** He has taken a photo. `coming`: what becomes of it, null where it fails. */
export function photoSetsOut(ticket: string, coming: Promise<Arrived | null>): void {
  const photo: { coming: Promise<Arrived | null>; id?: string } = { coming };
  photos.set(ticket, photo);
  const inItsPlace = coming.then((got) => {
    if (!got) return void photos.delete(ticket);
    photo.id = got.attachmentId;
    for (const key of copiesWith(ticket)) {
      try {
        window.localStorage.setItem(key, withArrived(window.localStorage.getItem(key)!));
      } catch {
        /* An id is shorter than its ticket: a phone that kept the one has room for the other. */
      }
    }
  });
  // A page that the app loads by itself waits until it stands there, but only while a copy waits for
  // it: Work must not wait for the photos of a request that he has withdrawn.
  void goesUp('photo', inItsPlace, () => copiesWith(ticket).length > 0);
}

/** What becomes of the photo whose ticket a form has found in the copy. */
export const whatBecomesOf = (ticket: string): Promise<Arrived | null> =>
  photos.get(ticket)?.coming ?? Promise.resolve(null);
/** Whether there is one to come, or in. */
export const photoIsComing = (ticket: string): boolean => photos.has(ticket);
