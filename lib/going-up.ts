/**
 * What this tab is still sending: the send of a form (lib/submit-client.ts), a photo that goes
 * straight on a customer or his shop, or that a copy on this phone waits for (lib/photo-tickets.ts),
 * and the removal of one (components/nmwc/PhotoCaptureSlot.tsx).
 *
 * It runs on when he goes to another page of the app: Next draws that one in the same document. A
 * page load cuts it off, and nothing tells him. So whatever loads a page by itself waits for it
 * (lib/navigate.ts).
 *
 * No React here, and nothing of the browser before it is called: lib/submit-client.ts is read
 * outside the browser too.
 */
export type GoingUp = 'photo' | 'send';

const goingUp = new Map<Promise<unknown>, () => GoingUp | null>();

/** On the list until it has ended, however it ends, and as long as it is `wanted`. Handed back as it is. */
export function goesUp<T>(what: GoingUp, sending: Promise<T>, wanted = () => true): Promise<T> {
  goingUp.set(sending, () => (wanted() ? what : null));
  const ended = () => void goingUp.delete(sending);
  // Before whoever waits for the answer hears of it: his own send must not hold what he does then.
  sending.then(ended, ended);
  return sending;
}

/** When the server last answered a form: in that moment there is a signal, whatever the phone says. */
let answeredAt = -Infinity;
export const serverAnswered = (): void => void (answeredAt = Date.now());
/** No longer than the page load after that answer needs to be asked for: the phone can be right again. */
const PROOF_MS = 250;

/** Why a page load has to wait. A photo is named first: it takes longest. */
export type Held = GoingUp | 'signal';

function held(): Held | null {
  const all = [...goingUp.values()].map((what) => what()).filter((what) => what !== null);
  if (all.length > 0) return all.includes('photo') ? 'photo' : 'send';
  // Without a network the browser's own error page would take the place of the whole app.
  return window.navigator.onLine === false && Date.now() - answeredAt > PROOF_MS ? 'signal' : null;
}

/**
 * Runs `go` when nothing is on its way any more and there is a signal: at once, or later. `waits`
 * hears each time what it waits for. Returns how to call it off.
 */
export function whenClear(go: () => void, waits?: (why: Held) => void): () => void {
  let off = false;
  const next = () => {
    if (off) return;
    const why = held();
    if (why === null) return go();
    waits?.(why);
    if (why === 'signal') {
      window.addEventListener('online', next, { once: true });
    } else {
      // Looked at again after each that ends: another may have begun, and the reason can change.
      void Promise.race([...goingUp.keys()].map((sending) => sending.then(noop, noop))).then(next);
    }
  };
  next();
  return () => {
    off = true;
    window.removeEventListener('online', next);
  };
}
const noop = () => undefined;
