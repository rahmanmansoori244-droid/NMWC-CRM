/**
 * PhotoCaptureSlot's onBusyChange (item 22 review): the field forms hold Submit
 * while a photo is going up, because the document load after Submit aborts an
 * upload in flight. They count busy slots, so every true must be followed by
 * exactly one false — whether the photo attaches, fails, is retried, or the
 * slot goes away mid-upload — and the false must mean the upload has ended.
 * submit-forms.test.tsx mocks the slot and proves the forms count;
 * create-form-photo-slots.test.tsx runs the new-customer form with real slots;
 * this proves the real slot reports.
 *
 * The hold made a stalled upload hold Submit too, so every network step of the
 * chain now has a limit, and a stall ends in the ordinary "Retry upload" state.
 * And the forms lock their slots while a submit is on its way, so a locked slot
 * must start nothing — Retry upload and an open Remove confirm included.
 *
 * jsdom decodes no image and has no canvas, so each test says how far the
 * chain gets: the decode never ends, fails, is held for the test to end, or
 * succeeds into a stubbed canvas. The PUT is a fake XHR the test drives. The
 * attach and the Remove go over fetch too (app/api/photos/attach|detach — not
 * server actions, which could be neither aborted nor overtaken), so one fake
 * fetch serves every step.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act, within } from '@testing-library/react';

import {
  PhotoCaptureSlot,
  PHOTO_STEP_TIMEOUT_MS,
  UPLOAD_STALL_MS,
  SLOW_LINK_MESSAGE,
  ATTACH_NO_ANSWER,
  UPLOAD_SIGNED_OUT,
  UPLOAD_NO_CONNECTION,
  HEIC_PHOTO_MESSAGE,
  PHOTO_UNREADABLE_MESSAGE,
  PHOTO_KEPT_NOTE,
  LEFT_PHOTO_FAILED_MESSAGE,
  RATE_LIMIT_MAX_WAIT_S,
  PHOTO_REFILL_S,
  resetPhotoLimitClock,
  forgetPhotosOnTheirWay,
  rateLimitedMessage,
  rateLimitWaitMessage,
  postBodyDeadlineMs,
  type AttachTarget,
} from '@/components/nmwc/PhotoCaptureSlot';
import { ALREADY_ATTACHED_MESSAGE, PHOTO_CHANGED_MESSAGE, PHOTO_GONE_MESSAGE, PRESIGN_EXPIRES_S } from '@/lib/photo-attach';
import { PasswordChangeRequiredError } from '@/lib/errors';
import { whenClear } from '@/lib/going-up';
import { PHOTO_LIMIT } from '@/lib/rate-limit';

// lib/rate-limit is read for PHOTO_LIMIT only: no bucket is ever charged here.
vi.mock('@/lib/db', () => ({ prisma: {} }));

let decode: 'never' | 'fail' | 'load' | 'held' = 'never';
let held: FakeImage[] = [];
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  width = 100;
  height = 100;
  set src(_url: string) {
    if (decode === 'load') setTimeout(() => this.onload?.(), 0);
    if (decode === 'fail') setTimeout(() => this.onerror?.(), 0);
    if (decode === 'held') held.push(this);
  }
}

/** The R2 PUT: nothing happens until the test says so. */
let xhrs: FakeXHR[] = [];
class FakeXHR {
  status = 0;
  aborted = false;
  upload: { onprogress: ((e: ProgressEvent) => void) | null; onload: (() => void) | null } = {
    onprogress: null,
    onload: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  url = '';
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  send() {
    xhrs.push(this);
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  progress(pct: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded: pct, total: 100 } as ProgressEvent);
  }
  bodySent() {
    this.upload.onload?.();
  }
  answer(status = 200) {
    this.status = status;
    this.onload?.();
  }
}

/**
 * Presign and finalize, each answering by its plan. A stall ends only when the
 * request is aborted: before the headers, or — stallBody — after them, while
 * the reply is read. Ids follow the presign: k1 → att-1.
 *
 * Attach and detach (app/api/photos/attach|detach) answer with the service's
 * `{ ok, … }` from their own plans — ok when the plan is empty — or stall, or
 * fail with a 500, or are turned away by the route itself: a 4xx in the same
 * shape (lib/fetch-route.ts refuse). The requests are kept, bodies and signals
 * included.
 */
/** A reply of the test's own: presign's or finalize's refusals (`{ error, message }`). */
type Answer = { status: number; body: unknown; headers?: Record<string, string> };
type Step = 'answer' | 'stall' | 'stallBody' | 'refuse' | 'drop' | Answer;
type Reply = { ok: boolean; code?: string; message?: string; fields?: Record<string, string> };
type RouteRefusal = { status: number; refusal: { ok: false; code: string; message: string } };
let presignPlan: Step[] = [];
let finalizePlan: Step[] = [];
let attachPlan: Array<Reply | RouteRefusal | 'stall' | 'fault'> = [];
let detachPlan: Array<Reply | RouteRefusal | 'stall'> = [];
let seen: string[] = [];
let signals: Array<AbortSignal | null | undefined> = [];
let sent: Array<{ url: string; body: unknown; signal: AbortSignal | null | undefined }> = [];
let presigned = 0;
/**
 * The user's photo bucket as presign charges it, when a test sets one: the
 * durable limiter's formula (lib/rate-limit.ts checkLimitPg) on the test's
 * clock, in ms of refill, so it adds up exactly. A refused call is charged
 * too, down to −1 photo, and is answered with presign's own 429.
 */
const MS_PER_PHOTO = Math.round(1000 / PHOTO_LIMIT.refillPerSec);
let bucket: { units: number; at: number } | null = null;
let refusedAt: number[] = [];
const charge = (): Response | null => {
  if (!bucket) return null;
  const now = Date.now();
  const refilled = Math.min(PHOTO_LIMIT.capacity * MS_PER_PHOTO, bucket.units + (now - bucket.at));
  bucket = { units: Math.max(-MS_PER_PHOTO, refilled - MS_PER_PHOTO), at: now };
  if (bucket.units >= 0) return null;
  refusedAt.push(now);
  // (1 − tokens) / refillPerSec, in ms of refill.
  const retryAfterSec = Math.max(1, Math.ceil((MS_PER_PHOTO - bucket.units) / 1000));
  return new Response(
    JSON.stringify({ error: 'RATE_LIMITED', retryAfterSec, message: `Try again in ${retryAfterSec} seconds.` }),
    { status: 429, headers: { ...JSON_HEADERS, 'Retry-After': String(retryAfterSec) } }
  );
};
const JSON_HEADERS = { 'content-type': 'application/json' };
const abortError = () => new DOMException('The operation was aborted.', 'AbortError');
const ATTACH = '/api/photos/attach';
const DETACH = '/api/photos/detach';
const serveChain = () =>
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    seen.push(url);
    signals.push(init.signal);
    sent.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined, signal: init.signal });
    const signal = init.signal;
    const stall = () =>
      new Promise<Response>((_, reject) =>
        signal?.addEventListener('abort', () => reject(abortError()))
      );
    if (url === ATTACH || url === DETACH) {
      const next = (url === ATTACH ? attachPlan : detachPlan).shift() ?? { ok: true };
      if (next === 'stall') return stall();
      if (next === 'fault') return new Response('Internal Server Error', { status: 500 });
      if ('refusal' in next) {
        return new Response(JSON.stringify(next.refusal), { status: next.status, headers: JSON_HEADERS });
      }
      return new Response(JSON.stringify(next), { status: 200, headers: JSON_HEADERS });
    }
    const isPresign = url === '/api/photos/presign';
    const refused = isPresign ? charge() : null;
    if (refused) return refused;
    const step = (isPresign ? presignPlan : finalizePlan).shift() ?? 'answer';
    if (step === 'stall') return stall();
    if (step === 'refuse') return new Response('{}', { status: 400, headers: JSON_HEADERS });
    // No network: fetch rejects with the browser's own TypeError.
    if (step === 'drop') throw new TypeError('Failed to fetch');
    if (typeof step === 'object') {
      return new Response(JSON.stringify(step.body), { status: step.status, headers: { ...JSON_HEADERS, ...step.headers } });
    }
    let body: unknown;
    if (isPresign) {
      presigned += 1;
      body = { url: `/r2/${presigned}`, key: `k${presigned}`, headers: {} };
    } else {
      const { key } = JSON.parse(String(init.body)) as { key: string };
      body = { attachmentId: `att-${key.slice(1)}` };
    }
    if (step === 'stallBody') {
      const stream = new ReadableStream({
        start(c) {
          signal?.addEventListener('abort', () => c.error(abortError()));
        },
      });
      return new Response(stream, { status: 200, headers: JSON_HEADERS });
    }
    return new Response(JSON.stringify(body), { status: 200, headers: JSON_HEADERS });
  });
const count = (url: string) => seen.filter((u) => u === url).length;
const requests = (url: string) => sent.filter((r) => r.url === url);

beforeEach(() => {
  decode = 'never';
  held = [];
  xhrs = [];
  presignPlan = [];
  finalizePlan = [];
  attachPlan = [];
  detachPlan = [];
  seen = [];
  signals = [];
  sent = [];
  presigned = 0;
  bucket = null;
  refusedAt = [];
  // The slots' shared photo clock is the page's, and so is what is on its way: each test is a fresh page.
  resetPhotoLimitClock();
  forgetPhotosOnTheirWay();
  serveChain();
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('XMLHttpRequest', FakeXHR);
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:photo' });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A canvas that draws, and a JPEG of `size` bytes the hash step can read. */
const compressible = (size = 1) => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: () => {},
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) =>
    cb({
      size,
      type: 'image/jpeg',
      arrayBuffer: async () => new ArrayBuffer(1),
    } as unknown as Blob)
  );
};
const hashable = () =>
  vi.stubGlobal('crypto', { subtle: { digest: async () => new ArrayBuffer(32) } });
