/**
 * The older forms, 2026-12-23: a page load that the app makes itself (lib/navigate.ts hardReplace).
 *
 * A form whose page is older than his last save has it loaded again, and a submit ends in a page
 * load too. On a weak link that takes seconds, and he does not stand and wait. The page came over
 * the one he had gone to meanwhile, cut off a photo that was still going up, and without a signal
 * the browser's own error page took the place of the whole app.
 *
 * Now, with the real modules (jsdom cannot load a page: `location.replace` is a stand-in here):
 *   - it waits for what this tab is still sending, and for a signal; with neither it loads at once;
 *   - it is given up when he goes elsewhere, while it waits and while it loads, and nothing is
 *     left listening; and it is not begun when he had tapped elsewhere before it was asked for;
 *   - the shut form says what it waits for, and asks for its page again where nobody loads it;
 *   - Work and Today are loaded again when something of his has arrived without them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import { DrawAgain, LIST_WAITS_FOR_PHOTO } from '@/components/nmwc/DrawAgain';
import { NextPageWaits, PageOnItsWay } from '@/components/nmwc/PageOnItsWay';
import { SubmitNoticeBox } from '@/components/nmwc/SubmitNoticeBox';
import { announceSignOut } from '@/lib/device-drafts';
import { goesUp, type GoingUp } from '@/lib/going-up';
import { LEAVE_FORM_QUESTION, useLeaveGuard } from '@/lib/leave-guard';
import { hardReplace } from '@/lib/navigate';
import { pageIsGoing, pageLoad, setPageLoad } from '@/lib/page-load';
import { forgetLateArrival, lateArrival, noteLateArrival } from '@/lib/saved-since-load';
import { postForm } from '@/lib/submit-client';

const FORM = '/customers/new?edit=d7';
const PHOTO = 'A photo is still going up. The page opens when it is in.';
const SEND = 'What you sent is still on its way. The page opens when it has its answer.';
const SIGNAL = 'No signal. The page opens when there is signal again.';
const ANOTHER = 'Another form that you sent is still on its way. The page opens when it has its answer.';
const OPENING = 'Opening what you saved last…';
const NEXT = 'Opening the next page…';

/** Each page load that was asked of the browser, and each that was stopped, in order. */
let browser: string[];
const loads = () => browser.filter((x) => x !== 'stop');
/** What is listened to since the test began: `<type>` for each listener that is still there. */
let listening: string[];
let ends: Array<() => void>;

/** Something of his that is on its way. The returned function ends it. */
function onItsWay(what: GoingUp): () => Promise<void> {
  let end!: () => void;
  void goesUp(what, new Promise<void>((r) => (end = r)));
  ends.push(end);
  return () => act(async () => end());
}
let online: boolean;
/** Each test an hour after the one before: a sign-out in that one is long over. */
let clock = new Date('2026-12-23T08:00:00.000Z').getTime();
/** The signal goes or comes, and the phone says so. */
const signal = (is: boolean) =>
  act(async () => {
    online = is;
    window.dispatchEvent(new Event(is ? 'online' : 'offline'));
  });
