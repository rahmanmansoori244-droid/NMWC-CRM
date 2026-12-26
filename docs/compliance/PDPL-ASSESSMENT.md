# Oman PDPL — applicability questions and the facts counsel needs

**Status: NOT A LEGAL OPINION.** This was written by the engineer who built the system. It contains no legal conclusions and deliberately leaves every legal question open. Its purpose is to put the technical facts in front of counsel in the form the questions actually need, so that an opinion can be produced quickly and against accurate premises.

Created 2026-09-14 to close blocker B6 of `qa/reports/ENTERPRISE-READINESS-ASSESSMENT.md`, which recorded: *"whether Oman RD 6/2022 binds this dataset: Not Verified — the repo shows it was never asked."*

Read with [`RECORDS-OF-PROCESSING.md`](RECORDS-OF-PROCESSING.md) (what we do), [`DATA-RESIDENCY-REGISTER.md`](DATA-RESIDENCY-REGISTER.md) (where it goes), [`DATA-RETENTION-SCHEDULE.md`](DATA-RETENTION-SCHEDULE.md) (how long we keep it) and [`PII-INVENTORY.md`](PII-INVENTORY.md) (which column holds what).

---

## Q1 — Does the Personal Data Protection Law bind this processing, and is the cross-border transfer lawful?

**Facts.** The controller is an Omani company. The subjects are Omani customers and Omani employees. Every byte is processed outside Oman: application compute in `iad1` (US East), the database in Neon `us-east-1`, photographs and backups in two Cloudflare R2 buckets whose location is not recorded, error telemetry in a Sentry region determined by an environment variable, and a nightly copy of the whole database transiting a GitHub-hosted runner in an unknowable region. No in-country component exists. No transfer mechanism has been put in place, because no one asked whether one was needed.

**Since 2026-10-05 (F1).** Notification e-mail adds a destination when it is switched on (`NOTIFY_EMAIL_ENABLED=on`; off until the owner does): messages are sent through the owner's consumer Gmail account (DATA-RESIDENCY-REGISTER.md P9) to each approver's own mailbox. By design a message carries no customer data — counts, the kind of each request and links — so what crosses is employee data: the recipient's work e-mail address, and the fact and time that he was told of a number of requests.

**Since December 2026 (Qareen), once the owner switches it on.** The CRM server sends a salesman's identity, his chat words and, if he agrees, his phone's position to another NMWC system (DATA-RESIDENCY-REGISTER.md P10), which passes his questions and the figures needed to answer them to its AI provider (P11). Once every morning it also sends that system, not the AI provider, the list of all salesmen's accounts, those of men who do not use Qareen included (since 2026-12-26). What crosses is employee data, and whatever he writes about a customer.

**Needed from counsel.** Whether the law applies; if so, what mechanism legitimises the transfer to each destination; and whether any category here (employee monitoring data, credit information, identity documents) attracts a stricter rule. For the e-mail: whether the content rule (no customer data) is sufficient, and whether a consumer mailbox may be the sending processor at all (Q6).

**What turns on the answer.** If in-country or in-region processing is required, remediation is a full database and object-store migration. It is materially cheaper before the go-live data load than after — see "Timing" below.

## Q2 — Are the ~20,100 customer records personal data, and in what proportion?

**Facts.** `Customer` is modelled as a legal entity: legal name, commercial-registration number, credit limit, payment terms. The unambiguously personal fields are narrower — `contactPerson`, `contactRole`, `primaryPhone`, `altPhone`, the premises location, and free-text `notes`. But a sole establishment registered to a named individual is a very common form in Omani retail, and for those customers the legal name and CR number *are* the owner's personal data.

**The system cannot tell the two apart.** There is no legal-form field on `Customer`. Everything that depends on the distinction — how many data subjects exist, which records a subject-access request must return — is therefore unanswerable today.

**Needed from counsel and the owner.** Whether sole-establishment customers are in scope, and (from the Temix or commercial-registration data) what proportion of the master they represent. If the distinction matters, a `legalForm` field and a migration are a small change; the classification of the existing 3,300 customers is the real work.

## Q3 — What must employees and customers have been told?

**Facts.** The system records, per employee: every action with a timestamp, and — for anything done through the application — the source IP and browser string with it (the exception is a handful of maintenance scripts an operator runs directly against the database, where there is no request to read either from; see §A6 of `RECORDS-OF-PROCESSING.md`); the device GPS at each photograph; and whether each approval deadline was met, with an escalation counter. That is workforce monitoring, whatever it is called internally. Per customer: identity, location to six decimals, contact person and commercial terms, plus photographs of the premises. Bystanders appear in shopfront photographs, were not informed, and cannot be located or removed on request because the images are not indexed by the people in them.

