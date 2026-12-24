// @vitest-environment node
/**
 * Qareen (2026-12): is the day on the screen still today's, and still his? (lib/qareen/fresh.ts)
 *
 * Yesterday's figures must never stand as today's (owner, 2026-12-19), and a page is left open
 * over night every night: with the sign-in ended by the morning, without a signal in the van, on a
 * phone whose clock is wrong. So the figures go before anything is asked, and the server is asked
 * before anything is loaded: a load without an answer is the browser's own error page.
 *
 * And a day he can read is not taken from him without a reason: a copy that Next kept for a moment
 * is asked about, and drawn anew only if something may have changed since.
 *
 * The rules are tested one by one, then in stories: a tab here has a phone with a clock of its own
 * and does with the rules what components/qareen/FreshDay.tsx does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askServer, hasTurned, isKeptCopy, isStillGood, noteShown, type Reply } from '@/lib/qareen/browser';
import { freshen, look, type Certain, type DayView, type Look } from '@/lib/qareen/fresh';
import { omanDateISO } from '@/lib/tz';

const HOUR = 60 * 60 * 1000;

describe('what the phone can tell by itself, at an opening or a return', () => {
  const ordinary = { opening: false, turned: false, doubt: false, kept: false, good: false, waiting: false, awayMs: 0, sinceReadMs: 0 };
  it.each<[string, Partial<typeof ordinary>, Look]>([
    ['nothing out of the ordinary', {}, 'leave_it'],
    ['a day that was read hours ago, looked at again and again', { sinceReadMs: 9 * HOUR, awayMs: HOUR }, 'leave_it'],
    ['almost four hours out of sight', { awayMs: 4 * HOUR - 1 }, 'leave_it'],
    ['four hours out of sight', { awayMs: 4 * HOUR }, 'again'],
    ['"not ready yet", read less than a minute ago', { waiting: true, sinceReadMs: 59_999 }, 'leave_it'],
    ['"not ready yet", read a minute ago', { waiting: true, sinceReadMs: 60_000 }, 'again'],
    ['a copy that was kept, and something may have changed since', { opening: true, kept: true }, 'again'],
    ['a copy that was kept and is still good', { opening: true, kept: true, good: true }, 'ask'],
    ['the same on a phone with a wrong date', { opening: true, kept: true, good: true, doubt: true }, 'ask'],
    ['the same of "not ready yet": his day may have come', { opening: true, kept: true, good: true, waiting: true }, 'again'],
    ['the same of yesterday', { opening: true, kept: true, good: true, turned: true }, 'turned'],
    ['the phone’s date is not the page’s, at the opening', { opening: true, doubt: true }, 'ask'],
    ['the phone’s date is not the page’s, asked less than a minute ago', { doubt: true, sinceReadMs: 59_999 }, 'leave_it'],
    ['the phone’s date is not the page’s, asked a minute ago', { doubt: true, sinceReadMs: 60_000 }, 'ask'],
    ['a copy that was kept, on a phone with a wrong date', { opening: true, kept: true, doubt: true }, 'again'],
    ['another day than when the page was first shown', { turned: true }, 'turned'],
    ['another day, whatever else is true', { turned: true, opening: true, kept: true, doubt: true, waiting: true, awayMs: 9 * HOUR }, 'turned'],
  ])('%s', (_name, change, want) => {
    expect(look({ ...ordinary, ...change })).toBe(want);
  });
});

describe('what happens then: the server is asked, and nothing is loaded without its answer', () => {
  const SAME: Reply<{ day: string }> = { kind: 'answered', body: { day: '2031-03-04' } };
  const NEXT: Reply<{ day: string }> = { kind: 'answered', body: { day: '2031-03-05' } };
  // Last: is the page that was asked about his, and today's? Where he is may be asked only then.
  it.each<[Exclude<Look, 'leave_it'>, string, Reply<{ day: string }>, string[], Certain]>([
    ['ask', 'it is the page’s day', SAME, ['ask'], 'yes'],
    ['ask', 'it is another day', NEXT, ['ask', 'getting', 'load'], 'no'],
    ['ask', 'no answer', { kind: 'failed' }, ['ask'], 'no_answer'],
    ['ask', 'signed out', { kind: 'signed_out' }, ['ask', 'load'], 'no'],
    ['ask', 'somebody else is signed in', { kind: 'other_account' }, ['ask', 'load'], 'no'],
    ['again', 'it is the page’s day', SAME, ['ask', 'redraw'], 'yes'],
    ['again', 'it is another day', NEXT, ['ask', 'getting', 'load'], 'no'],
    ['again', 'no answer', { kind: 'failed' }, ['ask'], 'no_answer'],
    ['again', 'signed out', { kind: 'signed_out' }, ['ask', 'load'], 'no'],
    ['again', 'somebody else is signed in', { kind: 'other_account' }, ['ask', 'load'], 'no'],
    ['turned', 'it is another day', NEXT, ['getting', 'ask', 'getting', 'load'], 'no'],
    // The phone's clock was put right, or wrong: the figures are off already, so they come anew.
    ['turned', 'it is the page’s day', SAME, ['getting', 'ask', 'getting', 'load'], 'no'],
    ['turned', 'no answer', { kind: 'failed' }, ['getting', 'ask', 'unread'], 'no_answer'],
    ['turned', 'signed out', { kind: 'signed_out' }, ['getting', 'ask', 'load'], 'no'],
    ['turned', 'somebody else is signed in', { kind: 'other_account' }, ['getting', 'ask', 'load'], 'no'],
  ])('%s: %s', async (why, _name, reply, want, certain) => {
    const steps: string[] = [];
    const said = await freshen(why, '2031-03-04', {
      show: (view) => steps.push(view),
      ask: async () => {
        steps.push('ask');
        return reply;
      },
      load: () => steps.push('load'),
      redraw: () => steps.push('redraw'),
    });
    expect([steps, said]).toEqual([want, certain]);
  });
});

/** The real time, and by how much this phone's clock is wrong. */
const time = { real: 0, wrongBy: 0 };
const at = (iso: string) => {
  time.real = Date.parse(iso);
  vi.setSystemTime(time.real + time.wrongBy);
};
const serversDay = () => omanDateISO(new Date(time.real));
/** What this app's server answers to op `here`. */
let server: 'fine' | 'signed_out' | 'other_account' | 'no signal';