/** By the browser: the address changes first, then it says so. */
const goBack = (to: string) =>
  act(async () => {
    window.history.replaceState(null, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

const tapped = vi.fn();
/** The app around the form: next/link takes the tap in its own handler, and draws that page. */
function App({ children }: { children?: ReactNode }) {
  const go = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    browser.push(`router ${e.currentTarget.getAttribute('href')}`);
    tapped();
  };
  return (
    <main>
      {children}
      {['/today', '/work', FORM].map((href) => (
        <a key={href} href={href} onClick={go}>
          {href}
        </a>
      ))}
      <a href="/customers" target="_blank" rel="noreferrer" onClick={go}>
        new tab
      </a>
      <a href="tel:+96891234567" onClick={go}>
        call
      </a>
      <button type="button" onClick={tapped}>
        a button
      </button>
    </main>
  );
}
const tap = (name: string, init?: object) => fireEvent.click(screen.getByText(name), init);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime((clock += 60 * 60_000));
  browser = [];
  listening = [];
  ends = [];
  online = true;
  tapped.mockReset();
  window.history.replaceState(null, '', FORM);
  const at = window.location;
  vi.stubGlobal('location', {
    get href() {
      return at.href;
    },
    get origin() {
      return at.origin;
    },
    get pathname() {
      return at.pathname;
    },
    get search() {
      return at.search;
    },
    replace: (url: string) => void browser.push(url),
  });
  vi.stubGlobal('stop', () => void browser.push('stop'));
  vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
  for (const on of [window, document] as const) {
    const [add, remove] = [on.addEventListener.bind(on), on.removeEventListener.bind(on)];
    const there = new Map<unknown, string>();
    vi.spyOn(on, 'addEventListener').mockImplementation(((type: string, f: EventListener, o?: AddEventListenerOptions) => {
      there.set(f, type);
      listening.push(type);
      add(type, f, o);
    }) as typeof on.addEventListener);
    vi.spyOn(on, 'removeEventListener').mockImplementation(((type: string, f: EventListener, o?: EventListenerOptions) => {
      if (there.delete(f)) listening.splice(listening.indexOf(type), 1);
      remove(type, f, o);
    }) as typeof on.removeEventListener);
  }
});
afterEach(async () => {
  cleanup();
  window.dispatchEvent(new PopStateEvent('popstate')); // Back ends whatever is under way.
  setPageLoad(null);
  ends.forEach((end) => end());
  await vi.advanceTimersByTimeAsync(0);
  forgetLateArrival();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Of ours. React and the test's own app listen to more. */
const ofTheLoad = () => listening.filter((t) => /^(click|popstate|online|nmwc:signing-out)$/.test(t)).sort();

describe('when it loads', () => {
  it('with nothing to wait for: at once, in the same tick', () => {
    hardReplace(FORM);
    expect(browser).toEqual([FORM]);
    expect(pageLoad()).toMatchObject({ url: FORM, waitsFor: null });
  });

  it.each([
    ['a photo that goes straight on a customer', 'photo'],
    ['the send of another form', 'send'],
  ] as const)('%s is on its way: when that has ended', async (_what, what) => {
    const end = onItsWay(what);
    hardReplace(FORM);
    await pass(60_000);
    expect(browser).toEqual([]);
    expect(pageLoad()).toMatchObject({ url: FORM, waitsFor: what });
    await end();
    expect(browser).toEqual([FORM]);
    expect(pageLoad()).toMatchObject({ waitsFor: null });
  });

  it('a photo that did not get on holds it no longer than one that did', async () => {
    let fail!: (e: Error) => void;
    goesUp('photo', new Promise((_, no) => (fail = no))).catch(() => undefined);
    hardReplace(FORM);
    await act(async () => fail(new Error('gone')));
    expect(browser).toEqual([FORM]);
  });

  it('without a signal: when it is there again', async () => {
    await signal(false);
    hardReplace(FORM);
    await pass(60_000);
    expect(browser).toEqual([]);
    expect(pageLoad()).toMatchObject({ waitsFor: 'signal' });
    await signal(true);
    expect(browser).toEqual([FORM]);
  });

  // Some phones say that they have no network and are wrong: "It arrived" stood there, and nothing came after it.
  it('the phone says that there is none, and the server has just answered: at once. A moment later it is believed again', async () => {
    await signal(false);
    const says = (body: string) =>
      vi.stubGlobal('fetch', async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }));
    // A database that did not answer is no answer about his form either: he will send it again.
    says('{"ok":false,"code":"DB_UNAVAILABLE","message":"-"}');
    await act(async () => void (await postForm('customer-edit', {})));
    hardReplace(FORM, 'shut');
    expect(browser).toEqual([]);
    says('{"ok":true,"data":{}}');
    await act(async () => void (await postForm('customer-edit', {})));
    hardReplace('/work');
    expect(browser).toEqual(['/work']);
    await goBack(FORM);
    await pass(251);
    hardReplace(FORM, 'shut');
    expect(browser).toEqual(['/work']);
    expect(pageLoad()).toMatchObject({ waitsFor: 'signal' });
  });

  it('one after the other, each named while it is waited for, and what begins meanwhile too', async () => {
    const photo = onItsWay('photo');
    const send = onItsWay('send');
    hardReplace(FORM);
    expect(pageLoad()?.waitsFor).toBe('photo');
    await photo();
    expect(pageLoad()?.waitsFor, 'the photo is in').toBe('send');
    const next = onItsWay('photo');
    await send();
    expect(pageLoad()?.waitsFor).toBe('photo');
    await signal(false);
    await next();
    expect(pageLoad()?.waitsFor).toBe('signal');
    expect(browser).toEqual([]);
    await signal(true);
    expect(browser).toEqual([FORM]);
  });

  it('the answer that ends in it does not hold it: a form\'s own send is over by then', async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal('fetch', () => new Promise<Response>((r) => (answer = r)));
    const submitted = postForm('customer-edit', {}).then(() => {
      hardReplace('/customers/c1');
      return [...browser];
    });
    // Another page is asked for while it is on its way: that one waits.
    hardReplace(FORM);
    expect(pageLoad()?.waitsFor).toBe('send');
    await goBack(FORM);
    await act(async () =>
      answer(new Response('{"ok":true,"data":{}}', { status: 200, headers: { 'content-type': 'application/json' } }))
    );
    expect(await submitted, 'in the same tick').toEqual(['/customers/c1']);
  });

  it('a second one takes the place of the first: while that waits, and while it loads', async () => {
    const end = onItsWay('photo');
    hardReplace(FORM);
    hardReplace('/work');
    await end();
    expect(browser).toEqual(['/work']);
    hardReplace(FORM);
    expect(browser, 'the browser gives the first one up').toEqual(['/work', FORM]);
    expect(ofTheLoad(), 'one of each').toEqual(['click', 'nmwc:signing-out', 'popstate']);
  });

  it('…and where the second has to wait, the first does not come in the meantime', async () => {
    hardReplace(FORM);
    await signal(false);
    hardReplace('/work');
    expect(browser).toEqual([FORM, 'stop']);
    await signal(true);
    expect(browser).toEqual([FORM, 'stop', '/work']);
  });
});