**Qareen (2026-12)** adds three things: his chat is kept and read by NMWC's BI team; his position is kept for 90 days each time he opens the screen on a working day, once he agreed; and his name, place and percentage of his own target are shown to the salesmen of his class. The screen tells him the first two. Once he agreed, his position goes out by itself each time the day's page opens on a working day between 06:00 and 20:00 (owner, 2026-12-23); at any other hour only when he presses the button. The CRM records that he agreed and when, and when that ended. He can stop it only by never pressing the button, or by blocking the location for the whole CRM; a button for it is not wanted (owner, same day). Blocking ends his agreement when he next opens Qareen on a working day, and it also stops **Capture GPS**, a tool of his work. **Needed from counsel:** whether that notice is enough, what it must name, whether an employee's agreement to share his location counts when this is how he takes it back, and whether these hours are right.

**Needed from counsel.** Notice and, if applicable, consent requirements for each population, including the bystanders.

## Q4 — How is an erasure request satisfied against an append-only ledger?

This is the hardest question in the system and it was created deliberately.

**Facts.**
- Blocker B4 (closed 2026-09-14) made `AuditLog` and `EditApproval` append-only *at the database*. `UPDATE`, `DELETE` and `TRUNCATE` raise `insufficient_privilege` for every connection, including the owner's, unless a transaction first sets `nmwc.audit_maintenance = 'on'` **and** the session logged in as the table owner. The application credential (`nmwc_app`) cannot do this at all — not directly, and not through the `CustomerEdit` cascade.
- `AuditLog.before` / `.after` contain full field snapshots: legal name, CR number, both phone numbers, contact person, notes, address and GPS. The same values appear again in `CustomerEdit.fieldChanges`, and a third time in `ImportRow.raw`.
- Since 2026-09-25 (item 41, owner decision) an approved update whose GPS point the salesman typed in by hand also carries the salesman's free-text reason into `AuditLog.after`. It is employee-authored and may name people, and it is as immutable as the rest of the ledger.
- The application has **no hard delete** for a customer, branch or user. Archiving sets `deletedAt`. A user cannot be deleted at all: seven `ON DELETE RESTRICT` foreign keys pin the row, and the first of them points at the ledger.
- Since the history foundation (data audit gap 6, migration `20261013100100_history_foundation`, `docs/HISTORY.md`) a second append-only store keeps the dated history of every customer, shop, account, route and region, for ever, protected the same way. It was designed **not to widen this question**: it holds no customer personal value. Legal name, CR number, phones, contact person and role, e-mail, notes, address and GPS are recorded only as a field name ("crNumber changed, then, by import row 14"), never the value; the values it keeps are business ones (route, region, visit day, status, terms, codes, counts) and, for employees, username, role, supervisor, route and regions over time. A customer's erasure therefore needs nothing from the history beyond what the live record and the ledger already need; for a sole establishment its customer code, Temix code and credit terms stay in the history like any other business record (Q2).
- The lossless paths (migration `20261014100000_lossless_paths`, `docs/HISTORY.md` §9) add three more append-only stores, kept for ever. `AttachmentHistory` holds where a photo was and its image fingerprint, never the capture location. `ExportJob` holds which customers an export held (ids) and the filters it used — for the filtered list that includes the search term typed, which can be a name or a phone. `EditRevision` holds each round of a new-customer request with the name, CR number, phones, contact, e-mail, notes and shop details as **unkeyed SHA-256 fingerprints**: they say a value changed between rounds, but a value from a small space (an 8-digit phone, a short CR number) can be recovered by trying every candidate, so they are pseudonymised, not anonymous, and an erasure request reaches them too. The per-customer import audit rows and a direct write's applied list copy full values into `AuditLog`, as approvals always have. **[COUNSEL]** whether a keyed fingerprint (a destroyable key) is required instead.
- Part C (migration `20261015100000_authority_jobs_auth_events`, `docs/HISTORY.md` §10) adds two more append-only stores, kept for ever, and **no customer personal value in either**. `JobRunDay` holds counts and times of machine jobs. `AuthEvent` holds employees' sign-in events: the account, the source IP and device, and a typed sign-in name only as a **keyed** HMAC fingerprint (the key is derived from `AUTH_SECRET`; without it the name cannot be recovered even from a small space, and rotating the secret makes the old fingerprints unmatchable). A customer's erasure request does not reach them; an employee's reaches his events like the rest of the ledger.

**The consequence, stated plainly.** Pseudonymising a customer record does not make that person unidentifiable. Their name and phone number remain readable in the ledger, joined to the customer id. Only an owner-credential maintenance transaction can reach them, and doing so is exactly the tamper action the ledger exists to prevent.

**Notification e-mail (F1, 2026-10-05).** A sent notification e-mail cannot be erased by the system: a copy stays in the sending Gmail account's Sent folder and one in the recipient's mailbox (DATA-RETENTION-SCHEDULE.md gap 8). Neither copy names a customer — the message is built from the notification's kind and the request's id, never its title or body — so a customer's erasure request does not reach them; an employee's might (his address, and that he was e-mailed).