/** Everything up to the network works. */
const uploadable = (size = 1) => {
  decode = 'load';
  compressible(size);
  hashable();
  serveChain();
};
/** A photo as the slot sends it: 1920 px at q 0.85 is typically 400–800 KB. */
const PHOTO_BYTES = 600 * 1024;

const pick = (container: HTMLElement, type = 'image/jpeg') => {
  const input = container.querySelector('input[type="file"]')!;
  fireEvent.change(input, {
    target: { files: [new File(['x'], 'shop.jpg', { type })] },
  });
};
const retryButton = () => screen.queryByRole('button', { name: /Retry upload/ });
const shopOfB1: AttachTarget = { kind: 'branch', branchId: 'b1', slot: 'SHOP' };
/** The attach and detach routes' own refusals (F15), before the service runs. */
const SIGNED_OUT_MESSAGE = 'You are signed out, so nothing was sent.';
const SIGNED_OUT: RouteRefusal = {
  status: 401,
  refusal: { ok: false, code: 'SIGNED_OUT', message: SIGNED_OUT_MESSAGE },
};
const PASSWORD_CHANGE_MESSAGE = new PasswordChangeRequiredError().message;
const MUST_CHANGE: RouteRefusal = {
  status: 403,
  refusal: { ok: false, code: 'PASSWORD_CHANGE_REQUIRED', message: PASSWORD_CHANGE_MESSAGE },
};

/** Under fake timers, where waitFor cannot poll: let the chain's continuations run. */
const settleUntil = async (done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
  expect(done()).toBe(true);
};
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const withFakeTimers = async (body: () => Promise<void>) => {
  // Date too: the slots' photo clock reads it.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    await body();
  } finally {
    vi.useRealTimers();
  }
};

describe('PhotoCaptureSlot onBusyChange', () => {
  it('a slot that goes mid-upload reports false only when that upload has ended — the unmount does not stop it, so Submit must not go while it runs', async () => {
    uploadable();
    const calls: boolean[] = [];
    const onChange = vi.fn();
    const view = render(
      <PhotoCaptureSlot kind="SIGNBOARD" onChange={onChange} onBusyChange={(b) => calls.push(b)} />
    );
    expect(calls).toEqual([]); // an idle slot says nothing
    pick(view.container);
    await waitFor(() => expect(xhrs).toHaveLength(1));
    await waitFor(() => expect(calls).toEqual([true]));
    // A key change on the new-customer form did this while the PUT was open; the
    // cleanup said false at once, and Submit unlocked beside a running upload.
    view.unmount();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(calls).toEqual([true]);
    act(() => xhrs[0]!.answer());
    await waitFor(() => expect(calls).toEqual([true, false]));
    // It really was still going: it finished, and said so to the form.
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-1' }));
  });

  it('the same for an upload started by Retry upload', async () => {
    uploadable();
    presignPlan = ['refuse'];
    const calls: boolean[] = [];
    const view = render(<PhotoCaptureSlot kind="FREE" onBusyChange={(b) => calls.push(b)} />);
    pick(view.container);
    const retry = await screen.findByRole('button', { name: /Retry upload/ });
    await waitFor(() => expect(calls).toEqual([true, false]));
    fireEvent.click(retry);
    await waitFor(() => expect(xhrs).toHaveLength(1));
    await waitFor(() => expect(calls).toEqual([true, false, true]));
    view.unmount();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(calls).toEqual([true, false, true]);
    act(() => xhrs[0]!.answer());
    await waitFor(() => expect(calls).toEqual([true, false, true, false]));
  });

  it('a failed decode ends it', async () => {
    decode = 'fail';
    const calls: boolean[] = [];
    const view = render(<PhotoCaptureSlot kind="SHOP" onBusyChange={(b) => calls.push(b)} />);
    pick(view.container);
    await waitFor(() => expect(calls).toEqual([true, false]));
    expect(screen.queryByText('Compressing…')).toBeNull();
  });

  it('a failed hash ends it too — it used to leave the slot "Compressing…" for good', async () => {
    decode = 'load';
    compressible();
    vi.stubGlobal('crypto', {
      subtle: { digest: () => Promise.reject(new Error('Hashing failed.')) },
    });
    const calls: boolean[] = [];
    const view = render(<PhotoCaptureSlot kind="SHOP" onBusyChange={(b) => calls.push(b)} />);
    pick(view.container);
    await waitFor(() => expect(calls).toEqual([true, false]));
    expect(screen.queryByText('Compressing…')).toBeNull();
  });

  it('compress then upload is ONE busy stretch; a failed upload ends it, and Retry upload starts another', async () => {
    decode = 'load';
    compressible();
    hashable();
    // A 4xx is not retried: the chain fails at once.
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } })
    );
    const calls: boolean[] = [];
    const view = render(<PhotoCaptureSlot kind="SHOP" onBusyChange={(b) => calls.push(b)} />);
    pick(view.container);
    const retry = await screen.findByRole('button', { name: /Retry upload/ });
    // The slot reports from an effect, which React runs AFTER the render that
    // shows "Retry upload" — asserting at once raced it (red on CI, 2026-09-26).
    await waitFor(() => expect(calls).toEqual([true, false]));
    fireEvent.click(retry);
    await waitFor(() => expect(calls).toEqual([true, false, true, false]));
  });

  it('a parent re-render with a new callback mid-upload reports nothing extra', async () => {
    decode = 'held';
    const calls: boolean[] = [];
    const view = render(<PhotoCaptureSlot kind="FREE" onBusyChange={(b) => calls.push(b)} />);
    pick(view.container);
    await waitFor(() => expect(calls).toEqual([true]));
    view.rerender(<PhotoCaptureSlot kind="FREE" onBusyChange={(b) => calls.push(b)} />);
    view.rerender(<PhotoCaptureSlot kind="FREE" onBusyChange={(b) => calls.push(b)} />);
    expect(calls).toEqual([true]);
    await act(async () => held[0]!.onerror?.());
    await waitFor(() => expect(calls).toEqual([true, false]));
  });
});

// The older forms, 2026-12-23. Such a photo runs on when he leaves the form, and the app loads a
// page by itself now and then. The page load cut it off, and nobody told him.
describe('what a page load of the app would cut off holds that load (lib/going-up.ts)', () => {
  const waitsFor = () => {
    let why: string | null = null;
    whenClear(
      () => {
        why = null;
      },
      (held) => {
        why = held;
      }
    )();
    return why;
  };
  const photo = { attachmentId: 'att-9', remoteUrl: '/api/photos/att-9' };

  it('a photo that goes straight on a shop, until it has got on, also when its form is gone', async () => {
    uploadable();
    const view = render(<PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} />);
    expect(waitsFor()).toBeNull();
    pick(view.container);
    await waitFor(() => expect(xhrs).toHaveLength(1));
    view.unmount();
    expect(waitsFor()).toBe('photo');
    act(() => xhrs[0]!.answer());
    await waitFor(() => expect(requests(ATTACH)).toHaveLength(1));
    await waitFor(() => expect(waitsFor()).toBeNull());
  });

  it('not one that is nothing without its form: Withdraw would wait for the photos of what he withdraws', async () => {
    uploadable();
    const view = render(<PhotoCaptureSlot kind="SHOP" />);
    pick(view.container);
    await waitFor(() => expect(xhrs).toHaveLength(1));
    expect(waitsFor()).toBeNull();
    act(() => xhrs[0]!.answer());
    await screen.findByLabelText('Retake photo');
  });

  it('a photo that he takes off, until the server has answered', async () => {
    let answer!: () => void;
    vi.stubGlobal('fetch', () => new Promise<Response>((r) => (answer = () => r(new Response('{"ok":true}', { headers: JSON_HEADERS })))));
    render(<PhotoCaptureSlot kind="SHOP" initial={photo} attachTo={shopOfB1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(waitsFor()).toBe('send');
    await act(async () => answer());
    expect(waitsFor()).toBeNull();
  });
});

// The older forms, 2026-12-23. He takes the photo of a shop on a weak link, looks something up in
// Work and goes Back while it is still going up. The box was empty and the photo "missing", so he
// took it again.
describe('he comes back to the form while a photo that he took there is still on its way', () => {
  const slot = (over: Partial<Parameters<typeof PhotoCaptureSlot>[0]> = {}) => (
    <PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} {...over} />
  );
  const leftOnItsWay = async (over: Parameters<typeof slot>[0] = {}) => {
    uploadable();
    const view = render(slot(over));
    pick(view.container);
    await waitFor(() => expect(xhrs).toHaveLength(1));
    view.unmount();
  };

  it('the box says so and holds Submit; when it is in, it stands in the box and the form has it', async () => {
    await leftOnItsWay();
    const calls: boolean[] = [];
    const onChange = vi.fn();
    render(slot({ onChange, onBusyChange: (b) => calls.push(b) }));
    expect(screen.getByText('Uploading…')).toBeTruthy();
    expect(screen.queryByLabelText('Capture photo'), 'nothing to take again').toBeNull();
    expect(calls).toEqual([true]);
    act(() => xhrs[0]!.answer());
    await screen.findByLabelText('Retake photo');
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-1' }));
    await waitFor(() => expect(calls).toEqual([true, false]));
    expect(requests(ATTACH), 'it got on once').toHaveLength(1);
    // From here on the slot is as any other: what he takes next is its own.
    cleanup();
    render(slot());
    expect(screen.queryByText('Uploading…')).toBeNull();
  });

  it('it fails: he is told that it is gone, because the picture went with the form that he had left', async () => {
    attachPlan = [{ ok: false, code: 'NOT_FOUND', message: 'Branch not found.' }];
    await leftOnItsWay();
    const calls: boolean[] = [];
    render(slot({ onBusyChange: (b) => calls.push(b) }));
    act(() => xhrs[0]!.answer());
    expect((await screen.findByRole('alert')).textContent).toBe(LEFT_PHOTO_FAILED_MESSAGE);
    expect(screen.getByLabelText('Capture photo')).toBeTruthy();
    await waitFor(() => expect(calls).toEqual([true, false]));
  });

  it('…and one that was to take the place of another: that one is still there', async () => {
    const before = { attachmentId: 'att-9', remoteUrl: '/api/photos/att-9' };
    attachPlan = [{ ok: false, code: 'NOT_FOUND', message: 'Branch not found.' }];
    await leftOnItsWay({ initial: before });
    render(slot({ initial: before }));
    act(() => xhrs[0]!.answer());
    expect((await screen.findByRole('alert')).textContent).toBe(`${LEFT_PHOTO_FAILED_MESSAGE} ${PHOTO_KEPT_NOTE}`);
    expect(screen.getByLabelText('Retake photo')).toBeTruthy();
  });

  it('only that box: not the signboard of the shop, nor the same box of another one', async () => {
    await leftOnItsWay();
    render(slot({ kind: 'SIGNBOARD', attachTo: { ...shopOfB1, slot: 'SIGNBOARD' } as AttachTarget }));
    render(slot({ attachTo: { ...shopOfB1, branchId: 'b2' } as AttachTarget }));
    render(slot({ attachTo: undefined }));
    expect(screen.queryByText('Uploading…')).toBeNull();
    act(() => xhrs[0]!.answer());
    await waitFor(() => expect(requests(ATTACH)).toHaveLength(1));
  });
});