describe('he goes elsewhere: it is given up, once, and nothing is left listening', () => {
  const ways = {
    'a link': () => act(async () => void tap('/today')),
    'Back or Forward': () => goBack('/work'),
    'Sign out': () => act(async () => announceSignOut()),
  };
  const reasons = {
    'a photo': async () => onItsWay('photo'),
    'a send': async () => onItsWay('send'),
    'a signal': async () => {
      await signal(false);
      return () => signal(true);
    },
  };

  it.each(Object.keys(ways) as (keyof typeof ways)[])('%s, while it waits', async (way) => {
    render(<App />);
    for (const reason of Object.keys(reasons) as (keyof typeof reasons)[]) {
      const end = await reasons[reason]();
      hardReplace(window.location.pathname + window.location.search, 'shut');
      expect(pageIsGoing(), reason).toBe(true);
      await ways[way]();
      expect(pageIsGoing(), reason).toBe(false);
      expect(ofTheLoad(), reason).toEqual([]);
      await end();
      await pass(60_000); // Sign out is over by then, too.
    }
    expect(loads().filter((x) => !x.startsWith('router')), 'no page was loaded').toEqual([]);
    expect(browser, 'and nothing was stopped: a photo is still going up').not.toContain('stop');
  });

  it('a link, while it loads: stopped before the link\'s own request begins, and the tap goes its way', async () => {
    render(<App />);
    hardReplace(FORM);
    tap('/today');
    expect(browser).toEqual([FORM, 'stop', 'router /today']);
    expect(ofTheLoad()).toEqual([]);
    tap('/work');
    expect(browser.slice(3), 'once').toEqual(['router /work']);
  });

  it('Back or Forward, while it loads: the browser gives it up by itself', async () => {
    render(<App />);
    hardReplace(FORM);
    await goBack('/work');
    expect(browser).toEqual([FORM]);
    expect(ofTheLoad()).toEqual([]);
    // From then on a link is the router's alone: a photo of the page he is on now is not cut off.
    tap('/today');
    expect(browser).toEqual([FORM, 'router /today']);
  });

  it('Sign out, while it loads: stopped before the sign-out begins, and none comes over that', async () => {
    hardReplace(FORM);
    announceSignOut();
    expect(browser).toEqual([FORM, 'stop']);
    expect(ofTheLoad()).toEqual([]);
    // The answer to something he had sent comes while it is on its way.
    hardReplace('/work');
    expect(browser).toEqual([FORM, 'stop']);
    expect(pageIsGoing()).toBe(false);
    // It failed, and he is still here: not for good.
    await pass(30_000);
    hardReplace('/work');
    expect(browser).toEqual([FORM, 'stop', '/work']);
  });

  it('…nor is the next man who signs in on this phone held by it', () => {
    announceSignOut();
    window.history.replaceState(null, '', '/today');
    hardReplace('/work');
    expect(browser).toEqual(['/work']);
  });

  // On a weak link the page that he tapped takes a moment, and the answer to a send of his came in
  // between. Work was loaded over it; and ended as that page was drawn, it took the rest of it along:
  // "This page could not load."
  describe('he had gone elsewhere before it was asked for', () => {
    const draws = async (view: ReturnType<typeof render>, at: string) => {
      window.history.replaceState(null, '', at);
      view.unmount();
      const next = render(<App />);
      await pass(60_000);
      return next;
    };

    it('by a link: no page is asked for, he is where he tapped, and the lists know that something arrived', async () => {
      const form = render(<App />);
      tap('/today');
      hardReplace('/work');
      expect(pageIsGoing()).toBe(false);
      expect(ofTheLoad()).toEqual([]);
      expect(lateArrival()).toBe(true);
      await draws(form, '/today');
      expect(browser).toEqual(['router /today']);
    });

    it('by Back or Forward: the same', async () => {
      const form = render(<App />);
      await goBack('/customers');
      hardReplace('/work');
      expect(lateArrival()).toBe(true);
      await draws(form, '/customers');
      expect(browser).toEqual([]);
    });

    // Next draws a page that it has in memory in its own listener for Back. Heard after that one, the
    // page he comes to would be taken for the page he leaves. (jsdom lets a capturing listener go
    // first, as WebKit does. Chrome does not, and says 'back' here: nothing asks for more than that.)
    it('Back to a page that is drawn at once: it is the page before it that he has left', async () => {
      const form = render(<App />);
      const router = () => {
        form.unmount();
        render(<App />);
      };
      window.addEventListener('popstate', router);
      vi.resetModules(); // The listeners of the app come after the router's, as when a form is opened by a tap.
      const { onHisWay } = await import('@/lib/leave-guard');
      await goBack('/customers');
      window.removeEventListener('popstate', router);
      expect(onHisWay()).toBe('gone');
    });

    it('a tap on something else than a button changes nothing: the router still has his page on its way', () => {
      render(<App>It arrived</App>);
      tap('/today');
      tap('It arrived');
      tap('call');
      hardReplace('/work');
      expect(loads()).not.toContain('/work');
    });

    it('a tap that led nowhere, and then a button, as on Submit: the page after it is loaded', async () => {
      render(<App />);
      tap('/today');
      tap('a button');
      hardReplace('/work');
      expect(browser).toEqual(['router /today', '/work']);
      await goBack('/customers');
      tap('a button');
      hardReplace('/work');
      expect(browser.slice(2)).toEqual(['/work']);
    });

    it('he is on the page that he tapped, and it stands in the same <main>: that is no going elsewhere any more', () => {
      render(<App />);
      tap('/today');
      window.history.replaceState(null, '', '/today');
      hardReplace('/work');
      expect(browser).toEqual(['router /today', '/work']);
    });

    // React tells a form a moment after its page has gone off the screen that he has left it.
    it('the page that he tapped has just been drawn: the answer to the form before it asks for no page', () => {
      const form = render(<App />);
      tap('/today');
      window.history.replaceState(null, '', '/today');
      form.unmount();
      render(<App />);
      hardReplace('/work');
      expect(loads()).toEqual(['router /today']);
      expect(lateArrival()).toBe(true);
      // A button that he taps there is one of that page: what comes of it counts.
      tap('a button');
      hardReplace('/work');
      expect(loads()).toEqual(['router /today', '/work']);
    });

    it('Back, and Forward again before that page is drawn: he is still on the form in which he tapped Submit', async () => {
      render(<App />);
      tap('a button');
      await goBack('/customers');
      await goBack(FORM);
      hardReplace('/work');
      expect(browser).toEqual(['/work']);
    });

    // Two pages of the way back can have one address: Work, a customer, Work again.
    it('he had gone Back already when he tapped Submit, and goes Back once more to a page of that address: he leaves', async () => {
      render(<App />);
      await goBack('/work');
      tap('a button');
      await goBack('/work');
      hardReplace('/customers/c1');
      expect(browser).toEqual([]);
      expect(lateArrival()).toBe(true);
    });

    it('Back, and the link of the page he goes to before it is drawn: he is still on his way there', async () => {
      render(<App />);
      tap('a button');
      await goBack('/work');
      tap('/work');
      hardReplace('/customers/c1');
      expect(browser).toEqual(['router /work']);
      expect(lateArrival()).toBe(true);
    });

    it('a slow page, and then the link of the page he is on: the same. With Ctrl it opens elsewhere, and says nothing', () => {
      render(<App />);
      tap('/today');
      tap(FORM, { ctrlKey: true });
      hardReplace('/work');
      expect(loads()).not.toContain('/work');
      tap(FORM);
      hardReplace('/work');
      expect(loads()).toContain('/work');
    });

    // A form that he goes Back to can be shut until another page than the one of its address comes:
    // a draft that has got its address since.
    it('the page of a shut form is asked for all the same: after Back, and after a link that does not come', async () => {
      render(<App />);
      await goBack('/customers/new');
      hardReplace(FORM, 'shut');
      expect(browser).toEqual([FORM]);
      tap('/today');
      hardReplace(FORM, 'shut');
      expect(browser).toEqual([FORM, 'stop', 'router /today', FORM]);
    });
  });

  // He taps Work himself while the app loads it. Its grey frame takes the old page off the screen:
  // the load was stopped for that, and begun again.
  it('the router draws the page that he goes to anyway: the load goes on', async () => {
    const old = render(<App />);
    hardReplace('/work');
    tap('/work');
    old.unmount();
    render(<App />);
    await pass(0);
    expect(browser).toEqual(['/work', 'router /work']);
  });

  it.each([
    ['a link to the page that is asked for', '/work', {}],
    ['a link that opens elsewhere', 'new tab', {}],
    ['a call', 'call', {}],
    ['a tap that opens a new tab', '/today', { ctrlKey: true }],
    ['a button', 'a button', {}],
  ])('%s is no going elsewhere', async (_what, name, init) => {
    render(<App />);
    const end = onItsWay('photo');
    hardReplace('/work');
    tap(name, init);
    expect(tapped).toHaveBeenCalled();
    expect(pageIsGoing()).toBe(true);
    await end();
    expect(loads()).toContain('/work');
    tap(name, init);
    expect(browser).not.toContain('stop');
  });

  it('a form asks before he leaves it, and he stays: it is not given up', async () => {
    function Guarded() {
      useLeaveGuard(true);
      return <App />;
    }
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<Guarded />);
    const end = onItsWay('photo');
    hardReplace(FORM);
    tap('/today');
    expect(confirm).toHaveBeenCalledWith(LEAVE_FORM_QUESTION);
    expect(tapped).not.toHaveBeenCalled();
    await end();
    expect(browser).toEqual([FORM]);
  });
});

