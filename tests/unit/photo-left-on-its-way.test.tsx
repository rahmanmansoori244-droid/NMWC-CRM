/**
 * The photo of a new customer, or of a draft of one, that is still going up when he leaves the form
 * (04-PENDING-WORK B10.21). Such a photo is on nothing before the form names it, and that form had
 * gone. With the real form and real slots; the test ends each upload by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import type { CreateFormInitial } from '@/app/(app)/customers/new/CreateCustomerForm';

vi.mock('@/components/nmwc/GpsCaptureButton', () => ({ GpsCaptureButton: () => <span>gps</span> }));
const nav = vi.hoisted(() => ({ hardReplace: vi.fn() }));
vi.mock('@/lib/navigate', () => nav);
vi.mock('next/navigation', () => ({ useSearchParams: () => window.location.search }));

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  width = 100;
  height = 100;
  set src(_url: string) {
    setTimeout(() => this.onload?.(), 0);
  }
}
type Put = { n: number; finish: () => void; fail: () => void };
let puts: Put[] = [];
class FakeXHR {
  url = '';
  status = 0;
  upload = { onprogress: null, onload: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  abort() {}
  send() {
    const end = (status: number) => () => {
      this.status = status;
      this.onload?.();
    };
    // A 4xx is not tried again.
    puts.push({ n: Number(this.url.split('/').pop()), finish: end(200), fail: end(403) });
  }
}

type Body = {
  isDraft?: boolean;
  submissionId: string;
  customer: { legalName: string; crPhotoAttachmentId?: string };
  guaranteeAttachmentIds: string[];
  creditDocuments: Record<string, string[]>;
  branches: Array<{
    branchName: string;
    shopPhotoAttachmentId?: string;
    signboardPhotoAttachmentId?: string;
    extraPhotoAttachmentIds: string[];
  }>;
};
let bodies: Body[] = [];
let blobs = 0;
/** Until this lets it go, "finalize" does not answer. */
let confirmed: Promise<void> = Promise.resolve();
/** What the server says to a send; held until the test lets it go. */
let answers: Array<Promise<unknown>> = [];

/** A page as it has just been loaded: nothing of the one before is in its memory. */
let Form: typeof import('@/app/(app)/customers/new/CreateCustomerForm').CreateCustomerForm;
let drafts: typeof import('@/lib/device-drafts');
let going: typeof import('@/lib/going-up');
let since: typeof import('@/lib/saved-since-load');
const loadPage = async () => {
  vi.resetModules();
  Form = (await import('@/app/(app)/customers/new/CreateCustomerForm')).CreateCustomerForm;
  drafts = await import('@/lib/device-drafts');
  going = await import('@/lib/going-up');
  since = await import('@/lib/saved-since-load');
};

