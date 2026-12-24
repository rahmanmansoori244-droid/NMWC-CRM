/**
 * Qareen (2026-12): two faults of the day's page that only a real browser showed
 * (tests/e2e/launch/qareen.spec.ts). Those stories are run by hand, so both repairs are held here
 * as well, where CI runs.
 *
 *   - One question at a time: when a small question of the evening had no answer yet (a weak signal,
 *     the phone put away), the morning's was dropped, and yesterday's figures stood as today's.
 *   - An observer tells of a change only. Past the "Ask Qareen" card in one jump there is none (it
 *     was out of sight below, and is out of sight above), and the round button never came.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AnchorHTMLAttributes } from 'react';

const h = vi.hoisted(() => ({ router: { push: vi.fn(), refresh: vi.fn() }, load: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => h.router }));
vi.mock('next/link', () => ({
  default: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />,
}));
vi.mock('@/lib/navigate', () => ({
  hardReplace: (...[url, ...because]: string[]) => (because[0] === 'shut' ? h.load(url) : h.load(url, ...because)),
}));
vi.mock('@/services/qareen-actions', () => ({ setQareenLanguageAction: vi.fn() }));

import { AskFab } from '@/components/qareen/AskFab';
import { FreshDay } from '@/components/qareen/FreshDay';
import { ACCOUNT, EIGHT, TODAY, answered, onItsWay, standInRoute } from '../support/qareen-day';

const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(EIGHT);
  h.load.mockReset();
  h.router.refresh.mockReset();
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, 'visibilityState');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the morning after a question that had no answer yet', () => {
  const settled = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
  function sight(state: 'hidden' | 'visible'): void {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    fireEvent(document, new Event('visibilitychange'));
  }

  it('yesterday’s figures go at once, the morning asks for itself, and the late answer of the evening draws nothing', async () => {
    const route = standInRoute();
    // Next hands the same page out again, after the chat for example: it is looked at anew.
    const kept = { day: TODAY, waiting: false };
    const page = (
      <FreshDay account={ACCOUNT} lang="en" drawn={kept}>
        <p>OMR 1,250</p>
      </FreshDay>
    );
    render(page).unmount();
    const evening = onItsWay();
    route.says.here = evening.say;
    render(page);
    await settled();
    expect(screen.queryByText('OMR 1,250')).not.toBeNull();
    expect(route.ops()).toEqual(['here']);

    const morning = onItsWay();
    route.says.here = morning.say;
    sight('hidden');
    vi.setSystemTime(Date.now() + 23 * HOUR);
    sight('visible');
    expect(screen.queryByText('OMR 1,250')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Getting your day ready…');
    expect(route.ops()).toEqual(['here', 'here']);

    evening.comes(answered({ day: TODAY }));
    await settled();
    expect(h.router.refresh).not.toHaveBeenCalled();
    expect(screen.queryByText('OMR 1,250')).toBeNull();
    expect(h.load).not.toHaveBeenCalled();

    morning.comes(answered({ day: '2031-03-05' }));
    await settled();
    expect(h.load.mock.calls).toEqual([['/qareen']]);
    expect(route.unplanned).toEqual([]);
  });
});

describe('the round button into the chat', () => {
  const SCREEN = 844;
  /** Where the two parts stand in the page, in px from its top: both below the screen at first. */
  const PLACE: Record<string, [top: number, bottom: number]> = {
    'qareen-ask': [924, 1116],
    'qareen-end': [4000, 4040],
  };

  /** Observers as a browser has them: each tells once where a part stands, then of a change only. */
  function standInObservers() {
    type Watched = { el: Element; inside: boolean | null; look: () => void };
    const watched: Watched[] = [];
    let scrolled = 0;
    class Observer {
      private readonly margins: number[];
      constructor(
        private readonly tell: (entries: unknown[]) => void,
        { rootMargin }: { rootMargin: string }
      ) {
        this.margins = rootMargin.split(' ').map((m) => parseFloat(m));
      }
      observe(el: Element): void {
        const w: Watched = { el, inside: null, look: () => this.look(w) };
        watched.push(w);
      }
      private look(w: Watched): void {
        const [top, bottom] = PLACE[w.el.id]!.map((y) => y - scrolled) as [number, number];
        const [above, , below] = this.margins as [number, number, number];
        const inside = bottom > -above && top < SCREEN + below;
        if (inside === w.inside) return;
        w.inside = inside;
        this.tell([{ target: w.el, isIntersecting: inside, boundingClientRect: { top, bottom } }]);
      }
      disconnect(): void {}
    }
    vi.stubGlobal('IntersectionObserver', Observer);
    /** The page stands at this place now; whatever lay between was never on the screen. */
    return (to: number) =>
      act(() => {
        scrolled = to;
        for (const w of watched) w.look();
      });
  }

  it('comes when he jumps past the "Ask Qareen" card in one step, and goes at the end of the page and back at its top', () => {
    const jumpTo = standInObservers();
    render(
      <>
        <section id="qareen-ask" />
        <p id="qareen-end" />
        <AskFab lang="en" />
      </>
    );
    const button = () => screen.queryByRole('link', { name: 'Ask Qareen' });
    jumpTo(0);
    expect(button()).toBeNull();
    jumpTo(1600);
    expect(button()).not.toBeNull();
    jumpTo(3300);
    expect(button(), 'the last line is on the screen').toBeNull();
    jumpTo(1600);
    expect(button()).not.toBeNull();
    jumpTo(0);
    expect(button()).toBeNull();
    jumpTo(600);
    expect(button(), 'the card itself is on the screen').toBeNull();
  });
});