describe('a stalled step ends in Retry upload, so it cannot hold Submit', () => {
  it('a PUT that goes quiet is given up after UPLOAD_STALL_MS and retried on a fresh connection; three quiet tries end in Retry upload, and busy ends', () =>
    withFakeTimers(async () => {
      uploadable();
      const calls: boolean[] = [];
      const view = render(<PhotoCaptureSlot kind="SHOP" onBusyChange={(b) => calls.push(b)} />);
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      await settleUntil(() => calls.length === 1);
      await advance(UPLOAD_STALL_MS - 1);
      expect(xhrs[0]!.aborted).toBe(false);
      await advance(1);
      expect(xhrs[0]!.aborted).toBe(true);
      await advance(500); // the retry's backoff
      await settleUntil(() => xhrs.length === 2);
      await advance(UPLOAD_STALL_MS);
      expect(xhrs[1]!.aborted).toBe(true);
      await advance(1500);
      await settleUntil(() => xhrs.length === 3);
      await advance(UPLOAD_STALL_MS);
      expect(xhrs[2]!.aborted).toBe(true);
      await settleUntil(() => retryButton() !== null);
      await settleUntil(() => calls.length === 2);
      expect(calls).toEqual([true, false]);
      expect(xhrs).toHaveLength(3);
    }));

  it('a PUT that keeps moving is never given up, however long it takes — the clock restarts on each progress event', () =>
    withFakeTimers(async () => {
      uploadable(PHOTO_BYTES);
      const calls: boolean[] = [];
      const onChange = vi.fn();
      const view = render(
        <PhotoCaptureSlot kind="SHOP" onChange={onChange} onBusyChange={(b) => calls.push(b)} />
      );
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      // Every gap is under the limit; together they are far past it.
      const gap = UPLOAD_STALL_MS - 1_000;
      for (let pct = 10; pct <= 90; pct += 10) {
        await advance(gap);
        act(() => xhrs[0]!.progress(pct));
      }
      await advance(gap);
      act(() => xhrs[0]!.progress(100));
      act(() => xhrs[0]!.bodySent());
      await advance(gap); // R2's answer
      act(() => xhrs[0]!.answer());
      await settleUntil(() => onChange.mock.calls.length === 1);
      await settleUntil(() => calls.length === 2);
      expect(calls).toEqual([true, false]);
      expect(xhrs).toHaveLength(1);
      expect(xhrs[0]!.aborted).toBe(false);
      expect(retryButton()).toBeNull();
    }));

  it('a PUT that moved and then went quiet before its body was sent is still given up after UPLOAD_STALL_MS, and retried', () =>
    withFakeTimers(async () => {
      uploadable(PHOTO_BYTES);
      const view = render(<PhotoCaptureSlot kind="SHOP" />);
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      act(() => xhrs[0]!.progress(60));
      await advance(UPLOAD_STALL_MS - 1);
      expect(xhrs[0]!.aborted).toBe(false);
      await advance(1);
      expect(xhrs[0]!.aborted).toBe(true);
      await advance(500);
      await settleUntil(() => xhrs.length === 2); // a dropped connection: tried again
    }));

  // Post-merge review of 30ec23a: the body goes into the phone's send buffer, so
  // progress reads 100% and the upload's load fires within seconds, and nothing
  // fires again until R2 answers — on a 50–150 kbps uplink, 40–150 s later. A
  // flat 45 s after the body aborted a PUT that was still moving, three times,
  // and every Retry did the same: the mandatory photo could never go up.
  it('once the body has gone, R2 gets time scaled to the photo: a slow link that answers 60–120 s later is not given up', () =>
    withFakeTimers(async () => {
      uploadable(PHOTO_BYTES);
      const calls: boolean[] = [];
      const onChange = vi.fn();
      const view = render(
        <PhotoCaptureSlot kind="SHOP" onChange={onChange} onBusyChange={(b) => calls.push(b)} />
      );
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      act(() => xhrs[0]!.progress(40));
      act(() => xhrs[0]!.progress(100));
      act(() => xhrs[0]!.bodySent());
      await advance(60_000);
      expect(xhrs[0]!.aborted).toBe(false);
      await advance(60_000);
      expect(xhrs[0]!.aborted).toBe(false);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => onChange.mock.calls.length === 1);
      await settleUntil(() => calls.length === 2);
      expect(calls).toEqual([true, false]);
      expect(xhrs).toHaveLength(1);
      expect(retryButton()).toBeNull();
    }));

  it('a wait for R2 past that deadline ends in "too slow" and Retry upload — not retried at once into the same slow link', () =>
    withFakeTimers(async () => {
      uploadable(PHOTO_BYTES);
      const calls: boolean[] = [];
      const view = render(<PhotoCaptureSlot kind="SHOP" onBusyChange={(b) => calls.push(b)} />);
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      // All bytes counted, without the upload's load event: the deadline starts
      // here, once, and the load event that comes later does not restart it.
      act(() => xhrs[0]!.progress(100));
      await advance(60_000);
      expect(xhrs[0]!.aborted).toBe(false);
      act(() => xhrs[0]!.bodySent());
      const deadline = postBodyDeadlineMs(PHOTO_BYTES);
      expect(deadline).toBeGreaterThan(120_000);
      await advance(deadline - 60_000 - 1);
      expect(xhrs[0]!.aborted).toBe(false);
      await advance(1);
      expect(xhrs[0]!.aborted).toBe(true);
      await settleUntil(() => retryButton() !== null);
      expect(screen.getByText(SLOW_LINK_MESSAGE)).toBeTruthy();
      await advance(10_000);
      expect(xhrs).toHaveLength(1);
      await settleUntil(() => calls.length === 2);
      expect(calls).toEqual([true, false]);
    }));

  // Pre-merge review of 9edcbad: a drop after the body retried the PUT on the
  // FIRST presigned URL, with a fresh deadline each time — a third try could
  // start after that URL's 10-minute life and be refused with a 403.
  it('a connection that drops while R2 is draining the body is retried on a URL of its own, and the photo lands', () =>
    withFakeTimers(async () => {
      uploadable(PHOTO_BYTES);
      const onChange = vi.fn();
      const view = render(<PhotoCaptureSlot kind="SHOP" onChange={onChange} />);
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      expect(xhrs[0]!.url).toBe('/r2/1');
      act(() => xhrs[0]!.progress(100));
      act(() => xhrs[0]!.bodySent());
      await advance(150_000); // inside the post-body deadline (195 s for this photo)
      act(() => xhrs[0]!.onerror?.());
      await advance(500);
      await settleUntil(() => xhrs.length === 2);
      expect(count('/api/photos/presign')).toBe(2);
      expect(xhrs[1]!.url).toBe('/r2/2');
      act(() => xhrs[1]!.answer());
      await settleUntil(() => onChange.mock.calls.length === 1);
      // Finalized under the key of the try that went up.
      expect((requests('/api/photos/finalize')[0]!.body as { key: string }).key).toBe('k2');
    }));

  it('the wait after the body is bounded, and ends before the presigned URL does', () => {
    // The deadline stops growing at 2 MiB; the presign allows 3 MB.
    expect(postBodyDeadlineMs(3 * 1024 * 1024)).toBe(postBodyDeadlineMs(2 * 1024 * 1024));
    expect(postBodyDeadlineMs(3 * 1024 * 1024)).toBeLessThan(PRESIGN_EXPIRES_S * 1000);
    // A tiny body still gets the silence limit for R2 to answer.
    expect(postBodyDeadlineMs(1)).toBeGreaterThanOrEqual(UPLOAD_STALL_MS);
  });

  it('a presign or finalize with no answer is given up after PHOTO_STEP_TIMEOUT_MS — before the headers, or while the reply is read — and retried', () =>
    withFakeTimers(async () => {
      uploadable();
      presignPlan = ['stall'];
      finalizePlan = ['stallBody'];
      const calls: boolean[] = [];
      const onChange = vi.fn();
      const view = render(
        <PhotoCaptureSlot kind="SHOP" onChange={onChange} onBusyChange={(b) => calls.push(b)} />
      );
      pick(view.container);
      await settleUntil(() => count('/api/photos/presign') === 1);
      await advance(PHOTO_STEP_TIMEOUT_MS - 1);
      expect(signals[0]?.aborted).toBe(false);
      await advance(1);
      expect(signals[0]?.aborted).toBe(true);
      await advance(500);
      await settleUntil(() => count('/api/photos/presign') === 2);
      await settleUntil(() => xhrs.length === 1);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => count('/api/photos/finalize') === 1);
      await advance(PHOTO_STEP_TIMEOUT_MS);
      await advance(500);
      await settleUntil(() => count('/api/photos/finalize') === 2);
      await settleUntil(() => onChange.mock.calls.length === 1);
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-1' }));
      await settleUntil(() => calls.length === 2);
      expect(calls).toEqual([true, false]);
      expect(retryButton()).toBeNull();
    }));

  it('an attach with no answer is CANCELLED after PHOTO_STEP_TIMEOUT_MS, not just left waiting, and Retry sends the attach again at once — not the photo', () =>
    withFakeTimers(async () => {
      // A server action could not be cancelled, and Next runs them one at a
      // time: Retry's re-send — and every other slot's attach, and every Remove
      // — queued behind the stalled one and never left the phone (post-merge
      // review of 30ec23a). Over fetch the stalled request is aborted, and the
      // re-send goes out on the tap.
      uploadable();
      attachPlan = ['stall', { ok: true }];
      const calls: boolean[] = [];
      const onChange = vi.fn();
      const view = render(
        <PhotoCaptureSlot
          kind="SHOP"
          attachTo={shopOfB1}
          onChange={onChange}
          onBusyChange={(b) => calls.push(b)}
        />
      );
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => requests(ATTACH).length === 1);
      const first = requests(ATTACH)[0]!;
      expect(first.body).toEqual({ attachmentId: 'att-1', branchId: 'b1', slot: 'SHOP' });
      await advance(PHOTO_STEP_TIMEOUT_MS - 1);
      expect(first.signal?.aborted).toBe(false);
      expect(retryButton()).toBeNull();
      await advance(1);
      expect(first.signal?.aborted).toBe(true);
      await settleUntil(() => retryButton() !== null);
      expect(screen.getByText(ATTACH_NO_ANSWER)).toBeTruthy();
      await settleUntil(() => calls.length === 2);
      expect(calls).toEqual([true, false]);
      expect(onChange).not.toHaveBeenCalled();

      fireEvent.click(retryButton()!);
      // No clock moves: it goes out on the tap.
      await settleUntil(() => requests(ATTACH).length === 2);
      const again = requests(ATTACH)[1]!;
      expect(again.body).toEqual(first.body);
      expect(again.signal?.aborted).toBe(false);
      await settleUntil(() => onChange.mock.calls.length === 1);
      await settleUntil(() => calls.length === 4);
      expect(calls).toEqual([true, false, true, false]);
      // The photo was up already: no second upload over the same weak signal.
      expect(count('/api/photos/presign')).toBe(1);
      expect(xhrs).toHaveLength(1);
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-1' }));
      expect(retryButton()).toBeNull();
    }));

  it('a server fault on the attach is no answer too: Retry re-sends only the attach', async () => {
    uploadable();
    attachPlan = ['fault', { ok: true }];
    const onChange = vi.fn();
    const view = render(<PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} onChange={onChange} />);
    pick(view.container);
    await waitFor(() => expect(xhrs).toHaveLength(1));
    act(() => xhrs[0]!.answer());
    fireEvent.click(await screen.findByRole('button', { name: /Retry upload/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-1' })));
    expect(xhrs).toHaveLength(1);
    expect(requests(ATTACH)).toHaveLength(2);
  });

  it('an attach answered "may or may not have been saved" is treated as no answer: Retry re-sends only the attach, and its answer counts', () =>
    withFakeTimers(async () => {
      uploadable();
      attachPlan = [
        { ok: false, code: 'DB_INTERRUPTED', message: 'The connection dropped — this may or may not have been saved.' },
        { ok: true },
      ];
      const onChange = vi.fn();
      const view = render(<PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} onChange={onChange} />);
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => retryButton() !== null);
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.click(retryButton()!);
      await settleUntil(() => onChange.mock.calls.length === 1);
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-1' }));
      expect(xhrs).toHaveLength(1); // the photo was not sent again
      expect(retryButton()).toBeNull();
    }));

  // Post-merge review of 30ec23a: a re-send answered DB_UNAVAILABLE ("nothing
  // was saved" — about THAT call, not the first) dropped the kept attachment.
  // The next Retry uploaded again, finalize deduped to the same photo, and its
  // attach — now a first try — read "already attached" as a failure: a photo
  // that was on the slot showed as failed, and a required one blocked Submit.
  it('an attach that got no answer but landed, a re-send answered "the database did not respond", then Retry: the photo shows attached, with no second upload', () =>
    withFakeTimers(async () => {
      uploadable();
      attachPlan = [
        'stall',
        { ok: false, code: 'DB_UNAVAILABLE', message: 'The database did not respond in time. Nothing was saved — please try again in a moment.' },
        { ok: true }, // the first one had landed: the server answers ok, and writes nothing
      ];
      const onChange = vi.fn();
      const view = render(<PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} onChange={onChange} />);
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => requests(ATTACH).length === 1);
      await advance(PHOTO_STEP_TIMEOUT_MS);
      await settleUntil(() => retryButton() !== null);
      fireEvent.click(retryButton()!);
      await settleUntil(() => screen.queryByText(/The database did not respond in time/) !== null);
      expect(retryButton()).not.toBeNull();
      fireEvent.click(retryButton()!);
      await settleUntil(() => onChange.mock.calls.length === 1);
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-1' }));
      expect(requests(ATTACH).map((r) => r.body)).toEqual([
        { attachmentId: 'att-1', branchId: 'b1', slot: 'SHOP' },
        { attachmentId: 'att-1', branchId: 'b1', slot: 'SHOP' },
        { attachmentId: 'att-1', branchId: 'b1', slot: 'SHOP' },
      ]);
      expect(count('/api/photos/presign')).toBe(1);
      expect(xhrs).toHaveLength(1);
      expect(retryButton()).toBeNull();
    }));

  it('"the database did not respond" on a first try keeps the photo too: Retry re-sends only the attach', () =>
    withFakeTimers(async () => {
      uploadable();
      attachPlan = [{ ok: false, code: 'DB_UNAVAILABLE', message: 'Nothing was saved.' }, { ok: true }];
      const onChange = vi.fn();
      const view = render(<PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} onChange={onChange} />);
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => retryButton() !== null);
      fireEvent.click(retryButton()!);
      await settleUntil(() => onChange.mock.calls.length === 1);
      expect(xhrs).toHaveLength(1);
      expect(count('/api/photos/presign')).toBe(1);
    }));

  it('once an attach IS answered, its refusal stands: the next Retry sends the photo again', () =>
    withFakeTimers(async () => {
      uploadable();
      attachPlan = ['stall', { ok: false, code: 'FORBIDDEN', message: 'Branch not on your route.' }, { ok: true }];
      const onChange = vi.fn();
      const view = render(<PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} onChange={onChange} />);
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => requests(ATTACH).length === 1);
      await advance(PHOTO_STEP_TIMEOUT_MS);
      await settleUntil(() => retryButton() !== null);
      fireEvent.click(retryButton()!);
      await settleUntil(() => screen.queryByText('Branch not on your route.') !== null);
      expect(xhrs).toHaveLength(1);
      fireEvent.click(retryButton()!);
      await settleUntil(() => xhrs.length === 2);
      act(() => xhrs[1]!.answer());
      await settleUntil(() => onChange.mock.calls.length === 1);
      expect(requests(ATTACH)[2]!.body).toMatchObject({ attachmentId: 'att-2' });
    }));

  it('"already attached" is a failure on any try — the server answers ok for the slot the photo is on, so this means another slot', () =>
    withFakeTimers(async () => {
      uploadable();
      const already = {
        ok: false,
        code: 'VALIDATION_FAILED',
        message: 'Validation failed',
        fields: { attachmentId: ALREADY_ATTACHED_MESSAGE },
      };
      attachPlan = [already, 'stall', already];
      const onChange = vi.fn();
      const view = render(<PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} onChange={onChange} />);
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => screen.queryByText(ALREADY_ATTACHED_MESSAGE) !== null);
      expect(retryButton()).not.toBeNull();
      // …and after a re-send, where it used to be read as "the first one landed".
      fireEvent.click(retryButton()!);
      await settleUntil(() => xhrs.length === 2);
      act(() => xhrs[1]!.answer());
      await settleUntil(() => requests(ATTACH).length === 2);
      await advance(PHOTO_STEP_TIMEOUT_MS);
      await settleUntil(() => screen.queryByText(ATTACH_NO_ANSWER) !== null);
      fireEvent.click(retryButton()!);
      await settleUntil(() => screen.queryByText(ALREADY_ATTACHED_MESSAGE) !== null);
      expect(requests(ATTACH)[2]!.body).toEqual(requests(ATTACH)[1]!.body);
      expect(onChange).not.toHaveBeenCalled();
    }));

  it('a new photo taken after an attach with no answer is uploaded and attached — the shortcut was for the old one', () =>
    withFakeTimers(async () => {
      uploadable();
      attachPlan = ['stall', { ok: true }];
      const onChange = vi.fn();
      const view = render(<PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} onChange={onChange} />);
      pick(view.container);
      await settleUntil(() => xhrs.length === 1);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => requests(ATTACH).length === 1);
      await advance(PHOTO_STEP_TIMEOUT_MS);
      await settleUntil(() => retryButton() !== null);
      pick(view.container); // a retake instead of Retry
      await settleUntil(() => xhrs.length === 2);
      act(() => xhrs[1]!.answer());
      await settleUntil(() => onChange.mock.calls.length === 1);
      expect(requests(ATTACH)[1]!.body).toMatchObject({ attachmentId: 'att-2' });
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-2' }));
    }));
});

