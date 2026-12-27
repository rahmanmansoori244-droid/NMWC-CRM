# NMWC go-live import templates

Two Excel files to fill and hand back. They are generated to match **exactly** the columns the importer reads (guarded by `tests/unit/import-templates.test.ts` against the app's real parser). Regenerate with `npx tsx scripts/build-import-templates.ts`.

| File | What it loads | Import as |
|---|---|---|
| `account-master-template.xlsx` | Regions, Routes, People (salesmen, supervisors, accountants, finance manager, GM, sales director, viewers) | Steward → **Import → Account master** |
| `customer-master-template.xlsx` | Customers + their branches | Steward → **Import → Customer master** |

## Do it in this order
1. **Create the MANAGER and STEWARD accounts in the app first** (`/users`) — the import cannot create those two roles (a safety rule so nobody mints an admin from a spreadsheet). On a brand-new database there is no account that can create a Steward yet: run `scripts/golive/bootstrap-accounts.ts` once (see `docs/GO-LIVE-RUNBOOK.md`) — it creates the Steward and the Managers with a forced password change at first login.
2. **Import the Account master** (regions → routes → people; the app auto-orders supervisors before salesmen).
3. **Import the Customer master** → review the staged rows → **Promote**.

Re-importing the **account master** is safe (idempotent; for customers see "Re-loading customers that are already in the CRM" below): existing users keep their password/role/supervisor unless you explicitly say otherwise, and a blank `email`, `phone` or `region_codes` cell keeps what is on record. A row whose `role` differs from the account's current role is held back unless `change_role` is `yes` (see below), so re-importing an old sheet after someone's role was changed in `/users` lists that row instead of undoing half the change. Each account, region and route the import creates or changes is recorded in the audit log, with the batch; an unchanged row records nothing.

**Column headings.** The importer finds each column by its heading in row 1, wherever the column sits. A column with no heading is ignored. The same heading in two columns — in any letter case, e.g. `phone` and `PHONE` — refuses the file when it is on a sheet the import reads (the first sheet of a customer master; Regions, Routes or Users of an account master), naming the sheet and both columns: keep one, or rename the other. On any other sheet (instructions, notes) it is ignored. Rows are numbered as Excel shows them, blank lines included, on every sheet of both masters.

**Customer master headings (since 2026-11-10).** A heading is matched whatever its capitals, spaces, underscores or dashes: `TEMIX_CODE`, `Temix code` and `TemixCode` are all `temix_code`, and the same holds for every column. After the upload the result line, and the batch page, list every heading the import did **not** read ("Not read: …") — check that list before you promote. Two headings that are one column in two spellings (`Temix code` and `temix_code`) refuse the file. **A sheet with no `temix_code` column is refused when it names a customer that already has a Temix code in the CRM**: nothing is uploaded, and the message names the column. Add it (each customer's Temix code is on the customer page; leave the cell blank for a customer not yet in Temix) and upload again.

### What Promote looks like on a full-size master
A real master (thousands of rows) is **far too big to load in one request**, so Promote works through it in passes and shows live progress — *"Promoting… 1,200 done, 2,100 left"*. Leave the tab open; it drives the passes for you.

It is safe to interrupt. Everything already promoted is committed, and the batch page will show **Promote interrupted** with a **Resume promote** button that picks up exactly where it stopped — nothing is loaded twice and nothing is skipped. Only one person can promote a batch at a time; a second attempt is told to wait.

---

## 1. Account master (`account-master-template.xlsx`)
Three sheets, named exactly **Regions**, **Routes**, **Users** (plus an Instructions tab you can ignore). Delete the yellow example rows before importing. A row with an Excel error in any cell (`#N/A`, `#REF!`, or a formula whose saved result is one) is held back and nothing is written for it; the reason names the column. Put the real value in the cell and upload the sheet again.

### Regions
| Column | Required | Notes |
|---|---|---|
| `code` | ✅ | Short UPPERCASE code (2–20, `A–Z 0–9 - _`), e.g. `MCT`. **The customer master's `sales_region` matches this code.** |
| `name` | ✅ | Display name, e.g. `Muscat`. |

### Routes
| Column | Required | Notes |
|---|---|---|
| `code` | ✅ | UPPERCASE code, e.g. `MCT-01`. **The customer master's `route` matches this code.** |
| `name` | ✅ | Display name. |
| `region_code` | ✅ | A code from the Regions sheet. **A route never moves to another region** (owner, 2026-10-11): for a route that already exists, a row naming a different region is held back with *"Routes never move to another region. Close this route and open a new one in the other region."* — the database refuses the move too. Its `name` is still saved. To serve an area from another region, open a new route there (a new `code`) and move the shops to it. |

### Users
| Column | Required | Notes |
|---|---|---|
| `username` | ✅ | lowercase, 1–50, `a–z 0–9 . _ -`. Unique login (salesmen: the route code). |
| `full_name` | ✅ | |
| `role` | ✅ | one of `SALESMAN`, `SUPERVISOR`, `ACCOUNTANT`, `FINANCE_MANAGER`, `GM`, `SALES_DIRECTOR`, `VIEWER`. (MANAGER/STEWARD → create in `/users`.) |
| `password` | ✅ for **new** users | 12+ chars. Blank for existing users = keep current. |
| `supervisor_username` | ✅ for SALESMAN | the `username` of an **active** SUPERVISOR or MANAGER — on this sheet, or already in the CRM. Naming anyone else (a salesman, a viewer, an approver, a deactivated account) holds the row back and **nothing** is written for it, as `/users` refuses the same supervisor — unless that person is already this account's supervisor, since the cell then changes nothing. For a salesman the supervisor must also cover the region of his route, as on `/users`: a MANAGER who manages it, or a SUPERVISOR whose team works there — judged when the supervisor, the route or the role changes, and for the kept supervisor too when only the route changes. Blank on re-import = keep existing. |
| `route_code` | ✅ for SALESMAN | a Routes `code`. One salesman per route: the row takes the route from a **deactivated** owner (the leaver), and from an **active** one only when `change_route` is `yes` (recorded in the audit log either way). A route change is also held back while the salesman has new-customer requests not in review (drafts, or sent back to him), which he could not send again from his new route — he sends or withdraws them first, or the Steward moves him with **Edit** on `/users`, which can withdraw them. A route is never handed to a **deactivated** account — that row is held back; reactivate the account in `/users` first. |
| `region_codes` | ✅ for ACCOUNTANT (and MANAGER) | comma-separated Region codes, e.g. `MCT,BAT`. Without it the accountant sees no approvals and the credit chain stalls. For a MANAGER the row must refer to an account that **already exists** (created in `/users`); the import then assigns their regions — it never creates a manager. |
| `email`, `phone` | optional | Blank on re-import = keep what is on record. The import can set or replace a value but never clears one; the Steward clears one with **Edit** on `/users`. |
| `reset_password` | optional | `yes` to rotate an existing user's password (also fill `password`). The same rules as a reset in `/users`: the new password may not be the account's current one or one of its last five (the row is held back and **nothing** is written), and the old one joins those five, so the person cannot go back to it when they choose their own. Your own password cannot be reset here — change it at `/profile`. |
| `change_role` | optional | `yes` to change an existing user's role; the change also signs that person out, as a role change in `/users` does. Without `yes`, the `role` cell must name the role the account already has: a row that names another role is held back and **nothing** is written for it (its route and regions were meant for the other role). A SUPERVISOR who still has people reporting to them keeps the role until those reports are given another supervisor: the row is held back, saying how many. MANAGER and STEWARD roles are changed only in `/users`. |
| `change_route` | optional | `yes` lets a salesman row take its route from a salesman whose account is **active**; he is left with no route unless his own row gives him one (put both rows of a swap in one file). The row is held back, and nothing is written, while that salesman has new-customer requests only he can send or close (drafts, sent back to him, or waiting for his upload of a signed credit application). Without it such a row is held back and **nothing** is written. A deactivated owner gives the route up without it. |
| `change_name` | optional | `yes` lets the row change the `full_name` of an existing **salesman**. Without it a row whose name differs (spaces and capitals aside) is held back and **nothing** is written: the import finds accounts by username, which for a salesman is the route code, and after a route is handed to a new salesman on `/users` an older sheet would otherwise put the leaver's name, phone and supervisor on the joiner's account. |
| `must_change_password` | optional | `yes` forces the person to choose a new password at first login. Only then is a short initial password (4+) accepted — the one they choose must be 12+. |

---

## 2. Customer master (`customer-master-template.xlsx`)
One sheet named **Customers** (must stay the first sheet) + an Instructions tab. Delete the yellow example rows.

**One row per branch.** A customer with 3 branches = 3 rows sharing the same `cust_code` (different `branch_code`). Sharing a phone/CR across a customer's own branches is fine.

| Column | Required | Notes |
|---|---|---|
| `cust_code` | ✅ | Customer identity (ERP/Temix code). Repeat to add branches. |
| `cust_name` | ✅ | Legal / trading name. |
| `branch_code` | optional | e.g. `01`; a bare code is auto-composed to `<cust_code>-01`. Unique within the customer. |
| `branch_name` | optional | |
| `sales_region` | recommended | ⚠ the region **CODE** (e.g. `MCT`), not the name — must match a Regions code. Blank/unknown → parked in **UNASSIGNED**. |
| `route` | recommended | ⚠ the route **CODE** (e.g. `MCT-01`). Decides which salesman owns the branch. Blank/unknown → UNASSIGNED. |
| `address` | optional | |
| `phone` | optional | 7–20 chars: digits `+ - ( )` spaces. Same phone on **different** customers → flagged for review. |
| `contact_person` | optional | |
| `cr_no` | optional | Commercial registration. Same CR on **different** customers → flagged for review. |
| `payment_terms` | optional | `CASH` or `CREDIT` (default `CASH`). Can **state** a customer's existing terms, but cannot **change** them — see the note below. |
| `credit_limit` | for CREDIT | number, OMR, up to 3 decimals. |
| `payment_term_days` | for CREDIT | whole number 0–365. |
| `temix_code` | optional (**required to put a NEW customer on `CREDIT`**) | the Temix ERP code (links CRM ↔ Temix). Blank if not yet in Temix. |

> **Credit terms need an authority behind them.** Credit standing is set one of two
> ways: Temix says so (a row carrying `temix_code`), or the credit approval chain
> says so (a customer created in the app: Salesman → Supervisor → Finance Manager →
> GM → Accountant). An import row has neither on its own, so:
>
> - A **new** customer with `payment_terms: CREDIT` and **no** `temix_code` is held
>   for steward review, not promoted.
> - An **existing** customer whose row states terms that **differ** from what is on
>   record, with **no** `temix_code`, is held — in both directions. A row that
>   simply restates the terms already on record is fine, so re-importing an
>   unchanged sheet stays safe.
>
> To move an existing customer's terms or credit limit, refresh it from Temix
> (include `temix_code`). To take a brand-new customer onto credit, create it in
> the app so the chain runs. A held row shows the reason on the row; the rest of
> the batch still loads, and you can fix the sheet and re-upload.
| `channel` | optional | the CRM channel **code**: `HORECA`, `MODERN_TRADE`, `GENERAL_TRADE`, `CONVENIENCE_AND_GAS`, `ECOMMERCE`, `HOME_OFFICE_DELIVERY`, `INSTITUTIONS`. Anything else → held for review. |
| `day_of_visit` | optional | the journey-plan visit day for this branch: `SAT` `SUN` `MON` `TUE` `WED` `THU` `FRI`. Drives the salesman's **Today** list, except on a route that has a plan in RoutePro while Qareen is connected ([OPERATIONS §5o](../OPERATIONS.md), "Visit days from RoutePro"). |
| `customer_status` | optional | `ACTIVE` (default) or `CLOSED`. A customer with any ACTIVE branch stays ACTIVE. Read only for a customer or shop the load **creates** — see below. |

### Re-loading customers that are already in the CRM

The CRM is master for a customer's name, phone, CR number, contact person and channel, for a shop's name, address and visit day, and for whether a customer or shop is open or closed. Temix is master for the route, cash/credit, credit limit, credit days and the Temix code. The import follows that:

- **It fills blanks; it never replaces a value on record.** For a customer or shop that already exists, a blank phone, contact person, CR number, channel, visit day or address (blank, or still "Address pending") is filled from the sheet. A value on record stays, whatever the sheet says.
- **It never opens or closes.** `customer_status` does not change a customer or shop that exists. A shop closed by an approved request stays closed.
- **Temix-owned fields are as before.** The shop moves to the sheet's `route`. Cash/credit, credit limit and credit days are refreshed only from a row whose `temix_code` is the code already recorded for the customer.
- **Each row says what happened to it.** After Promote, a row whose value was kept is under **Loaded with a warning**, labelled "CRM value kept"; a row whose `credit_limit` or `payment_term_days` were not applied is labelled "Credit not applied", with the reason.
- **Before Promote you see a summary** ("Before you promote"): what will be created, refreshed, filled, kept, not applied and rejected.
- **"Overwrite CRM fields from this sheet"** (in that summary; Data Steward only; off by default; needs a reason; recorded in the audit log) makes the sheet replace those values for one batch — for a deliberate bulk correction. It switches itself off when the batch finishes.
- **Never load a Temix extract through this screen.** Its headings are not this template's.

> **An archived customer is not brought back by an import.** A row whose `cust_code`
> belongs to a customer archived in the CRM is rejected at Promote — with or without
> `temix_code`, with or without `branch_code` — and nothing about that customer or its
> branches changes. There is no restore in the app; exclude the row.

### Not in this file (captured later, in the app, by the salesman)
GPS, sub-channel, cooler / stand / bottle counts, photos, alternate phone, contact role. Don't add columns for these — they're ignored on import.

> ⚠ The single most common mistake: putting region/route **names** in `sales_region`/`route`. They must be the **codes** from your Account master.