describe('a form that is shut until its page is there says why (PageOnItsWay)', () => {
  const line = () => screen.getByRole('status').textContent;
  const openNow = () => screen.queryByRole('link', { name: 'Open it now' })?.getAttribute('href') ?? null;
  /** The form: it asks for its page as it is drawn. */
  const shut = () => {
    const view = render(
      <App>
        <PageOnItsWay />
      </App>
    );
    act(() => hardReplace(FORM, 'shut'));
    return view;
  };

  it.each([
    ['photo', PHOTO],
    ['send', SEND],
  ] as const)('a %s is still on its way', async (what, words) => {
    const end = onItsWay(what);
    shut();
    expect(line()).toBe(words);
    expect(openNow(), 'it would be cut off').toBeNull();
    await end();
    expect(line(), 'the line changes, and does not go and come back').toBe(OPENING);
  });

  it('no signal: and a link, for a phone that says so and is wrong', async () => {
    await signal(false);
    shut();
    expect(line()).toBe(`${SIGNAL}Open it now`);
    expect(openNow()).toBe(FORM);
    // To the very page that is asked for: the wait goes on, whatever comes of the tap.
    fireEvent.click(screen.getByRole('link', { name: 'Open it now' }));
    expect(pageLoad()).toMatchObject({ waitsFor: 'signal' });
    await signal(true);
    expect(line()).toBe(OPENING);
    expect(openNow()).toBeNull();
  });

  it('while it loads: nothing in the first second, then what is opening, and after 15 seconds the link', async () => {
    shut();
    await pass(999);
    expect(line()).toBe('');
    await pass(1);
    expect(line()).toBe(OPENING);
    await pass(13_999);
    expect(openNow()).toBeNull();
    await pass(1);
    expect(line()).toBe(`${OPENING}Open it now`);
    expect(openNow()).toBe(FORM);
  });

  it('it is given up, and he is still here: the page is asked for again after two seconds', async () => {
    shut();
    await goBack('/work');
    await goBack(FORM); // Forward, before Work was drawn: the same form is still there.
    expect(line()).toBe('');
    await pass(1_999);
    expect(browser).toEqual([FORM]);
    await pass(1);
    expect(browser).toEqual([FORM, FORM]);
    await pass(60_000);
    expect(browser, 'once').toEqual([FORM, FORM]);
  });

  it('he tapped a link: that page comes first, and this one is asked for again only when it does not come', async () => {
    shut();
    tap('/today');
    // A page that needs a quarter of a minute to begin was stopped here, half drawn.
    await pass(59_000);
    expect(loads()).toEqual([FORM, 'router /today']);
    await pass(2_000);
    expect(loads()).toEqual([FORM, 'router /today', FORM]);
  });

  it('…at once after its time, where the tap led nowhere: he has tapped a button here since', async () => {
    shut();
    tap('/today');
    tap('a button');
    await pass(15_000);
    expect(loads()).toEqual([FORM, 'router /today', FORM]);
  });

  it('…and he went Back before that page came: after two seconds', async () => {
    shut();
    tap('/today');
    await pass(5_000);
    await goBack(FORM);
    await pass(2_000);
    expect(loads()).toEqual([FORM, 'router /today', FORM]);
  });

  it('…and it comes after all, when this one is loading again: that load does not come over it', async () => {
    const view = shut();
    tap('/today');
    await pass(61_000);
    window.history.replaceState(null, '', '/today'); // Next draws it: the address, then the page.
    view.unmount();
    await pass(0);
    expect(browser).toEqual([FORM, 'stop', 'router /today', FORM, 'stop']);
    expect(ofTheLoad()).toEqual([]);
    await pass(60_000);
    expect(loads()).toHaveLength(3);
  });

  it('he went Back, and that page is slow: it is loaded, and the router may draw it meanwhile', async () => {
    const view = shut();
    await goBack('/work');
    await pass(2_000);
    expect(browser).toEqual([FORM, '/work']);
    view.unmount(); // Its grey frame. Stopped now, the rest of it would be cut off.
    await pass(0);
    expect(browser).toEqual([FORM, '/work']);
  });

  it('shut because the app takes him to another page: that one is named, and what is on its way is another form', async () => {
    const end = onItsWay('send');
    render(<App><PageOnItsWay /></App>);
    act(() => hardReplace('/work'));
    expect(line()).toBe(ANOTHER);
    await end();
    expect(line()).toBe(NEXT);
  });

  it('…also where the address stays: "Start a new customer"', async () => {
    window.history.replaceState(null, '', '/customers/new');
    render(<App><PageOnItsWay next /></App>);
    act(() => hardReplace('/customers/new', 'shut'));
    await pass(1_000);
    expect(line()).toBe(NEXT);
  });

  it('Sign out is on its way: it is asked for again when that has not taken him away', async () => {
    shut();
    announceSignOut();
    await pass(28_000);
    expect(loads()).toEqual([FORM]);
    await pass(4_000);
    expect(loads()).toEqual([FORM, FORM]);
  });
});

