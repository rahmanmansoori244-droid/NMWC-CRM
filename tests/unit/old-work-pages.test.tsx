/**
 * The three pages with a form that keeps its work on the phone (a customer's details, a new
 * customer, renewed credit papers), with their real forms: work past its seven days leaves the
 * phone as he opens one, and he reads there whose it was (components/nmwc/OldWorkRemoved.tsx).
 * Until now only a form's own old copy was told; every other one went without a word.
 *
 *   - Each copy is told once: by the form whose own it is, else on top of the page.
 *   - The message stands first under the header, above every banner and card. It stays while he
 *     works, and is on every face of the new-customer page.
 *   - The page does not leave over it by itself.
 *   - A damaged copy keeps no form from opening.
 *   - And a form per request on the new-customer page: from a request in review, "New customer"
 *     opens a blank one.
 *
 * The words of each kind of copy: old-work.test.ts. The rows are fakes; the camera is mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { StrictMode, type ReactElement, type ReactNode } from 'react';

// Real timers, and a full run is slow.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  /** The requests by id, as the new-customer and the edit page read them. */
  requests: {} as Record<string, Record<string, unknown>>,
  /** His sent-back changes of the customer. */
  sentBack: [] as string[],
  signedPages: [] as string[],
  route: { id: 'r1', code: 'MCT-01', isActive: true, region: { name: 'Muscat' } },
  terms: 'CASH' as string,
  clear: vi.fn(),
}));
const nav = vi.hoisted(() => ({ hardReplace: vi.fn() }));
vi.mock('@/lib/navigate', () => nav);
vi.mock('@/lib/auth', () => ({
  auth: async () => ({ user: { id: 'u1', role: 'SALESMAN', username: 'mct01' } }),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => null,
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error('notFound');
  },
}));
vi.mock('next/link', () => ({
  default: (p: { href: string; children: ReactNode; className?: string }) => (
    <a href={p.href} className={p.className}>
      {p.children}
    </a>
  ),
}));
vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/access')>()),
  loadScope: async () => ({ ownedRouteId: 'r1', teamRouteIds: [], managedRegionIds: [] }),
}));
vi.mock('@/lib/returned-work', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/returned-work')>()),
  openReturnedIds: async (_db: unknown, _user: string, f?: { papersOnly?: boolean }) =>
    f?.papersOnly ? [] : h.sentBack,
  papersStillToSend: async () => new Map(),
}));
vi.mock('@/services/edits', () => ({ clearReturnedEditAction: h.clear }));
vi.mock('@/services/creates', () => ({ withdrawCreateAction: vi.fn() }));
vi.mock('@/components/nmwc/PhotoCaptureSlot', () => ({
  PhotoCaptureSlot: (p: { initial?: { attachmentId: string } | null }) => (
    <span data-testid="slot">{p.initial?.attachmentId ?? 'empty'}</span>
  ),
}));

const SHOP = {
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
};
const customerRow = () => ({
  id: 'c1',
  nmwcCode: 'NMWC-000001',
  legalName: 'Al Noor Trading',
  paymentTerms: h.terms,
  crNumber: '1234567',
  crPhotoId: null,
  channelId: 'ch1',
  subChannelId: 'sc1',
  primaryPhone: '+96891234567',
  altPhone: null,
  contactPerson: 'Said',
  contactRole: null,
  status: 'ACTIVE',
  notes: null,
  branches: [
    {
      ...SHOP,
      equipmentConfirmed: false,
      status: 'ACTIVE',
      shopPhotoId: 'p-shop',
      signboardPhotoId: null,
      routeId: 'r1',
      regionId: 'g1',
      deletedAt: null,
      region: { name: 'Muscat' },
      route: { code: 'MCT-01' },
    },
  ],
});
vi.mock('@/lib/db', () => ({
  prisma: {
    user: {
      findUniqueOrThrow: async () => ({ id: 'u1', ownedRouteId: h.route.id, ownedRoute: h.route }),
    },
    customer: { findFirst: async () => customerRow(), findMany: async () => [] },
    channel: {
      findMany: async () => [
        {
          id: 'ch1',
          key: 'retail',
          label: 'Retail',
          subChannels: [{ id: 'sc1', key: 'grocery', label: 'Grocery' }],
        },
      ],
    },
    customerEdit: {
      findFirst: async () => null,
      findMany: async () => [],
      findUnique: async ({ where }: { where: { id: string } }) => h.requests[where.id] ?? null,
    },
    attachment: {
      findMany: async () => h.signedPages.map((id) => ({ id, kind: 'CREDIT_FORM' })),
    },
    route: { findUnique: async () => ({ isActive: h.route.isActive }) },
  },
}));