**Qareen (P10).** The CRM holds no copy of a salesman's words or of his positions, so there is nothing here to erase; a request has to be answered on the sales dashboard and, for his words, by its AI provider.

**Needed from counsel.** Whether the ledger may be retained despite an erasure request and on what footing; whether pseudonymising the live record while retaining the ledger is an acceptable response; and if the ledger must be edited, what record of that edit is required — noting that by construction it cannot be recorded inside the ledger itself.

**Deliberately not built yet.** An erasure script would encode the answers to all of the above — which fields to blank, which rows to leave, what tombstone values to write. Writing it before counsel rules would make an engineering guess into the company's de-facto policy the first time it ran. The mechanics are documented; the tool waits for the ruling.

## Q5 — Do backups defeat erasure, and is the usual exception available here?

**Facts.** A dump taken before an erasure still contains the data. Dumps are kept 30 days; Neon point-in-time recovery covers 7. Since 2026-09-14 each dump is written to its own timestamped key, so dumps are effectively write-once and are not selectively editable. **They are NOT yet encrypted at rest**: the workflow encrypts to the recipients in the `BACKUP_AGE_RECIPIENTS` repository variable, and that variable has not been created, so every dump currently in the bucket is plaintext (runbook §0 step 10).

**Needed from counsel.** Whether the standard formulation — erasure applied to live systems immediately, backups not selectively edited, the erasure re-applied if a backup is ever restored — is acceptable under Omani law, or whether something else is required.

## Q6 — Who is the controller's counterparty for each processor?

**Facts.** Every vendor account appears to be held by an individual rather than by NMWC SAOG. A processor relationship the controller is not a party to is not a processor relationship.

**Since 2026-10-05 (F1), the worst case of this question.** Notification e-mail is sent from the owner's **own consumer Gmail account** (his decision): there is no processor agreement with Google for it, the account is a person's and not the company's, and its app password — which opens the whole mailbox — is held by that one person. It sends nothing until the owner sets `NOTIFY_EMAIL_ENABLED=on`.

**Qareen (P10, P11).** Who holds the dashboard's hosting account and the AI provider's account, and whether NMWC is the contracting party, is not known here: **[OWNER]**.

**Needed from the owner.** The account holder of record per vendor, and whether each is being transferred to the company — including whether the notification sender moves to a dedicated or company mailbox before e-mail is switched on.

---

## Timing

Confirm the current data location and scope privately with the owner before making a
residency decision. Before a load, the approved destination can be configured for the
load; if data already exists there, plan an authorized migration or cutover instead.

## What engineering has already done, so counsel need not ask

| Control | Where | Proven by |
|---|---|---|
| Every database column classified by subject | `lib/compliance/pii-classification.ts` | `tests/unit/pii-classification.test.ts` (CI) |
| Telemetry scrubbed of phone numbers and e-mail in all three runtimes | `lib/scrub.ts`, `lib/sentry-scrub.ts` | `tests/unit/sentry-scrub.test.ts` (the rules), `tests/unit/sentry-envelope.test.ts` and `sentry-envelope-browser.test.ts` (what the real SDK sends), `tests/unit/sentry-scrub-guard.test.ts` (all three runtimes wired) (CI) |
| Audit ledger tamper-proof against the application credential | migrations `20260914150000`, `20260914160000` | `tests/integration/audit-immutability.test.ts` (CI) |
| Exports attributable — "who exported the master" answerable | `services/exports.ts`, `services/customer-export.ts` | `AuditLog` action `EXPORT` |
| Retention enforced by a job, not a document | `app/api/cron/retention-sweep/route.ts` | `DATA-RETENTION-SCHEDULE.md` |
| Backups encrypted, restorable and proven restorable | `.github/workflows/db-backup.yml`, `restore-drill.yml` | `restore-chain` job in CI, monthly drill |
| Backup retention actually configured | `scripts/ops/r2-backups-lifecycle.ts --check` | on demand |
| Notification e-mail carries no customer data, goes only to allowlisted roles, and is off until switched on | `lib/email/` (`digest.ts`, `eligibility.ts`, `config.ts`), `lib/notify-policy.ts` | `tests/unit/email-digest.test.ts`, `email-drain.test.ts`, `email-eligibility.test.ts`, `email-structure-guard.test.ts` (CI); `tests/integration/email-drain.test.ts` on `RUN_EMAIL_DRAIN` (CI) |
| What leaves for Qareen is a fixed list, only from the server and only once the owner has switched it on; the CRM stores none of it and Sentry receives none of it | `lib/qareen/`, `lib/sentry-scrub.ts` | `tests/unit/qareen-client.test.ts`, `qareen-guard.test.ts`, `qareen-identity-actions.test.ts`, `qareen-morning.test.ts`, `sentry-scrub.test.ts`, `sentry-envelope.test.ts`, `sentry-envelope-browser.test.ts` (CI) |