describe('beside "It arrived": why he is still here', () => {
  const arrived = { tone: 'received', text: '✓ It arrived.' } as const;
  const said = () => screen.getByRole('status').textContent;

  it('a photo or a send holds the next page', async () => {
    render(<SubmitNoticeBox notice={arrived} />);
    expect(said()).toBe('✓ It arrived.');
    const photo = onItsWay('photo');
    const send = onItsWay('send');
    act(() => hardReplace('/work'));
    expect(said()).toBe(`✓ It arrived.${PHOTO}`);
    await photo();
    // "What you sent is still on its way" stood under "It arrived": it is another one.
    expect(said()).toBe(`✓ It arrived.${ANOTHER}`);
    await send();
    expect(said()).toBe('✓ It arrived.');
    expect(browser).toEqual(['/work']);
  });

  it('no signal is not said there: it would seem to take that back', async () => {
    await signal(false);
    render(<SubmitNoticeBox notice={arrived} />);
    act(() => hardReplace('/work'));
    expect(said()).toBe('✓ It arrived.');
  });

  it('beside a button that ends in a page load it is; and nothing where the line of a shut form says it', async () => {
    await signal(false);
    const view = render(<NextPageWaits signal />);
    act(() => hardReplace('/work'));
    expect(view.container.textContent).toBe(SIGNAL);
    const form = render(<PageOnItsWay />);
    expect(view.container.textContent).toBe('');
    expect(form.container.textContent).toContain(SIGNAL);
    form.unmount();
    expect(view.container.textContent).toBe(SIGNAL);
  });
});