describe("the attach route's own refusal is an answer, shown as that refusal", () => {
  // A password reset revokes the session: the open page's attach gets 401 and
  // the slot says to sign in in another tab. That sign-in carries
  // mustChangePassword, so the Retry gets 403 PASSWORD_CHANGE_REQUIRED — which
  // the slot showed as "got no answer. Tap Retry upload.", on every Retry, and
  // nothing said a password had to be changed first.
  it('401 says sign in again; 403 PASSWORD_CHANGE_REQUIRED says to change the password, not "no answer"; after it, Retry sends only the attach', async () => {
    uploadable();
    attachPlan = [SIGNED_OUT, MUST_CHANGE, { ok: true }];
    const onChange = vi.fn();
    const view = render(<PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} onChange={onChange} />);
    pick(view.container);
    await waitFor(() => expect(xhrs).toHaveLength(1));
    act(() => xhrs[0]!.answer());
    expect(await screen.findByText(/sign in in another tab/)).toBeTruthy();

    fireEvent.click(retryButton()!);
    expect(await screen.findByText(PASSWORD_CHANGE_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(ATTACH_NO_ANSWER)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    // The password changed in another tab: the photo is up, so only the attach goes again.
    fireEvent.click(retryButton()!);
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-1' }))
    );
    expect(requests(ATTACH).map((r) => r.body)).toEqual([
      { attachmentId: 'att-1', branchId: 'b1', slot: 'SHOP' },
      { attachmentId: 'att-1', branchId: 'b1', slot: 'SHOP' },
      { attachmentId: 'att-1', branchId: 'b1', slot: 'SHOP' },
    ]);
    expect(count('/api/photos/presign')).toBe(1);
    expect(xhrs).toHaveLength(1);
    expect(retryButton()).toBeNull();
  });
});