/** One tab of his phone. At an opening, a return and a tap it does what FreshDay.tsx does. */
class Tab {
  view: DayView = 'page';
  /** Everything that happened, in order; a view only when it changes. */
  steps: string[] = [];
  loads = 0;
  drawn: { day: string; waiting: boolean };
  private readAt = 0;
  private hiddenAt = 0;

  private constructor(private readonly waiting: boolean) {
    this.drawn = this.byServer();
  }
  /** A page opened now. `alive`: when its script takes it over; the server drew it before. */
  static async open({ waiting = false, alive }: { waiting?: boolean; alive?: string } = {}): Promise<Tab> {
    const tab = new Tab(waiting);
    if (alive) at(alive);
    await tab.appears();
    return tab;
  }
  private byServer = () => ({ day: serversDay(), waiting: this.waiting });

  /** A page appears: this one again, when he comes back to it by a link or by Back. */
  async appears(): Promise<void> {
    const why = this.seen({ opening: true, kept: isKeptCopy(this.drawn), good: isStillGood(this.drawn), awayMs: 0 });
    noteShown(this.drawn);
    this.readAt = Date.now();
    await this.go(why);
  }
  hides(): void {
    this.hiddenAt = Date.now();
  }
  comesBack(): Promise<void> {
    return this.go(this.seen({ opening: false, kept: false, good: false, awayMs: Date.now() - this.hiddenAt }));
  }
  /** The browser itself had kept the whole document. */
  restored(): Promise<void> {
    return this.go(this.seen({ opening: false, kept: true, good: false, awayMs: 0 }));
  }
  tryAgain(): Promise<void> {
    return this.go(this.view === 'page' ? 'again' : 'turned');
  }