beforeEach(async () => {
  puts = [];
  bodies = [];
  answers = [];
  blobs = 0;
  confirmed = Promise.resolve();
  nav.hardReplace.mockReset();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/customers/new');
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('XMLHttpRequest', FakeXHR);
  let urls = 0;
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => `blob:${++urls}` });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
    const n = ++blobs;
    cb({ size: n, type: 'image/jpeg', arrayBuffer: async () => new ArrayBuffer(n) } as unknown as Blob);
  });
  const randomUUID = globalThis.crypto.randomUUID.bind(globalThis.crypto);
  vi.stubGlobal('crypto', { subtle: { digest: async () => new ArrayBuffer(32) }, randomUUID });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const json = (b: unknown) =>
      new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url === '/api/photos/presign') return json({ url: `/r2/${body.bytes}`, key: `k${body.bytes}`, headers: {} });
    if (url === '/api/photos/finalize') {
      await confirmed;
      return json({ attachmentId: `att-new-${String(body.key).slice(1)}` });
    }
    if (url === '/api/forms/customer-create') {
      bodies.push(body);
      const given = await (answers.shift() ?? Promise.resolve(null));
      return json(
        given ?? {
          ok: true,
          data: { editId: 'd7', state: body.isDraft ? 'DRAFT' : 'SUBMITTED', submittedAt: null, replayed: false },
        }
      );
    }
    if (url.startsWith('/api/forms/customer-create?')) return json({ ok: true, data: null });
    throw new Error(`unexpected fetch ${url}`);
  });
  await loadPage();
});
afterEach(() => {
  // One that is still on its way would be sent again 45 seconds later, into another test.
  puts.forEach((p) => p.fail());
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const channels = [{ id: 'ch1', key: 'retail', label: 'Retail', subChannels: [{ id: 'sc1', key: 'grocery', label: 'Grocery' }] }];
type Shop = CreateFormInitial['branches'][number];
const shop = (over: Partial<Shop> = {}): Shop => ({
  branchName: 'Main',
  address: 'Way 1, Ruwi',
  areaDescription: '',
  gpsLat: 23.5,
  gpsLng: 58.3,
  gpsAccuracy: 5,
  gpsCapturedAt: '2026-09-24T08:00:00.000Z',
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
  ...over,
});
/** The draft d7, complete, as its page draws it. */
const d7 = (over: Partial<CreateFormInitial> = {}): CreateFormInitial => ({
  editId: 'd7',
  version: 'v1',
  state: 'DRAFT',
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
    contactPerson: 'Said',
    contactRole: '',
    notes: '',
    crPhotoAttachmentId: 'att-cr',
    email: '',
  },
  credit: { requestedCreditLimit: null, requestedPaymentTermDays: null },
  guaranteeAttachmentIds: [],
  creditDocuments: { ID_CARD: [], MEMBERSHIP_CERT: [], VAT_CERT: [], TAX_CARD: [] },
  branches: [shop()],
  ...over,
});
const creditD7 = (docs: Partial<CreateFormInitial['creditDocuments']> = {}, guarantees: string[] = []) =>
  d7({
    customer: { ...d7().customer, paymentTerms: 'CREDIT', email: 'accounts@bluesea.om' },
    credit: { requestedCreditLimit: 500, requestedPaymentTermDays: 30 },
    guaranteeAttachmentIds: guarantees,
    creditDocuments: { ID_CARD: ['i1', 'i2'], MEMBERSHIP_CERT: ['m1'], VAT_CERT: ['v1'], TAX_CARD: ['t1'], ...docs },
  });
const noSignboard = () => d7({ branches: [shop({ signboardPhotoAttachmentId: null })] });

const NEW = 'nmwc:create:u1:new';
const D7 = 'nmwc:create:u1:d7';
const copies = () => Object.keys(window.localStorage).filter((k) => k.startsWith('nmwc:create:')).sort();
const stored = (key: string) => JSON.parse(window.localStorage.getItem(key) ?? 'null');

/** The page at this address, as Next draws it in the same document. */
const open = (initial: CreateFormInitial | null = null, user = 'u1') => {
  window.history.replaceState(null, '', initial ? `/customers/new?edit=${initial.editId}` : '/customers/new');
  return render(<Form channels={channels} initial={initial} sessionUserId={user} />);
};
/** The same, drawn piece by piece as in a browser: act() would draw it whole. */
const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const openByItself = (initial: CreateFormInitial) => {
  env.IS_REACT_ACT_ENVIRONMENT = false;
  window.history.replaceState(null, '', `/customers/new?edit=${initial.editId}`);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  root.render(<Form channels={channels} initial={initial} sessionUserId="u1" />);
  return {
    submit: () => [...host.querySelectorAll('button')].find((b) => /^Submit for approval/.test(b.textContent!)),
    unmount: () => {
      root.unmount();
      host.remove();
      env.IS_REACT_ACT_ENVIRONMENT = true;
    },
  };
};
/** Between two pieces of React's work, until `done`. */
const inBetween = async (done: () => boolean) => {
  for (let i = 0; i < 3_000 && !done(); i += 1) await new Promise((r) => setImmediate(r));
  expect(done()).toBe(true);
};
/** Back, or a link that he has said yes to: the form goes, and the document stays. */
const leave = (page: { unmount: () => void }) => {
  window.history.replaceState(null, '', '/work');
  page.unmount();
};
const boxes = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('div.isolate')].filter((e) => e.textContent!.includes(label));
const says = (label: string, nth = 0) => {
  const b = boxes(label)[nth]!;
  if (/Uploading/.test(b.textContent!)) return 'Uploading';
  const alert = b.querySelector('[role=alert]')?.textContent;
  const img = b.querySelector('img')?.getAttribute('src') ?? null;
  return alert ? `${alert}${img ? ` [${img}]` : ''}` : (img?.replace('/api/photos/', '') ?? 'empty');
};
const pick = (label: string, nth = 0) =>
  fireEvent.change(boxes(label)[nth]!.querySelector('input[type=file]')!, {
    target: { files: [new File(['x'], 'p.jpg', { type: 'image/jpeg' })] },
  });
const take = async (label: string, nth = 0) => {
  const before = puts.length;
  pick(label, nth);
  await waitFor(() => expect(puts).toHaveLength(before + 1));
  return puts[before]!;
};
const ends = (f: () => void) =>
  act(async () => {
    f();
    await new Promise((r) => setTimeout(r, 30));
  });
const pause = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const type = (label: string, value: string, nth = 0) =>
  fireEvent.change(screen.getAllByLabelText(label)[nth]!, { target: { value } });
const goOn = () => fireEvent.click(screen.getByRole('button', { name: /^Continue / }));
const submitBtn = () => screen.getByRole('button', { name: 'Submit for approval ▶' });
const save = async () => {
  const n = bodies.length;
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(bodies).toHaveLength(n + 1));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled());
  return bodies[n]!;
};
const late = async (name: string) => {
  await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled(), { timeout: 3000 });
  fireEvent.click(screen.getByRole('button', { name }));
};
const NOT_SENT = 'The photo you took here before was not sent. Take it again.';
const KEPT = 'Your earlier photo is kept.';
/** Whether a page load of the app would wait for something. */
const loadWaits = () => {
  let waits = true;
  going.whenClear(() => (waits = false))();
  return waits;
};