import EditCustomerPage from '@/app/(app)/customers/[id]/edit/page';
import NewCustomerPage from '@/app/(app)/customers/new/page';
import RenewPapersPage from '@/app/(app)/customers/[id]/renew-papers/page';
import { resolveChain } from '@/lib/approval-chains';
import {
  emptyCreateBranch,
  emptyCreateForm,
  serializeCreateCopy,
  type CreateDraftForm,
} from '@/lib/create-draft';
import { createDraftKey, paperPagesDraftKey, signedFormDraftKey } from '@/lib/device-drafts';
import { enrichmentBase } from '@/lib/enrichment-draft';
import { draftBranchStates, loadedFormState, type LoadedCustomer } from '@/lib/enrichment-patch';
import { setPageLoad } from '@/lib/page-load';
import { savedSinceLoad } from '@/lib/saved-since-load';
import { inTheFirstMoment } from '../support/first-moment';

const DAY = 24 * 3_600_000;
const SEND = '3f1c1d2e-7a4b-4c5d-9e8f-0a1b2c3d4e5f';

/* ── the pages ── */
const editPage = (returned?: string) =>
  EditCustomerPage({
    params: Promise.resolve({ id: 'c1' }),
    searchParams: Promise.resolve(returned ? { returned } : {}),
  });
const newPage = (edit?: string) =>
  NewCustomerPage({ searchParams: Promise.resolve(edit ? { edit } : {}) });
const renewPage = () => {
  h.terms = 'CREDIT';
  return RenewPapersPage({
    params: Promise.resolve({ id: 'c1' }),
    searchParams: Promise.resolve({}),
  });
};
const open = async (page: Promise<ReactElement>) => render(await page);

/** A new-customer request of his: a saved draft, unless `over` says otherwise. */
const request = (over: Row = {}): Row => ({
  id: 'e1',
  process: 'CREATE',
  target: 'CUSTOMER',
  state: 'DRAFT',
  submissionId: 'v-on-file',
  submittedById: 'u1',
  customerId: null,
  currentStepIndex: 0,
  cycle: 1,
  stageEnteredAt: new Date('2026-12-01T06:00:00.000Z'),
  slaDueAt: null,
  decisionReason: null,
  reviewedAt: null,
  reviewedBy: null,
  pendingRole: null,
  approvalChain: null,
  requestedCreditLimit: null,
  requestedPaymentTermDays: null,
  fieldChanges: [],
  steps: [],
  customerDraft: {
    legalName: 'Green Valley',
    paymentTerms: 'CASH',
    crNumber: '7654321',
    channelId: 'ch1',
    subChannelId: 'sc1',
    primaryPhone: '+96899887766',
    contactPerson: 'Muna',
  },
  branchDrafts: [
    { ...SHOP, routeId: 'r1', route: { code: 'MCT-01' }, extraPhotoAttachmentIds: [] },
  ],
  ...over,
});
const inReview = (over: Row = {}) => request({ state: 'SUBMITTED', pendingRole: 'SUPERVISOR', ...over });
const atSignedForm = (over: Row = {}) =>
  request({
    state: 'SUBMITTED',
    approvalChain: resolveChain('CREATE', 'CREDIT'),
    currentStepIndex: 2,
    pendingRole: 'SALESMAN',
    ...over,
  });
/** His change of the customer that came back: another contact person. */
const sentBackChange = () => {
  h.sentBack = ['e-back'];
  h.requests['e-back'] = request({
    id: 'e-back',
    process: 'UPDATE',
    fieldChanges: [{ field: 'customer.contactPerson', before: 'Said', after: 'Refused contact' }],
  });
};

