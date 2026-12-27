# Rotating the production database credential — 2026-09-23

## What happened

On 2026-09-23, while working out how to reach the production database directly,
the full production connection string — host, role and password — was shown in a
terminal screenshot and passed through a working transcript. The role is
`neondb_owner`, which is the **owner** of the production database: it can read
every customer row, every employee password hash, and it can drop the schema.

Treat that password as public. Nothing suggests it has been used by anyone else,
and nothing here is an emergency in the "we are being attacked" sense — but a
credential that has been in a screenshot is not a secret any more, and it is the
strongest one this system has.

Plan infrastructure credential rotation outside any active data load. Confirm the
operation window and current state privately with the owner before starting.

---

## What you need open

- The Neon console, on the NMWC project
- The Vercel dashboard, on the NMWC project
- GitHub → the repository → Settings → Secrets and variables → Actions
- Your password manager

Allow about 30 minutes. Steps 1 and 2 each end with a verification you should not
skip; if one fails, stop there rather than continuing.

---

## Before you start: two new passwords

Generate both in the password manager and save them there **first**, before
pasting them anywhere. Each needs 24+ characters and **must not contain a single
quote** (`'`) — the provisioning script refuses one, because the password is
interpolated into a SQL statement.

- one for `nmwc_app` — the least-privilege application role
- one for `neondb_owner` — you will not need to invent this one; Neon generates it

---

## Step 1 — move the application off the owner role

**Do this first.** Confirm the application's current database role and the runtime
role's grants privately, following HANDOVER §5. Move the app to the least-privilege
`nmwc_app` role and verify the switch before rotating the owner credential in step 2,
so the app no longer depends on the credential being replaced.

Provision and verify the runtime role using the operations runbook before this step
if necessary. This procedure does not establish whether a role is already in use;
keep configuration and usage evidence in the private operations log in the owner's handover pack.

1. GitHub → Settings → Secrets and variables → Actions → **Secrets**. Find
   `NMWC_APP_PASSWORD` and **Update** it to the new app password. (Update, not
   New — a second secret with the same name is not possible, but a typo'd name
   silently reads as empty.)

2. GitHub → **Actions** → **Provision app role** → Run workflow. In the confirm
   box type the endpoint id exactly:

   ```
   ep-sweet-haze
   ```

   Leave `dry_run` unchecked. The job refuses to touch any database whose
   `DIRECT_URL` does not contain what you typed, resets the role's password,
   re-applies the grants, and then connects **as** `nmwc_app` to prove each
   refusal still holds. Wait for it to go green.

3. Vercel → Project → Settings → Environment Variables → **Production**. Edit
   `DATABASE_URL`:

   - user: `nmwc_app`
   - password: the new app password
   - host: **must contain `-pooler`** — this is the pooled endpoint, and the
     application depends on it
   - leave the database name and the `?sslmode=require` query exactly as they are

   **Leave `DIRECT_URL` alone in this step.** Migrations and the nightly backup
   need the owner.

4. Vercel → Deployments → the current production deployment → **Redeploy**.
   An environment variable does not take effect until a deployment picks it up.

5. **Verify before moving on:**

   ```bash
   npm run smoke
   ```

   Fourteen checks, no credentials, about fifteen seconds. All fourteen must
   pass. Then sign in to the app and open **Customers** and **Work items** — a
   missing grant shows up as a page that loads and then errors, not as a failed
   smoke check.

   If anything fails: set `DATABASE_URL` back to the owner value and redeploy.
   The role can stay; it is inert until something connects as it. Then tell me
   what broke rather than forcing it.

---

## Step 2 — rotate the owner password

1. Neon console → the NMWC project → **Roles** → `neondb_owner` → **Reset
   password**. Neon shows the new password **once**. Copy it into the password
   manager immediately, along with both connection strings it offers — the
   direct one and the pooled one.

   The moment you confirm this, every existing connection using the old password
   fails. If step 1 is done, that is nothing user-facing: the app is on
   `nmwc_app`. If you skipped step 1, the site is down from here until step 2.3
   and a redeploy.

2. Vercel → Settings → Environment Variables → **Production** → `DIRECT_URL` =
   the new **direct** (non-pooler) connection string.

   If you skipped step 1, also set `DATABASE_URL` to the new **pooled** owner
   string in the same edit.

3. Vercel → Deployments → **Redeploy** production.

4. GitHub → Settings → Secrets and variables → Actions → Secrets → `DIRECT_URL`
   → Update, with the same direct string.

   Paste **only the value**. Not `DIRECT_URL=…`, not wrapped in quotes. The
   backup job checks for both and fails the run with a message naming the
   mistake, which is better than backing up nothing quietly — but it still means
   a night without a backup if you do not notice.

---

## Step 3 — clean this machine

The old password is still sitting in four places on this laptop.

1. Delete the scratch file that held the connection string:

   ```bash
   del C:\Users\abdulr\prod-url.txt
   ```

2. `C:\Users\abdulr\Desktop\NMWC-CRM\.env` and
   `C:\Users\abdulr\Desktop\NMWC-CRM\.env.local` both point `DATABASE_URL` **and**
   `DIRECT_URL` at production.

   This is worth a second of alarm on its own: it means any script run from the
   main checkout — a seed, a migration, a one-off — talks to production by
   default. Repoint both files at the UAT branch, or empty the two values. The
   worktree's own `.env` already points at UAT and does not need changing.

3. Close the terminal window that displayed the string, so it is not in
   scrollback, and delete the screenshot from wherever it was saved.

---

## Step 4 — prove it worked

```bash
npm run smoke
```

