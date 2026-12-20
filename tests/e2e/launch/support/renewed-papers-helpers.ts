/**
 * Renewed credit papers (owner decisions 2026-12-19, lib/renewed-papers.ts) through
 * the screens: the sender's form (customers/[id]/renew-papers) and the approver's
 * page. For renewed-papers.spec.ts.
 */
import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { CREDIT_DOCUMENT_LABELS, type CreditDocumentKind } from '../../../../lib/credit-documents';
import { relayR2Puts } from './approvals-queue-helpers';
import { db } from './env';
import { uniquePng } from './media';
import { R2_HOST } from './salesman-phone-helpers';
import type { World } from './types';

/** One paper on the form, by its name. */
export function paperOnForm(page: Page, kind: CreditDocumentKind): Locator {
  return page.getByRole('region', { name: CREDIT_DOCUMENT_LABELS[kind], exact: true });
}

/** The pages of a paper that are up, one slot each. */
export const filledSlots = (paper: Locator) => paper.locator('label[aria-label="Retake photo"]');

const camera = () => ({ name: 'camera.png', mimeType: 'image/png', buffer: uniquePng() });

/** Opens a customer's form, as its sender. `query`: '?returned=<id>' for one sent back. */
export async function openPaperForm(page: Page, customerId: string, query = ''): Promise<void> {
  await relayR2Puts(page);
  await page.goto(`/customers/${customerId}/renew-papers${query}`);
  await expect(page.getByText(/ · Renew credit papers$/)).toBeVisible();
  // Nothing on it can be tapped until what the phone kept is back; a file box takes a file all the same.
  await expect(page.getByRole('checkbox', { name: /^Renew / }).first()).toBeEnabled();
}

/** Ticks Renew on a paper and takes `pages` new pages of it with the camera input. */
export async function takePaper(page: Page, kind: CreditDocumentKind, pages: number): Promise<void> {
  const paper = paperOnForm(page, kind);
  const renew = paper.getByRole('checkbox', { name: `Renew ${CREDIT_DOCUMENT_LABELS[kind]}`, exact: true });
  if (!(await renew.isChecked())) await renew.check();
  for (let i = 0; i < pages; i++) {
    const before = await filledSlots(paper).count();
    await paper.locator('input[type="file"]').last().setInputFiles(camera());
    await expect(filledSlots(paper), 'the page is uploaded').toHaveCount(before + 1, { timeout: 90_000 });
  }
}

/** Takes one more page of a paper while the storage cannot be reached: it stays red in its slot. */
export async function takePageWithoutSignal(page: Page, kind: CreditDocumentKind): Promise<void> {
  const drop = (route: Route) => route.abort('failed');
  await page.route(R2_HOST, drop);
  await paperOnForm(page, kind).locator('input[type="file"]').last().setInputFiles(camera());
  await expect(page.getByText(/^Not uploaded: a photo of /)).toBeVisible({ timeout: 90_000 });
  await page.unroute(R2_HOST, drop);
}

/** Takes page `n` (from 1) of a paper already on the form again. */
export async function retakePage(page: Page, kind: CreditDocumentKind, n: number): Promise<void> {
  const paper = paperOnForm(page, kind);
  const shown = () =>
    paper.locator('img').evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).getAttribute('src')));
  const before = await shown();
  await paper
    .locator('input[type="file"]')
    .nth(n - 1)
    .setInputFiles(camera());
  await expect.poll(shown, { timeout: 90_000, message: 'the page was taken again' }).not.toEqual(before);
}

/** Takes page `n` (from 1) of a paper off the form. He is asked first, as with every photo. */
export async function removePage(page: Page, kind: CreditDocumentKind, n: number): Promise<void> {
  const paper = paperOnForm(page, kind);
  const before = await filledSlots(paper).count();
  await paper.getByRole('button', { name: 'Remove photo', exact: true }).nth(n - 1).click();
  await paper.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(filledSlots(paper), 'the page is off the form').toHaveCount(before - 1);
}

export const submitPapers = (page: Page): Locator => page.getByRole('button', { name: /^Submit for approval/ });

/**
 * Submits the form and answers with the new request's id. It arrived when the page
 * has left for the customer and the request is in the database.
 */
export async function sendPapers(page: Page, world: World, customerId: string): Promise<string> {
  const before = new Set((await db.customerEdit.findMany({ where: { customerId }, select: { id: true } })).map((e) => e.id));
  await expect(submitPapers(page)).toBeEnabled({ timeout: 60_000 });
  await submitPapers(page).click();
  await page.waitForURL((u) => u.pathname === `/customers/${customerId}`, { timeout: 120_000 });
  const sent = (await db.customerEdit.findMany({ where: { customerId, state: 'SUBMITTED' }, select: { id: true } })).filter(
    (e) => !before.has(e.id)
  );
  expect(sent, 'one new request').toHaveLength(1);
  world.adopt.edit(sent[0]!.id);
  return sent[0]!.id;
}

/** The live pages of a kind on the customer's file, sorted. */
export async function onFile(customerId: string, kind: CreditDocumentKind): Promise<string[]> {
  const rows = await db.attachment.findMany({ where: { customerId, kind, deletedAt: null }, select: { id: true } });
  return rows.map((r) => r.id).sort();
}

/** The pages a request was sent with, by kind, sorted: what attachmentChanges says. */
export async function sentPages(editId: string): Promise<Partial<Record<CreditDocumentKind, string[]>>> {
  const { attachmentChanges } = await db.customerEdit.findUniqueOrThrow({
    where: { id: editId },
    select: { attachmentChanges: true },
  });
  const out: Partial<Record<CreditDocumentKind, string[]>> = {};
  for (const e of attachmentChanges as Array<{ kind: CreditDocumentKind; attachmentId: string }>) {
    (out[e.kind] ??= []).push(e.attachmentId);
  }
  for (const ids of Object.values(out)) ids.sort();
  return out;
}
