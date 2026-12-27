# Records of processing activities

**Status: DRAFT — prepared by engineering, not yet reviewed by counsel or signed by the controller.**
Created 2026-09-14 to close blocker B6 of `qa/reports/ENTERPRISE-READINESS-ASSESSMENT.md`.

## What this is, and what it is not

The assessment asked for "a one-page Data Residency & Processor Register". A register answers *where* data sits. It cannot answer *why we hold it, on what basis, who else sees it, for how long, and whether we may lawfully send it abroad* — and those are the questions this deployment is actually exposed on. So the artefact is split:

| Document | Answers | Who owns it |
|---|---|---|
| **This file** | What processing happens, for what purpose, on whose data, who receives it | Owner + counsel |
| [`DATA-RESIDENCY-REGISTER.md`](DATA-RESIDENCY-REGISTER.md) | Which third parties hold the data and in which country | Owner |
| [`DATA-RETENTION-SCHEDULE.md`](DATA-RETENTION-SCHEDULE.md) | How long each category is kept and what enforces that | Engineering, owner signs |
| [`PDPL-ASSESSMENT.md`](PDPL-ASSESSMENT.md) | The open legal questions, with the engineering facts each one needs | Counsel |
| [`PII-INVENTORY.md`](PII-INVENTORY.md) | Which database column holds whose personal data (generated, CI-checked) | Engineering |

Everything below marked **[OWNER]** is a blank the repository cannot fill. Leaving them blank is the honest state; filling them with plausible text would make this document worse than useless.

## The controller and the systems

- **Controller:** National Mineral Water Company SAOG ("NMWC"), Oman. *(`docs/PROJECT-DESCRIPTION.md`)*
- **System:** NMWC Unified CRM — the customer master for the bottled-water distribution business, feeding the Temix ERP.
- **Scale:** ~20,100 customer branches across ~3,300 customers; ~106 employee accounts.
- **[OWNER] Contracting party per vendor.** Every vendor account in use (Vercel, Neon, Cloudflare, GitHub, Sentry) appears to be held by an individual rather than by NMWC SAOG. A processor record is only meaningful if the controller is a party to the contract. State, per vendor, who holds the account of record and whether it is being transferred to the company. Until this is answered, no row in the residency register can cite a controller-to-processor contract.
- **[OWNER] Human access list.** Who holds production credentials today (Vercel, Neon, Cloudflare, GitHub, Sentry, the owner database URL), and under what instrument external contributors are bound.

## Data subjects

Three populations, not one. The third is routinely forgotten.

1. **Customer-side contacts** — the named contact person at each shop and the phone numbers that in practice are that person's mobile. ~20,100 branch records.
2. **Employees** — ~106 salesmen, managers and administrators. The system records not only their identity and credentials but their *activity*: every action with a timestamp (what he does in Qareen is recorded on the sales dashboard, not here: A8), and — for anything done through the application — the source IP and device string with it (`AuditLog`), where they were standing when they photographed a shop (`Attachment.capturedLat/Lng`), where a salesman who agreed was each time he opened Qareen on a working day (A8; kept on the sales dashboard, not here), and whether they met each approval deadline (`CustomerEdit.slaBreachedAt`, `escalationLevel`). That is employee monitoring, and it should be named as such rather than described as an audit trail.
3. **Bystanders** — shopfront and signboard photographs are taken in public by salesmen on phones. They routinely include passers-by and vehicle number plates. These people have no relationship with NMWC, were not informed, and are not searchable — so in practice their images can be neither found nor removed on request.

**[OWNER]** Were employees told what this system records about them? Were customers told their data is held in this CRM and transferred to a US-hosted database?

## Processing activities

Retention periods are the ones the system actually enforces — see `DATA-RETENTION-SCHEDULE.md`. "Lawful basis" is deliberately left for counsel: an engineer asserting a basis is the single most common way a document like this becomes misleading.

### A1 — Maintain the customer master

