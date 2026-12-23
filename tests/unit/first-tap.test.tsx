/**
 * The three older forms (a customer's details, a new customer, the signed credit application)
 * open with what the server has and put back what the phone kept a moment later. In between,
 * a tap on Submit sent the old values again, the refused ones of a request that was sent back,
 * and its success deleted the newer ones from the phone. A tap on Save draft emptied the phone's
 * copy and said "Draft saved". On a slow phone nobody had to tap: the edit form's own autosave
 * did it.
 *
 * Now each form is shut until the drawing that has the phone's values in it, as the renewed
 * papers' form is (renew-papers-form.test.tsx), and shows that it is. And it opens whatever the
 * phone answers. (On a request in review: create-form-phone-copy.test.tsx.)
 *
 * As it opens, the page moves. A button that sends or throws away, and that comes to stand under
 * a finger still tapping, takes no tap in its first second (LateButton): here Send, by a clock
 * that runs; the others with their forms.
 */
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { renderToString } from 'react-dom/server';
import { cleanup, configure, render, waitFor, within } from '@testing-library/react';
import { aMomentLater, inTheFirstMoment } from '../support/first-moment';

// Real timers, and a full run is slow.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

const nav = vi.hoisted(() => ({ hardReplace: vi.fn() }));
vi.mock('@/lib/navigate', () => nav);
vi.mock('@/components/nmwc/PhotoCaptureSlot', () => ({ PhotoCaptureSlot: () => <span>photo</span> }));

import { EnrichmentForm } from '@/app/(app)/customers/[id]/edit/EnrichmentForm';
import { returnedPrefill } from '@/app/(app)/customers/[id]/edit/returned';
import { CreateCustomerForm, type CreateFormInitial } from '@/app/(app)/customers/new/CreateCustomerForm';
import { SignedFormUpload } from '@/app/(app)/customers/new/SignedFormUpload';
import { emptyCreateBranch, emptyCreateForm, serializeCreateCopy } from '@/lib/create-draft';
import { enrichmentBase } from '@/lib/enrichment-draft';
import { savedSinceLoad } from '@/lib/saved-since-load';

const AN_HOUR_AGO = Date.now() - 3_600_000;

/* ── a customer's details ── */
const customer: ComponentProps<typeof EnrichmentForm>['customer'] = {
  id: 'c1',
  nmwcCode: 'NMWC-000001',
  legalName: 'Al Noor Trading',
  paymentTerms: 'CASH',
  crNumber: null,
  channelId: 'ch1',
  subChannelId: null,
  primaryPhone: '+96891234567',
  altPhone: null,
  contactPerson: 'Said',
  contactRole: null,
  status: 'ACTIVE',
  notes: null,
  crPhotoId: null,
  branches: [
    {
      id: 'b1',
      branchName: 'Main',
      address: 'Way 1, Ruwi',
      areaDescription: null,
      gpsLat: 23.5,
      gpsLng: 58.3,
      gpsAccuracy: 5,
      gpsCapturedAt: new Date('2026-10-01T08:00:00.000Z'),
      dayOfVisit: 'SUN',
      openingHours: null,
      deliveryWindow: null,
      coolersCount: 0,
      standsCount: 0,
      emptyBottlesCount: 0,
      equipmentConfirmed: false,
      status: 'ACTIVE',
      shopPhotoId: 'p-shop',
      signboardPhotoId: null,
      region: { name: 'Muscat' },
      route: { code: 'MCT-01' },
    },
  ],
};
const EDIT_KEY = 'nmwc:draft:u1:c1';
/** …and of the form that has filled in what he had sent. */
const CORRECTION_KEY = 'nmwc:draft:u1:c1:e-back';
const editForm = (returned?: ComponentProps<typeof EnrichmentForm>['returned']) => (
  <EnrichmentForm
    customer={customer}
    channels={[]}
    lockName
    lockCr={false}
    userRole="SALESMAN"
    canSubmit
    sessionUserId="u1"
    gate="CORE"
    returned={returned}
  />
);
const sentBack = {
  id: 'e-back',
  prefill: returnedPrefill(
    customer,
    [{ field: 'customer.contactPerson', before: 'Said', after: 'Refused contact' }],
    { lockName: true, lockCr: false }
  ).state,
};
/** What the phone kept: the contact person as he has it now. */
const editCopy = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ contactPerson: 'Corrected contact', savedAt: AN_HOUR_AGO, base: enrichmentBase(customer), ...over });