  private seen(now: { opening: boolean; kept: boolean; good: boolean; awayMs: number }): Look {
    return look({
      ...now,
      turned: hasTurned(this.drawn),
      doubt: omanDateISO() !== this.drawn.day,
      waiting: this.drawn.waiting,
      sinceReadMs: now.opening ? 0 : Math.abs(Date.now() - this.readAt),
    });
  }
  private async go(why: Look): Promise<void> {
    if (why === 'leave_it') return;
    this.readAt = Date.now();
    let anew = false;
    await freshen(why, this.drawn.day, {
      show: (view) => {
        if (view !== this.view) this.steps.push(view);
        this.view = view;
      },
      ask: async () => {
        this.steps.push('ask');
        if (server === 'fine') return { kind: 'answered', body: { day: serversDay() } };
        return { kind: server === 'no signal' ? 'failed' : server };
      },
      load: () => {
        this.steps.push('load');
        this.loads += 1;
        anew = true;
      },
      redraw: () => {
        this.steps.push('redraw');
        anew = true;
      },
    });
    // No story here needs half as many: a circle must fail, not hang.
    if (this.steps.length > 40) throw new Error(`In a circle: ${this.steps.slice(-6).join(', ')}`);
    // With his sign-in ended, or another man's, the load leads away from this page.
    if (!anew || server !== 'fine') return;
    this.drawn = this.byServer();
    this.view = 'page';
    await this.appears();
  }
}