| | |
|---|---|
| **Purpose** | Hold an accurate record of every customer and branch NMWC delivers to: identity, location, contact, commercial terms. |
| **Personal data** | Contact person and role; primary and alternate phone; premises address, area description and GPS to six decimals; free-text notes. Entity-level and personal only for sole establishments: legal name, CR number, credit limit and payment terms. Since owner decisions 2026-10-11, the customer's e-mail address, for a credit customer only (`Customer.email`, captured on the new-customer request as `EditCustomerDraft.email`; not exported, see A5). Since owner decision 2026-12-26, also entity-level: the days on which RoutePro plans a visit to a shop, or that it is parked there as closed (`BranchPlan`), beside the CRM's own visit day. |
| **Subjects** | Customer contacts; customer entities. |
| **Source** | Migrated from RoutePro and the Temix ERP at go-live; thereafter field capture by salesmen and Steward-run spreadsheet imports. RoutePro's plan of visits comes from the NMWC sales dashboard (P10) once every morning, as codes and days, once Qareen (A8) is switched on. |
| **Recipients** | NMWC staff, scoped by region and role (`lib/permissions.ts`, `lib/access.ts`). Exported to the Temix ERP as a workbook (A5). |
| **Retention** | Indefinite while the customer is active; soft-deleted on archive with no purge today. Since the history foundation (gap 6, `docs/HISTORY.md`) the record's dated history — route, region, visit day, status, terms, codes and counts over time, and the NAMES of personal fields that changed (never their values) — is kept for ever, append-only at the database. RoutePro's plan of visits has no history: the next plan replaces it. |
| **Lawful basis** | **[COUNSEL]** |

### A2 — Change requests and multi-step approval