describe('it is not lost', () => {
  it('a new customer that was never saved: he goes Back, it arrives, and stands in its box behind "Continue"', async () => {
    const page = open();
    type('Legal name *', 'Shop A');
    const put = await take('Shop front');
    leave(page);
    expect(drafts.countDeviceDrafts('u1')).toBe(1);
    await ends(put.finish);
    expect(stored(NEW).branches[0].shopPhotoId).toBe('att-new-1');
    open();
    expect(screen.getByText(/1 shop, 0 GPS points, 1 photo\. Saved on this phone just now/)).toBeTruthy();
    goOn();
    expect(says('Shop front')).toBe('att-new-1');
    expect((await save()).branches[0]!.shopPhotoAttachmentId).toBe('att-new-1');
    expect(copies()).toEqual([]);
  });

  it('nothing else was in the form: it is unsent work all the same', async () => {
    const page = open();
    const put = await take('CR document');
    leave(page);
    expect(drafts.countDeviceDrafts('u1')).toBe(1);
    await ends(put.finish);
    open();
    goOn();
    expect(says('CR document')).toBe('att-new-1');
  });

  it('he is gone already while it says "Compressing…"', async () => {
    const page = open();
    pick('Shop front');
    leave(page);
    await waitFor(() => expect(puts).toHaveLength(1));
    await ends(puts[0]!.finish);
    open();
    goOn();
    expect(says('Shop front')).toBe('att-new-1');
  });

  it('a draft: the photo comes back over the version it was added to, and Save draft sends it', async () => {
    const page = open(noSignboard());
    const put = await take('Signboard');
    leave(page);
    await ends(put.finish);
    open(noSignboard());
    expect(says('Signboard')).toBe('att-new-1');
    expect(screen.getByText('Restored what you added on this phone after your last Save draft.')).toBeTruthy();
    expect(submitBtn()).toBeEnabled();
    expect((await save()).branches[0]!.signboardPhotoAttachmentId).toBe('att-new-1');
  });

  it('a page load of the app in between waits for it', async () => {
    const page = open(noSignboard());
    const put = await take('Signboard');
    leave(page);
    expect(loadWaits()).toBe(true);
    await ends(put.finish);
    expect(loadWaits()).toBe(false);
    await loadPage();
    open(noSignboard());
    expect(says('Signboard')).toBe('att-new-1');
  });

  it('it comes while the question about that customer stands, and the page is hidden and dropped then', async () => {
    const page = open();
    type('Legal name *', 'Shop A');
    const put = await take('Shop front');
    leave(page);
    const asked = open();
    await ends(put.finish);
    window.dispatchEvent(new Event('pagehide'));
    asked.unmount();
    expect(stored(NEW).branches[0].shopPhotoId).toBe('att-new-1');
    await loadPage();
    open();
    goOn();
    expect(says('Shop front')).toBe('att-new-1');
  });

  it('…or he answers it: "Continue"', async () => {
    const page = open();
    type('Legal name *', 'Shop A');
    const put = await take('Shop front');
    leave(page);
    open();
    await ends(put.finish);
    goOn();
    await pause();
    expect(says('Shop front')).toMatch(/^blob:/);
    expect(screen.queryByText('Wait — a photo is still uploading.')).toBeNull();
    expect(stored(NEW).branches[0].shopPhotoId).toBe('att-new-1');
  });

  it.each([
    ['a draft', D7],
    ['a customer that was never saved', NEW],
  ])('%s: the last answer comes in the very moment in which the form reads the phone', async (_what, key) => {
    const initial = key === D7 ? noSignboard() : null;
    const box = key === D7 ? 'Signboard' : 'Shop front';
    let answer!: () => void;
    confirmed = new Promise<void>((r) => (answer = r));
    const page = open(initial);
    const put = await take(box);
    await ends(put.finish);
    leave(page);
    const getItem = Storage.prototype.getItem;
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      if (k === key) answer();
      return getItem.call(this, k);
    });
    open(initial);
    await pause();
    read.mockRestore();
    if (key === NEW) goOn();
    await pause();
    expect(says(box)).toMatch(/^(blob:|att-new-1)/);
    expect(JSON.stringify(stored(key))).toContain('att-new-1');
  });

  it('the phone has no room in the moment in which it is in: the next form of this tab has it all the same', async () => {
    const page = open(noSignboard());
    const put = await take('Signboard');
    leave(page);
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await ends(put.finish);
    full.mockRestore();
    open(noSignboard());
    await pause();
    expect((await save()).branches[0]!.signboardPhotoAttachmentId).toBe('att-new-1');
  });
});