describe("presign's and finalize's refusals are answers too (launch review)", () => {
  // Both routes refuse as `{ error, message }`, which readRefusal did not read:
  // signed out, throttled or not allowed, the slot said "Could not get upload
  // URL." or "Finalize failed.", did not retry the throttle, and gave no hint.
  const SIGNED_OUT_ROUTE: Answer = { status: 401, body: { error: 'UNAUTHORIZED', message: 'Not signed in.' } };
  const throttled = (retryAfterSec: number): Answer => ({
    status: 429,
    body: { error: 'RATE_LIMITED', retryAfterSec, message: `Try again in ${retryAfterSec} seconds.` },
    headers: { 'Retry-After': String(retryAfterSec) },
  });

  it('a 401 at presign says to sign in again; after it, Retry upload sends the kept photo', async () => {
    uploadable();
    presignPlan = [SIGNED_OUT_ROUTE];
    const onChange = vi.fn();
    const view = render(<PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} onChange={onChange} />);
    pick(view.container);
    expect(await screen.findByText(UPLOAD_SIGNED_OUT)).toBeTruthy();
    expect(screen.queryByText('Could not get upload URL.')).toBeNull();
    expect(count('/api/photos/presign')).toBe(1); // an answer: not retried
    expect(xhrs).toHaveLength(0);

    fireEvent.click(retryButton()!);
    await waitFor(() => expect(xhrs).toHaveLength(1));
    act(() => xhrs[0]!.answer());
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-1' }))
    );
    expect(requests(ATTACH)).toHaveLength(1);
    expect(retryButton()).toBeNull();
  });

  it('the same at finalize: sign in again, and Retry upload sends the photo again', async () => {
    uploadable();
    finalizePlan = [SIGNED_OUT_ROUTE];
    const onChange = vi.fn();
    const view = render(<PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} onChange={onChange} />);
    pick(view.container);
    await waitFor(() => expect(xhrs).toHaveLength(1));
    act(() => xhrs[0]!.answer());
    expect(await screen.findByText(UPLOAD_SIGNED_OUT)).toBeTruthy();
    expect(screen.queryByText('Finalize failed.')).toBeNull();
    expect(count('/api/photos/finalize')).toBe(1);
    expect(requests(ATTACH)).toHaveLength(0);

    fireEvent.click(retryButton()!);
    await waitFor(() => expect(xhrs).toHaveLength(2));
    act(() => xhrs[1]!.answer());
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-2' }))
    );
    expect(requests(ATTACH)).toHaveLength(1);
  });

  const refusals: Array<[string, 'presign' | 'finalize', Answer, string]> = [
    [
      'presign, a password to change first',
      'presign',
      { status: 403, body: { error: 'PASSWORD_CHANGE_REQUIRED', message: PASSWORD_CHANGE_MESSAGE } },
      PASSWORD_CHANGE_MESSAGE,
    ],
    [
      'presign, a role that cannot upload',
      'presign',
      { status: 403, body: { error: 'FORBIDDEN_ROLE', message: 'Your role cannot upload this photo.' } },
      'Your role cannot upload this photo.',
    ],
    [
      'finalize, started under another sign-in',
      'finalize',
      { status: 403, body: { error: 'KEY_MISMATCH', message: 'This upload was started under another sign-in.' } },
      'This upload was started under another sign-in.',
    ],
  ];
  it.each(refusals)('%s: the server says why, and the slot shows it', async (_name, step, answer, shown) => {
    uploadable();
    if (step === 'presign') presignPlan = [answer];
    else finalizePlan = [answer];
    const view = render(<PhotoCaptureSlot kind="SHOP" />);
    pick(view.container);
    if (step === 'finalize') {
      await waitFor(() => expect(xhrs).toHaveLength(1));
      act(() => xhrs[0]!.answer());
    }
    expect(await screen.findByText(shown)).toBeTruthy();
    expect(retryButton()).not.toBeNull();
    expect(count(`/api/photos/${step}`)).toBe(1); // an answer: not retried
  });

  it('a 429 is waited out for as long as it says, counting down on the slot, then the photo goes up — no Retry upload to tap', () =>
    withFakeTimers(async () => {
      uploadable();
      presignPlan = [throttled(20)];
      const calls: boolean[] = [];
      const onChange = vi.fn();
      const view = render(<PhotoCaptureSlot kind="SHOP" onChange={onChange} onBusyChange={(b) => calls.push(b)} />);
      pick(view.container);
      await settleUntil(() => count('/api/photos/presign') === 1);
      // Said while it waits: a silent 'Uploading… 0%' read as frozen.
      await settleUntil(() => screen.queryByText(rateLimitWaitMessage(20)) !== null);
      expect(screen.queryByText(/Uploading…/)).toBeNull();
      await advance(5_000);
      expect(screen.getByText(rateLimitWaitMessage(15))).toBeTruthy();
      await advance(14_999);
      expect(count('/api/photos/presign')).toBe(1);
      expect(retryButton()).toBeNull();
      await advance(1);
      await settleUntil(() => xhrs.length === 1);
      expect(count('/api/photos/presign')).toBe(2);
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.getByText(/Uploading…/)).toBeTruthy();
      act(() => xhrs[0]!.answer());
      await settleUntil(() => onChange.mock.calls.length === 1);
      await settleUntil(() => calls.length === 2);
      expect(calls).toEqual([true, false]);
    }));

  it('still throttled after the waits: says how long to wait, and Retry upload is offered', () =>
    withFakeTimers(async () => {
      uploadable();
      presignPlan = [throttled(30), throttled(30), throttled(25)];
      const view = render(<PhotoCaptureSlot kind="SHOP" />);
      pick(view.container);
      await settleUntil(() => count('/api/photos/presign') === 1);
      await advance(30_000);
      await settleUntil(() => count('/api/photos/presign') === 2);
      await advance(30_000);
      await settleUntil(() => count('/api/photos/presign') === 3);
      await settleUntil(() => retryButton() !== null);
      expect(screen.getByText(rateLimitedMessage(25))).toBeTruthy();
      expect(rateLimitedMessage(25)).toMatch(/Wait 25 seconds/);
      expect(xhrs).toHaveLength(0);
    }));

  // Launch browser suite: the durable limiter charges the refused call too and
  // floors the bucket at −1 (lib/rate-limit.ts), so an empty photo bucket asks
  // for 31–60 s. The slot sat through 30 s at most, so the countdown never ran.
  it('a 429 asking for a whole minute, as an empty photo bucket does, is waited out too, then the photo goes up', () =>
    withFakeTimers(async () => {
      uploadable();
      presignPlan = [throttled(60)];
      const onChange = vi.fn();
      const view = render(<PhotoCaptureSlot kind="SHOP" onChange={onChange} />);
      pick(view.container);
      await settleUntil(() => screen.queryByText(rateLimitWaitMessage(60)) !== null);
      expect(retryButton()).toBeNull();
      await advance(59_999);
      expect(screen.getByText(rateLimitWaitMessage(1))).toBeTruthy();
      expect(count('/api/photos/presign')).toBe(1);
      await advance(1);
      await settleUntil(() => xhrs.length === 1);
      expect(count('/api/photos/presign')).toBe(2);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => onChange.mock.calls.length === 1);
      expect(retryButton()).toBeNull();
    }));

  it('the longest wait the photo limit can ask for is one the slot sits through', () => {
    // At worst a refused call leaves the bucket at −1: two tokens owed.
    expect(Math.ceil(2 / PHOTO_LIMIT.refillPerSec)).toBeLessThanOrEqual(RATE_LIMIT_MAX_WAIT_S);
  });

  it(`a wait longer than ${RATE_LIMIT_MAX_WAIT_S} s is not sat through: it says so at once`, async () => {
    uploadable();
    presignPlan = [throttled(600)];
    const view = render(<PhotoCaptureSlot kind="SHOP" />);
    pick(view.container);
    expect(await screen.findByText(rateLimitedMessage(600))).toBeTruthy();
    expect(rateLimitedMessage(600)).toMatch(/Wait 10 minutes/);
    expect(count('/api/photos/presign')).toBe(1);
  });

  // Launch review: each slot waited out its own 429, and the photo bucket is
  // the salesman's. With SHOP and SIGNBOARD picked 5 s apart near the limit,
  // the second slot's try spent the refill the first was waiting for, so every
  // retry was refused and charged again: five refusals, and after about two
  // minutes both slots said "Wait 60 seconds, then tap Retry upload".
  const twoSlots = (onShop: () => void, onSign: () => void) => {
    const view = render(
      <>
        <PhotoCaptureSlot kind="SHOP" attachTo={shopOfB1} onChange={onShop} />
        <PhotoCaptureSlot
          kind="SIGNBOARD"
          attachTo={{ kind: 'branch', branchId: 'b1', slot: 'SIGNBOARD' }}
          onChange={onSign}
        />
      </>
    );
    return Array.from(view.container.children) as HTMLElement[];
  };

  it('two slots near the photo limit share one clock: one refusal, then each goes when the bucket has a photo for it, and both attach with no Retry upload', () =>
    withFakeTimers(async () => {
      uploadable();
      const start = Date.now();
      bucket = { units: 0.2 * MS_PER_PHOTO, at: start };
      const onShop = vi.fn();
      const onSign = vi.fn();
      const [shop, sign] = twoSlots(onShop, onSign);

      pick(shop!);
      await settleUntil(() => within(shop!).queryByText(rateLimitWaitMessage(54)) !== null);
      expect(refusedAt).toEqual([start]);

      await advance(5_000);
      pick(sign!);
      // It waits for the same time, counting down, and does not call.
      await settleUntil(() => within(sign!).queryByText(rateLimitWaitMessage(49)) !== null);
      expect(count('/api/photos/presign')).toBe(1);

      await advance(49_000); // 54 s: the bucket has a photo again — for one of them
      await settleUntil(() => xhrs.length === 1);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => onShop.mock.calls.length === 1);
      // The other waits one more refill instead of being refused and charged.
      expect(within(sign!).getByText(rateLimitWaitMessage(PHOTO_REFILL_S))).toBeTruthy();
      expect(count('/api/photos/presign')).toBe(2);

      await advance(PHOTO_REFILL_S * 1000); // 84 s
      await settleUntil(() => xhrs.length === 2);
      act(() => xhrs[1]!.answer());
      await settleUntil(() => onSign.mock.calls.length === 1);

      expect(refusedAt).toEqual([start]);
      expect(count('/api/photos/presign')).toBe(3);
      expect(retryButton()).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
      expect(Date.now() - start).toBe(84_000);
    }));

  it('clear of the limit nothing waits: two photos picked together both go at once', () =>
    withFakeTimers(async () => {
      uploadable();
      bucket = { units: 3 * MS_PER_PHOTO, at: Date.now() };
      const [shop, sign] = twoSlots(vi.fn(), vi.fn());
      pick(shop!);
      pick(sign!);
      await settleUntil(() => xhrs.length === 2);
      expect(count('/api/photos/presign')).toBe(2);
      expect(refusedAt).toEqual([]);
      expect(screen.queryByRole('status')).toBeNull();
    }));

  it('a Retry upload tapped before the wait is up counts down the rest; it does not call and be refused again', () =>
    withFakeTimers(async () => {
      uploadable();
      presignPlan = [throttled(30), throttled(30), throttled(25)];
      const onChange = vi.fn();
      const view = render(<PhotoCaptureSlot kind="SHOP" onChange={onChange} />);
      pick(view.container);
      await settleUntil(() => count('/api/photos/presign') === 1);
      await advance(30_000);
      await settleUntil(() => count('/api/photos/presign') === 2);
      await advance(30_000);
      await settleUntil(() => retryButton() !== null);
      expect(count('/api/photos/presign')).toBe(3);

      await advance(5_000);
      fireEvent.click(retryButton()!);
      // The third try took the refill after it (until 90 s); 65 s now.
      await settleUntil(() => screen.queryByText(rateLimitWaitMessage(25)) !== null);
      expect(count('/api/photos/presign')).toBe(3);
      await advance(25_000);
      await settleUntil(() => xhrs.length === 1);
      expect(count('/api/photos/presign')).toBe(4);
      act(() => xhrs[0]!.answer());
      await settleUntil(() => onChange.mock.calls.length === 1);
    }));
});