/* ── a new customer ── */
const request: CreateFormInitial = {
  editId: 'd7',
  version: 'v1',
  state: 'NEEDS_CORRECTION',
  decisionReason: null,
  pendingRole: null,
  customer: {
    legalName: 'Blue Sea Cafe',
    paymentTerms: 'CASH',
    crNumber: '7654321',
    channelId: 'ch1',
    subChannelId: 'sc1',
    primaryPhone: '+96891234567',
    altPhone: '',
    contactPerson: 'Refused contact',
    contactRole: '',
    notes: '',
    crPhotoAttachmentId: 'att-cr-refused',
    email: '',
  },
  credit: { requestedCreditLimit: null, requestedPaymentTermDays: null },
  guaranteeAttachmentIds: [],
  creditDocuments: { ID_CARD: [], MEMBERSHIP_CERT: [], VAT_CERT: [], TAX_CARD: [] },
  branches: [
    {
      branchName: 'Main',
      address: 'Way 1, Ruwi',
      areaDescription: '',
      gpsLat: 23.5,
      gpsLng: 58.3,
      gpsAccuracy: 5,
      gpsCapturedAt: '2026-11-09T08:00:00.000Z',
      gpsManualReason: null,
      dayOfVisit: 'SUN',
      openingHours: '',
      deliveryWindow: '',
      coolersCount: 0,
      standsCount: 0,
      emptyBottlesCount: 0,
      shopPhotoAttachmentId: 'att-shop',
      signboardPhotoAttachmentId: 'att-sign',
      extraPhotoAttachmentIds: [],
    },
  ],
};
const channels = [{ id: 'ch1', key: 'retail', label: 'Retail', subChannels: [{ id: 'sc1', key: 'grocery', label: 'Grocery' }] }];
const REQUEST_KEY = 'nmwc:create:u1:d7';
const newCustomerForm = <CreateCustomerForm channels={channels} initial={request} sessionUserId="u1" />;
/** What the phone kept: another contact, and the CR document photographed again. */
const requestCopy = () =>
  JSON.stringify(
    serializeCreateCopy({
      form: {
        ...emptyCreateForm(),
        legalName: 'Blue Sea Cafe',
        crNumber: '7654321',
        channelId: 'ch1',
        subChannelId: 'sc1',
        primaryPhone: '+96891234567',
        contactPerson: 'Corrected contact',
        crPhotoId: 'att-cr-new',
        branches: [
          {
            ...emptyCreateBranch(),
            address: 'Way 1, Ruwi',
            gps: { lat: 23.5, lng: 58.3, accuracy: 5, capturedAt: '2026-11-09T08:00:00.000Z' },
            dayOfVisit: 'SUN',
            shopPhotoId: 'att-shop',
            signboardPhotoId: 'att-sign',
          },
        ],
      },
      savedAt: AN_HOUR_AGO,
      unanswered: [],
      base: 'v1',
    })
  );

/* ── the signed credit application ── */
const SIGNED_KEY = 'nmwc:create:u1:signed:e1';
const signedForm = (
  <SignedFormUpload
    editId="e1"
    sessionUserId="u1"
    decisionToken="as drawn"
    keptPageIds={['p-refused']}
    dueText={null}
    overdue={false}
    sentBackReason="The stamp is not readable."
  />
);
/** What the phone kept: the page taken again. */
const signedCopy = () => JSON.stringify({ v: 1, savedAt: AN_HOUR_AGO, token: 'as drawn', ids: ['p-new'] });

