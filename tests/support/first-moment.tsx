/**
 * The first moment of a form: the server's page of it is on the screen, React has begun to
 * listen, and what the phone kept is not in the boxes yet. A tap then sent the old values.
 *
 * As in the app, the form stands inside a loading boundary: React draws what an effect puts
 * back there last of all, and a tap lands in between. So these use real timers and wait for
 * nothing of React (no act), and a tap is the button's own click(): fireEvent goes through a
 * disabled fieldset, and a test that uses it passes with a form that never opens. With the
 * real photo slots and a photo on file the photo queue draws the boxes early, and the test
 * passes with a form that is never shut: mock the slot.
 */
import { expect } from 'vitest';
import { Suspense, useEffect, useState, type ReactElement } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { waitFor, within } from '@testing-library/react';

const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

const wait = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until);
};

/** Keeps the phone busy between the moment a form has read what it kept and the drawing of it. */
function Busy({ ms }: { ms: number }) {
  useEffect(() => wait(ms), [ms]);
  return null;
}

function Piece({ slow }: { slow: boolean }) {
  if (slow) wait(10);
  return null;
}
/**
 * The drawing of what was restored takes that long itself, a piece at a time, and the browser
 * shows frames and runs timers in between: a long form on a slow phone.
 */
function SlowDrawing({ ms }: { ms: number }) {
  const [slow, setSlow] = useState(false);
  // With what the form puts back in its own effect: one drawing.
  useEffect(() => setSlow(true), []);
  return Array.from({ length: ms / 10 }, (_, i) => <Piece key={i} slow={slow} />);
}

export type FirstMoment = {
  page: HTMLElement;
  /** A tap on the button of that name, as it is now. */
  tap: () => void;
  /** The fieldset that holds it, for its lock. */
  fieldset: HTMLFieldSetElement | null;
  /** React starts on the page. With `busy` or `slow`, what was restored is drawn so many ms later. */
  start: () => void;
  /** Waits until the button can be tapped. */
  opened: () => Promise<void>;
};

/** Draws `form` as the server does, tells the story `told`, and takes the page away again. */
export async function inTheFirstMoment(
  form: ReactElement,
  name: RegExp,
  told: (at: FirstMoment) => Promise<void>,
  { busy = 0, slow = 0 }: { busy?: number; slow?: number } = {}
): Promise<void> {
  const tree = (
    <Suspense fallback={<p>Loading…</p>}>
      {form}
      <Busy ms={busy} />
      <SlowDrawing ms={slow} />
    </Suspense>
  );
  const page = document.createElement('div');
  page.innerHTML = renderToString(tree);
  document.body.append(page);
  const button = () => within(page).getByRole('button', { name });
  let root: Root | undefined;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await told({
      page,
      tap: () => button().click(),
      fieldset: button().closest('fieldset'),
      start: () => {
        root = hydrateRoot(page, tree);
      },
      opened: async () => {
        await waitFor(() => expect(button()).toBeEnabled(), { timeout: 10_000, interval: 5 });
      },
    });
  } finally {
    root?.unmount();
    page.remove();
    env.IS_REACT_ACT_ENVIRONMENT = true;
  }
}

/** As soon after that as a thumb can be. */
export const aMomentLater = () => new Promise<void>((r) => setTimeout(r, 0));