describe('he comes back while it is going up', () => {
  it('the box says so and holds Submit; then it stands there', async () => {
    const page = open(noSignboard());
    const put = await take('Signboard');
    leave(page);
    const again = open(noSignboard());
    expect(says('Signboard')).toBe('Uploading');
    expect(submitBtn()).toBeDisabled();
    expect(screen.getByText('Wait — a photo is still uploading.')).toBeTruthy();
    // He looks away once more.
    leave(again);
    open(noSignboard());
    expect(says('Signboard')).toBe('Uploading');
    await ends(put.finish);
    expect(says('Signboard')).toMatch(/^blob:/);
    expect(submitBtn()).toBeEnabled();
    expect((await save()).branches[0]!.signboardPhotoAttachmentId).toBe('att-new-1');
    expect(copies()).toEqual([]);
  });

  it('it fails: he reads it there, and nothing unsent is left of it', async () => {
    const page = open(d7());
    const put = await take('Other');
    leave(page);
    open(d7());
    await ends(put.fail);
    expect(says('Other')).toBe(NOT_SENT);
    expect(submitBtn()).toBeEnabled();
    expect(copies()).toEqual([]);
    expect(screen.queryByText(/^Restored/)).toBeNull();
  });

  it('it failed before he was back: he reads it all the same', async () => {
    const page = open(d7());
    const put = await take('Other');
    leave(page);
    await ends(put.fail);
    open(d7());
    await pause();
    expect(says('Other')).toBe(NOT_SENT);
    expect(copies()).toEqual([]);
  });

  it('nothing else is missing: Submit is shut from the first moment, also before the box says why', async () => {
    const page = open(d7());
    await take('Shop front');
    leave(page);
    const again = openByItself(d7());
    let stoodOpen = false;
    await inBetween(() => {
      const b = again.submit();
      stoodOpen ||= !!b && !b.matches(':disabled');
      return boxes('Shop front').length > 0 && says('Shop front') === 'Uploading';
    });
    again.unmount();
    expect(stoodOpen).toBe(false);
  });

  it('"Restored" is said of what Save draft would keep, not of a photo that is still on its way', async () => {
    const page = open(d7());
    const put = await take('Other');
    leave(page);
    open(d7());
    expect(screen.queryByText(/^Restored/)).toBeNull();
    await ends(put.fail);
    // Nor of what he types after that.
    type('Notes', 'Closed Fridays');
    await pause();
    expect(screen.queryByText(/^Restored/)).toBeNull();
  });
});

describe('a customer that was never saved, and only a photo in the form', () => {
  it('while it goes up, the question which shop it is counts it, and Sign out asks', async () => {
    const page = open();
    await take('Shop front');
    leave(page);
    expect(drafts.countDeviceDrafts('u1')).toBe(1);
    open();
    expect(screen.getByText(/“no name yet” — 1 shop, 0 GPS points, 1 photo\. Saved on this phone just now/)).toBeTruthy();
  });

  it('it was not sent: no question about a shop of which nothing is left; the box says it', async () => {
    const page = open();
    const put = await take('Shop front');
    leave(page);
    await ends(put.fail);
    expect(drafts.countDeviceDrafts('u1')).toBe(0);
    open();
    await pause();
    expect(screen.queryByText(/never saved/)).toBeNull();
    expect(says('Shop front')).toBe(NOT_SENT);
    expect(copies()).toEqual([]);
  });
});

describe('a retake', () => {
  it('the earlier one stands in the box until the new one is in; a save meanwhile sends the earlier one', async () => {
    const page = open(d7());
    const put = await take('Shop front');
    leave(page);
    open(d7());
    expect(says('Shop front')).toBe('Uploading');
    expect(boxes('Shop front')[0]!.querySelector('img')!.getAttribute('src')).toBe('/api/photos/att-shop');
    expect((await save()).branches[0]!.shopPhotoAttachmentId).toBe('att-shop');
    await ends(put.finish);
    expect(says('Shop front')).toMatch(/^blob:/);
    expect((await save()).branches[0]!.shopPhotoAttachmentId).toBe('att-new-1');
  });

  it('it fails: the earlier one is kept, in the box and in the request', async () => {
    const page = open(d7());
    const put = await take('Shop front');
    leave(page);
    open(d7());
    await ends(put.fail);
    expect(says('Shop front')).toBe(`${NOT_SENT} ${KEPT} [/api/photos/att-shop]`);
    expect((await save()).branches[0]!.shopPhotoAttachmentId).toBe('att-shop');
  });
});

describe('the page is gone, and the upload with it', () => {
  it('he is told so in its box; what he had entered is there', async () => {
    const page = open();
    type('Legal name *', 'Shop A');
    await take('Shop front');
    page.unmount();
    await loadPage();
    open();
    expect(screen.getByText(/1 shop, 0 GPS points, 0 photos/)).toBeTruthy();
    goOn();
    await pause();
    expect(says('Shop front')).toBe(NOT_SENT);
    expect(screen.getAllByLabelText('Legal name *')[0]).toHaveValue('Shop A');
    expect(JSON.stringify(stored(NEW))).not.toContain('~');
    // Once: the next time the box is simply empty.
    cleanup();
    open();
    goOn();
    expect(says('Shop front')).toBe('empty');
  });

  it('a retake: the earlier one is there, and nothing is called unsent', async () => {
    open(d7());
    await take('Shop front');
    cleanup();
    await loadPage();
    open(d7());
    await pause();
    expect(says('Shop front')).toBe(`${NOT_SENT} ${KEPT} [/api/photos/att-shop]`);
    expect(copies()).toEqual([]);
    expect(screen.queryByText(/^Restored/)).toBeNull();
  });
});