/* ── what the phone kept ── */
const daysAgo = (n: number) => Date.now() - n * DAY;
/** An unsent change of a customer: his notes. */
const changeOf = (legalName: string, over: Row = {}) => {
  const loaded = { ...customerRow(), legalName } as unknown as LoadedCustomer;
  const { customer, branches } = loadedFormState(loaded);
  return JSON.stringify({
    ...customer,
    status: undefined, // a salesman's copy has none
    notes: 'Closed Fridays',
    branchStates: draftBranchStates(branches, loaded),
    base: enrichmentBase(loaded),
    savedAt: daysAgo(9),
    ...over,
  });
};
const newCustomer = (
  form: Partial<CreateDraftForm>,
  over: Partial<Parameters<typeof serializeCreateCopy>[0]> = {}
) =>
  JSON.stringify(
    serializeCreateCopy({
      form: { ...emptyCreateForm(), ...form },
      savedAt: daysAgo(9),
      unanswered: [],
      ...over,
    })
  );
const blueSea = {
  legalName: 'Blue Sea Cafe',
  branches: [{ ...emptyCreateBranch(), shopPhotoId: 'att-shop' }],
};
const signedPages = (ids: string[]) =>
  JSON.stringify({ v: 1, savedAt: daysAgo(9), token: 'an older one', ids });

const OTHER = 'nmwc:draft:u1:c-other';
const OTHER_LINE = '“Corner Shop B”: Notes (last changed 9 days ago)';
const OWN = 'nmwc:draft:u1:c1';
/** His correction of the change of that customer that came back (sentBackChange). */
const CORRECTION = 'nmwc:draft:u1:c1:e-back';
const NEW = createDraftKey('u1', null);
const put = (key: string, copy: string) => window.localStorage.setItem(key, copy);
const keys = () => Object.keys(window.localStorage).sort();

/* ── what he sees ── */
const note = () => screen.queryByText('Removed from this phone')?.closest('div') ?? null;
const told = () =>
  note() && within(note()!).getAllByRole('listitem').map((line) => line.textContent);
const said = (words: RegExp) => screen.queryByText(words)?.textContent ?? null;
const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(box(label), { target: { value } });
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
/** The same on a button that takes no tap in its first second (LateButton), once that is over. */
const tapLate = async (name: string) => {
  await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
  tap(name);
};

let replies: unknown[];
const answered = (data: Row) => ({
  ok: true,
  data: { submittedAt: null, replayed: false, ...data },
});
const refused = {
  ok: false,
  code: 'VALIDATION_FAILED',
  message: 'x',
  fields: { 'customer.primaryPhone': 'Enter a valid Oman number.' },
};