describe("a connection that drops at presign or finalize says so in the app's own words", () => {
  // fetch rejects a request with no network with the browser's own TypeError,
  // and after the third try the slot showed its text: "Failed to fetch" on
  // Chrome, "Load failed" on Safari. Nothing in it says the photo is kept or
  // what to do.
  it.each(['presign', 'finalize'] as const)(
    '%s: three drops end in the no-connection line, and Retry upload sends the kept photo',
    (step) =>
      withFakeTimers(async () => {
        uploadable();
        if (step === 'presign') presignPlan = ['drop', 'drop', 'drop'];
        else finalizePlan = ['drop', 'drop', 'drop'];
        const onChange = vi.fn();
        const view = render(<PhotoCaptureSlot kind="SHOP" onChange={onChange} />);
        pick(view.container);
        if (step === 'finalize') {
          await settleUntil(() => xhrs.length === 1);
          act(() => xhrs[0]!.answer());
        }
        await settleUntil(() => count(`/api/photos/${step}`) === 1);
        await advance(500);
        await settleUntil(() => count(`/api/photos/${step}`) === 2);
        await advance(1500);
        await settleUntil(() => count(`/api/photos/${step}`) === 3);
        await settleUntil(() => retryButton() !== null);
        expect(screen.getByText(UPLOAD_NO_CONNECTION)).toBeTruthy();
        expect(screen.queryByText(/Failed to fetch/)).toBeNull();
        // The photo lives only in this page's memory: leaving or reloading loses it.
        expect(UPLOAD_NO_CONNECTION).toMatch(/Keep this page open/);
        expect(UPLOAD_NO_CONNECTION).not.toMatch(/kept on this phone/);
        expect(UPLOAD_NO_CONNECTION).toMatch(/tap Retry upload\.$/);

        fireEvent.click(retryButton()!);
        const put = step === 'presign' ? 0 : 1;
        await settleUntil(() => xhrs.length === put + 1);
        act(() => xhrs[put]!.answer());
        await settleUntil(() => onChange.mock.calls.length === 1);
        expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: `att-${put + 1}` }));
        expect(screen.queryByText(UPLOAD_NO_CONNECTION)).toBeNull();
      })
  );

  it('the same for a PUT whose connection drops three times', () =>
    withFakeTimers(async () => {
      uploadable();
      const view = render(<PhotoCaptureSlot kind="SHOP" />);
      pick(view.container);
      for (const [i, backoff] of [[0, 500], [1, 1500], [2, 0]] as const) {
        await settleUntil(() => xhrs.length === i + 1);
        act(() => xhrs[i]!.onerror?.());
        await advance(backoff);
      }
      await settleUntil(() => retryButton() !== null);
      expect(screen.getByText(UPLOAD_NO_CONNECTION)).toBeTruthy();
      expect(screen.queryByText('Network error')).toBeNull();
    }));

  // Launch browser suite: Chromium ends a PUT whose connection dies of
  // ERR_TIMED_OUT with the XHR's timeout event, though xhr.timeout is 0. Unheard,
  // each try sat until the stall watchdog gave up on it: about 2 1/4 minutes for
  // three, with Submit held.
  it('a PUT the browser ends as timed out is a dropped connection at once: tried again after the backoff, not the stall limit', () =>
    withFakeTimers(async () => {
      uploadable();
      const calls: boolean[] = [];
      const view = render(<PhotoCaptureSlot kind="SHOP" onBusyChange={(b) => calls.push(b)} />);
      const start = Date.now();
      pick(view.container);
      for (const [i, backoff] of [[0, 500], [1, 1500], [2, 0]] as const) {
        await settleUntil(() => xhrs.length === i + 1);
        act(() => xhrs[i]!.ontimeout?.());
        await advance(backoff);
      }
      await settleUntil(() => retryButton() !== null);
      expect(Date.now() - start).toBeLessThan(UPLOAD_STALL_MS);
      expect(screen.getByText(UPLOAD_NO_CONNECTION)).toBeTruthy();
      await settleUntil(() => calls.length === 2);
      expect(calls).toEqual([true, false]);
      // Each try's watchdog was stopped with it: nothing goes off later.
      await advance(UPLOAD_STALL_MS);
      expect(xhrs.map((x) => x.aborted)).toEqual([false, false, false]);
      expect(xhrs).toHaveLength(3);
    }));
});