describe('every box of the form', () => {
  const twoShops = () =>
    d7({
      branches: [shop(), shop({ branchName: 'Seeb', shopPhotoAttachmentId: null, signboardPhotoAttachmentId: null })],
    });
  it.each([
    ['CR document', 0, (b: Body) => b.customer.crPhotoAttachmentId],
    ['Shop front', 1, (b: Body) => b.branches[1]!.shopPhotoAttachmentId],
    ['Signboard', 1, (b: Body) => b.branches[1]!.signboardPhotoAttachmentId],
    ['Other', 1, (b: Body) => b.branches[0]!.extraPhotoAttachmentIds[0]],
    ['Other', 2, (b: Body) => b.branches[1]!.extraPhotoAttachmentIds[0]],
  ])('%s, number %i: it is there when he comes back, or he waits for it there', async (label, nth, inBody) => {
    const page = open(twoShops());
    const put = await take(label, nth);
    leave(page);
    // While it goes up…
    const waits = open(twoShops());
    const all = () => boxes(label).map((_, i) => says(label, i));
    expect(all().flatMap((s, i) => (s === 'Uploading' ? [i] : []))).toEqual([nth]);
    leave(waits);
    // …and after.
    await ends(put.finish);
    open(twoShops());
    expect(all().flatMap((s, i) => (s === 'att-new-1' ? [i] : []))).toEqual([nth]);
    expect(inBody(await save())).toBe('att-new-1');
  });

  const pages: Array<[string, number, string[]]> = [
    ['a new page', 2, ['i1', 'i2', 'att-new-1']],
    ['the first page once more', 0, ['att-new-1', 'i2']],
  ];
  it.each(pages)('a credit document: %s, away and back while it goes up', async (_what, nth, sent) => {
    const page = open(creditD7());
    const put = await take("Owner's ID card", nth);
    leave(page);
    open(creditD7());
    expect(says("Owner's ID card", nth)).toBe('Uploading');
    expect(submitBtn()).toBeDisabled();
    await ends(put.finish);
    // Its pages, and the empty one for the next.
    expect(boxes("Owner's ID card")).toHaveLength(sent.length + 1);
    expect(submitBtn()).toBeEnabled();
    expect((await save()).creditDocuments.ID_CARD).toEqual(sent);
    expect(copies()).toEqual([]);
  });

  it('…he stays, and the next empty page is empty', async () => {
    open(creditD7());
    await ends((await take("Owner's ID card", 2)).finish);
    expect([0, 1, 2, 3].map((i) => says("Owner's ID card", i))).toEqual(['i1', 'i2', 'att-new-1', 'empty']);
  });

  it('…and it does not take the ticket of the one before for its own, however React draws them', async () => {
    const page = openByItself(creditD7());
    await inBetween(() => page.submit()?.matches(':disabled') === false);
    const camera = boxes("Owner's ID card")[2]!.querySelector('input[type=file]')!;
    Object.defineProperty(camera, 'files', { configurable: true, value: [new File(['x'], 'p.jpg', { type: 'image/jpeg' })] });
    camera.dispatchEvent(new Event('change', { bubbles: true }));
    await inBetween(() => puts.length === 1);
    puts[0]!.finish();
    await inBetween(() => boxes("Owner's ID card").length === 4);
    await new Promise((r) => setTimeout(r, 100));
    const pages = [0, 1, 2, 3].map((i) => says("Owner's ID card", i));
    page.unmount();
    expect(pages).toEqual(['i1', 'i2', 'att-new-1', 'empty']);
  });

  it('…the first page once more and a new page, both on their way: the new one is in, he leaves, and the first is in', async () => {
    const page = open(creditD7());
    const first = await take("Owner's ID card", 0);
    const third = await take("Owner's ID card", 2);
    await ends(third.finish);
    leave(page);
    const again = open(creditD7());
    expect([0, 1, 2, 3].map((i) => says("Owner's ID card", i))).toEqual(['Uploading', 'i2', 'att-new-2', 'empty']);
    leave(again);
    await ends(first.finish);
    open(creditD7());
    expect((await save()).creditDocuments.ID_CARD).toEqual(['att-new-1', 'i2', 'att-new-2']);
  });

  it.each(pages)('…%s, arrived before he is back', async (_what, nth, sent) => {
    const page = open(creditD7());
    const put = await take("Owner's ID card", nth);
    leave(page);
    await ends(put.finish);
    open(creditD7());
    expect((await save()).creditDocuments.ID_CARD).toEqual(sent);
  });

  it('…a new page that did not go up: he reads it in the empty box', async () => {
    const page = open(creditD7());
    const put = await take("Owner's ID card", 2);
    leave(page);
    open(creditD7());
    await ends(put.fail);
    expect(says("Owner's ID card", 2)).toBe(NOT_SENT);
    expect((await save()).creditDocuments.ID_CARD).toEqual(['i1', 'i2']);
  });

  it('…the first page of a document, on a customer that was never saved', async () => {
    const page = open();
    fireEvent.click(screen.getByRole('radio', { name: 'Credit' }));
    const put = await take('Tax card');
    leave(page);
    open();
    goOn();
    expect(says('Tax card')).toBe('Uploading');
    await ends(put.finish);
    expect((await save()).creditDocuments.TAX_CARD).toEqual(['att-new-1']);
  });

  it('a guarantee that a request still carries, taken once more', async () => {
    const page = open(creditD7({}, ['g1', 'g2']));
    const put = await take('Guarantee doc', 1);
    leave(page);
    await ends(put.finish);
    open(creditD7({}, ['g1', 'g2']));
    expect((await save()).guaranteeAttachmentIds).toEqual(['g1', 'att-new-1']);
  });

  it('…he is back while it goes up: its box says so; with Cash nothing waits for it', async () => {
    const page = open(creditD7({}, ['g1', 'g2']));
    const put = await take('Guarantee doc', 1);
    leave(page);
    open(creditD7({}, ['g1', 'g2']));
    expect(says('Guarantee doc', 1)).toBe('Uploading');
    expect(submitBtn()).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'Cash' }));
    await pause();
    expect(submitBtn()).toBeEnabled();
    fireEvent.click(screen.getByRole('radio', { name: 'Credit' }));
    await ends(put.finish);
    expect((await save()).guaranteeAttachmentIds).toEqual(['g1', 'att-new-1']);
  });

  // There is no empty box for a new guarantee today, so nothing could end such a ticket.
  it('…a copy with the ticket of a new one: no box is there for it, and Submit does not wait for good', async () => {
    const page = open(creditD7());
    type('Notes', 'Closed Fridays');
    leave(page);
    window.localStorage.setItem(D7, JSON.stringify({ ...stored(D7), guaranteeIds: [`~${crypto.randomUUID()}~`] }));
    open(creditD7());
    await pause();
    expect(screen.getByLabelText('Notes')).toHaveValue('Closed Fridays');
    expect(submitBtn()).toBeEnabled();
  });

  it('several at once, and each into its own', async () => {
    const page = open(twoShops());
    const a = await take('Shop front', 1);
    const b = await take('Signboard', 1);
    const c = await take('Shop front', 0);
    leave(page);
    await ends(c.finish);
    await ends(b.finish);
    open(twoShops());
    await ends(a.finish);
    const body = await save();
    expect(body.branches.map((x) => [x.shopPhotoAttachmentId, x.signboardPhotoAttachmentId])).toEqual([
      ['att-new-3', 'att-sign'],
      ['att-new-1', 'att-new-2'],
    ]);
  });
});