const SUBMIT = /Submit for approval/;
let sent: Array<Record<string, unknown>>;

beforeEach(() => {
  sent = [];
  nav.hardReplace.mockReset();
  window.localStorage.clear();
  savedSinceLoad.clear();
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    sent.push(body);
    const state = body.isDraft ? 'DRAFT' : 'SUBMITTED';
    return new Response(
      JSON.stringify({ ok: true, data: { editId: 'e2', state, submittedAt: null, replayed: false } }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  // The server's page and React's first drawing are the same, the lock included. Only a shop's
  // own number in the new-customer form differs between the two, as in the app: React says so,
  // and leaves the name of that box as it is.
  const said = vi.mocked(console.error).mock.calls.map(([what]) => String(what));
  expect(said.filter((s) => !s.startsWith('A tree hydrated but some attributes'))).toEqual([]);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a very quick tap sends nothing; once the form is open, what the phone kept goes', () => {
  it.each([
    {
      which: 'Submit, on a customer change that was sent back',
      form: editForm(sentBack),
      kept: [CORRECTION_KEY, editCopy({ returnedId: 'e-back' }), 'Corrected contact'] as const,
      name: SUBMIT,
      goes: { isDraft: false, customer: { contactPerson: 'Corrected contact' } },
    },
    {
      which: 'Submit, on a new customer that was sent back',
      form: newCustomerForm,
      kept: [REQUEST_KEY, requestCopy(), 'att-cr-new'] as const,
      name: SUBMIT,
      goes: {
        isDraft: false,
        editId: 'd7',
        customer: { contactPerson: 'Corrected contact', crPhotoAttachmentId: 'att-cr-new' },
      },
    },
    {
      which: 'Send, on a signed application that was sent back',
      form: signedForm,
      kept: [SIGNED_KEY, signedCopy(), 'p-new'] as const,
      name: /Send signed application/,
      goes: { editId: 'e1', attachmentIds: ['p-new'] },
    },
  ])('$which', async ({ form, kept: [key, copy, newer], name, goes }) => {
    window.localStorage.setItem(key, copy);
    await inTheFirstMoment(form, name, async ({ tap, fieldset, start, opened }) => {
      expect(fieldset, 'the button is in a fieldset').not.toBeNull();
      expect(fieldset!.disabled, 'shut, as the server draws it').toBe(true);
      start();
      await aMomentLater();
      tap();
      await opened();
      expect(sent).toEqual([]);
      expect(window.localStorage.getItem(key)).toContain(newer);

      tap();
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).toMatchObject(goes);
      await waitFor(() => expect(nav.hardReplace).toHaveBeenCalled());
      expect(window.localStorage.getItem(key)).toBeNull();
    });
  });

  it('Save draft, on a customer as it is: what he had typed is still on the phone, and is what is saved', async () => {
    window.localStorage.setItem(EDIT_KEY, editCopy());
    await inTheFirstMoment(editForm(), /^Save draft$/, async ({ page, tap, fieldset, start, opened }) => {
      expect(fieldset!.disabled).toBe(true);
      start();
      await aMomentLater();
      tap();
      await opened();
      // An answer to that tap would be here by now.
      await new Promise((r) => setTimeout(r, 100));
      expect(sent).toEqual([]);
      expect(page.textContent).not.toContain('Draft saved');
      expect(window.localStorage.getItem(EDIT_KEY)).toContain('Corrected contact');

      tap();
      await waitFor(() => expect(page.textContent).toContain('✓ Draft saved.'));
      expect(sent).toMatchObject([{ isDraft: true, customer: { contactPerson: 'Corrected contact' } }]);
      expect(window.localStorage.getItem(EDIT_KEY)).toContain('Corrected contact');
    });
  });

  // The page moves with that drawing, and Send with it. On a slow phone it can come long after
  // React started: a second counted from there would be over by then. (Send is on the page from
  // the server on; so is "Remove branch", below.)
  it('Send, on a signed application: no tap is taken in the first second after the note is on the screen', async () => {
    window.localStorage.setItem(SIGNED_KEY, signedCopy());
    await inTheFirstMoment(
      signedForm,
      /Send signed application/,
      async ({ page, tap, start, opened }) => {
        let drawn = 0;
        const eye = new MutationObserver(() => {
          if (!drawn && page.textContent!.includes('Check them, then send.')) drawn = performance.now();
        });
        eye.observe(page, { childList: true, subtree: true });
        start();
        await waitFor(() => expect(drawn).toBeGreaterThan(0));
        eye.disconnect();
        tap();
        await opened();
        expect(performance.now() - drawn).toBeGreaterThan(950);
        expect(sent).toEqual([]);
        tap();
        await waitFor(() => expect(sent).toHaveLength(1));
      },
      { slow: 1_200 }
    );
  });

  // Nothing of this request is kept here, so only the note about another customer's old work
  // (OldWorkRemoved) could have moved the page.
  it('"Remove branch 1", on a new customer with two shops: no tap is taken in the first second after the form opens', async () => {
    const [shop] = request.branches;
    const twoShops = { ...request, branches: [shop!, { ...shop!, branchName: 'Seeb' }] };
    await inTheFirstMoment(
      <CreateCustomerForm channels={channels} initial={twoShops} sessionUserId="u1" />,
      /^Remove branch 1$/,
      async ({ page, tap, fieldset, start, opened }) => {
        const shops = () => within(page).getAllByLabelText('Branch name *').length;
        let open = 0;
        const eye = new MutationObserver(() => {
          if (!open && !fieldset!.disabled) open = performance.now();
        });
        eye.observe(fieldset!, { attributes: true });
        start();
        await waitFor(() => expect(open).toBeGreaterThan(0));
        eye.disconnect();
        tap();
        await opened();
        expect(performance.now() - open).toBeGreaterThan(950);
        expect(shops()).toBe(2);
        tap();
        await waitFor(() => expect(shops()).toBe(1));
      },
      { slow: 1_200 }
    );
  });
});

// Shut, a form looked ready and answered nothing, for up to five seconds: he tapped on.
describe('a form that is still shut shows it', () => {
  it.each([
    ['a customer change that was sent back', editForm(sentBack)],
    ['a new customer', <CreateCustomerForm key="new" channels={channels} initial={null} sessionUserId="u1" />],
    ['a signed application', signedForm],
  ])('%s: as the server draws it, and no longer once it is open', (_which, form) => {
    const page = document.createElement('div');
    page.innerHTML = renderToString(form);
    const shut = page.querySelector('fieldset')!;
    expect(shut).toHaveClass('form-opening');
    expect(shut).toHaveAttribute('aria-busy', 'true');
    render(form);
    const open = document.querySelector('fieldset')!;
    expect(open).not.toHaveClass('form-opening');
    expect(open).not.toHaveAttribute('aria-busy');
  });

  it('it fades after 700 ms, so one that opens sooner does not blink, and nothing on it moves (app/globals.css)', () => {
    const css = postcss.parse(readFileSync('app/globals.css', 'utf8'));
    const found: Record<string, string> = {};
    css.walkDecls((d) => {
      const rule = d.parent as postcss.Rule;
      const around = rule.parent as postcss.Root | postcss.AtRule;
      // Outside every @layer: Tailwind drops a class there that it does not find.
      if (around.type === 'root' && rule.selector === '.form-opening') found[d.prop] = d.value;
      if (around.type === 'atrule' && around.name === 'keyframes' && around.params === 'form-opening') {
        found[`${rule.selector} ${d.prop}`] = d.value;
      }
    });
    expect(found).toEqual({ animation: 'form-opening 200ms 700ms forwards', 'to opacity': '0.55' });
  });

  it('the signed application has its empty slot from the server on: the page does not jump when it opens', async () => {
    await inTheFirstMoment(signedForm, /Send signed application/, async ({ page, start, opened }) => {
      const slots = () => [...page.querySelectorAll('span')].filter((e) => e.textContent === 'photo').length;
      expect(slots(), 'the page on file and the empty slot').toBe(2);
      start();
      await opened();
      expect(slots()).toBe(2);
    });
  });
});

// Shut for good is worse than the tap: he could not work at all.
describe('the form opens, whatever the phone has or answers', () => {
  const forms = [
    ['a customer as it is', editForm(), EDIT_KEY],
    ['a customer change that was sent back', editForm(sentBack), CORRECTION_KEY],
    ['a new customer', <CreateCustomerForm key="new" channels={channels} initial={null} sessionUserId="u1" />, 'nmwc:create:u1:new'],
    ['a new customer that was sent back', newCustomerForm, REQUEST_KEY],
    ['a signed application that was sent back', signedForm, SIGNED_KEY],
  ] as const;
  const isOpen = () => {
    const all = [...document.querySelectorAll('fieldset')];
    expect(all).toHaveLength(1);
    expect(all[0]).toBeEnabled();
  };

  it.each(forms)('%s: nothing kept, an unreadable copy, one of no known age, and an old one', (_which, form, key) => {
    for (const copy of [null, '{oops', 'null', '[]', '{}', JSON.stringify({ savedAt: AN_HOUR_AGO - 9 * 86_400_000 })]) {
      if (copy !== null) window.localStorage.setItem(key, copy);
      render(form);
      isOpen();
      cleanup();
      window.localStorage.clear();
    }
  });

  it.each(forms)('%s: storage that refuses to be read, or refuses everything', (_which, form) => {
    for (const calls of [['getItem'], ['getItem', 'setItem', 'removeItem', 'key']] as const) {
      const spies = calls.map((call) =>
        vi.spyOn(Storage.prototype, call).mockImplementation(() => {
          throw new DOMException('refused', 'SecurityError');
        })
      );
      render(form);
      isOpen();
      cleanup();
      spies.forEach((s) => s.mockRestore());
    }
  });
});

describe('a phone that needs more than half a second to put it back, and nobody taps', () => {
  it.each([
    ['a customer change that was sent back', editForm(sentBack), CORRECTION_KEY, editCopy({ returnedId: 'e-back' }), SUBMIT],
    ['a customer as it is', editForm(), EDIT_KEY, editCopy(), SUBMIT],
    ['a new customer that was sent back', newCustomerForm, REQUEST_KEY, requestCopy(), SUBMIT],
    ['a signed application that was sent back', signedForm, SIGNED_KEY, signedCopy(), /Send signed application/],
  ])('%s: its copy is not touched before the form opens, and is as old as it was after', async (_which, form, key, copy, name) => {
    window.localStorage.setItem(key, copy);
    await inTheFirstMoment(
      form,
      name,
      async ({ fieldset, start, opened }) => {
        const early: string[] = [];
        for (const call of ['setItem', 'removeItem'] as const) {
          const real = Storage.prototype[call] as (...args: string[]) => void;
          vi.spyOn(Storage.prototype, call).mockImplementation(function (this: Storage, ...args: string[]) {
            if (args[0] === key && fieldset!.disabled) early.push(call);
            real.apply(this, args);
          });
        }
        start();
        await opened();
        await new Promise((r) => setTimeout(r, 700)); // the autosave, half a second after
        expect(early).toEqual([]);
        expect(JSON.parse(window.localStorage.getItem(key) ?? '{}')).toMatchObject({ savedAt: AN_HOUR_AGO });
      },
      { busy: 700 }
    );
  });
});