beforeEach(() => {
  h.requests = {};
  h.sentBack = [];
  h.signedPages = [];
  h.route.isActive = true;
  h.terms = 'CASH';
  h.clear.mockReset().mockResolvedValue({ ok: true, data: { editId: 'e-back' } });
  nav.hardReplace.mockReset();
  replies = [];
  window.localStorage.clear();
  window.sessionStorage.clear();
  savedSinceLoad.clear();
  setPageLoad(null);
  window.history.replaceState(null, '', '/customers/new');
  vi.stubGlobal('fetch', async () => {
    if (replies.length === 0) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(replies.shift()), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.className = '';
});

describe('each of the three pages tells him of other customers’ old work', () => {
  it.each([
    ['a customer’s details', () => editPage()],
    ['a new customer', () => newPage()],
    ['renewed credit papers', () => renewPage()],
  ])('%s', async (_which, page) => {
    put(OTHER, changeOf('Corner Shop B'));
    put(
      createDraftKey('u1', 'e-other'),
      newCustomer({ legalName: 'Green Valley' }, { base: 'v1', savedAt: daysAgo(12) })
    );
    const first = await open(page());
    expect(note()!.getAttribute('role')).toBe('status');
    expect(note()!.textContent).toBe(
      'Removed from this phone' +
        'Work is kept on this phone for 7 days. This was older, so it was removed:' +
        OTHER_LINE +
        'New customer “Green Valley”: what you changed after it was last saved or sent (last changed 12 days ago)' +
        'Enter again what you still need. If you had sent it and saw no answer, look in Work and in Customers first.'
    );
    // Right under the header, and the page below it stands as it did: no box around it.
    const main = document.querySelector('main')!;
    const header = screen.getByRole('heading', { level: 1 }).closest('main > *');
    expect(note()!.previousElementSibling).toBe(header);
    const form = screen.getByRole('button', { name: 'Submit for approval ▶' }).closest('fieldset')!;
    expect(form.parentElement).toBe(main);
    expect(form).toBeEnabled();
    // Told, and written nowhere.
    expect(keys()).toEqual([]);
    expect(window.sessionStorage.length).toBe(0);
    first.unmount();

    // Once: the next form has nothing to say, and no empty box stands there.
    await open(page());
    expect(note()).toBeNull();
    expect(document.querySelector('main')!.children[1]!.textContent).not.toBe('');
  });

  it('also where the page has no form: his route is switched off', async () => {
    h.route.isActive = false;
    put(NEW, newCustomer(blueSea));
    await open(newPage());
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
    expect(told()).toEqual(['New customer “Blue Sea Cafe”, with 1 photo (last changed 9 days ago)']);
    expect(keys()).toEqual([]);
  });

  it('younger work of another customer stays, and nothing is said', async () => {
    put(OTHER, changeOf('Corner Shop B', { savedAt: daysAgo(6) }));
    await open(editPage());
    expect(note()).toBeNull();
    expect(keys()).toEqual([OTHER]);
  });
});

describe('the message is the first thing under the header, where he sees it', () => {
  const header = () => screen.getByRole('heading', { level: 1 }).closest('main > *');

  it('above the card of the signed application: the form begins a screen below it', async () => {
    h.requests.e1 = atSignedForm();
    h.signedPages = ['on-file'];
    put(OTHER, changeOf('Corner Shop B'));
    await open(newPage('e1'));
    expect(screen.getByText('Signed credit application needed')).toBeTruthy();
    expect(note()!.previousElementSibling).toBe(header());
  });

  it('above "Sent back to you" on a customer’s details', async () => {
    sentBackChange();
    put(OTHER, changeOf('Corner Shop B'));
    await open(editPage());
    expect(screen.getByText(/^Sent back to you/)).toBeTruthy();
    expect(note()!.previousElementSibling).toBe(header());
  });

  it('on renewed papers without a form, his route being off: above what the page says of that', async () => {
    h.route.isActive = false;
    put(OTHER, changeOf('Corner Shop B'));
    await open(renewPage());
    expect(screen.queryByRole('button', { name: 'Submit for approval ▶' })).toBeNull();
    expect(told()).toEqual([OTHER_LINE]);
    expect(note()!.previousElementSibling).toBe(header());
    expect(keys()).toEqual([]);
  });
});

describe('the message stays while he works', () => {
  it('and when React runs every effect a second time, as it does in development', async () => {
    put(OWN, changeOf('Al Noor Trading'));
    put(OTHER, changeOf('Corner Shop B'));
    render(<StrictMode>{await editPage()}</StrictMode>);
    expect(told()).toEqual([OTHER_LINE]);
    expect(said(/^An unsent draft saved on this phone 9 days ago was removed/)).not.toBeNull();
    expect(keys()).toEqual([]);
  });

  it('on a customer’s details: after Save draft, and after a Submit that was refused', async () => {
    put(OTHER, changeOf('Corner Shop B'));
    await open(editPage());
    type('Notes', 'Two doors from the mosque');
    replies.push(answered({ editId: 'd1', state: 'DRAFT' }), refused);
    tap('Save draft');
    await screen.findByText(/^✓ Draft saved\./);
    expect(told()).toEqual([OTHER_LINE]);
    await waitFor(() => expect(box('Notes')).toBeEnabled());
    tap('Submit for approval ▶');
    await screen.findByText('Enter a valid Oman number.');
    expect(told()).toEqual([OTHER_LINE]);
  });

  it('on a new customer: over "which shop is it", after "Start a new customer", a refusal and Save draft', async () => {
    put(OTHER, changeOf('Corner Shop B'));
    put(NEW, newCustomer(blueSea, { savedAt: daysAgo(2) }));
    await open(newPage());
    expect(
      screen.getByText('You have a new customer on this phone that was never saved')
    ).toBeTruthy();
    expect(told()).toEqual([OTHER_LINE]);
    await tapLate('Start a new customer');
    await tapLate('Yes, discard it');
    expect(told()).toEqual([OTHER_LINE]);
    type('Legal name *', 'Next Shop');
    replies.push(refused, answered({ editId: 'd8', state: 'DRAFT' }));
    tap('Save draft');
    await screen.findByText('Enter a valid Oman number.');
    expect(told()).toEqual([OTHER_LINE]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled());
    tap('Save draft');
    await screen.findByText('✓ Draft saved. Finish and submit when ready.');
    expect(told()).toEqual([OTHER_LINE]);
  });

  it('it is there on a request in review', async () => {
    h.requests.e1 = inReview();
    put(OTHER, changeOf('Corner Shop B'));
    await open(newPage('e1'));
    expect(screen.getByText(/This request is in review/)).toBeTruthy();
    expect(told()).toEqual([OTHER_LINE]);
  });
});

// Back shows a draft as it was before his last save, and the page is loaded again (lib/navigate.ts).
// It took the old copy off the phone and named it, and was gone a moment later.
describe('a page that is about to be loaded again tells nothing, and takes nothing off the phone', () => {
  it('the next page does', async () => {
    h.requests.e1 = request();
    put(OTHER, changeOf('Corner Shop B'));
    savedSinceLoad.set('e1', 'a later save of his');
    nav.hardReplace.mockImplementation((url: string) => setPageLoad({ url, waitsFor: null }));
    window.history.replaceState(null, '', '/customers/new?edit=e1');
    const before = await open(newPage('e1'));
    expect(nav.hardReplace.mock.calls).toEqual([['/customers/new?edit=e1', 'shut']]);
    expect(note()).toBeNull();
    expect(keys()).toEqual([OTHER]);
    before.unmount();

    // The new document.
    savedSinceLoad.clear();
    setPageLoad(null);
    await open(newPage('e1'));
    expect(told()).toEqual([OTHER_LINE]);
    expect(keys()).toEqual([]);
  });
});

describe('each old copy is told once', () => {
  it('a customer’s own by his form, and not again on top; another’s on top', async () => {
    put(OWN, changeOf('Al Noor Trading'));
    put(OTHER, changeOf('Corner Shop B'));
    await open(editPage());
    expect(said(/^An unsent draft saved on this phone/)).toBe(
      'An unsent draft saved on this phone 9 days ago was removed: drafts are kept for 7 days. It had changed: Notes.'
    );
    expect(told()).toEqual([OTHER_LINE]);
  });

  it('a never-saved customer by the new-customer form; on the page of a saved request, on top', async () => {
    put(NEW, newCustomer(blueSea));
    const blank = await open(newPage());
    expect(said(/^An unsent copy of this form/)).toContain('It was “Blue Sea Cafe”, with 1 photo.');
    expect(note()).toBeNull();
    blank.unmount();

    h.requests.e1 = request();
    put(NEW, newCustomer(blueSea));
    put(
      createDraftKey('u1', 'e1'),
      newCustomer({ legalName: 'Green Valley', notes: 'x' }, { base: 'v-on-file' })
    );
    await open(newPage('e1'));
    expect(said(/^An unsent copy of this form/)).toMatch(/kept on the phone for 7 days\.$/);
    expect(told()).toEqual(['New customer “Blue Sea Cafe”, with 1 photo (last changed 9 days ago)']);
    expect(keys()).toEqual([]);
  });

  // One customer, two views of his form: the customer as he is, and what he had sent filled in.
  // The form leaves the other view's copy alone, and past its days it went without a word.
  it('the edit form’s other view, on top: his own change, when he opens what he had sent', async () => {
    sentBackChange();
    put(OWN, changeOf('Al Noor Trading'));
    await open(editPage('e-back'));
    expect(box('Contact person *')).toHaveValue('Refused contact');
    expect(told()).toEqual(['“Al Noor Trading”: Notes (last changed 9 days ago)']);
    expect(keys()).toEqual([]);
  });

  it.each([
    ['under its own key', CORRECTION],
    ['as the version before kept it', OWN],
  ])('…and his correction, when he opens the customer as he is (%s)', async (_how, key) => {
    sentBackChange();
    put(key, changeOf('Al Noor Trading', { returnedId: 'e-back', contactPerson: 'Corrected' }));
    await open(editPage());
    expect(told()).toEqual([
      '“Al Noor Trading”: your correction of a change that was sent back (last changed 9 days ago)',
    ]);
    expect(said(/^An unsent draft/)).toBeNull();
    expect(keys()).toEqual([]);
  });

  it('signed pages by their card, and not again on top', async () => {
    h.requests.e1 = atSignedForm();
    h.signedPages = ['on-file'];
    put(signedFormDraftKey('u1', 'e1'), signedPages(['on-file', 'p-new']));
    await open(newPage('e1'));
    expect(said(/^Pages added on this phone 9 days ago were removed/)).not.toBeNull();
    expect(note()).toBeNull();
    expect(keys()).toEqual([]);
  });

  it('…on top when he has left the route it was started on: the card is not shown there', async () => {
    h.requests.e1 = atSignedForm({
      branchDrafts: [
        { ...SHOP, routeId: 'r0', route: { code: 'MCT-02' }, extraPhotoAttachmentIds: [] },
      ],
    });
    put(signedFormDraftKey('u1', 'e1'), signedPages(['p-new']));
    await open(newPage('e1'));
    expect(screen.queryByText('Signed credit application needed')).toBeNull();
    expect(told()).toEqual([
      'Signed credit application: pages you had added or removed (last changed 9 days ago)',
    ]);
    expect(keys()).toEqual([]);
  });

  it('old photos of renewed papers wait for the form of their own customer', async () => {
    const list = paperPagesDraftKey('u1', 'c1', null);
    const papers = [{ kind: 'TAX_CARD', chosen: true, ids: ['t1'] }];
    put(list, JSON.stringify({ v: 1, savedAt: daysAgo(9), papers }));
    const edit = await open(editPage());
    expect(note()).toBeNull();
    expect(keys()).toEqual([list]);
    edit.unmount();
    await open(renewPage());
    expect(said(/^Photos of Tax card taken on this phone 9 days ago were removed/)).not.toBeNull();
    expect(note()).toBeNull();
    expect(keys()).toEqual([]);
  });
});

describe('it comes with the opening of the form, not after it', () => {
  it('the drawing that opens the form has the message in it: once he can tap, nothing moves any more', async () => {
    put(OTHER, changeOf('Corner Shop B'));
    put(OWN, changeOf('Al Noor Trading', { savedAt: daysAgo(1) }));
    await inTheFirstMoment(
      await editPage(),
      /^Save draft$/,
      async ({ page, fieldset, start, opened }) => {
        const now = () =>
          `${fieldset!.disabled ? 'shut' : 'open'}, ${page.textContent!.includes(OTHER_LINE) ? 'told' : 'not told'}`;
        const drawn = new Set([now()]);
        const eye = new MutationObserver(() => drawn.add(now()));
        eye.observe(page, { childList: true, subtree: true, attributes: true });
        start();
        await opened();
        eye.disconnect();
        expect([...drawn]).toEqual(['shut, not told', 'open, told']);
        expect(page.querySelector('textarea')!.value).toBe('Closed Fridays');
      }
    );
  });
});

// Whatever such a copy holds, it would be there at the next try too: he would be shut out.
describe('a damaged old copy of each kind: the form opens, and the copy goes', () => {
  const damaged = {
    legalName: 7,
    base: ['x'],
    branchStates: 'none',
    returnedId: 'e-gone',
    kept: 3,
    branches: [null, 5, { gps: 'here' }],
    creditDocs: 'x',
    unanswered: 'x',
    sent: { 0: 'x' },
    lastSent: [],
    ids: { p1: true },
    papers: 'x',
  };
  it.each([
    ['a customer’s details', () => editPage(), 'Notes'],
    ['a new customer', () => newPage(), 'Notes'],
    ['a saved request', () => newPage('e1'), 'Notes'],
    ['a request in review', () => newPage('e2'), null],
    ['a signed application', () => newPage('e3'), null],
    ['renewed credit papers', () => renewPage(), null],
  ])('%s', async (_which, page, field) => {
    h.requests = { e1: request(), e2: inReview({ id: 'e2' }), e3: atSignedForm({ id: 'e3' }) };
    const ids = ['e1', 'e2', 'e3', 'e-other'];
    for (const key of [
      OWN,
      OTHER,
      NEW,
      ...ids.map((id) => createDraftKey('u1', id)),
      ...ids.map((id) => signedFormDraftKey('u1', id)),
      paperPagesDraftKey('u1', 'c1', null),
      paperPagesDraftKey('u1', 'c-other', 'e9'),
    ]) {
      put(key, JSON.stringify({ ...damaged, savedAt: daysAgo(8) }));
    }
    await open(page());
    const forms = [...document.querySelectorAll('fieldset')];
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) expect(form).toBeEnabled();
    if (field) expect(box(field)).toBeEnabled();
    expect(keys().filter((key) => !key.includes(':papers:'))).toEqual([]);
  });
});

describe('a form per request on the new-customer page', () => {
  // Next keeps a component when only the ?edit= of the address changes, as from a request in
  // review to "New customer" in the side menu.
  it('from a request in review to a new customer: a blank form that he can fill in', async () => {
    h.requests.e1 = inReview();
    const view = await open(newPage('e1'));
    expect(box('Legal name *')).toHaveValue('Green Valley');
    expect(box('Legal name *')).toBeDisabled();
    view.rerender(await newPage());
    expect(box('Legal name *')).toHaveValue('');
    expect(box('Contact person *')).toHaveValue('');
    expect(box('Legal name *')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
    expect(screen.queryByText(/This request is in review/)).toBeNull();
  });

  it('from the signed pages of one request to those of another: the pages of that one', async () => {
    h.requests = { e1: atSignedForm(), e2: atSignedForm({ id: 'e2' }) };
    const firstPage = () =>
      within(
        screen.getByText('Signed credit application needed').closest('section')!
      ).getAllByTestId('slot')[0]!.textContent;
    h.signedPages = ['page-of-e1'];
    const view = await open(newPage('e1'));
    expect(firstPage()).toBe('page-of-e1');
    h.signedPages = ['page-of-e2'];
    view.rerender(await newPage('e2'));
    expect(firstPage()).toBe('page-of-e2');
  });
});

describe('the page does not leave over a message he has not read', () => {
  const LANDED = 'Your last send arrived after all: it is saved as a draft.';
  const DRAFT = '/customers/new?edit=d9';
  const underTheDraft = () =>
    JSON.parse(window.localStorage.getItem(createDraftKey('u1', 'd9')) ?? 'null') as Row | null;
  const addedSince = { legalName: 'Blue Sea Cafe', notes: 'Added after it', base: SEND };
  beforeEach(() => {
    // A never-saved customer whose last send got no answer, and that he has added to since.
    put(
      NEW,
      newCustomer(
        { ...blueSea, notes: 'Added after it' },
        { savedAt: daysAgo(1), unanswered: [SEND], lastSent: { id: SEND, form: 'as it was sent' } }
      )
    );
    // It had arrived as a draft.
    replies.push(answered({ editId: 'd9', state: 'DRAFT', replayed: true }));
  });

  it('old work was removed: he opens the draft himself, and nothing here takes typing', async () => {
    put(OTHER, changeOf('Corner Shop B'));
    await open(newPage());
    expect((await screen.findByText(LANDED)).getAttribute('role'), 'read out, too').toBe('status');
    expect(nav.hardReplace).not.toHaveBeenCalled();
    expect(told()).toEqual([OTHER_LINE]);
    expect(screen.queryAllByRole('textbox')).toEqual([]);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Open the draft', 'Start a new customer']);
    // What he had added since that send waits under the draft, as before.
    expect(keys()).toEqual([createDraftKey('u1', 'd9')]);
    expect(underTheDraft()).toMatchObject(addedSince);
    tap('Open the draft');
    expect(nav.hardReplace.mock.calls).toEqual([[DRAFT, 'shut']]);
  });

  // "New customer" in the menu did nothing here: it is the page he is on.
  it('…or goes on with the next shop: a blank page, and what he had added waits under the draft', async () => {
    put(OTHER, changeOf('Corner Shop B'));
    await open(newPage());
    await screen.findByText(LANDED);
    tap('Start a new customer');
    expect(nav.hardReplace.mock.calls).toEqual([['/customers/new', 'shut']]);
    expect(underTheDraft()).toMatchObject(addedSince);
  });

  it('it had been submitted, and came back to him since: it says so, and he opens the request', async () => {
    replies = [answered({ editId: 'd9', state: 'NEEDS_CORRECTION', replayed: true })];
    put(OTHER, changeOf('Corner Shop B'));
    await open(newPage());
    await screen.findByText('Your last send arrived after all, and it was sent back to you since.');
    expect(screen.queryByText(LANDED)).toBeNull();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Open the request', 'Start a new customer']);
    expect(underTheDraft()).toMatchObject(addedSince);
    tap('Open the request');
    expect(nav.hardReplace.mock.calls).toEqual([[DRAFT, 'shut']]);
  });

  it('nothing was removed: the draft opens at once, and until it is there he reads why', async () => {
    await open(newPage());
    await waitFor(() => expect(nav.hardReplace.mock.calls).toEqual([[DRAFT, 'shut']]));
    expect(screen.getByText(LANDED)).toBeTruthy();
    expect(underTheDraft()).toMatchObject(addedSince);
  });

  // On a slow phone the answer can come before the restored boxes are drawn. The blank form was
  // then taken for what he had added since, and laid over the draft.
  it.each([
    ['and old work was removed: it waits for him', true],
    ['and nothing was: it leaves', false],
  ])('an answer that is quicker than the drawing, %s; what he added is kept', async (_which, old) => {
    if (old) put(OTHER, changeOf('Corner Shop B'));
    await inTheFirstMoment(
      await newPage(),
      /^Save draft$/,
      async ({ page, start }) => {
        start();
        await waitFor(() =>
          old ? expect(page.textContent).toContain(LANDED) : expect(nav.hardReplace).toHaveBeenCalled()
        );
        expect(nav.hardReplace.mock.calls).toEqual(old ? [] : [[DRAFT, 'shut']]);
        expect(underTheDraft()).toMatchObject(addedSince);
      },
      { busy: 50 }
    );
  });
});

describe('his correction, and the customer as he is', () => {
  // Next keeps the form on the page when only the ?returned= of the address changes.
  it('"Open it" on a change that waits for him no more: he is told so, and has what he typed a moment before', async () => {
    sentBackChange();
    const correction = { returnedId: 'e-back', contactPerson: 'Corrected', savedAt: daysAgo(1) };
    put(CORRECTION, changeOf('Al Noor Trading', correction));
    const page = await open(editPage());
    expect(said(/^You also began to correct what was sent back\./)).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Open it' })).toHaveAttribute('href', '/customers/c1/edit?returned=e-back');
    type('Notes', 'Two doors from the mosque');
    // He had cleared it from his other phone.
    h.sentBack = [];
    page.rerender(await editPage('e-back'));
    expect(said(/^Your correction was removed from this phone: the change that was sent back is not waiting for you any more\.$/)).not.toBeNull();
    expect(said(/^You also began/)).toBeNull();
    expect(box('Notes')).toHaveValue('Two doors from the mosque');
    expect(keys()).toEqual([OWN]);
  });
});

describe('"Nothing to send again" on a customer change', () => {
  // The same button stands over the customer as he is. What he types there is not marked as the
  // request's: it stays, and the question said that it goes.
  it('over the customer as he is: what he typed there stays, and the question does not say that it goes', async () => {
    sentBackChange();
    await open(editPage());
    type('Contact person *', 'Corrected');
    await waitFor(() => expect(keys()).toEqual([OWN]));
    tap('Nothing to send again — clear this');
    expect(screen.getByRole('dialog').textContent).not.toContain('on this phone');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear it' }));
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/customers/c1/edit'));
    expect(keys()).toEqual([OWN]);
  });

  // The form writes half a second after he types. His correction was on the phone a moment after he
  // had given it up, and was named to him a week later as work that he had lost.
  it('cleared within half a second of typing: the correction that is not on the phone yet does not come there', async () => {
    sentBackChange();
    await open(editPage('e-back'));
    type('Contact person *', 'Corrected');
    tap('Nothing to send again — clear this');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear it' }));
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/customers/c1/edit'));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    window.dispatchEvent(new Event('pagehide'));
    expect(keys()).toEqual([]);
  });

  it('beside its form: the correction leaves the phone, and nothing writes it back while the page goes', async () => {
    sentBackChange();
    await open(editPage('e-back'));
    type('Contact person *', 'Corrected');
    await waitFor(() => expect(keys()).toEqual([CORRECTION]));
    type('Notes', 'Typed just before'); // its save is due in half a second
    tap('Nothing to send again — clear this');
    expect(screen.getByRole('dialog').textContent).toContain('The correction you started on this phone is removed.');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear it' }));
    await waitFor(() => expect(nav.hardReplace).toHaveBeenCalledWith('/customers/c1/edit'));
    expect(keys()).toEqual([]);
    type('Notes', 'Typed while the page goes');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(keys()).toEqual([]);
  });
});