describe('Remove', () => {
  const photo = { attachmentId: 'att-9', remoteUrl: '/api/photos/att-9' };
  const remove = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  };

  it('sends the detach over fetch and says so while it goes; with no answer it is cancelled after PHOTO_STEP_TIMEOUT_MS and the slot is cleared', () =>
    withFakeTimers(async () => {
      // As a server action it queued behind a stalled attach: the confirm stayed
      // open, and nothing happened, for minutes.
      detachPlan = ['stall'];
      const onChange = vi.fn();
      render(<PhotoCaptureSlot kind="SHOP" initial={photo} attachTo={shopOfB1} onChange={onChange} />);
      remove();
      await settleUntil(() => requests(DETACH).length === 1);
      const detach = requests(DETACH)[0]!;
      expect(detach.body).toEqual({ attachmentId: 'att-9' });
      expect(screen.getByRole('button', { name: 'Removing…' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Keep' })).toBeDisabled();
      await advance(PHOTO_STEP_TIMEOUT_MS - 1);
      expect(detach.signal?.aborted).toBe(false);
      expect(onChange).not.toHaveBeenCalled();
      await advance(1);
      expect(detach.signal?.aborted).toBe(true);
      await settleUntil(() => onChange.mock.calls.length === 1);
      expect(onChange, 'and the form hears that this is not certain').toHaveBeenCalledWith(null, false);
      expect(screen.queryByRole('button', { name: 'Removing…' })).toBeNull();
      expect(screen.getByLabelText('Capture photo')).toBeTruthy();
    }));

  it('an answered detach clears the slot at once', async () => {
    const onChange = vi.fn();
    render(<PhotoCaptureSlot kind="SHOP" initial={photo} attachTo={shopOfB1} onChange={onChange} />);
    remove();
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
    expect(requests(DETACH)).toHaveLength(1);
  });

  // X-PHOTO-1 made detach refuse a photo that moved under it (a merge moving its
  // branch to another customer): nothing removed. The slot cleared anyway and
  // told the form the photo was gone, and "reload and try again" never showed.
  const refusals: Array<[string, Reply | RouteRefusal, string]> = [
    ['moved by a merge', { ok: false, code: 'PHOTO_CHANGED', message: PHOTO_CHANGED_MESSAGE }, PHOTO_CHANGED_MESSAGE],
    [
      'not yours',
      { ok: false, code: 'FORBIDDEN', message: 'You can only remove photos you captured.' },
      'You can only remove photos you captured.',
    ],
    ['the database did not answer', { ok: false, code: 'DB_UNAVAILABLE', message: 'Nothing was saved.' }, 'Nothing was saved.'],
    ['a password to change first (the route, 403)', MUST_CHANGE, PASSWORD_CHANGE_MESSAGE],
    ['signed out (the route, 401)', SIGNED_OUT, SIGNED_OUT_MESSAGE],
    // Post-merge review (2026-09-29): the scope check's "not found" — his route
    // reassigned, the branch moved off it, the customer archived, all while the
    // form was open. The server kept the photo; the slot cleared it, silently.
    ['out of his scope now (the scope check)', { ok: false, code: 'NOT_FOUND', message: 'Customer not found.' }, 'Customer not found.'],
    ['its customer archived (the scope check)', { ok: false, code: 'NOT_FOUND', message: 'Attachment not found.' }, 'Attachment not found.'],
  ];
  it.each(refusals)('a Remove refused — %s — keeps the photo on the slot and says why', async (_, answer, shown) => {
    detachPlan = [answer, { ok: true }];
    const onChange = vi.fn();
    render(<PhotoCaptureSlot kind="SHOP" initial={photo} attachTo={shopOfB1} onChange={onChange} />);
    remove();
    expect(await screen.findByText(shown)).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByAltText('Shop front')).toBeTruthy();
    expect(screen.getByLabelText('Retake photo')).toBeTruthy();
    // Removed when the server says so, the message with it.
    remove();
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(shown)).toBeNull();
    expect(requests(DETACH)).toHaveLength(2);
  });

  // "Not found" was taken to mean this, and the scope check says it too (above).
  it('PHOTO_GONE is the one refusal that means it is removed already: the slot is cleared', async () => {
    detachPlan = [{ ok: false, code: 'PHOTO_GONE', message: PHOTO_GONE_MESSAGE }];
    const onChange = vi.fn();
    render(<PhotoCaptureSlot kind="SHOP" initial={photo} attachTo={shopOfB1} onChange={onChange} />);
    remove();
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(PHOTO_GONE_MESSAGE)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Capture photo')).toBeTruthy();
    expect(requests(DETACH)).toHaveLength(1);
  });

  it('a Remove refused while a retake has failed says so on its own line, not as the upload failure', async () => {
    // In the failed-upload state the upload error owns the retry overlay; the
    // refusal was shown there as if the upload had failed, or not at all.
    uploadable();
    presignPlan = ['refuse'];
    detachPlan = [{ ok: false, code: 'PHOTO_CHANGED', message: PHOTO_CHANGED_MESSAGE }];
    const onChange = vi.fn();
    const view = render(<PhotoCaptureSlot kind="SHOP" initial={photo} attachTo={shopOfB1} onChange={onChange} />);
    pick(view.container);
    await screen.findByRole('button', { name: /Retry upload/ });
    remove();
    // Each on its own line, each read out: the refusal, and the upload failure
    // still where it was. Nothing told the form the photo went.
    await screen.findByText(PHOTO_CHANGED_MESSAGE);
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
      PHOTO_CHANGED_MESSAGE,
      'Could not get upload URL.',
    ]);
    expect(onChange).not.toHaveBeenCalledWith(null);
  });

  it('a photo on no slot (the new-customer form) is removed without a detach', async () => {
    const onChange = vi.fn();
    render(<PhotoCaptureSlot kind="SHOP" initial={photo} onChange={onChange} />);
    remove();
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
    expect(requests(DETACH)).toHaveLength(0);
  });
});

describe('a locked slot starts nothing (a submit is on its way)', () => {
  it('keeps its failure in view but offers no Retry upload; unlocked, Retry is back', async () => {
    uploadable();
    presignPlan = ['refuse']; // a 4xx: no retries, straight to the failure
    const view = render(<PhotoCaptureSlot kind="SHOP" />);
    pick(view.container);
    await screen.findByRole('button', { name: /Retry upload/ });
    // Tapped during "Submitting…", it started an upload that the page load after
    // the answer cut off, beside "It arrived — nothing more to do".
    view.rerender(<PhotoCaptureSlot kind="SHOP" disabled />);
    expect(retryButton()).toBeNull();
    expect(screen.getByText('Could not get upload URL.')).toBeTruthy();
    view.rerender(<PhotoCaptureSlot kind="SHOP" />);
    expect(retryButton()).not.toBeNull();
  });

  it('a Remove confirm left open closes when the lock starts — and stays closed when it lifts', async () => {
    const photo = { attachmentId: 'att-9', remoteUrl: '/api/photos/att-9' };
    const view = render(<PhotoCaptureSlot kind="SHOP" initial={photo} attachTo={shopOfB1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
    view.rerender(<PhotoCaptureSlot kind="SHOP" initial={photo} attachTo={shopOfB1} disabled />);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull());
    view.rerender(<PhotoCaptureSlot kind="SHOP" initial={photo} attachTo={shopOfB1} />);
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove photo' })).toBeTruthy();
    expect(requests(DETACH)).toHaveLength(0);
  });
});

describe('a photo the phone cannot read says why on its slot, and he picks again (launch browser suite)', () => {
  // A decode failure set 'error' with no photo kept. The slot showed its
  // message only outside 'error', or beside Retry upload, which needs a kept
  // photo: a red slot with no words.
  const pickFile = (container: HTMLElement, file: File) =>
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
  const heic = () => new File(['x'], 'IMG_0001.heic', { type: 'image/heic' });
  const broken = () => new File(['not really a jpeg'], 'broken.jpg', { type: 'image/jpeg' });
  const camera = (container: HTMLElement) => container.querySelector('label[aria-label="Capture photo"]');

  it('a HEIC photo: the hint, no Retry upload, the camera still there, and nothing sent', async () => {
    decode = 'fail';
    const calls: boolean[] = [];
    const view = render(<PhotoCaptureSlot kind="SHOP" required onBusyChange={(b) => calls.push(b)} />);
    pickFile(view.container, heic());
    expect(await screen.findByText(HEIC_PHOTO_MESSAGE)).toBeTruthy();
    expect(retryButton()).toBeNull();
    expect(camera(view.container)).not.toBeNull();
    // "Not busy" is said from the slot's effect clean-up, which React runs a
    // moment after the message is drawn (a slow runner saw [true]); wait for it.
    await waitFor(() => expect(calls).toEqual([true, false]));
    expect(seen).toEqual([]);
  });

  it('a broken JPEG: "could not read this photo"; the next pick is read afresh and goes up', async () => {
    decode = 'fail';
    const onChange = vi.fn();
    const view = render(<PhotoCaptureSlot kind="SIGNBOARD" onChange={onChange} />);
    pickFile(view.container, broken());
    expect(await screen.findByText(PHOTO_UNREADABLE_MESSAGE)).toBeTruthy();
    expect(retryButton()).toBeNull();
    uploadable();
    pickFile(view.container, new File(['x'], 'sign.jpg', { type: 'image/jpeg' }));
    await waitFor(() => expect(xhrs).toHaveLength(1));
    expect(screen.queryByText(PHOTO_UNREADABLE_MESSAGE)).toBeNull();
    act(() => xhrs[0]!.answer());
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-1' })));
  });

  it('a failed hash says the same, not its own words', async () => {
    decode = 'load';
    compressible();
    vi.stubGlobal('crypto', { subtle: { digest: () => Promise.reject(new Error('Hashing failed.')) } });
    const view = render(<PhotoCaptureSlot kind="SHOP" />);
    pickFile(view.container, new File(['x'], 'shop.jpg', { type: 'image/jpeg' }));
    expect(await screen.findByText(PHOTO_UNREADABLE_MESSAGE)).toBeTruthy();
    expect(screen.queryByText('Hashing failed.')).toBeNull();
  });

  it('after a failed upload, a photo it cannot read says so, and Retry upload no longer offers the earlier photo', async () => {
    uploadable();
    presignPlan = ['refuse'];
    const view = render(<PhotoCaptureSlot kind="SHOP" />);
    pick(view.container);
    await screen.findByRole('button', { name: /Retry upload/ });
    decode = 'fail';
    pickFile(view.container, broken());
    expect(await screen.findByText(PHOTO_UNREADABLE_MESSAGE)).toBeTruthy();
    expect(retryButton()).toBeNull();
    expect(screen.queryByText('Could not get upload URL.')).toBeNull();
  });

  // Launch review: a Retake it could not read turned a filled slot red over
  // the earlier photo, which is still attached and counted by the form.
  it('a Retake it cannot read keeps the slot done: the earlier photo stays, and the slot says so', async () => {
    decode = 'fail';
    const onChange = vi.fn();
    const view = render(
      <PhotoCaptureSlot
        kind="SHOP"
        required
        attachTo={shopOfB1}
        initial={{ attachmentId: 'att-0', remoteUrl: '/photo/att-0' }}
        onChange={onChange}
      />
    );
    pickFile(view.container, broken());
    expect(await screen.findByText(`${PHOTO_UNREADABLE_MESSAGE} ${PHOTO_KEPT_NOTE}`)).toBeTruthy();
    const slot = view.container.firstElementChild!;
    expect(slot.className).toMatch(/border-emerald-300/);
    expect(slot.className).not.toMatch(/border-red-300/);
    expect(view.container.querySelector('label[aria-label="Retake photo"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Remove photo' })).toBeTruthy();
    expect(retryButton()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(seen).toEqual([]);

    pickFile(view.container, heic());
    expect(await screen.findByText(`${HEIC_PHOTO_MESSAGE} ${PHOTO_KEPT_NOTE}`)).toBeTruthy();
  });

  it('the slot is at least h-32, not exactly: the HEIC hint grows a half-width slot rather than being cut off', () => {
    const view = render(<PhotoCaptureSlot kind="SHOP" />);
    const slot = view.container.firstElementChild!;
    expect(slot.className).toMatch(/(^|\s)min-h-32(\s|$)/);
    expect(slot.className).not.toMatch(/(^|\s)h-32(\s|$)/);
  });
});

describe('a photo that fails is read out (launch browser suite follow-up)', () => {
  // The slot's failures were plain text on it: a salesman with a screen reader
  // took the photo and heard nothing when it did not go up.
  it('a failed upload is an alert, beside Retry upload', async () => {
    uploadable();
    presignPlan = ['refuse'];
    const view = render(<PhotoCaptureSlot kind="SHOP" />);
    pick(view.container);
    await screen.findByRole('button', { name: /Retry upload/ });
    expect(screen.getByRole('alert').textContent).toBe('Could not get upload URL.');
  });

  it('a photo it cannot read is an alert', async () => {
    decode = 'fail';
    const view = render(<PhotoCaptureSlot kind="SHOP" />);
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['x'], 'IMG_0001.heic', { type: 'image/heic' })] },
    });
    expect((await screen.findByRole('alert')).textContent).toBe(HEIC_PHOTO_MESSAGE);
  });
});

