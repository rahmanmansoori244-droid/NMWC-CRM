/**
 * The older forms, 2026-12-23: the last send of a new customer had got no answer, and the form asks
 * whether it arrived. It had, as a draft: that draft is opened (CreateCustomerForm), here with the
 * real page load (lib/navigate.ts).
 *
 * The form is shut from then on. So its page must be asked for also where he has come to it by
 * Forward; and must not come over another page that he has tapped meanwhile.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useSearchParams: () => null }));
vi.mock('@/components/nmwc/PhotoCaptureSlot', () => ({ PhotoCaptureSlot: () => null }));

import { CreateCustomerForm } from '@/app/(app)/customers/new/CreateCustomerForm';
import { comparableCreateForm, emptyCreateForm, serializeCreateCopy } from '@/lib/create-draft';
import { setPageLoad } from '@/lib/page-load';
import { forgetLateArrival, lateArrival } from '@/lib/saved-since-load';

const SENT = 'dddddddd-dddd-4ddd-8ddd-000000000001';
const DRAFT = '/customers/new?edit=d9';
const LANDED = 'Your last send arrived after all: it is saved as a draft.';
const channels = [{ id: 'ch1', key: 'r', label: 'Retail', subChannels: [{ id: 'sc1', key: 'g', label: 'Grocery' }] }];

let browser: string[] = [];
let answer: () => void;
beforeEach(() => {
  browser = [];
  window.history.replaceState(null, '', '/customers/new');
  const form = { ...emptyCreateForm(), legalName: 'Shop A' };
  window.localStorage.setItem(
    'nmwc:create:u1:new',
    JSON.stringify(
      serializeCreateCopy({
        form,
        savedAt: Date.now(),
        unanswered: [SENT],
        base: null,
        sent: [],
        lastSent: { id: SENT, form: comparableCreateForm(form) },
      })
    )
  );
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
  // He says yes to leaving the form: what is in it is kept.
  vi.stubGlobal('confirm', () => true);
  const asked = new Promise<void>((r) => (answer = r));
  vi.stubGlobal('fetch', async () => {
    await asked;
    return new Response(
      JSON.stringify({ ok: true, data: { editId: 'd9', state: 'DRAFT', submittedAt: null, replayed: true } }),
      { headers: { 'content-type': 'application/json' } }
    );
  });
});
afterEach(() => {
  cleanup();
  window.dispatchEvent(new PopStateEvent('popstate')); // ends what is under way
  setPageLoad(null);
  forgetLateArrival();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const form = <CreateCustomerForm key="new" channels={channels as never} initial={null} sessionUserId="u1" />;
const answered = () =>
  act(async () => {
    answer();
    await new Promise((r) => setTimeout(r, 50));
  });
const button = (name: string) => screen.getByRole('button', { name });

it('he came to the form by Forward, in the <main> of the form before: the draft is opened', async () => {
  const view = render(
    <main>
      <p key="request">the form of a request</p>
    </main>
  );
  window.dispatchEvent(new PopStateEvent('popstate'));
  view.rerender(<main>{form}</main>);
  await answered();
  expect(browser).toEqual([DRAFT]);
  expect(screen.getByText(LANDED)).toBeTruthy();
  expect(button('Open the draft')).toBeDisabled();
});

it('it takes long, he taps another page and that one does not come: he can open the draft himself', async () => {
  render(
    <main>
      {form}
      <a href="/today" onClick={(e) => e.preventDefault()}>
        Today
      </a>
    </main>
  );
  await answered();
  expect(browser).toEqual([DRAFT]);
  fireEvent.click(screen.getByText('Today'));
  expect(browser).toEqual([DRAFT, 'stop']);
  expect(button('Open the draft'), 'nothing here stays shut').toBeEnabled();
  fireEvent.click(button('Open the draft'));
  expect(browser).toEqual([DRAFT, 'stop', DRAFT]);
});

it.each([
  ['tapped another page', () => fireEvent.click(screen.getByText('Today'))],
  [
    'gone Back',
    () => {
      window.history.replaceState(null, '', '/today');
      window.dispatchEvent(new PopStateEvent('popstate'));
    },
  ],
])('he had %s a moment before: the draft does not come over that one', async (_how, go) => {
  render(
    <main>
      {form}
      <a href="/today" onClick={(e) => e.preventDefault()}>
        Today
      </a>
    </main>
  );
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
  go();
  await answered();
  expect(browser).toEqual([]);
  expect(lateArrival(), 'Work, if he goes there, lists the draft').toBe(true);
  expect(screen.getByText(LANDED)).toBeTruthy();
  expect(button('Open the draft')).toBeEnabled();
});