describe('never into another place', () => {
  it('a shop is taken out and one is added while it goes up: it finds its own', async () => {
    const three = () =>
      d7({
        branches: [
          shop({ branchName: 'One' }),
          shop({ branchName: 'Two' }),
          shop({ branchName: 'Three', shopPhotoAttachmentId: null }),
        ],
      });
    const page = open(three());
    const put = await take('Shop front', 2);
    leave(page);
    const again = open(three());
    await late('Remove branch 1');
    fireEvent.click(screen.getByRole('button', { name: '+ Add another branch' }));
    leave(again);
    await ends(put.finish);
    open(three());
    const body = await save();
    expect(body.branches.map((b) => [b.branchName, b.shopPhotoAttachmentId])).toEqual([
      ['Two', 'att-shop'],
      ['Three', 'att-new-1'],
      ['Main', undefined],
    ]);
  });

  it('its own shop is taken out: it goes nowhere, and holds nothing', async () => {
    const two = () => d7({ branches: [shop(), shop({ branchName: 'Seeb', shopPhotoAttachmentId: null })] });
    const page = open(two());
    const put = await take('Shop front', 1);
    leave(page);
    open(two());
    await late('Remove branch 2');
    await pause();
    expect(submitBtn()).toBeEnabled();
    expect(loadWaits()).toBe(false);
    await ends(put.finish);
    expect(JSON.stringify(await save())).not.toContain('att-new-1');
  });

  it('the first save gives the customer its request while it goes up: it is there, and the next new customer is blank', async () => {
    const page = open();
    type('Legal name *', 'Shop A');
    const put = await take('Shop front');
    const body = await save();
    expect(body.branches[0]!.shopPhotoAttachmentId).toBeUndefined();
    leave(page);
    expect(copies()).toEqual([D7]);
    await ends(put.finish);
    const next = open();
    expect(screen.queryByText(/never saved/)).toBeNull();
    expect(says('Shop front')).toBe('empty');
    next.unmount();
    since.savedSinceLoad.clear();
    open(
      d7({
        version: body.submissionId,
        customer: { ...d7().customer, legalName: 'Shop A', crPhotoAttachmentId: null },
        branches: [shop({ shopPhotoAttachmentId: null, signboardPhotoAttachmentId: null })],
      })
    );
    expect(says('Shop front')).toBe('att-new-1');
  });

  it.each([
    ['before the answer to that save', true],
    ['after it', false],
  ])('…and he has gone before that save is answered; the photo arrives %s', async (_when, first) => {
    let answer!: (x: unknown) => void;
    answers.push(new Promise((r) => (answer = r)));
    const page = open();
    type('Legal name *', 'Shop A');
    const put = await take('Shop front');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    leave(page);
    if (first) await ends(put.finish);
    await ends(() => answer(null));
    if (!first) await ends(put.finish);
    expect(copies()).toEqual([D7]);
    expect(stored(D7)).toMatchObject({ base: bodies[0]!.submissionId, branches: [{ shopPhotoId: 'att-new-1' }] });
  });

  it('"Start a new customer": it does not come to the next shop', async () => {
    const page = open();
    type('Legal name *', 'Shop A');
    const put = await take('Shop front');
    leave(page);
    open();
    await late('Start a new customer');
    await late('Yes, discard it');
    expect(says('Shop front')).toBe('empty');
    expect(screen.queryByText('Wait — a photo is still uploading.')).toBeNull();
    expect(loadWaits()).toBe(false);
    type('Legal name *', 'Shop B');
    await ends(put.finish);
    await pause(600);
    expect(says('Shop front')).toBe('empty');
    expect(JSON.stringify(stored(NEW))).not.toContain('att-new-1');
  });

  it('the request is withdrawn while it goes up: nothing waits for it, and nothing is written back', async () => {
    open(d7());
    const put = await take('Shop front');
    expect(loadWaits()).toBe(true);
    act(() => drafts.announceRequestClosed('d7'));
    expect(loadWaits()).toBe(false);
    await ends(put.finish);
    cleanup();
    expect(copies()).toEqual([]);
  });

  it.each(['SUBMITTED', 'REJECTED'] as const)('the request is %s by now: it is as the server has it', async (state) => {
    const page = open(d7());
    const put = await take('Shop front');
    leave(page);
    open(d7({ state, version: 'v2' }));
    expect(says('Shop front')).toBe('att-shop');
    await ends(put.finish);
    expect(says('Shop front')).toBe('att-shop');
    expect(copies()).toEqual([]);
  });

  it('the draft was saved again from another phone: what is there stays', async () => {
    const page = open(d7());
    const put = await take('Shop front');
    leave(page);
    open(d7({ version: 'v2', branches: [shop({ shopPhotoAttachmentId: 'att-other' })] }));
    await ends(put.finish);
    expect(says('Shop front')).toBe('att-other');
    expect(copies()).toEqual([]);
  });

  it('it was sent back to him since, after a Submit of his own: it is in its box there', async () => {
    const page = open(d7());
    const put = await take('Shop front');
    leave(page);
    await ends(put.finish);
    const SEND = '3f1c1d2e-7a4b-4c5d-9e8f-0a1b2c3d4e5f';
    window.localStorage.setItem(D7, JSON.stringify({ ...stored(D7), sent: [SEND] }));
    open(d7({ state: 'NEEDS_CORRECTION', version: SEND }));
    expect(says('Shop front')).toBe('att-new-1');
  });

  // The form that asks which shop it is has the ticket still. What it moves to the request is the photo.
  it('it is in while that question stands, and then the first save turns out to have arrived', async () => {
    const page = open();
    type('Legal name *', 'Shop A');
    const put = await take('Shop front');
    answers = [Promise.reject(new TypeError('the answer is lost'))];
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText(/^No answer/);
    leave(page);
    let say!: () => void;
    const asked = new Promise<void>((r) => (say = r));
    const server = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!url.startsWith('/api/forms/customer-create?')) return server(url, init);
      await asked;
      const data = { editId: 'd7', state: 'DRAFT', submittedAt: null, replayed: true };
      return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const again = open();
    expect(screen.getByRole('button', { name: /^Continue / })).toBeTruthy();
    await ends(put.finish);
    await ends(say);
    again.unmount();
    expect(copies()).toEqual([D7]);
    await loadPage();
    open({ ...d7({ branches: [shop({ shopPhotoAttachmentId: null })] }), version: bodies[0]!.submissionId });
    expect(says('Shop front')).toBe('att-new-1');
  });

  it('its seven days are over', async () => {
    const page = open();
    type('Legal name *', 'Shop A');
    const put = await take('Shop front');
    leave(page);
    window.localStorage.setItem(NEW, JSON.stringify({ ...stored(NEW), savedAt: Date.now() - 8 * 86_400_000 }));
    open();
    await ends(put.finish);
    expect(says('Shop front')).toBe('empty');
    expect(copies()).toEqual([]);
  });

  it('he signs out, and another man signs in in the same tab', async () => {
    const page = open();
    type('Legal name *', 'Shop A');
    const put = await take('Shop front');
    drafts.announceSignOut();
    drafts.clearDeviceDrafts('u1');
    leave(page);
    expect(loadWaits()).toBe(false);
    open(null, 'u2');
    type('Legal name *', 'Shop B');
    await ends(put.finish);
    await pause(600);
    expect(says('Shop front')).toBe('empty');
    expect(copies()).toEqual(['nmwc:create:u2:new']);
    expect(window.localStorage.getItem('nmwc:create:u2:new')).not.toContain('att-new-1');
  });
});

