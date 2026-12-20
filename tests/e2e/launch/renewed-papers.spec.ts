/**
 * LAUNCH E2E — renewed credit papers (owner decisions 2026-12-19): new pages of an
 * existing credit customer's ID card, membership certificate, VAT certificate or tax
 * card, through the screens of everybody concerned.
 *
 *   - the salesman of the route sends two papers from a 360 px phone; the Manager of
 *     the region, then the Accountant, each see the new pages beside the ones on
 *     file; nothing on the file changes before the last approval, which replaces
 *     every page of those two papers and touches nothing else;
 *   - sent back, he finds the reasons and his pages again, retakes one and sends;
 *   - what he took stays on his phone until it is sent, a photo that did not go up holds
 *     Submit, and clearing a sent-back paper keeps the photos of another one;
 *   - a Submit that arrived without an answer is not offered again: a page he added since
 *     would replace the whole paper, so he is told of it instead. If that request comes
 *     back, its form has the papers as he left them after that Submit;
 *   - a paper sent back stays on his list when he sends another one, until he sends
 *     that paper again;
 *   - a Manager's own goes straight to the Accountant, and he can clear it when it
 *     comes back;
 *   - never in bulk, never for a cash customer, never by anybody else.
 *
 * One world, one story, in order: serial, on the desktop project, each person in a
 * context of his own device.
 *
 *   RUN_LAUNCH_E2E=1 node scripts/qa/run-with-env.mjs playwright test -c playwright.launch.config.ts renewed-papers --project=desktop
 */
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { RENEWED_PAPER_BULK_REFUSED_MESSAGE } from '../../../lib/renewed-papers';
import { UNCONFIRMED_MESSAGE } from '../../../lib/submission';
import {
  auditFor,
  contextAs,
  createWorld,
  db,
  expectNoSideScroll,
  hasR2,
  installLaunchHooks,
  landsInPlace,
  notRunHere,
  notificationsFor,
  requestsOf,
  requireLaunchEnv,
  seedPhotos,
  snapshot,
  trackRequests,
  type DeviceKind,
  type World,
} from './support';
import { imagesLoaded } from './support/approvals-queue-helpers';
import {
  filledSlots,
  onFile,
  openPaperForm,
  paperOnForm,
  removePage,
  retakePage,
  sendPapers,
  sentPages,
  submitPapers,
  takePageWithoutSignal,
  takePaper,
} from './support/renewed-papers-helpers';
import { loseFirstReply } from './support/salesman-phone-helpers';
import { adoptPhotosTaken } from './support/update-flow-helpers';

const ID_AND_TAX = "Owner's ID card and Tax card";
/** The first step of every request is the Supervisor's by name; the Managers of the region decide it. */
const MANAGER_STEP = 'SUPERVISOR';

async function pageAs(browser: Browser, w: World, key: string, device: DeviceKind): Promise<Page> {
  const page = await (await contextAs(browser, w.user(key), { device })).newPage();
  trackRequests(page);
  return page;
}

/** A decision leads back to the queue, in place (support/in-place.ts). */
const backToQueue = (page: Page, what: string) => landsInPlace(page, /\/approvals(\?|$)/, what, requestsOf(page)!);

/** Opens a page and waits for its heading, so that what is NOT on it is asked of the whole page. */
async function openPage(page: Page, path: string, heading: string | RegExp): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
}

/** Needs correction, read in full: its list or its empty state is on the page. */
const openNeedsCorrection = (page: Page) => openPage(page, '/rejected', 'Needs correction');

const queueCard = (page: Page, name: string): Locator => page.locator('ul > li').filter({ hasText: name });

async function approve(page: Page, editId: string, title: string, confirm: string): Promise<void> {
  await page.goto(`/approvals/${editId}`);
  await page.getByRole('button', { name: '✓ Approve', exact: true }).click();
  await page.getByRole('dialog', { name: title }).getByRole('button', { name: confirm, exact: true }).click();
  await backToQueue(page, confirm);
}