- all fourteen checks pass
- GitHub → Actions → **DB Backup** → Run workflow → green, and the object in the
  bucket ends `.sql.gz.age`. That run is what proves the new `DIRECT_URL` secret
  is correct; nothing else exercises it.
- Sign in as the Data Steward and open one page that reads customers.
- Neon → Monitoring: no connection should still be failing to authenticate.

---

## The Gmail app password (notification e-mail, F1, 2026-10-05)

`GMAIL_APP_PASSWORD` is the app password of the Gmail mailbox notification e-mail
is sent from (`GMAIL_ADDRESS`; docs/OPERATIONS.md §5i). It opens the whole mailbox,
IMAP included: whoever holds it can read the Sent folder, which holds a copy of every
notification e-mail, and can send mail that staff trust from that address. Rotate it
when it may have been seen, when someone who held it leaves, and straight after the
Google account's own password changes (that revokes every app password at once, so
e-mail stops until this is done).

1. In the sending Google account: **Security → 2-Step Verification → App passwords**
   (2-Step Verification must be on). Create a new one, named for this system. Google
   shows it once: put it in the password manager first.
2. Vercel → Settings → Environment Variables → `GMAIL_APP_PASSWORD` → edit the
   **Production** value (and Preview, if a preview sends to the test inbox). Keep it
   marked **Sensitive**.
3. **Redeploy** production: a running instance keeps the value it started with.
4. Prove it: wait for the next e-mail drain run inside 03:00–14:59 UTC and check that
   `email-drain` reads `ok` on the bearer health probe, with no `authErrors`
   (OPERATIONS.md §5i). Nothing was lost while the old one failed: unsent rows are
   handed back and retried for 24 hours.
5. Only then **revoke the old app password** in the Google account.

Never paste the value into a ticket, a chat, a screenshot or a command line. The app
never logs it, and `lib/sentry-scrub.ts` redacts its exact value from error reports.

---

## The Qareen key (`NMWC_ENGINE_KEY`, 2026-12)

`NMWC_ENGINE_KEY` signs every call the CRM server makes to Qareen's engine, on another
NMWC system (docs/OPERATIONS.md §5o). That system holds the same key under the same id
(`NMWC_ENGINE_KEY_ID`). Whoever holds it can ask the engine as any linked salesman: his
figures, what his customers owe, his notes, his chat, and the shops near his last position of
that day, so roughly where he is. They can also send false positions in his name, and read
RoutePro's plan of visits: the customer numbers of every route with their days, and which shops
are parked as closed, no name. Rotate it when it may have been seen, and when someone who held
it leaves.

The engine accepts two keys at a time, so nothing stops while you change it, as long as
the engine goes first.

1. Make the new key and give it a new id, both in this form:
   - the key: 32 random bytes as base64url without padding, which is 43 letters, digits, `-`
     and `_`. It may be longer; it may hold nothing else;
   - the id: 3 to 32 small letters, digits and `-`.

   The engine takes two keys at most. A third one, or a key or an id of any other form,
   switches the connection off for every call, the old key's too. The recipe for the other
   secrets in `.env.example` (`openssl rand -base64 32`) does not fit: its result ends in
   `=`. This command makes a right one, in PowerShell or any other shell with Node, and prints
   nothing else. Run it yourself and close the window afterwards: what it shows is the key.

   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

   Put both in the password manager before you paste them anywhere.
2. The engine's side: its administrator makes sure that only one key is there, adds the new
   one beside it, and deploys that system again. Both keys work from then on.
3. Vercel → Settings → Environment Variables → **Production**: change `NMWC_ENGINE_KEY`
   and `NMWC_ENGINE_KEY_ID` in the same visit, the key as a **Secret** (Vercel called this
   Sensitive before). Never Preview, never Development.
4. **Redeploy** production: a running deployment keeps the values it was built with.
5. Prove it: `npm run smoke`. Then look under Vercel → Deployments: the production
   deployment that serves must be younger than step 3, because a deployment keeps the
   settings it was built with, and the engine still takes the old key. Then open Qareen as a
   salesman. Any answer except "cannot be reached" now means that the new key is taken; "not
   set up for you yet" is an answer too. The `qareen.call` lines in Vercel → Logs must show
   200, not 401.
6. The engine's administrator checks that no call still comes with the old key, and only
   then removes it and deploys that system again.

**If the key has leaked**, turn the order round: the administrator removes it first and
deploys that system again. Qareen then says "cannot be reached" until steps 1 to 4 are done
with a new one; nothing else in the CRM stops. If the new key is ready by then, it can take the
old one's place in the same deployment.

Never paste the value into a ticket, a chat, a screenshot or a command line. It is not the
key of an AI provider: such a key is never set in Vercel.

---

## What this does **not** rotate

Say these out loud to yourself, because a rotation that quietly leaves something
behind is worse than one that never happened.

- **Application account passwords.** Infrastructure credential rotation does not
  rotate application passwords. Follow the owner's enrollment policy in HANDOVER §4;
  confirm any account reset or forced-change status privately. Do not infer current
  credential state or completion from this document.
- **`NEXTAUTH_SECRET`.** Not exposed. Rotating it signs every user out
  immediately, so do not do it casually. Leave it.
- **`BACKUP_AGE_IDENTITY`, the R2 access keys, `PROD_CRON_SECRET`,
  `HEALTH_BEARER`, `NEON_API_KEY`.** None of these were shown in the screenshot
  or the transcript. They do not need rotating for this incident.
- **Neon point-in-time recovery and the existing backups.** A dump taken before
  the rotation is still valid and still restorable — restoring it does not
  restore the old password, because the password lives on the role, not in the
  dump.