| | |
|---|---|
| **Purpose** | Control who may change a customer record, and record who approved a credit limit or payment terms. |
| **Personal data** | Before/after snapshots of every field in A1 (`CustomerEdit.fieldChanges`, and a second copy in `AuditLog.before/after`), and, since 2026-09-29, for a field the salesman kept over a value changed after his form opened, that newer value (`overrodeLive`, auditor recheck F06); the approver's identity, role, decision, reason and timing; and, for a GPS point the salesman typed in by hand, the salesman's own free-text reason (since 2026-09-25, item 41), which may name people — kept in `CustomerEdit.fieldChanges` and, once an update is approved, copied into that `APPROVE` row's `AuditLog.after`. |
| **Subjects** | Customer contacts; employees (as approvers and submitters, and as the authors of a manual-GPS reason). |
| **Recipients** | NMWC staff in the approval chain. Since 2026-10-05 (F1) the region's Accountant is also told of every salesman request, for information (`REQUEST_FYI`, in-app: the customer's legal name and code, as every notification). Since owner decisions 2026-12-19, when a renewed credit paper goes on file every Data Steward and the Managers of the request's region get an inbox note as well: the customer's legal name and code, and which of the four papers it was; that note is never e-mailed. When notification e-mail is on (`NOTIFY_EMAIL_ENABLED=on`), approvers in the allowlisted roles (Manager, Supervisor, Accountant, Finance Manager and, since owner decision 6 of 2026-10-07, the GM for work waiting on him — never a Steward, a Viewer or a salesman) are also e-mailed through **Google (Gmail, P9)** to their own mailboxes: counts, request kinds and links only, no customer data (`lib/email/digest.ts`). Since the same decision, a late request (SLA escalation) is also e-mailed to the people the escalation tells — the request's region Managers, the Finance Manager or the GM, by step — re-checked at send time; the sweep's in-app copy for visibility only (a late GM step's Managers) is not e-mailed. Copies stay in the sending mailbox's Sent folder and in each recipient's mailbox. |
| **Retention** | Indefinite. `AuditLog` and `EditApproval` are **append-only at the database** (migrations `20260914150000`, `20260914160000`) and cannot be edited or deleted by any application credential. |
| **Lawful basis** | **[COUNSEL]** — and specifically whether the evidential purpose justifies retaining customer identifiers in a ledger that cannot be edited. See `PDPL-ASSESSMENT.md` Q4. |

### A3 — Photographic evidence of premises and documents

| | |
|---|---|
| **Purpose** | Prove a branch exists at the recorded location; hold the commercial-registration, credit-guarantee and (since owner decisions 2026-10-11) credit-application documents behind a credit decision. |
| **Personal data** | Images of shopfronts, signboards, CR documents and guarantees; since owner decisions 2026-10-11, for a credit customer, the owner's ID card (a government identity document: name, photograph, ID number), the membership certificate, the VAT registration certificate, the tax card and the customer's signed and stamped credit application (names, designations and signatures of the customer's signatories); since owner decisions 2026-12-19 the first four are also renewed for an existing credit customer, by the salesman of his route or a Manager of his region; the capturing employee's identity, timestamp and device GPS; bystanders visible in the frame. Who opened each image and when: every view the proxy serves writes an `AuditLog` row, action `PHOTO_VIEW` — the viewer, the photo, ids only, with source IP and device (data audit 2026-10-10 gap 2). A CR, guarantee or credit document is not served when that row cannot be written (owner decisions 2026-10-11). A row means the server allowed the view and began to serve it, not that every display reached the server: a CR, guarantee or credit document is sent `no-store`, so the browser asks for it again on each page load that shows it; a shop, signboard or free photo is kept by the browser for an hour (`private, max-age=3600, immutable`), so showing it again from that browser within the hour writes no row — expect about one row per viewer, per photo, per browser, per hour. A `HEAD` request (Next.js answers it with the same handler) and a view that then fails to load from R2 (502) write a row too, on purpose: a row too many is preferred to a view missed (owner decisions 2026-10-11). How photos are cached is an open owner decision; when it changes, this paragraph changes with it. Since owner decisions 2026-10-11 (part C), every image of a customer also appears on its printouts — the credit application and the customer form — which staff print or save as PDF; those copies leave the system (DATA-RESIDENCY-REGISTER, owner action 4b), and each print is an `AuditLog` row, action `PRINT`, ids only. Under a page of a renewed credit paper the customer form also prints the day it was renewed and the names of the employees who added and approved it. |
| **Subjects** | Customer entities; employees; bystanders. |
| **Recipients** | NMWC staff, scope-checked per image; the image bytes are served through an authenticated proxy, never a public URL. The `PHOTO_VIEW` rows are shown to the Data Steward only (`lib/audit-scope.ts`). |
| **Storage** | Cloudflare R2 bucket `nmwc-photos`. **Not covered by the database backup** — see `docs/OPERATIONS.md` §6. |
| **Retention** | Indefinite while attached; 30 days after it is removed or replaced, then the file and its row are deleted for good (`app/api/cron/photo-gc/route.ts`, nightly; owner decision 2026-12-19). The pages of a renewed credit paper that was sent back and not sent again: 30 days after the day it was sent back, the same way. Not covered: files that lost their row before 2026-09-14, and the photographs of a new customer that is never finished or that were taken and never sent: see `DATA-RETENTION-SCHEDULE.md`. |
| **Lawful basis** | **[COUNSEL]** — including the bystander question. |

### A4 — Workforce administration and monitoring

| | |
|---|---|
| **Purpose** | Authenticate staff, enforce role and region scoping, and evidence who did what. |
| **Personal data** | Username (the route code for salesmen), full name, e-mail, phone, bcrypt password hash and the last five previous hashes, last-login time, every audited action — with source IP and user-agent for anything done through the application, and since gap 2 of the data audit (2026-10-10) every photo or document the person opened (`PHOTO_VIEW`, A3), and since owner decisions 2026-10-11 every printout the person printed (`PRINT`) — SLA timings and escalation counts, and device GPS attached to each photo. Since 2026-10-05 (F1) the work e-mail address is also **used**: notification e-mail goes to it, and each notification row records whether and when it was e-mailed (`Notification.emailStatus`, `emailedAt`) — kept with the row (90 days once read, 180 unread). The Steward sets or clears an address on `/users`; the audit row names the field, never the value. Since part C of the history foundation (gap 23, `docs/HISTORY.md` §10) `AuthEvent` also keeps every session cut-off of an account (who caused it and why) and failed sign-ins the audit log cannot hold — names no account has, throttle refusals, a retired route sign-in name — with source IP and device, the typed name only as a keyed fingerprint. Every approval decision row records the decider's own role, why he could decide and the regions the request covered (gap 11). |
| **Subjects** | Employees. |
| **Recipients** | Stewards and managers within scope, except the `PHOTO_VIEW` rows (A3), which are shown to the Data Steward only — never to a Manager, even for his own regions' staff (`lib/audit-scope.ts`, owner decisions 2026-10-11). The employee's e-mail address is also disclosed to **Google (Gmail, P9)** as the recipient of each notification e-mail, and the message lands in whatever provider runs that mailbox (DATA-RESIDENCY-REGISTER.md). The insights dashboard (`/dashboard`, 2026-10-05) also shows route-level counts of approved field activity — to a Manager for his regions and to the Viewer and the Steward organisation-wide. Every per-route figure — bars, rankings, gaps and the route filter — is labelled by the route code, and a route code is its salesman's username (`lib/compliance/pii-classification.ts`, `Route.code`), so those figures identify that salesman's work. No name or other person field is shown. Since Qareen (A8) a salesman's account id, sign-in name, full name, role and route code also go to the NMWC sales dashboard (P10) each time he opens it, once the owner has switched it on. Then they also go once every morning, for every salesman's account, whether he uses Qareen or not, with whether the account is switched on (the morning check, 2026-12-26). |
| **Retention** | Accounts are disabled, never deleted — seven `ON DELETE RESTRICT` foreign keys make deletion impossible without first removing the append-only ledger. Since the history foundation (gap 6, `docs/HISTORY.md`) each account's username, role, active flag, supervisor, route and regions over time — and who changed them, and why — are kept for ever in `UserHistory` and `RouteOwnerHistory` (append-only at the database); the full name, e-mail and phone are recorded there by field name only. Every history row also names the actor who caused it (`actorId`). `AuthEvent` is kept for ever too, append-only (DATA-RETENTION-SCHEDULE.md). |
| **Lawful basis** | **[COUNSEL]** — employment-context processing and monitoring. |

### A5 — Export to the Temix ERP and to spreadsheets

| | |
|---|---|
| **Purpose** | Load approved customers into the ERP; give managers a working copy of their region's master. |
| **Personal data** | The full A1 set, as an `.xlsx` workbook. The field-update report additionally embeds each branch's coordinates as a clickable Google Maps link. |
| **Recipients** | **Temix** (the ERP) — a recipient of the entire customer master, by design, on a recurring basis. **[OWNER]** State where Temix runs, who operates it, and under what agreement. The workbook is carried between systems by a Steward, so a copy also exists on that person's device. |
| **Retention** | The CRM keeps a record of every export (`ExportJob`, append-only, with its `AuditLog` `EXPORT` row): who, when, the filters and role scope, which customers it held (ids), the file name and the SHA-256 of the exact bytes — never the file itself (gap 14, `docs/HISTORY.md` §9), so a copy found outside can be matched to its export. Copies outside the system are uncontrolled. |
| **Lawful basis** | **[COUNSEL]** |

### A6 — Operating the service

| | |
|---|---|
| **Purpose** | Run, monitor, back up and support the application. |
| **Personal data** | Error telemetry (scrubbed of phone numbers and e-mail addresses before it leaves the process — `lib/scrub.ts`, applied in all three Sentry runtimes); application logs; login rate-limit state keyed on username and source IP; a nightly encrypted dump of the entire database. |
| **Recipients** | Vercel, Neon, Cloudflare, GitHub, Sentry — see `DATA-RESIDENCY-REGISTER.md`. |
| **Retention** | Rate-limit rows 1 day; dumps 30 days; Sentry per its own org setting **[OWNER]**; Vercel logs 30 days with Observability Plus since the Pro upgrade on 2026-09-27 (request paths, including search terms, are not scrubbed: DATA-RETENTION-SCHEDULE.md). Since the watch-and-prove branch (gap 25) every clean-up the application runs keeps a summary of each batch it deletes (`PurgeSummary`: table, rule, count, date range, counts by category — never a key, a name or text), kept for ever; the periods did not change. |
| **Lawful basis** | **[COUNSEL]** |

**The rows the ledger cannot attribute to a device.** Ten maintenance scripts write
`AuditLog` directly: the bulk credential reset, the go-live account bootstrap, the
least-privilege role probe (whose insert is rolled back and is not an audit record at
all), and six
go-live corrections that each write a STARTING row before their first chunk and a
COMPLETED row after their last, so an interrupted run is visible as a STARTING with no
COMPLETED beside it — the Temix requeue (`scripts/ops/requeue-untracked.ts`), the
credit-limit zeroing (`scripts/ops/zero-credit-limits.ts`), the quarantined
visit-day apply (`scripts/ops/apply-quarantined-visit-days.ts`), the CR-norm
recompute (`scripts/ops/recompute-cr-norm.ts`, item 16), the completeness
rescore (`scripts/ops/rescore-completeness.ts`, auditor recheck F21) and the
visit-day sheet load (`scripts/ops/visitdays-from-sheets.ts`); and the customer-status
drift fix (`scripts/ops/customer-status-drift.ts`, owner decision 7, 2026-10-07), which
writes one `CLOSE` or `REACTIVATE` row on each customer it moves, in that customer's own
transaction. Three more — the synthetic-data wipe, its clean-up and the branch flatten —
wrote rows of the same class until the owner removed them from the repository on
2026-10-11 (data audit 2026-10-10; git history keeps them), so rows of this class from
them can already be in the ledger. An operator runs
these by hand against the database rather than through the application, so there is
no request to read an address or a device string from. On those rows `ip` and
`userAgent` are null **by construction, not by omission**, and a reader of the ledger
should not read a blank there as a gap in the record. Each such row still names a
real accountable person in `actorId` and carries a `reason` describing what was run.
Every other row is written by a single function, `writeAudit()` in `lib/audit.ts`,
which always populates both columns; a lint rule in `eslint.config.mjs` and
`tests/unit/audit-guard.test.ts` are what keep that true as the code changes.

Two scheduled jobs write through that function with both columns blank on purpose, for
there is no person at a device: the SLA escalation (`app/api/cron/sla-escalate`), and the
nightly photo clean-up when it removes the pages of a renewed credit paper that was sent
back and not sent again (`lib/photo-gc-returned.ts`, owner decision 2026-12-19). Such a
row names the sender of the request in `actorId`, who did nothing: its `reason` begins
with `system:`.

### A7 — Integrity monitoring and ledger sealing

| | |
|---|---|
| **Purpose** | Watch the data and the record-keeping every night, and make the history and the ledgers tamper-evident: named checks of the data's rules and of the protection, and a daily seal of every append-only ledger (data audit gaps 28 and 29; `docs/OPERATIONS.md` §5k). |
| **Personal data** | Record ids only: the checks' results hold counts and at most ten sample ids per check (customer, shop, user, route or history row ids), never a name, phone, CR number or code. The seals hold key ranges, counts and SHA-256 digests of the ledger rows — no row content. The checks READ the ledgers, the history and the master tables they test. |
| **Recipients** | The Data Steward, in the app (one alert a day while something fails, titles and counts; `/status/integrity`, where sample ids are shown as links). The operators' alert channel (`ALERT_WEBHOOK_URL`): counts only. Cloudflare R2: the seals' bodies (no personal data). |
| **Retention** | Results and seals indefinitely, append-only (DATA-RETENTION-SCHEDULE.md); the R2 copies indefinitely. |
| **Lawful basis** | **[COUNSEL]** |

**Dated note, 2026-11-11 — the go-live clean start (owner decision of 2026-11-11).** Once,
before the pilot, the test period's customer data, requests, imports, exports,
notifications, saved filters, logs, history, integrity results and seals are removed from
production in one approved transaction, and the test photos at least 7 days later
(`docs/OPERATIONS.md` §5m; DATA-RETENTION-SCHEDULE.md, the note of the same date). The
records of every activity above begin again at the reset; accounts, routes and regions
are kept unchanged. The evidence: the AuditLog row `cleanstart-<run>` in the CRM (it also
dates the reset), the GitHub runs and their approvals, the encrypted reports and the
archived old seals under `cleanstart/<run>/` in the backups bucket, and the owner's
private operations log. Until the pre-reset backups expire (30 days) and Neon's history
ages out (7 days), the test period remains recoverable there; that is the intended way
back.

### A8 — Qareen, the salesman's companion

| | |
|---|---|
| **Purpose** | Show a salesman his day on the phone he already uses: how he stands this month, today's plan, what to collect and win back, a selling tip, the shops near him; show him which of his own customers' records lack something, so that he can complete them while he is there; and answer his questions about his own figures. |
| **Personal data** | *Leaves the CRM:* what P10's row in `DATA-RESIDENCY-REGISTER.md` lists: who is asking, what he types, the note he closes and, once he pressed "Use my location", where his phone is each time he opens the screen on a working day between 06:00 and 20:00, also when he comes back from the chat, and whenever he presses the button; and once every morning the list of all salesmen's accounts. *Comes back and is only shown:* his sales, target and rank; his customers' names, usual orders and overdue amounts; the names, places and percentages of target of the salesmen in his class; names and places of shops that are not customers. *Comes back and is looked up here, never shown:* the codes of the shops of his plan and of his own customers near him. The codes on his cards are looked up too, so that the name of his own customer opens him in the CRM. From the CRM's own records he then sees the name and code of those on his route whose record lacks something, and what it lacks. *Kept by the CRM:* nothing of this: no table and no cache (RoutePro's plan of visits, which comes over the same connection, is about shops and stands in A1). The audit log says that he agreed to share his location and when, and when that ended (owner, 2026-12-23), never where he was. Two cookies on his own device remember his language, and that he pressed "Use my location" (his account id, never a place; deleted when the browser or the phone refuses the location). One question that was not taken after he had left the chat, or that the chat had closed over, waits in the memory of the open page, for his account only, until the chat has a box for him again, he signs out, or the page is closed. One log line per call holds the operation, the result, the time it took and the engine's reference, never a name or a word. When the look-up of his customers gives no answer, one line says how many were asked for, how long it took and which of two reasons it was. |
| **Subjects** | Employees (the salesman; his colleagues in the class list; every salesman with an account, in the morning's list); customer entities; shops that are not customers. |
| **Source** | The sales dashboard's own data; for the customers whose records lack something, the CRM's own (A1). The CRM adds who is asking, what he types or taps and, once he agreed, where his phone is. |
| **Recipients** | In the CRM, the salesman alone: no Manager, Data Steward or other role sees his page, his chat or his positions. Outside it, the **NMWC sales dashboard (P10)**, hosted by Railway, where the BI team can read what he wrote and where he was; and, for the chat, that dashboard's **AI provider (P11)**: Anthropic, United States. If he lets his phone's browser translate a Qareen page, what stands on it goes to the company that makes the browser as well; the owner decided on 2026-12-24 not to stop it (P10). |
| **What he is told** | On the chat screen: that it is the company's AI helper, that everything he writes is saved and that the BI team can read it. Beside the location button and under every list: that his positions are kept for 90 days and that BI can see them. **[OWNER]** **[COUNSEL]** whether that is enough (`PDPL-ASSESSMENT.md` Q3). |
| **Retention** | None here. On the dashboard, outside this system's control: his positions 90 days (owner decision, 2026-12-22); his words, his notes and the answers **[OWNER]** — the chat shows him the last 30 days (`DATA-RETENTION-SCHEDULE.md` gap 9). |
| **Lawful basis** | **[COUNSEL]** — processing at work, an employee's location, and an AI provider outside Oman. |

## Cross-border transfer

Every activity above is processed outside Oman. There is no in-country component. For A8 this is so on the CRM's side; where the sales dashboard runs is **[OWNER]** (P10). The destinations, and what the repository can and cannot say about each, are in `DATA-RESIDENCY-REGISTER.md`. Whether that transfer is lawful, and on what mechanism, is **[COUNSEL]** — question Q1 in `PDPL-ASSESSMENT.md`.

## Signature

This document is not effective until signed.

| Role | Name | Date | Signature |
|---|---|---|---|
| Controller representative (NMWC) | | | |
| Legal counsel | | | |
| System owner | | | |