async function sendBack(page: Page, editId: string, to: 'Supervisor' | 'Manager' | 'salesman', reason: string): Promise<void> {
  await page.goto(`/approvals/${editId}`);
  await page.getByRole('button', { name: '✗ Reject', exact: true }).click();
  await page.getByLabel(`Reason for the ${to} *`, { exact: true }).fill(reason);
  await page.getByRole('button', { name: `✗ Send back to ${to}`, exact: true }).click();
  await backToQueue(page, `Send back to ${to}`);
}

const requestNow = (id: string) =>
  db.customerEdit.findUniqueOrThrow({
    where: { id },
    select: { process: true, target: true, state: true, pendingRole: true, fieldChanges: true },
  });

const livePages = async (ids: string[]) =>
  (await db.attachment.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true } })).map((a) => a.id).sort();

test.describe('renewed credit papers', { tag: ['@desktop'] }, () => {
  requireLaunchEnv();
  installLaunchHooks();
  notRunHere(!hasR2, 'R2 is not configured: a paper is photos, and none can be taken');
  test.describe.configure({ mode: 'serial' });

  let w: World;
  const since = new Date(Date.now() - 60_000);
  test.beforeAll(async () => {
    test.setTimeout(300_000);
    const credit = { paymentTerms: 'CREDIT', creditLimit: '500.000', termDays: 30, crNumber: true } as const;
    w = await createWorld('pap', {
      regions: [{ key: 'R1' }, { key: 'R2' }],
      routes: [
        { key: 'A', region: 'R1' },
        { key: 'B', region: 'R2' },
      ],
      users: [
        { key: 'M1', role: 'MANAGER', regions: ['R1'] },
        { key: 'M2', role: 'MANAGER', regions: ['R1'] },
        { key: 'M5', role: 'MANAGER', regions: ['R2'] },
        { key: 'SA', role: 'SALESMAN', route: 'A', supervisor: 'M1' },
        { key: 'SB', role: 'SALESMAN', route: 'B', supervisor: 'M5' },
        { key: 'ACC1', role: 'ACCOUNTANT', regions: ['R1'] },
        { key: 'ACC2', role: 'ACCOUNTANT', regions: ['R2'] },
        { key: 'STW', role: 'STEWARD' },
        { key: 'VW', role: 'VIEWER' },
      ],
      customers: [
        // Three of the four papers on file.
        { key: 'PAP', ...credit, phone: true, contact: 'Khalid Al Harthy', branches: [{ key: 'S', route: 'A' }] },
        // None on file.
        { key: 'TWO', ...credit, phone: true, contact: 'Nasser Al Rawahi', branches: [{ key: 'S', route: 'A' }] },
        { key: 'KEEP', ...credit, phone: true, contact: 'Salim Al Habsi', branches: [{ key: 'S', route: 'A' }] },
        { key: 'LOST', ...credit, phone: true, contact: 'Hamed Al Balushi', branches: [{ key: 'S', route: 'A' }] },
        { key: 'AGAIN', ...credit, phone: true, contact: 'Majid Al Saadi', branches: [{ key: 'S', route: 'A' }] },
        // No phone and no contact person: his own details are not complete.
        { key: 'GAP', ...credit, phone: null, contact: null, branches: [{ key: 'S', route: 'A' }] },
        { key: 'CASH', phone: true, contact: 'Yusuf Al Kindi', branches: [{ key: 'S', route: 'A' }] },
      ],
    });
    const customerId = w.customer('PAP').id;
    await seedPhotos(w, [
      { kind: 'ID_CARD', capturedBy: 'SA', customerId },
      { kind: 'ID_CARD', capturedBy: 'SA', customerId },
      { kind: 'VAT_CERT', capturedBy: 'SA', customerId },
      { kind: 'TAX_CARD', capturedBy: 'SA', customerId },
    ]);
  });
  test.afterAll(async () => {
    test.setTimeout(300_000);
    if (!w) return;
    await adoptPhotosTaken(w, since);
    await w.cleanup();
  });

  /** What the story carries from one test to the next. */
  const story = { first: '', second: '', idBefore: [] as string[], taxBefore: [] as string[], vat: [] as string[], rest: '' };
  /** Everything of the customer but his papers. */
  const restOf = (customerId: string) =>
    snapshot(['Customer', 'Branch'], { Customer: { id: customerId }, Branch: { customerId } });

  test('the salesman sends a new ID card and tax card from his phone; the file does not change', async ({ browser }) => {
    const c = w.customer('PAP');
    story.idBefore = await onFile(c.id, 'ID_CARD');
    story.taxBefore = await onFile(c.id, 'TAX_CARD');
    story.vat = await onFile(c.id, 'VAT_CERT');
    story.rest = await restOf(c.id);

    const page = await pageAs(browser, w, 'SA', 'phone360');
    await page.goto(`/customers/${c.id}`);
    await page.getByRole('link', { name: 'Renew credit papers', exact: true }).click();
    await page.waitForURL(`**/customers/${c.id}/renew-papers`);
    await expect(page.getByText('It goes to the Manager first, then to the Accountant.')).toBeVisible();
    await expect(paperOnForm(page, 'ID_CARD').getByText('On file', { exact: true })).toBeVisible();
    await expect(paperOnForm(page, 'MEMBERSHIP_CERT').getByText('Not on file', { exact: true })).toBeVisible();
    await expect(submitPapers(page)).toBeDisabled();
    await expect(page.getByText('Choose the paper to renew.')).toBeVisible();

    await openPaperForm(page, c.id);
    await takePaper(page, 'ID_CARD', 2);
    await takePaper(page, 'TAX_CARD', 1);
    await expectNoSideScroll(page);
    story.first = await sendPapers(page, w, c.id);

    expect(await requestNow(story.first)).toEqual({
      process: 'UPDATE',
      target: 'CUSTOMER',
      state: 'SUBMITTED',
      pendingRole: MANAGER_STEP,
      fieldChanges: [],
    });
    const sent = await sentPages(story.first);
    expect(Object.keys(sent)).toEqual(['ID_CARD', 'TAX_CARD']);
    expect(sent.ID_CARD).toHaveLength(2);
    expect(sent.TAX_CARD).toHaveLength(1);
    expect(await onFile(c.id, 'ID_CARD')).toEqual(story.idBefore);
    expect(await onFile(c.id, 'TAX_CARD')).toEqual(story.taxBefore);
  });

  test('while it waits: no second one, no bulk approval, and only the region’s Manager has it', async ({ browser }) => {
    const c = w.customer('PAP');
    const phone = await pageAs(browser, w, 'SA', 'phone360');
    await phone.goto(`/customers/${c.id}/renew-papers`);
    await expect(phone.getByText(`Your renewed paper (${ID_AND_TAX})`)).toBeVisible();
    await expect(phone.getByText('is waiting for the Manager. You can send another one once it is decided.')).toBeVisible();
    await expect(submitPapers(phone)).toHaveCount(0);

    const manager = await pageAs(browser, w, 'M1', 'desktop');
    await manager.goto('/approvals');
    const card = queueCard(manager, c.legalName);
    await expect(card).toContainText(`Renewed paper: ${ID_AND_TAX}`);
    await expect(card.getByRole('checkbox')).toHaveCount(0);
    await expect(card.getByRole('img', { name: 'Renewed paper: open it to decide' })).toHaveAttribute(
      'title',
      RENEWED_PAPER_BULK_REFUSED_MESSAGE
    );
    for (const key of ['M5', 'ACC1', 'ACC2']) {
      const other = await pageAs(browser, w, key, 'desktop');
      await openPage(other, '/approvals', 'Approval queue');
      await expect(queueCard(other, c.legalName), `${key} has nothing to decide`).toHaveCount(0);
    }
  });

  test('the Manager sees the old pages beside the new ones and sends it on; the file does not change', async ({ browser }) => {
    const c = w.customer('PAP');
    const page = await pageAs(browser, w, 'M1', 'desktop');
    await page.goto(`/approvals/${story.first}`);
    await expect(page.getByRole('heading', { name: `Renewed paper: ${ID_AND_TAX}` })).toBeVisible();
    await expect(page.getByText('On file now (2)')).toBeVisible();
    await expect(page.getByText('New (2)')).toBeVisible();
    await expect(page.getByRole('img', { name: /^Owner's ID card, on file now, page \d$/ })).toHaveCount(2);
    await expect(page.getByRole('img', { name: /^Owner's ID card, new, page \d$/ })).toHaveCount(2);
    await expect(page.getByRole('img', { name: /^Tax card, / })).toHaveCount(2);
    await expect(page.getByRole('img', { name: /^VAT registration certificate/ }), 'not in this request').toHaveCount(0);
    await imagesLoaded(page.getByRole('img', { name: /, page \d$/ }));

    await approve(page, story.first, 'Send on to Accountant?', 'Approve and send on');
    expect(await requestNow(story.first)).toMatchObject({ state: 'SUBMITTED', pendingRole: 'ACCOUNTANT' });
    expect(await onFile(c.id, 'ID_CARD')).toEqual(story.idBefore);
    expect(await onFile(c.id, 'TAX_CARD')).toEqual(story.taxBefore);
  });

  test('the Accountant sends it back, the Manager sends it back, and the salesman reads both reasons', async ({ browser }) => {
    const c = w.customer('PAP');
    const acc = await pageAs(browser, w, 'ACC1', 'desktop');
    await acc.goto('/approvals');
    await expect(queueCard(acc, c.legalName)).toContainText(`Renewed paper: ${ID_AND_TAX}`);
    await sendBack(acc, story.first, 'Supervisor', 'The back of the ID card is blurred');
    expect(await requestNow(story.first)).toMatchObject({ state: 'SUBMITTED', pendingRole: MANAGER_STEP });

    const manager = await pageAs(browser, w, 'M1', 'desktop');
    await sendBack(manager, story.first, 'salesman', 'Take the ID card again in daylight');
    expect(await requestNow(story.first)).toMatchObject({ state: 'NEEDS_CORRECTION' });

    const phone = await pageAs(browser, w, 'SA', 'phone360');
    await openNeedsCorrection(phone);
    const card = phone.getByRole('listitem').filter({ hasText: c.legalName });
    await expect(card).toContainText(`Renewed paper · Still to send: ${ID_AND_TAX}`);
    await expect(card).toContainText('Take the ID card again in daylight');
    await expect(card).toContainText('The back of the ID card is blurred');
    await expectNoSideScroll(phone);
  });

  test('he finds his pages again, takes one again and sends; the page he left is released', async ({ browser }) => {
    const c = w.customer('PAP');
    const before = await sentPages(story.first);
    const page = await pageAs(browser, w, 'SA', 'phone360');
    await openPaperForm(page, c.id, `?returned=${story.first}`);
    await expect(filledSlots(paperOnForm(page, 'ID_CARD'))).toHaveCount(2);
    await expect(filledSlots(paperOnForm(page, 'TAX_CARD'))).toHaveCount(1);
    await retakePage(page, 'ID_CARD', 1);
    story.second = await sendPapers(page, w, c.id);

    const after = await sentPages(story.second);
    expect(after.TAX_CARD, 'the tax card he kept').toEqual(before.TAX_CARD);
    const kept = after.ID_CARD!.filter((id) => before.ID_CARD!.includes(id));
    expect(after.ID_CARD).toHaveLength(2);
    expect(kept, 'one page of the ID card kept, one new').toHaveLength(1);
    expect(await livePages([...before.ID_CARD!, ...before.TAX_CARD!])).toEqual([...kept, ...before.TAX_CARD!].sort());
    await openNeedsCorrection(page);
    await expect(page.getByRole('listitem').filter({ hasText: c.legalName }), 'answered').toHaveCount(0);
  });

  test('the last approval replaces every page of both papers, and nothing else', async ({ browser }) => {
    test.setTimeout(240_000);
    const c = w.customer('PAP');
    const sent = await sentPages(story.second);
    await approve(await pageAs(browser, w, 'M2', 'desktop'), story.second, 'Send on to Accountant?', 'Approve and send on');
    const acc = await pageAs(browser, w, 'ACC1', 'desktop');
    await approve(acc, story.second, 'Replace the pages on file?', 'Approve and replace');

    expect(await requestNow(story.second)).toMatchObject({ state: 'APPROVED', pendingRole: null });
    expect(await onFile(c.id, 'ID_CARD')).toEqual(sent.ID_CARD);
    expect(await onFile(c.id, 'TAX_CARD')).toEqual(sent.TAX_CARD);
    expect(await onFile(c.id, 'VAT_CERT'), 'the VAT certificate was not in it').toEqual(story.vat);
    expect(await livePages([...story.idBefore, ...story.taxBefore]), 'the old pages left the file').toEqual([]);
    expect(await restOf(c.id), 'nothing else of the customer').toBe(story.rest);

    const [filed] = (await auditFor({ entityId: c.id, entityType: 'Customer' })).filter((a) => a.reason?.startsWith('renewed paper'));
    expect(filed).toMatchObject({ reason: `renewed paper put on file: ${ID_AND_TAX}`, actorId: w.user('ACC1').id });
    const told = (await notificationsFor({ customerId: c.id })).filter((n) => n.title === 'Renewed paper on file');
    const ours = new Set(w.users().map((u) => u.id));
    expect(told.filter((n) => ours.has(n.userId)).map((n) => n.userId).sort()).toEqual(
      ['STW', 'M1', 'M2'].map((k) => w.user(k).id).sort()
    );
    expect((await notificationsFor({ editId: story.second, userId: w.user('SA').id })).map((n) => n.title)).toContain(
      'Renewed paper approved'
    );
    await acc.goto(`/approvals/${story.second}`);
    await expect(acc.getByText('Put on file (2)')).toBeVisible();
    await expect(acc.getByRole('button', { name: '✓ Approve', exact: true })).toHaveCount(0);
  });

  test('a paper sent back stays on his list when he sends another one, until he sends it again', async ({ browser }) => {
    test.setTimeout(300_000);
    const c = w.customer('TWO');
    const phone = await pageAs(browser, w, 'SA', 'phone360');
    const list = phone.getByRole('listitem').filter({ hasText: c.legalName });
    await openPaperForm(phone, c.id);
    await takePaper(phone, 'ID_CARD', 1);
    await takePaper(phone, 'TAX_CARD', 1);
    const both = await sendPapers(phone, w, c.id);
    const sent = await sentPages(both);
    const manager = await pageAs(browser, w, 'M1', 'desktop');
    await sendBack(manager, both, 'salesman', 'The ID card has expired');

    // He sends the tax card again, from an empty form: the ID card waits on, with its page.
    await openPaperForm(phone, c.id);
    await takePaper(phone, 'TAX_CARD', 1);
    const tax = await sendPapers(phone, w, c.id);
    await openNeedsCorrection(phone);
    await expect(list).toHaveCount(1);
    await expect(list).toContainText("Still to send: Owner's ID card · Already sent again: Tax card");
    await expect(list).toContainText('The ID card has expired');
    expect(await livePages([...sent.ID_CARD!, ...sent.TAX_CARD!]), 'only the tax card he sent again was replaced').toEqual(sent.ID_CARD);

    // The tax card goes through on its own.
    await approve(manager, tax, 'Send on to Accountant?', 'Approve and send on');
    await approve(await pageAs(browser, w, 'ACC1', 'desktop'), tax, 'Put the new pages on file?', 'Approve and put on file');
    expect(await onFile(c.id, 'TAX_CARD')).toEqual((await sentPages(tax)).TAX_CARD);
    await openNeedsCorrection(phone);
    await expect(list).toHaveCount(1);

    // Corrected from the list: the form holds the ID card alone.
    await openPaperForm(phone, c.id, `?returned=${both}`);
    await expect(filledSlots(paperOnForm(phone, 'ID_CARD'))).toHaveCount(1);
    await expect(paperOnForm(phone, 'TAX_CARD').getByRole('checkbox')).not.toBeChecked();
    await retakePage(phone, 'ID_CARD', 1);
    await sendPapers(phone, w, c.id);
    await openNeedsCorrection(phone);
    await expect(list).toHaveCount(0);
    expect(await livePages(sent.ID_CARD!), 'its first page was replaced').toEqual([]);
  });

  test('what he took survives a reload; a photo that did not go up holds Submit; Clear keeps another paper’s photo', async ({ browser }) => {
    test.setTimeout(300_000);
    const c = w.customer('KEEP');
    const phone = await pageAs(browser, w, 'SA', 'phone360');
    const restored = phone.getByText(/^Restored 1 page you had added on this phone/);
    const idCard = paperOnForm(phone, 'ID_CARD');

    // The tab goes while he has a photo on the form: it is there again.
    await openPaperForm(phone, c.id);
    await takePaper(phone, 'ID_CARD', 1);
    await phone.reload();
    await expect(restored).toBeVisible();
    await expect(filledSlots(idCard)).toHaveCount(1);

    // The next page does not go up. The paper cannot be sent one page short without his word.
    await takePageWithoutSignal(phone, 'ID_CARD');
    await expect(submitPapers(phone)).toBeDisabled();
    await expectNoSideScroll(phone);
    await idCard.getByRole('button', { name: 'Leave it out', exact: true }).click();
    const id = await sendPapers(phone, w, c.id);
    const { ID_CARD } = await sentPages(id);
    expect(ID_CARD).toHaveLength(1);

    // Sent back. On its form he takes a page of another paper, then gives up the ID card.
    await sendBack(await pageAs(browser, w, 'M1', 'desktop'), id, 'salesman', 'The card on file is still good');
    await openPaperForm(phone, c.id, `?returned=${id}`);
    await takePaper(phone, 'VAT_CERT', 1);
    await phone.getByRole('button', { name: 'Nothing to send again — clear this' }).click();
    const ask = phone.getByRole('dialog', { name: 'Clear this renewed paper?' });
    await expect(ask).toContainText("Owner's ID card will not be sent again");
    await expect(ask).toContainText('Other photos that you have not sent yet stay on this phone.');
    await ask.getByRole('button', { name: 'Clear it', exact: true }).click();
    await phone.waitForURL((u) => u.pathname === `/customers/${c.id}/renew-papers` && u.search === '', { timeout: 60_000 });
    await expect(restored, 'the VAT certificate he took').toBeVisible();
    await expect(filledSlots(paperOnForm(phone, 'VAT_CERT'))).toHaveCount(1);
    await expect(idCard.getByRole('checkbox')).not.toBeChecked();
    expect(await livePages(ID_CARD!), 'the page of the cleared one is removed').toEqual([]);

    const vat = await sendPapers(phone, w, c.id);
    expect(Object.keys(await sentPages(vat))).toEqual(['VAT_CERT']);
    await openNeedsCorrection(phone);
    await expect(phone.getByRole('listitem').filter({ hasText: c.legalName }), 'cleared').toHaveCount(0);
  });

  test('no answer, though it arrived: a page he adds then is told, not offered as the whole paper', async ({ browser }) => {
    test.setTimeout(300_000);
    const c = w.customer('LOST');
    const phone = await pageAs(browser, w, 'SA', 'phone360');
    const vat = paperOnForm(phone, 'VAT_CERT');
    await openPaperForm(phone, c.id);
    await takePaper(phone, 'VAT_CERT', 2);
    const lost = await loseFirstReply(phone, '/api/forms/paper-renewal');
    await submitPapers(phone).click();
    await expect(phone.getByText(UNCONFIRMED_MESSAGE)).toBeVisible({ timeout: 60_000 });
    expect(lost, 'the server did it').toMatchObject({ status: 200, error: null });
    const { id } = await db.customerEdit.findFirstOrThrow({ where: { customerId: c.id }, select: { id: true } });
    w.adopt.edit(id);

    // A page was missing: he takes it, and one of another paper. Neither is in the request.
    await takePaper(phone, 'VAT_CERT', 1);
    await takePaper(phone, 'TAX_CARD', 1);
    await submitPapers(phone).click();
    await expect(phone.getByText(/Anything you added or changed since was NOT sent\./)).toBeVisible({ timeout: 60_000 });
    await approve(await pageAs(browser, w, 'M1', 'desktop'), id, 'Send on to Accountant?', 'Approve and send on');
    await approve(await pageAs(browser, w, 'ACC1', 'desktop'), id, 'Put the new pages on file?', 'Approve and put on file');
    const filed = await onFile(c.id, 'VAT_CERT');
    expect(filed).toHaveLength(2);

    // Alone, the third page would take the place of the two on file.
    await openPaperForm(phone, c.id);
    await expect(phone.getByText(/^Not sent, and not in the form: 1 page of VAT registration certificate\. /)).toBeVisible();
    await expect(phone.getByText(/^Restored 1 page you had added on this phone/), 'the tax card').toBeVisible();
    await expect(vat.getByRole('checkbox')).not.toBeChecked();
    await expect(filledSlots(paperOnForm(phone, 'TAX_CARD'))).toHaveCount(1);
    await expectNoSideScroll(phone);
    const tax = await sendPapers(phone, w, c.id);
    expect(Object.keys(await sentPages(tax))).toEqual(['TAX_CARD']);
    expect(await onFile(c.id, 'VAT_CERT')).toEqual(filed);
  });

  test('no answer, though it arrived, and it comes back: the papers are as he left them after that Submit', async ({ browser }) => {
    test.setTimeout(300_000);
    const c = w.customer('AGAIN');
    const phone = await pageAs(browser, w, 'SA', 'phone360');
    await openPaperForm(phone, c.id);
    await takePaper(phone, 'ID_CARD', 1);
    await takePaper(phone, 'TAX_CARD', 1);
    const first = await sendPapers(phone, w, c.id);
    const manager = await pageAs(browser, w, 'M1', 'desktop');
    await sendBack(manager, first, 'salesman', 'Both are blurred');

    // He adds a page to one paper and takes the other again. It arrives, and he cannot know.
    await openPaperForm(phone, c.id, `?returned=${first}`);
    await takePaper(phone, 'ID_CARD', 1);
    await retakePage(phone, 'TAX_CARD', 1);
    const lost = await loseFirstReply(phone, '/api/forms/paper-renewal');
    await submitPapers(phone).click();
    await expect(phone.getByText(UNCONFIRMED_MESSAGE)).toBeVisible({ timeout: 60_000 });
    expect(lost, 'the server did it').toMatchObject({ status: 200, error: null });
    const { id: second } = await db.customerEdit.findFirstOrThrow({
      where: { customerId: c.id, state: 'SUBMITTED' },
      select: { id: true },
    });
    w.adopt.edit(second);

    // He goes on where he stands: the page he added was the wrong one, and the other is blurred again.
    await removePage(phone, 'ID_CARD', 2);
    await retakePage(phone, 'TAX_CARD', 1);
    await sendBack(manager, second, 'salesman', 'The second page is not his');

    await openPaperForm(phone, c.id, `?returned=${second}`);
    await expect(
      phone.getByText(/^Restored 1 page you had added on this phone .*\. 2 pages you sent are not in the form: you removed or retook them on this phone\. /)
    ).toBeVisible();
    await expect(filledSlots(paperOnForm(phone, 'ID_CARD'))).toHaveCount(1);
    await expect(filledSlots(paperOnForm(phone, 'TAX_CARD'))).toHaveCount(1);
    await expectNoSideScroll(phone);
    const third = await sendPapers(phone, w, c.id);
    const [one, two, three] = await Promise.all([first, second, third].map(sentPages));
    expect(three!.ID_CARD, 'the page he sent first, alone').toEqual(one!.ID_CARD);
    expect(three!.TAX_CARD).toHaveLength(1);
    expect([...one!.TAX_CARD!, ...two!.TAX_CARD!], 'the last photo he took').not.toContain(three!.TAX_CARD![0]);
  });

  test('a Manager’s own goes straight to the Accountant, and he can clear it when it comes back', async ({ browser }) => {
    test.setTimeout(240_000);
    const c = w.customer('GAP');
    const phone = await pageAs(browser, w, 'SA', 'phone360');
    await phone.goto(`/customers/${c.id}/renew-papers`);
    await expect(phone.getByText('Complete the customer’s details first.').or(phone.getByText("Complete the customer's details first."))).toBeVisible();
    await expect(submitPapers(phone), 'the salesman completes the details first').toHaveCount(0);

    const manager = await pageAs(browser, w, 'M1', 'desktop');
    await openPaperForm(manager, c.id);
    await expect(manager.getByText('It goes straight to the Accountant.')).toBeVisible();
    await takePaper(manager, 'VAT_CERT', 1);
    const id = await sendPapers(manager, w, c.id);
    expect(await requestNow(id)).toMatchObject({ state: 'SUBMITTED', pendingRole: 'ACCOUNTANT' });
    // Nobody approves his own: the page says so, and the server refuses him if he tries.
    await manager.goto(`/approvals/${id}`);
    await expect(manager.getByText(/waiting at the Accountant step, which you cannot decide/)).toBeVisible();
    await manager.getByRole('button', { name: '✓ Approve', exact: true }).click();
    await manager.getByRole('dialog').getByRole('button', { name: 'Approve and put on file', exact: true }).click();
    await expect(manager.getByRole('main').getByRole('alert')).toBeVisible({ timeout: 60_000 });
    expect(await requestNow(id)).toMatchObject({ state: 'SUBMITTED', pendingRole: 'ACCOUNTANT' });
    expect(await onFile(c.id, 'VAT_CERT'), 'nothing went on file').toEqual([]);

    await sendBack(await pageAs(browser, w, 'ACC1', 'desktop'), id, 'Manager', 'This is last year’s certificate');
    await openPaperForm(manager, c.id, `?returned=${id}`);
    await expect(manager.getByText('This is last year’s certificate')).toBeVisible();
    const { VAT_CERT } = await sentPages(id);
    expect(await livePages(VAT_CERT!)).toEqual(VAT_CERT);
    await manager.getByRole('button', { name: 'Nothing to send again — clear this' }).click();
    const ask = manager.getByRole('dialog', { name: 'Clear this renewed paper?' });
    await ask.getByRole('button', { name: /clear/i }).click();
    await manager.waitForURL((u) => u.pathname === `/customers/${c.id}`, { timeout: 60_000 });
    expect(await livePages(VAT_CERT!), 'its photo is removed').toEqual([]);
    await openPage(manager, `/customers/${c.id}`, c.legalName);
    await expect(manager.getByText(/sent back/)).toHaveCount(0);
  });

  test('nobody else sends one, and never for a cash customer', async ({ browser }) => {
    const credit = w.customer('PAP');
    for (const key of ['STW', 'ACC1', 'VW']) {
      const page = await pageAs(browser, w, key, 'desktop');
      await openPage(page, `/customers/${credit.id}`, credit.legalName);
      await expect(page.getByRole('link', { name: 'Renew credit papers' }), key).toHaveCount(0);
      await page.goto(`/customers/${credit.id}/renew-papers`);
      await expect(page, `${key} is sent to the customer's page`).toHaveURL(new RegExp(`/customers/${credit.id}$`));
      await expect(submitPapers(page), key).toHaveCount(0);
    }
    const otherRoute = await pageAs(browser, w, 'SB', 'phone');
    await openPage(otherRoute, `/customers/${credit.id}/renew-papers`, '404');
    await expect(submitPapers(otherRoute)).toHaveCount(0);

    const cash = w.customer('CASH');
    for (const key of ['SA', 'M1']) {
      const page = await pageAs(browser, w, key, 'desktop');
      await openPage(page, `/customers/${cash.id}`, cash.legalName);
      await expect(page.getByRole('link', { name: 'Renew credit papers' }), key).toHaveCount(0);
      await page.goto(`/customers/${cash.id}/renew-papers`);
      await expect(page, `${key} is sent to the customer's page`).toHaveURL(new RegExp(`/customers/${cash.id}$`));
    }
  });
});