/**
 * Owner decisions 2026-12-19: renewed credit papers. Their pages take the place of every
 * page on file, so a page that did not go up must not pass unnoticed: the form that asks
 * (onUnsentChange) is told, and the slot offers to leave the photo out.
 */
describe('a form that asks is told of a photo that did not go up', () => {
  const earlier = { attachmentId: 'att-0', remoteUrl: '/photo/att-0' };
  const leaveOut = () => screen.queryByRole('button', { name: 'Leave it out' });
  const keepEarlier = () => screen.queryByRole('button', { name: 'Keep the earlier photo' });

  it('a failed upload, until Retry upload starts; then nothing more when it lands', async () => {
    uploadable();
    presignPlan = ['refuse'];
    const told: boolean[] = [];
    const onChange = vi.fn();
    const view = render(
      <PhotoCaptureSlot kind="TAX_CARD" onChange={onChange} onUnsentChange={(u) => told.push(u)} />
    );
    expect(told).toEqual([]);
    pick(view.container);
    const retry = await screen.findByRole('button', { name: /Retry upload/ });
    await waitFor(() => expect(told).toEqual([true]));
    fireEvent.click(retry);
    await waitFor(() => expect(told).toEqual([true, false]));
    await waitFor(() => expect(xhrs).toHaveLength(1));
    act(() => xhrs[0]!.answer());
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att-1' }))
    );
    expect(told).toEqual([true, false]);
  });

  it('left out: the slot is empty again, as before he took it, and the form is told', async () => {
    uploadable();
    presignPlan = ['refuse'];
    const told: boolean[] = [];
    const onChange = vi.fn();
    const view = render(
      <PhotoCaptureSlot kind="TAX_CARD" onChange={onChange} onUnsentChange={(u) => told.push(u)} />
    );
    pick(view.container);
    await screen.findByRole('button', { name: /Retry upload/ });
    expect(keepEarlier()).toBeNull();
    fireEvent.click(leaveOut()!);
    await waitFor(() => expect(told).toEqual([true, false]));
    expect(retryButton()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(view.container.firstElementChild!.className).not.toMatch(/border-red-300/);
    expect(screen.getByLabelText('Capture photo')).toBeTruthy();
    // No photo came and none went: the form's pages are as they were.
    expect(onChange).not.toHaveBeenCalled();

    // Another one goes up as any other.
    pick(view.container);
    await waitFor(() => expect(xhrs).toHaveLength(1));
    act(() => xhrs[0]!.answer());
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
  });

  it('on a Retake the photo on the slot stays, and the button says so', async () => {
    uploadable();
    presignPlan = ['refuse'];
    const told: boolean[] = [];
    const onChange = vi.fn();
    const view = render(
      <PhotoCaptureSlot
        kind="TAX_CARD"
        initial={earlier}
        onChange={onChange}
        onUnsentChange={(u) => told.push(u)}
      />
    );
    pick(view.container);
    await screen.findByRole('button', { name: /Retry upload/ });
    await waitFor(() => expect(told).toEqual([true]));
    expect(leaveOut()).toBeNull();
    fireEvent.click(keepEarlier()!);
    await waitFor(() => expect(told).toEqual([true, false]));
    expect(view.container.firstElementChild!.className).toMatch(/border-emerald-300/);
    expect(screen.getByRole('button', { name: 'Remove photo' })).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a photo this phone cannot read, in an empty slot: told, and it can be left out', async () => {
    decode = 'fail';
    const told: boolean[] = [];
    const view = render(<PhotoCaptureSlot kind="TAX_CARD" onUnsentChange={(u) => told.push(u)} />);
    pick(view.container);
    expect(await screen.findByText(PHOTO_UNREADABLE_MESSAGE)).toBeTruthy();
    await waitFor(() => expect(told).toEqual([true]));
    expect(retryButton()).toBeNull();
    fireEvent.click(leaveOut()!);
    await waitFor(() => expect(told).toEqual([true, false]));
    expect(screen.queryByText(PHOTO_UNREADABLE_MESSAGE)).toBeNull();
  });

  // Second review, 2026-12-19: Submit stood open over the refused page he had tried to replace.
  it.each([
    ['this phone cannot read', undefined, PHOTO_UNREADABLE_MESSAGE],
    ['that is no image', 'application/pdf', 'That file is not an image.'],
  ])('on a Retake, a file %s: told too, and the earlier photo can be kept', async (_, type, said) => {
    decode = 'fail';
    const told: boolean[] = [];
    const onChange = vi.fn();
    const view = render(
      <PhotoCaptureSlot
        kind="TAX_CARD"
        initial={earlier}
        onChange={onChange}
        onUnsentChange={(u) => told.push(u)}
      />
    );
    pick(view.container, type);
    expect((await screen.findByRole('alert')).textContent).toContain(said);
    await waitFor(() => expect(told).toEqual([true]));
    expect(retryButton()).toBeNull();
    fireEvent.click(keepEarlier()!);
    await waitFor(() => expect(told).toEqual([true, false]));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(view.container.firstElementChild!.className).toMatch(/border-emerald-300/);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('the slot gone with the photo: told once, so the form does not wait for it for good', async () => {
    uploadable();
    presignPlan = ['refuse'];
    const told: boolean[] = [];
    const view = render(<PhotoCaptureSlot kind="TAX_CARD" onUnsentChange={(u) => told.push(u)} />);
    pick(view.container);
    await waitFor(() => expect(told).toEqual([true]));
    view.unmount();
    expect(told).toEqual([true, false]);
  });

  it('locked while a submit is on its way: the photo cannot be left out', async () => {
    uploadable();
    presignPlan = ['refuse'];
    const view = render(<PhotoCaptureSlot kind="TAX_CARD" onUnsentChange={() => {}} />);
    pick(view.container);
    await screen.findByRole('button', { name: /Retry upload/ });
    view.rerender(<PhotoCaptureSlot kind="TAX_CARD" onUnsentChange={() => {}} disabled />);
    expect(leaveOut()).toBeNull();
    expect(screen.getByText('Could not get upload URL.')).toBeTruthy();
  });

  it('a form that does not ask has the slot as it always was', async () => {
    uploadable();
    presignPlan = ['refuse'];
    const view = render(<PhotoCaptureSlot kind="SHOP" initial={earlier} />);
    pick(view.container);
    await screen.findByRole('button', { name: /Retry upload/ });
    expect(leaveOut()).toBeNull();
    expect(keepEarlier()).toBeNull();
  });

  // Review of 2026-12-19: laid over the bottom of the slot, the first words of a long
  // message were cut off in a half-width slot on a 360 px phone.
  it('the message and Retry upload stand in the slot, which grows with them', async () => {
    uploadable();
    presignPlan = ['refuse'];
    const view = render(<PhotoCaptureSlot kind="SHOP" />);
    pick(view.container);
    const message = await screen.findByText('Could not get upload URL.');
    const block = message.parentElement!;
    expect(block.parentElement).toBe(view.container.firstElementChild);
    expect(block.className).not.toMatch(/(^|\s)absolute(\s|$)/);
  });
});