describe('what stays as it was', () => {
  it('a phone that keeps nothing: he is warned before he leaves, and nothing breaks', async () => {
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const page = open();
    const put = await take('Shop front');
    expect(await screen.findByText(/This phone could not keep a copy of this form/)).toBeTruthy();
    leave(page);
    await ends(put.finish);
    refuse.mockRestore();
    open();
    expect(says('Shop front')).toBe('empty');
  });

  it('it fails in front of him: "Retry upload" as before, and no unsent work', async () => {
    open(d7());
    const put = await take('Shop front');
    expect(copies()).toEqual([D7]);
    await ends(put.fail);
    expect(copies()).toEqual([]);
    expect(says('Shop front')).toBe('Upload failed (403). [/api/photos/att-shop]');
    fireEvent.click(within(boxes('Shop front')[0]!).getByRole('button', { name: 'Retry upload' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    await ends(puts[1]!.finish);
    expect((await save()).branches[0]!.shopPhotoAttachmentId).toBe('att-new-1');
    expect(copies()).toEqual([]);
  });

  it('a photo is in, he takes it once more, and that one fails in front of him: Submit does not wait', async () => {
    open(d7());
    await ends((await take('Signboard')).finish);
    await ends((await take('Signboard')).fail);
    expect(submitBtn()).toBeEnabled();
    expect(window.localStorage.getItem(D7)).not.toContain('~');
  });

  // The server writes a save its own way: the pages of a paper oldest first, an e-mail in small letters.
  // The copy that stays for a photo is compared with the form as he had sent it.
  describe('he saves while a photo goes up, and goes; it is not sent', () => {
    const asTheServerHasIt = (version: string) => ({ ...creditD7({ ID_CARD: ['i2', 'att-new-1'] }), version });
    const savedMeanwhile = async () => {
      const page = open(creditD7());
      await ends((await take("Owner's ID card", 0)).finish);
      const put = await take('Signboard');
      const { submissionId } = await save();
      leave(page);
      await ends(put.fail);
      return asTheServerHasIt(submissionId);
    };

    it('the box says it, and nothing is called restored or unsent', async () => {
      const draft = await savedMeanwhile();
      open(draft);
      await pause();
      expect(says('Signboard')).toBe(`${NOT_SENT} ${KEPT} [/api/photos/att-sign]`);
      expect(screen.queryByText(/^Restored/)).toBeNull();
      expect([copies(), drafts.countDeviceDrafts('u1')]).toEqual([[], 0]);
    });

    it('what he adds after that is his: restored, sent, and given up', async () => {
      const draft = await savedMeanwhile();
      const page = open(draft);
      await pause();
      type('Notes', 'Closed Fridays');
      leave(page);
      // Twice: what it is compared with goes on with the copy.
      leave(open(draft));
      open(draft);
      expect(screen.getByText(/^Restored what you added on this phone/)).toBeTruthy();
      expect(screen.getByLabelText('Notes')).toHaveValue('Closed Fridays');
      type('Notes', '');
      await pause(600);
      expect(copies(), 'he takes it back: the draft is as he had saved it').toEqual([]);
      type('Notes', 'Closed Fridays');
      await late('Discard these changes');
      await late('Yes, discard');
      await pause(600);
      expect(screen.getByLabelText('Notes')).toHaveValue('');
      expect(copies()).toEqual([]);
    });
  });

  it('typed six days ago, with a photo that went with the page: he only looks at it, and it is six days old still', async () => {
    const page = open(d7());
    type('Notes', 'Closed Fridays');
    await take('Signboard');
    leave(page);
    await loadPage();
    const savedAt = Date.now() - 6 * 86_400_000;
    window.localStorage.setItem(D7, JSON.stringify({ ...stored(D7), savedAt }));
    const again = open(d7());
    await pause(600);
    expect(says('Signboard')).toBe(`${NOT_SENT} ${KEPT} [/api/photos/att-sign]`);
    leave(again);
    expect(stored(D7)).toMatchObject({ savedAt, notes: 'Closed Fridays', branches: [{ signboardPhotoId: 'att-sign' }] });
  });

  it('a photo of a credit document, and he chooses Cash before he leaves: Submit does not wait for it for good', async () => {
    const page = open(creditD7());
    await take("Owner's ID card", 2);
    fireEvent.click(screen.getByRole('radio', { name: 'Cash' }));
    leave(page);
    open(creditD7());
    expect(submitBtn()).toBeEnabled();
  });

  it('…he taps Cash while the form waits for that photo: Submit does not wait for it, and with Credit again it is there', async () => {
    const page = open(creditD7());
    const put = await take("Owner's ID card", 2);
    leave(page);
    open(creditD7());
    fireEvent.click(screen.getByRole('radio', { name: 'Cash' }));
    await pause();
    expect(submitBtn()).toBeEnabled();
    await ends(put.finish);
    fireEvent.click(screen.getByRole('radio', { name: 'Credit' }));
    await pause();
    expect((await save()).creditDocuments.ID_CARD).toEqual(['i1', 'i2', 'att-new-1']);
  });

  it('every effect run twice, as in development: back while it goes up, and one that went with the page', async () => {
    configure({ reactStrictMode: true });
    try {
      const page = open(creditD7());
      const put = await take("Owner's ID card", 2);
      leave(page);
      const again = open(creditD7());
      expect(says("Owner's ID card", 2)).toBe('Uploading');
      await ends(put.finish);
      expect(submitBtn()).toBeEnabled();
      await take('Shop front');
      again.unmount();
      await loadPage();
      open(creditD7());
      await pause();
      expect(says("Owner's ID card", 2)).toBe('att-new-1');
      expect(says('Shop front')).toBe(`${NOT_SENT} ${KEPT} [/api/photos/att-shop]`);
    } finally {
      configure({ reactStrictMode: false });
    }
  });

  it('…he chooses Credit again while it goes up: one page, once', async () => {
    open(creditD7());
    const put = await take("Owner's ID card", 2);
    fireEvent.click(screen.getByRole('radio', { name: 'Cash' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Credit' }));
    expect(says("Owner's ID card", 2)).toBe('Uploading');
    await ends(put.finish);
    expect((await save()).creditDocuments.ID_CARD).toEqual(['i1', 'i2', 'att-new-1']);
    expect(copies()).toEqual([]);
  });

  it('a Save draft while it goes up: nothing is unsent if it then fails', async () => {
    open(d7());
    const put = await take('Other');
    await save();
    expect(copies()).toEqual([D7]);
    await ends(put.fail);
    expect(copies()).toEqual([]);
  });
});
