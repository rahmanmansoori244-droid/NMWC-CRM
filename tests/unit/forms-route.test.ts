// @vitest-environment node
/**
 * app/api/forms/[form]/route.ts — the field forms' submit over fetch (benchmark
 * item 22). It must call the SAME action each form's server action was, reply
 * with that action's own result as 200 (an answer), and refuse what a server
 * action would have refused: another site, a non-JSON body, an unknown form.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  edit: vi.fn(),
  create: vi.fn(),
  close: vi.fn(),
  reactivate: vi.fn(),
  paper: vi.fn(),
  findUnique: vi.fn(),
  signedIn: true,
}));
vi.mock('@/lib/db', () => ({ prisma: { customerEdit: { findUnique: h.findUnique } } }));
vi.mock('@/lib/auth', () => ({
  auth: async () => (h.signedIn ? { user: { id: 'u1', role: 'SALESMAN', username: 'c4' } } : null),
}));
vi.mock('@/services/edits', () => ({ submitEditAction: h.edit }));
vi.mock('@/services/creates', () => ({ submitCreateAction: h.create }));
vi.mock('@/services/reactivations', () => ({
  markBranchClosedAction: h.close,
  requestReactivationAction: h.reactivate,
}));
vi.mock('@/services/paper-renewals', () => ({ submitPaperRenewalAction: h.paper }));

import { GET, POST } from '@/app/api/forms/[form]/route';
import { submitEditSchema } from '@/lib/validation/edit';

const HOST = 'nmwc.example';
function post(form: string, body: unknown, headers: Record<string, string> = {}) {
  const req = new NextRequest(`https://${HOST}/api/forms/${form}`, {
    method: 'POST',
    headers: { host: HOST, origin: `https://${HOST}`, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return POST(req, { params: Promise.resolve({ form }) });
}

const ACTIONS = [h.edit, h.create, h.close, h.reactivate, h.paper];
beforeEach(() => {
  h.signedIn = true;
  h.findUnique.mockReset().mockResolvedValue(null);
  for (const f of ACTIONS) f.mockReset().mockResolvedValue({ ok: true, data: { editId: 'e1' } });
});

describe('POST /api/forms/[form]', () => {
  it('hands the update body to the update action and replies with its result as an answer', async () => {
    const body = { customerId: 'c1', isDraft: false, customer: {}, branches: [], submissionId: 'x' };
    h.edit.mockResolvedValue({ ok: false, code: 'EDIT_LOCKED', message: 'Pending.' });
    const res = await post('customer-edit', body);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(await res.json()).toEqual({ ok: false, code: 'EDIT_LOCKED', message: 'Pending.' });
    expect(h.edit).toHaveBeenCalledWith(body);
    expect(h.create).not.toHaveBeenCalled();
  });

  it('routes the new-customer form to the create action', async () => {
    await post('customer-create', { isDraft: true });
    expect(h.create).toHaveBeenCalledWith({ isDraft: true });
  });

  it('hands a renewed paper to its own action, as the form sent it', async () => {
    const body = { customerId: 'c1', papers: [{ kind: 'TAX_CARD', attachmentIds: ['a1'] }], submissionId: 's1' };
    const refused = { ok: false, code: 'VALIDATION_FAILED', message: 'No.', fields: { 'creditDoc.TAX_CARD': 'Tax card: no.' } };
    h.paper.mockResolvedValue(refused);
    const res = await post('paper-renewal', body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(refused);
    expect(h.paper.mock.calls).toEqual([[body]]);
    for (const other of ACTIONS.filter((f) => f !== h.paper)) expect(other).not.toHaveBeenCalled();
  });

  it.each([
    ['branch-close', 'close'],
    ['branch-reactivate', 'reactivate'],
  ] as const)('%s gets the FormData its action reads, strings only', async (form, key) => {
    await post(form, { branchId: 'b1', reason: 'Shop shut', attachmentId: 'a1', submissionId: 's1', extra: 'x', n: 5 });
    const fd = h[key].mock.calls[0]![0] as FormData;
    expect(Object.fromEntries(fd.entries())).toEqual({
      branchId: 'b1',
      reason: 'Shop shut',
      attachmentId: 'a1',
      submissionId: 's1',
    });
  });

  it('refuses an unknown form, including an inherited property name', async () => {
    for (const form of ['nope', 'constructor', '__proto__', 'toString']) {
      const res = await post(form, {});
      expect(res.status, form).toBe(404);
    }
    for (const f of ACTIONS) expect(f).not.toHaveBeenCalled();
  });

  it('signed out: 401 before the body is read or any action runs — the middleware does not stop it', async () => {
    h.signedIn = false;
    const res = await post('customer-edit', { customerId: 'c1' });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      ok: false,
      code: 'SIGNED_OUT',
      message: 'You are signed out, so nothing was sent.',
    });
    for (const f of ACTIONS) expect(f).not.toHaveBeenCalled();
  });

  it('refuses another site, and an Origin it cannot read', async () => {
    for (const origin of ['https://evil.example', 'null', 'not a url']) {
      const res = await post('customer-edit', {}, { origin });
      expect(res.status, origin).toBe(403);
    }
    expect(h.edit).not.toHaveBeenCalled();
  });

  it('accepts a same-origin request behind a proxy that names the public host', async () => {
    const res = await post('customer-edit', {}, { host: 'internal:3000', 'x-forwarded-host': HOST });
    expect(res.status).toBe(200);
  });

  it('refuses a body that is not JSON — a form post from another site cannot send JSON without CORS', async () => {
    const res = await post('customer-edit', 'a=1', { 'content-type': 'application/x-www-form-urlencoded' });
    expect(res.status).toBe(415);
    expect((await post('customer-edit', '{not json')).status).toBe(400);
    expect((await post('customer-edit', '[1,2]')).status).toBe(400);
    expect(h.edit).not.toHaveBeenCalled();
  });

  it('accepts exactly 4 MiB before delegating to the action for field validation', async () => {
    const raw = `{"p":"${'x'.repeat(4 * 1024 * 1024 - 8)}"}`;
    const res = await post('customer-edit', raw);
    expect(res.status).toBe(200);
    expect(h.edit).toHaveBeenCalledOnce();
  });

  it.each(['customer-edit', 'customer-create', 'branch-close', 'branch-reactivate', 'paper-renewal'])(
    'refuses a body above 4 MiB before calling any action for %s', async (form) => {
      const res = await post(form, `{"p":"${'x'.repeat(4 * 1024 * 1024 - 7)}"}`);
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({
        ok: false, code: 'BODY_TOO_LARGE',
        message: 'The form is too large to send. Reduce it and try again.',
      });
      for (const action of ACTIONS) expect(action).not.toHaveBeenCalled();
    }
  );

  it.each([
    { form: 'missing', signedIn: true, origin: `https://${HOST}`, contentType: 'application/json', status: 404 },
    { form: 'customer-edit', signedIn: false, origin: `https://${HOST}`, contentType: 'application/json', status: 401 },
    { form: 'customer-edit', signedIn: true, origin: 'https://other.example', contentType: 'application/json', status: 403 },
    { form: 'customer-edit', signedIn: true, origin: `https://${HOST}`, contentType: 'text/plain', status: 415 },
  ])('returns $status without reading the body', async ({ form, signedIn, origin, contentType, status }) => {
    h.signedIn = signedIn;
    const pull = vi.fn();
    const req = new NextRequest(`https://${HOST}/api/forms/${form}`, {
      method: 'POST',
      headers: { host: HOST, origin, 'content-type': contentType },
      body: new ReadableStream({ pull }, { highWaterMark: 0 }),
    });
    const res = await POST(req, { params: Promise.resolve({ form }) });
    expect(res.status).toBe(status);
    expect(pull).not.toHaveBeenCalled();
    expect(req.bodyUsed).toBe(false);
    for (const action of ACTIONS) expect(action).not.toHaveBeenCalled();
  });

  it('allows 500 Arabic-heavy branch patches with before/after values under the cap', async () => {
    const fields = (letter: string) => ({
      branchName: letter.repeat(200), address: letter.repeat(500), areaDescription: letter.repeat(500),
      openingHours: letter.repeat(100), deliveryWindow: letter.repeat(100),
    });
    const body = {
      v: 2, customerId: 'c0000000000000000000000000', customer: {}, customerBase: {},
      branches: Array.from({ length: 500 }, (_, index) => ({
        branchId: `c${index.toString(36).padStart(24, '0')}`, ...fields('ع'),
        gpsLat: 23, gpsLng: 58, gpsAccuracy: 3, gpsCapturedAt: '2026-09-30T08:00:00.000Z',
        gpsManualReason: 'ع'.repeat(500), base: { ...fields('م'), gpsLat: 22, gpsLng: 57 },
      })),
    };
    expect(submitEditSchema.safeParse(body).success).toBe(true);
    const raw = JSON.stringify(body);
    expect(Buffer.byteLength(raw)).toBeLessThan(4 * 1024 * 1024);
    expect((await post('customer-edit', raw)).status).toBe(200);
    expect(h.edit).toHaveBeenCalledWith(body);
  });

  it('lets a programmer error propagate (500, reported) instead of answering', async () => {
    h.edit.mockRejectedValue(new Error('bug'));
    await expect(post('customer-edit', {})).rejects.toThrow('bug');
  });
});

describe('GET /api/forms/customer-create?submissionId= — did a lost send land?', () => {
  const sid = '3f1c1d2e-7a4b-4c5d-9e8f-0a1b2c3d4e5f';
  const get = (form: string, query: string) =>
    GET(new NextRequest(`https://${HOST}/api/forms/${form}${query}`, { headers: { host: HOST } }), {
      params: Promise.resolve({ form }),
    });
  const row = {
    id: 'e1',
    state: 'SUBMITTED',
    process: 'CREATE',
    target: 'CUSTOMER',
    customerId: null,
    branchId: null,
    isReactivation: false,
    submittedAt: new Date('2026-09-25T06:42:00.000Z'),
    updatedAt: new Date('2026-09-25T06:42:00.000Z'),
  };

  it("answers with the caller's own receipt", async () => {
    h.findUnique.mockResolvedValue(row);
    const res = await get('customer-create', `?submissionId=${sid}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      data: { editId: 'e1', state: 'SUBMITTED', submittedAt: '2026-09-25T06:42:00.000Z', replayed: true },
    });
    // Looked up among the SIGNED-IN user's requests only.
    expect(h.findUnique.mock.calls[0]![0].where).toEqual({
      submittedById_submissionId: { submittedById: 'u1', submissionId: sid },
    });
  });

  it('not landed: null', async () => {
    const res = await get('customer-create', `?submissionId=${sid}`);
    expect(await res.json()).toEqual({ ok: true, data: null });
  });

  it('an id that landed as another kind of request is "not landed as this", never an error', async () => {
    h.findUnique.mockResolvedValue({ ...row, process: 'UPDATE' });
    const res = await get('customer-create', `?submissionId=${sid}`);
    expect(await res.json()).toEqual({ ok: true, data: null });
  });

  it('refuses the signed-out, a missing or malformed id, and any other form', async () => {
    h.signedIn = false;
    expect((await get('customer-create', `?submissionId=${sid}`)).status).toBe(401);
    h.signedIn = true;
    expect((await get('customer-create', '')).status).toBe(400);
    expect((await get('customer-create', '?submissionId=not-a-uuid')).status).toBe(400);
    expect((await get('customer-edit', `?submissionId=${sid}`)).status).toBe(404);
    expect(h.findUnique).not.toHaveBeenCalled();
  });
});