describe('Work and Today are loaded again when something of his has arrived without them (DrawAgain)', () => {
  const TODAY = '/today';
  beforeEach(() => window.history.replaceState(null, '', TODAY));
  /** Work or Today, with the ways out of it. */
  const list = () =>
    render(
      <App>
        <DrawAgain />
      </App>
    );

  it('while he is there: at once, and once for each', () => {
    list();
    expect(browser, 'nothing has').toEqual([]);
    act(() => noteLateArrival());
    expect(browser).toEqual([TODAY]);
    act(() => noteLateArrival());
    expect(browser).toEqual([TODAY, TODAY]);
  });

  it('he is elsewhere: when he comes to one of them next', () => {
    noteLateArrival();
    list();
    expect(browser).toEqual([TODAY]);
  });

  // It was asked for by the router, and until that had its answer no tap did anything, nor Back.
  it('his next tap goes its way at once, and the next of the two that he sees asks', () => {
    const today = list();
    act(() => noteLateArrival());
    tap('/work');
    expect(browser).toEqual([TODAY, 'stop', 'router /work']);
    expect(ofTheLoad()).toEqual([]);
    today.unmount();
    window.history.replaceState(null, '', '/work');
    list();
    expect(browser.slice(3)).toEqual(['/work']);
  });

  it('…also when he had tapped before it arrived: nothing is loaded over the page he tapped', async () => {
    const today = list();
    tap('/work');
    act(() => noteLateArrival());
    expect(browser).toEqual(['router /work']);
    today.unmount();
    window.history.replaceState(null, '', '/work');
    list();
    expect(browser).toEqual(['router /work', '/work']);
  });

  it('he goes Back to it, and it arrives before that page is drawn: the page he goes to is the one that is loaded', async () => {
    window.history.replaceState(null, '', '/work');
    list();
    await goBack(TODAY);
    act(() => noteLateArrival());
    expect(browser).toEqual([TODAY]);
  });

  it('without a signal: when it is there, and by the next one if he has gone by then', async () => {
    await signal(false);
    const work = list();
    act(() => noteLateArrival());
    expect(browser).toEqual([]);
    tap('/work');
    work.unmount();
    window.history.replaceState(null, '', '/work');
    await signal(true);
    expect(browser, 'not from a page that he has left').toEqual(['router /work']);
    list();
    expect(browser.slice(1)).toEqual(['/work']);
  });

  it('not while a photo of his is on its way: it would be cut off. The list says that it waits', async () => {
    const end = onItsWay('photo');
    list();
    expect(screen.queryByText(LIST_WAITS_FOR_PHOTO), 'nothing has arrived that is not in it').toBeNull();
    act(() => noteLateArrival());
    expect(browser).toEqual([]);
    expect(screen.getByRole('status')).toHaveTextContent(LIST_WAITS_FOR_PHOTO);
    await end();
    expect(browser).toEqual([TODAY]);
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('nor while a send is on its way, or without a signal. That is over soon, or he knows it: nothing is said', async () => {
    const end = onItsWay('send');
    list();
    act(() => noteLateArrival());
    expect(browser).toEqual([]);
    expect(screen.getByRole('status')).toHaveTextContent('');
    await signal(false);
    await end();
    expect(browser).toEqual([]);
    expect(screen.getByRole('status')).toHaveTextContent('');
    await signal(true);
    expect(browser).toEqual([TODAY]);
  });

  it('he does not wait for the page after "It arrived": the list that he goes to is loaded again', () => {
    const form = render(<App />);
    hardReplace('/customers/c1');
    tap('/work');
    form.unmount();
    window.history.replaceState(null, '', '/work');
    list();
    expect(loads()).toEqual(['/customers/c1', 'router /work', '/work']);
  });

  it('…but nothing has arrived where only the page of a form was to be loaded again', () => {
    window.history.replaceState(null, '', FORM);
    const form = render(<App />);
    hardReplace(FORM, 'shut');
    tap('/today');
    form.unmount();
    list();
    expect(loads()).toEqual([FORM, 'router /today']);
  });
});
