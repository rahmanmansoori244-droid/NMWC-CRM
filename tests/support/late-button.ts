/**
 * LateButton (app/(app)/customers/new/LateButton.tsx) takes no tap in its first second on the
 * screen: two frames, then 1,000 ms. For the tests that turn the clock by hand.
 */

const METHODS = [
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
  'Date',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

/** For vi.useFakeTimers(), which by itself leaves the frames to the real clock. */
export const CLOCK_AND_FRAMES = { toFake: [...METHODS] };

/** The second and two frames, which take up to 47 ms on a clock that was set back: then it takes a tap. */
export const LATE_MS = 1_050;