describe('a page left open', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    time.wrongBy = 0;
    server = 'fine';
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  /** Out of sight from now until then. */
  const awayUntil = async (tab: Tab, iso: string) => {
    tab.hides();
    at(iso);
    await tab.comesBack();
  };

  it('looked at through the day: nothing is asked, nothing moves', async () => {
    at('2031-03-04T03:30:00Z'); // 07:30 in Oman
    const tab = await Tab.open();
    for (const iso of ['2031-03-04T04:30:00Z', '2031-03-04T08:00:00Z', '2031-03-04T11:59:00Z']) await awayUntil(tab, iso);
    expect(tab.steps).toEqual([]);
    expect(tab.view).toBe('page');
  });

  describe('over night', () => {
    let tab: Tab;
    beforeEach(async () => {
      at('2031-03-04T15:00:00Z');
      tab = await Tab.open();
    });
    const nextMorning = () => awayUntil(tab, '2031-03-05T03:30:00Z');

    it('still signed in: the figures go first, then the server is asked, then today’s page is loaded', async () => {
      await nextMorning();
      expect(tab.steps).toEqual(['getting', 'ask', 'load']);
      expect(tab.view).toBe('page');
      expect(tab.drawn.day).toBe('2031-03-05');
    });

    it('the sign-in has ended, as every morning: the figures go, and the load leads to the sign-in', async () => {
      server = 'signed_out';
      await nextMorning();
      expect(tab.steps).toEqual(['getting', 'ask', 'load']);
      expect(tab.view).toBe('getting');
    });

    it('without a signal: no figure, "cannot be reached", and nothing is loaded until "Try again" finds one', async () => {
      server = 'no signal';
      await nextMorning();
      expect(tab.steps).toEqual(['getting', 'ask', 'unread']);
      await tab.tryAgain();
      expect(tab.view).toBe('unread');
      expect(tab.loads).toBe(0);
      server = 'fine';
      await tab.tryAgain();
      expect(tab.loads).toBe(1);
      expect(tab.view).toBe('page');
      expect(tab.drawn.day).toBe('2031-03-05');
    });
  });

  describe('on a phone whose clock is wrong', () => {
    it.each([
      ['a year ahead', 365 * 24 * HOUR],
      ['three days behind', -72 * HOUR],
      ['ten hours behind', -10 * HOUR],
      ['eleven hours ahead', 11 * HOUR],
      ['two hours ahead', 2 * HOUR],
    ])('%s: it never loads itself again and again, and next morning yesterday’s figures are gone', async (_name, wrongBy) => {
      time.wrongBy = wrongBy;
      at('2031-03-04T04:00:00Z');
      const tab = await Tab.open();
      for (const h of ['05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19']) {
        await awayUntil(tab, `2031-03-04T${h}:20:00Z`);
        expect(tab.view, h).toBe('page');
        expect(tab.drawn.day, h).toBe('2031-03-04');
      }
      // Once at most: at the phone's own midnight, wherever in the day that falls.
      expect(tab.loads).toBeLessThanOrEqual(1);
      const before = tab.loads;
      await awayUntil(tab, '2031-03-05T03:30:00Z');
      expect(tab.drawn.day).toBe('2031-03-05');
      expect(tab.view).toBe('page');
      expect(tab.loads).toBe(before + 1);
      await awayUntil(tab, '2031-03-05T03:40:00Z');
      expect(tab.loads).toBe(before + 1);
    });

    it('behind, and the sign-in has ended: to the sign-in all the same', async () => {
      time.wrongBy = -10 * HOUR;
      at('2031-03-04T04:00:00Z');
      const tab = await Tab.open();
      // Its date was not the page's when it was opened.
      expect(tab.steps).toEqual(['ask']);
      server = 'signed_out';
      await awayUntil(tab, '2031-03-05T03:30:00Z');
      expect(tab.steps).toEqual(['ask', 'getting', 'ask', 'load']);
    });

    it('put right, or wrong, while the page is open: loaded once, then quiet', async () => {
      at('2031-03-04T04:00:00Z');
      const tab = await Tab.open();
      time.wrongBy = 48 * HOUR;
      await awayUntil(tab, '2031-03-04T04:01:00Z');
      expect(tab.loads).toBe(1);
      for (const s of ['10', '20', '30']) await awayUntil(tab, `2031-03-04T04:01:${s}Z`);
      expect(tab.loads).toBe(1);
      expect(tab.view).toBe('page');
    });

    it('three days ahead: one small question at the opening, not one at each return, and no load and no redraw', async () => {
      time.wrongBy = 72 * HOUR;
      at('2031-03-04T06:00:00Z');
      const tab = await Tab.open();
      for (const s of ['11', '22', '33', '44', '55']) await awayUntil(tab, `2031-03-04T06:00:${s}Z`);
      expect(tab.steps).toEqual(['ask']);
    });
  });

  describe('a screen that waits for his page ("not ready yet")', () => {
    let tab: Tab;
    beforeEach(async () => {
      at('2031-03-04T03:00:00Z');
      tab = await Tab.open({ waiting: true });
    });

    it('is read again when he comes back, a minute after it was read at the earliest, and in its place', async () => {
      await awayUntil(tab, '2031-03-04T03:00:40Z');
      expect(tab.steps).toEqual([]);
      await awayUntil(tab, '2031-03-04T03:01:05Z');
      expect(tab.steps).toEqual(['ask', 'redraw']);
      // Counted from the last reading.
      await awayUntil(tab, '2031-03-04T03:01:30Z');
      expect(tab.steps).toEqual(['ask', 'redraw']);
    });

    it('without a signal it stays as it is', async () => {
      server = 'no signal';
      await awayUntil(tab, '2031-03-04T03:10:00Z');
      expect(tab.steps).toEqual(['ask']);
      expect(tab.view).toBe('page');
    });
  });

  describe('a copy that was kept', () => {
    let tab: Tab;
    beforeEach(async () => {
      at('2031-03-04T06:00:00Z');
      tab = await Tab.open();
    });

    it.each([
      ['back from the chat within half a minute', '2031-03-04T06:00:20Z', ['ask']],
      ['by the Back button, almost five minutes old', '2031-03-04T06:04:59Z', ['ask']],
      ['by the Back button, five minutes old', '2031-03-04T06:05:00Z', ['ask', 'redraw']],
      ['by the Back button, three hours old', '2031-03-04T09:00:00Z', ['ask', 'redraw']],
    ])('%s: the server is asked, and an old one is read again in its place', async (_name, iso, steps) => {
      at(iso);
      await tab.appears();
      expect(tab.steps).toEqual(steps);
      expect(tab.view).toBe('page');
    });

    it('back within half a minute, but he has closed a note meanwhile: it is read again', async () => {
      vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }));
      // It may have arrived, whatever came back.
      await askServer('done', 'cqareenfixture0000000001', { id: '71' });
      vi.unstubAllGlobals();
      at('2031-03-04T06:00:20Z');
      await tab.appears();
      expect(tab.steps).toEqual(['ask', 'redraw']);
    });

    it('without a signal, or with the engine down: his day stays there', async () => {
      server = 'no signal';
      at('2031-03-04T06:00:20Z');
      await tab.appears();
      expect(tab.steps).toEqual(['ask']);
      expect(tab.view).toBe('page');
    });

    it('of a screen that waits for his page: read again at once, for his day may have come', async () => {
      const waits = await Tab.open({ waiting: true });
      at('2031-03-04T06:00:20Z');
      await waits.appears();
      expect(waits.steps).toEqual(['ask', 'redraw']);
    });

    it('of a moment ago, from the other side of midnight: its figures are taken off before anything else', async () => {
      at('2031-03-04T19:59:50Z');
      const late = await Tab.open();
      at('2031-03-04T20:00:10Z');
      await late.appears();
      expect(late.steps).toEqual(['getting', 'ask', 'load']);
    });

    it('of yesterday, by the Back button: its figures are taken off before anything else', async () => {
      at('2031-03-05T03:00:00Z');
      await tab.appears();
      expect(tab.steps).toEqual(['getting', 'ask', 'load']);
      expect(tab.drawn.day).toBe('2031-03-05');
    });

    it('by the browser itself, the whole document: read again too', async () => {
      await tab.restored();
      expect(tab.steps).toEqual(['ask', 'redraw']);
    });

    it('and somebody else is signed in now: the document is loaded for him, and this page is not drawn again', async () => {
      server = 'other_account';
      await tab.appears();
      expect(tab.steps).toEqual(['ask', 'load']);
    });
  });

  it('four hours and more out of sight on the same day: read again in its place; without a signal his plan stays', async () => {
    at('2031-03-04T03:00:00Z');
    const tab = await Tab.open();
    await awayUntil(tab, '2031-03-04T07:00:00Z');
    expect(tab.steps).toEqual(['ask', 'redraw']);
    server = 'no signal';
    await awayUntil(tab, '2031-03-04T11:30:00Z');
    expect(tab.steps).toEqual(['ask', 'redraw', 'ask']);
    expect(tab.view).toBe('page');
  });

  describe('drawn on one day and alive on the next', () => {
    it('two seconds before midnight and three after it: asked, taken off, and today’s page is loaded', async () => {
      at('2031-03-04T19:59:58Z');
      const tab = await Tab.open({ alive: '2031-03-04T20:00:03Z' });
      expect(tab.steps).toEqual(['ask', 'getting', 'load']);
      expect(tab.drawn.day).toBe('2031-03-05');
      expect(tab.view).toBe('page');
    });

    it('alive only the next morning, the sign-in ended: loaded, which leads to the sign-in', async () => {
      at('2031-03-04T15:00:00Z');
      server = 'signed_out';
      const tab = await Tab.open({ alive: '2031-03-05T03:30:00Z' });
      expect(tab.steps).toEqual(['ask', 'load']);
    });

    it('the same without a signal: nothing is loaded, and at a return a minute later the server is asked again', async () => {
      at('2031-03-04T15:00:00Z');
      server = 'no signal';
      const tab = await Tab.open({ alive: '2031-03-05T03:30:00Z' });
      expect(tab.steps).toEqual(['ask']);
      server = 'fine';
      await awayUntil(tab, '2031-03-05T03:30:59Z');
      expect(tab.steps).toEqual(['ask']);
      await awayUntil(tab, '2031-03-05T03:31:59Z');
      expect(tab.steps).toEqual(['ask', 'ask', 'getting', 'load']);
      expect(tab.drawn.day).toBe('2031-03-05');
    });
  });
});
