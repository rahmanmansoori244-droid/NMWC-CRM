# The document-expiry worker

**State, in one line: the code is in the repository, switched off, deployed nowhere, and not
approved by the owner.**

This page is for the owner first. Parts 1 to 4 are plain English. Parts 5 to 10 are for the
person who would install it, and they are technical.

---

## 1. What it is

The CRM keeps photographs of each customer's papers: the commercial registration (CR), the
owner's ID card, the VAT certificate, the tax card and the chamber membership certificate.
Most of these papers have an expiry date printed on them.

The worker is a small program that would run by itself, twice a day, on a separate computer.
It looks at those photographs. It tries to read the printed expiry date with a text reader
(Tesseract). When a date is close or has passed, it leaves a note in the CRM inbox of the Data
Steward. It also leaves a note when it cannot read a paper properly, so that a person looks
at it.

It does not change any customer. It does not block, suspend or approve anything. It does not
send e-mail. It only reads pictures and writes notes.

It was delivered as an outside bundle. This branch takes that bundle and makes it safe to keep
in the repository. It does not make it ready to use.

## 2. Its state today

- **In the repository:** yes, under `scripts/document-expiry/`.
- **Switched off:** yes, twice over. With no `EXPIRY_MODE` setting it reads nothing and exits.
  Its "notify" mode, the only mode that writes notes, is refused by a switch in the code
  (`DOCUMENT_EXPIRY_NOTIFY_ENABLED = false` in `policy.ts`). Turning that switch on needs its
  own commit.
- **Deployed:** nowhere. There is no computer set up for it. Nothing in Vercel or GitHub
  Actions starts it.
- **Approved:** not yet. On 2026-12-19 you said you want the dates read by a machine, and
  that the CRM should take a renewed paper for an existing customer (your rules for that are
  under question 24). You have not approved this worker, where it would run, or any of its
  other rules. Part 4 lists the questions and marks the ones you have answered.
- **What the app gains from this branch:** one new kind of inbox note ("Document expiry") that
  the inbox can show. Nothing writes that kind of note while the switch is off.

## 3. What is not proven

Say this plainly to anyone who asks:

- **Nothing in it has been run against real documents here.** Nobody has measured how often it
  reads a date right on real phone pictures from the CRM.
- **Tesseract, the text reader, is installed on the review computer only since 19 December
  2026** (version 5.4.0, the Windows installer the Tesseract project points to). With
  `EXPIRY_TESSERACT` set, all the reader tests run there, the two that need Tesseract
  included; no CI job runs them. With it, the whole chain (worker, `scan.py`, Tesseract) was
  run on that day on **made-up pictures only**: pages drawn there with invented text that
  contains the words the reader looks for. Clean pages and pages saved the way the CRM saves an
  upload were read right. Pages turned sideways or upside down, and most pages with a strong
  uneven shadow, were "not recognised"; none gave a wrong date. This shows the chain works
  with the real reader. It says nothing about how well it reads real papers, whose layouts
  were not available.
- **The real text reader was never run on Linux**, the system the worker is written for. The
  review computer runs Windows. On Linux only GitHub's checks have run: the unit tests and the
  database suite of part 10, with stand-ins for storage and the text reader.
- **It was never run against real storage or real data.** One test suite runs it against a
  real, empty, throw-away Postgres database (also as the restricted `nmwc_app` login), with
  stand-ins for storage and the text reader. A manual run on the review computer used the real
  text reader with a stand-in for storage and made-up pictures. It was never run against UAT or
  production.
- **Arabic-only pages are not read.** The reader knows English words only.
- **The reading rules were tuned by the bundle's author on 23 sample pages** that are not in
  the repository. You have said they were NMWC's own sample papers and that the author was an
  outside AI assistant; where the pages were processed is not known (question 30 below).
- **The Python packages are pinned to exact versions, but not by checksum,** and nobody checked
  that those versions are at least two weeks old.
- **The text reader runs as the same computer user as the worker,** which holds the database
  and storage passwords. A booby-trapped picture that broke the reader could reach them.
  Running the reader as a separate, locked-down user is not built.
- **The two systemd files are untested templates.**

## 4. The decisions that are yours

You answered questions 1 and 6, 24 and 30 on 2026-12-19; each is marked "Your answer" below,
with what it leaves open. The others have no answer yet. The code keeps the bundle's choice
for each, so that nothing is decided by accident. Each question says what the code does
today.

**The approach**

1. **Do you want this feature, and in which form?** The options are: (a) this separate
   computer; (b) a scheduled GitHub job (but this repository is public, so its logs are
   public); (c) people type the expiry date when a document is approved, and the CRM checks
   the dates each night; (d) reading the date when the picture is uploaded. _Today:_ (a).
   _Your answer (2026-12-19):_ yes, you want the dates read by a machine. Still open: which
   of (a), (b) and (d), and question 2.
2. **Who would set up, patch and watch that separate computer, and where would it be?** It
   would hold database and storage passwords. _Today:_ nobody; it does not exist.
3. **Should a stopped worker raise an alarm?** _Today:_ no. It writes no heartbeat, so the
   health check does not know it exists. If it stops, the notes just stop.

**What is read**

4. **Which papers should be checked?** _Today:_ the CR (only the current CR picture), the
   owner's ID card, the VAT certificate, the tax card and the chamber membership. Not the
   guarantee and not the signed credit form. The list follows the CRM's list of credit
   documents, so a document kind added there later would be read too. Should it be a fixed
   list instead?
5. **May a machine read the owner's ID card at all?** _Today:_ yes. The reader sees the whole
   card, including the civil number, but only in memory. It uses it only to recognise the
   card. The number is never stored or shown. The card's expiry date is stored (questions 25
   and 26).
6. **Should the date be read by a machine, or typed by a person?** _Today:_ read by a machine.
   _Your answer (2026-12-19):_ read by a machine. Question 25 (may a Steward correct a date
   the machine got wrong) is still open.
7. **Which customers?** _Today:_ active customers only: not test, not archived, not merged.
   Cash and credit customers alike. Suspended and closed customers are left out. Customers
   that came from an import usually have only a CR picture, so only the CR is checked for
   them.
8. **Should a missing paper be reported?** _Today:_ no. If a customer has no VAT certificate on
   file, nothing is said. Only a CR picture that the customer record points to but that is
   gone gives a note.
9. **Are the dates printed in English, under these words, day first?** _Today:_ the reader
   looks for "valid until" (VAT), "date of expiry" (membership) and "expiry date" (the
   others), followed by a date written day/month/year, with a year from 1900 to 2100. Any
   other wording or format is not found.
10. **How are ID cards photographed: one photo per side, or a photocopy of both sides?**
    _Today:_ one of the reading steps assumes a photocopy with both sides on one page.
11. **How good must the reading be before it is used, and who checks it?** _Today:_ not
    measured. A fair test needs real CRM pictures, checked by a person, on a private computer,
    with nothing copied into this public repository.

**When and how people are told**

12. **When should reminders come?** _Today:_ 60 days before, 30 days before, 7 days before, on
    the day, and once after the date has passed. Days are counted on the Oman calendar. Each
    of these is sent once per version of the document.
13. **Should reminders repeat after the date has passed?** _Today:_ no. One "printed date
    passed" note, then silence for that version of the document.
14. **What should happen to the customer when a paper expires?** _Today:_ nothing. A note
    only.
15. **Who is told?** _Today:_ the Data Stewards whose user ids are written in the worker's
    settings file. In the CRM inbox only, never by e-mail. Nobody else: not the salesman, the
    Supervisor, the Accountant or a Manager.
16. **Should these notes be "must act" or "for information"?** _Today:_ "must act": they count
    in the red number on the bell.
17. **How many notes may it write per run, and how should the first big batch be handled?**
    _Today:_ at most 100 pictures read and 100 notes written per run, twice a day. The first
    pass goes through customers in the order of their internal id, which roughly means oldest
    first; at 200 pictures a day it may take weeks to reach the newest customers. The first
    runs would also send "date passed" notes for every old expired paper, which could push
    other notes out of the 100 the inbox shows.
18. **On which days and at what times?** _Today:_ 07:15 and 13:15 Oman time, every day,
    Friday and Saturday included. Your recorded working week is Sunday to Thursday.
19. **Should reading problems give a note?** _Today:_ yes. A "review" note is sent for: a
    paper of the wrong type, a CR number that looks different, no readable date, two different
    dates, a blank or unrecognised page, a picture the reader refuses, more than 4 pages on
    file, and more than one set of the same paper on file. Also open: who acts on these notes
    and what they should say (the wording is the bundle's); how dark a page must be before it
    counts as not blank (the bundle's threshold); and whether a document with a refused
    picture should still get date reminders (_today:_ no, it gets only the one review note for
    that version, without a date). A picture whose stored file type is not JPEG, PNG or WebP
    is refused on that stored type alone, although the app may still show it (the app also
    trusts the file name's ending); should the worker do the same?
20. **Should "document number not readable" give a note on its own?** _Today:_ yes, even when
    the date is years away (`REVIEW_WHEN_NUMBER_UNREADABLE = true` in `policy.ts`). On the
    author's samples about one paper in four had a number the reader could not find.
21. **Should the CR number printed on the VAT, tax and membership papers be compared with the
    customer's CR number?** _Today:_ yes, digit by digit. Leading zeros count, so "0078"
    and "78" are reported as different.
22. **If one page of a document is a different paper, should the date on the right page still
    count?** _Today:_ no. One wrong page cancels the date for the whole document and gives a
    "wrong type" note.
23. **Where should the Steward look at the paper?** _Today:_ the note opens the customer's
    page, which shows only the CR. The other four papers are shown on the printable customer
    form.
24. **How is a renewed paper recorded?** _Today:_ it cannot be. For an existing customer only
    the CR picture can be replaced. A new ID card, VAT, tax or membership paper has no place
    to go, so the old one stays "expired" for ever. This should be settled before any note is
    sent. _Your answer (2026-12-19):_ the CRM should allow it; these are mandatory papers. Your
    rules of the same day: the route's salesman or the region's Manager adds the renewed
    paper; the region's Manager checks a salesman's upload, then the region's Accountant
    approves (a paper added by a Manager goes straight to the Accountant); the old paper
    leaves the file when the new one goes on and is deleted 30 days later, as the retention
    rule says; it applies to every credit customer, also those with no papers on file yet; a
    paper is always replaced whole, never one page; the Data Steward and the region's Manager
    get a note when it goes on file; a salesman must complete the customer's record first, as
    for any change request. Not built on this branch: it is built on its own branch.
25. **Should a Steward be able to record the date he checked on the original?** _Today:_ no.
    If the reader gets a date wrong, nobody can correct it, and the wrong date drives the
    reminders.
26. **May the ID card's expiry date appear in the note's text?** _Today:_ yes ("OCR date
    2031-04-05", for example). Notes are kept 90 days after being read, 180 days if unread.

**Records, access and privacy**

27. **Whose name should the machine's reads be recorded under?** _Today:_ each picture it opens
    is written to the audit log as a photo view (`PHOTO_VIEW`) by a named Data Steward
    (`EXPIRY_AUDIT_ACTOR_ID`), with the reason "system: document expiry OCR" and the run's id
    as its source. Audit rows can never be deleted. The test mode ("preview") writes them too.
    The other choices are a dedicated system account, or a new kind of audit row (which needs
    a database change).
28. **Which database login may the worker hold?** _Today:_ any login that is not the database
    owner and not a superuser; the worker refuses those. The only such login that exists is
    the app's own (`nmwc_app`), which can also change every customer. A narrower login is not
    built.
29. **How long may the worker keep its own records?** _Today:_ on its own computer it keeps
    the dates it read for 30 days after last use, a list of notes already sent for 365 days,
    and a list of pictures that failed. A picture that keeps failing is retried after 6 hours,
    24 hours, 72 hours, then every 7 days, with no end. Should it give up after some tries, and
    who is told when it does? (Today nobody is told: a failure sends no note, and every run
    exits 2 while a picture is on hold.)
30. **Whose papers were the bundle author's 23 sample pages, and where were they processed?**
    _Your answer (2026-12-19):_ the bundle was written by an outside AI assistant and tested
    on NMWC's own sample papers. Still open: whether those pages were real customers' papers,
    where they were processed, and whether copies are kept outside NMWC.
31. **Is machine reading of ID cards allowed under Omani data-protection law?** This is a
    question for counsel: `docs/compliance/PDPL-ASSESSMENT.md` Q7.
32. **How would a test run on UAT be done?** _Today:_ it cannot. UAT shares the production photo
    storage, and the worker refuses that storage unless its database is production. A UAT run
    needs UAT to have its own photo storage first.

---

## 5. How it works

Four files of TypeScript and one of Python, all in `scripts/document-expiry/`:

| File         | Job                                                                                                                                                       |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.ts`    | The command. Reads the settings, refuses anything unsafe, runs the self-test, connects, checks the database login and the recipients, then calls `run()`. |
| `worker.ts`  | `run(config, cache, deps)`: one pass over the customers. Everything it touches (database client, storage reader, page reader, clock) is handed in.        |
| `policy.ts`  | The rules: pure functions and the constants listed in part 4.                                                                                             |
| `adapter.ts` | The edges: the read-only storage client, the reader child process, the SQLite cache.                                                                      |
| `scan.py`    | The reader: one picture in, six yes/no-and-dates fields out.                                                                                              |

**One run.**

1. `main.ts` reads every setting and argument before anything connects (part 6). With no
   `EXPIRY_MODE` it prints "Document reader disabled" and exits 0.
2. The database URL passes the repository's production guard
   (`scripts/lib/assert-not-production.ts`). The production photo bucket is refused with a
   database that is not production.
3. Self-test, before connecting: `tesseract --list-langs` must list `eng`; `tesseract
--version` must give a version; one real scan of a generated blank picture through
   `scan.py` must come back as "blank".
4. Connect with one connection. Refuse when the login is a superuser or owns the `AuditLog`
   table. Take a database advisory lock (key `2026121701`): if another run holds it, print one
   line and exit 0, before anything else is read or the cache is opened. Drop recipients who
   are not eligible Data Stewards (active, not test, no pending password change, role
   STEWARD) and print how many were dropped; refuse if none is left.
5. `run()` re-takes the same lock (and again before each batch and each note), then checks
   that the audit actor is an eligible Data Steward, once.
6. It walks the customers in pages of 50, by id. For each customer and each of the five
   documents it collects the live pages and computes the document's **revision**: SHA-256
   over the customer id, the document kind, the CR pointer (CR only), each page's id, storage
   key, hash, size and type, and the customer's CR number as digits (not for the ID card). A
   change to any of these is a new version of the document.
7. For each page: a cached result for this revision and reader version is used as it is; a
   page on hold after a failure is skipped; a page with a type other than JPEG, PNG or WebP,
   or a size of 0 or over 12,000,000 bytes, is refused without being read. Otherwise the
   attachment is re-read live, one `PHOTO_VIEW` audit row is written (only while the actor is
   still eligible), and only then are the bytes fetched and handed to `scan.py`.
8. A document with more than 4 pages, or with pages from more than one originating request,
   is not read: it gets one review note.
9. `plan()` turns the readings into at most one note per document revision and stage. In
   notify mode the note rows are written inside a Serializable transaction that first checks
   the document has not changed and every recipient is still eligible. Each row's id is
   derived from the recipient, the revision and the stage, so the same note is never written
   twice.

**Preview and notify.** Preview mode does everything above except write notes: it reads the
pictures, writes the audit rows and fills the cache, and counts the notes it would have
written. Notify mode also writes them; it is refused while `DOCUMENT_EXPIRY_NOTIFY_ENABLED` is
false.

**When something fails.** A failure that is not about the picture (the database, the audit
insert, the storage, the reader crashing or timing out, Tesseract missing) sends **nothing**.
The page is put on hold for 6 hours, then 24, then 72, then 7 days at a time, and the run ends
with exit code 2. A problem with the picture itself (the reader refuses it, the type or size is
wrong, too many pages, two sets) is a content result: it is cached against the revision, never
read again, and gives one review note that names the cause. A serialization failure of the note
transaction is retried 3 times. If the audit actor stops being eligible during a run, the run
stops with exit code 1 before reading the next picture. After `EXPIRY_MAX_MINUTES` no new
picture is read, and the documents left over count as deferred.

**What bounds what it reads.** There is no per-user access check: for a Data Steward the app's
attachment check passes at once, so calling it would suggest a check that does not exist. What
bounds the reads is: (1) the query filters (live, non-test, ACTIVE, unmerged customers; live
attachments of the five kinds; for the CR only the picture the customer's CR pointer names);
(2) the live re-read of each attachment just before it is fetched; (3) the scope of the storage
token, which should be read-only and limited to the photo bucket. The source of the worker
contains only `GetObjectCommand` (pinned by `tests/unit/document-expiry-source.test.ts`).

**The reader (`scan.py`).** It is started as `<EXPIRY_PYTHON> -I -B <path of scan.py>` with an
environment of exactly `PATH`, `LANG=C.UTF-8`, two thread limits, `EXPIRY_TESSERACT` and, when
set, `TESSDATA_PREFIX`; no database or storage setting reaches it. It gets one JSON line
(`slot`, `expected`) and the picture on stdin, and prints one JSON object with exactly the keys
`dates`, `wrong`, `mismatch`, `blank`, `recognised`, `number`. It never prints text or a
document number. It refuses (exit 3) a picture that is not JPEG, PNG or WebP, cannot be
decoded, is over 24 megapixels or 12,000,000 bytes, has more than one frame, or has a side
under 80 px. It stops itself after 100 seconds (exit 4); the worker kills it after 120 seconds
and accepts at most 16,384 bytes of output. On Linux the reader and its Tesseract run in their
own process group, which a time-out kills whole (not tested: no Linux here).

**The cache.** One SQLite file (`EXPIRY_STATE`) on the worker's computer, loaded through
Node's built-in `node:sqlite`. It holds each page's result keyed by a hash of the database host
and bucket, the reader version (SHA-256 of `scan.py` plus the Tesseract version), the revision
and the page id; the notes already written; and the failure holds. It holds no picture, no
text and no document number, only dates and the six flags. Losing it costs a full re-read
(new audit rows, the page budget) but no duplicate note while the old note rows still exist.
A refused picture is kept in the same table as the readings, so it too is read again (one new
audit row) after 30 days without a run that looks at it, or after the reader changes (a new
`scan.py` or Tesseract version); the review note is not repeated.

## 6. Settings and command line

The command line must always name the database and the bucket:

```
node --import tsx scripts/document-expiry/main.ts --expect-host <database host> --expect-bucket <bucket>
```

`--expect-host` follows the rule of every other script here (`docs/OPERATIONS.md` §5j): it must
be part of the host in `EXPIRY_DATABASE_URL` (the guard checks that the host contains it), and
production is reachable only when it names
production. `--expect-bucket` must equal `EXPIRY_R2_BUCKET`.

The settings (template: `scripts/document-expiry/worker.env.example`; secrets marked S):

| Setting                                                  | S   | Meaning                                                                                                          |
| -------------------------------------------------------- | --- | ---------------------------------------------------------------------------------------------------------------- |
| `EXPIRY_MODE`                                            |     | `preview` or `notify`; anything else or empty = disabled. `notify` is refused while the code switch is off.      |
| `EXPIRY_DATABASE_URL`                                    | S   | The worker's own database login. Never read from `DATABASE_URL` or `DIRECT_URL`. Not the owner, not a superuser. |
| `EXPIRY_R2_ACCOUNT_ID`                                   |     | The storage account.                                                                                             |
| `EXPIRY_R2_ACCESS_KEY_ID`, `EXPIRY_R2_SECRET_ACCESS_KEY` | S   | The worker's own storage token: read-only, this bucket only. Never the app's `R2_*` token.                       |
| `EXPIRY_R2_BUCKET`                                       |     | The photo bucket; must equal `--expect-bucket`.                                                                  |
| `EXPIRY_PYTHON`                                          |     | Absolute path of the Python that has the pinned packages.                                                        |
| `EXPIRY_TESSERACT`                                       |     | Absolute path of the Tesseract binary.                                                                           |
| `TESSDATA_PREFIX`                                        |     | Optional: where Tesseract finds its language data.                                                               |
| `EXPIRY_STATE`                                           |     | Absolute path of the SQLite cache; its folder must exist, and be private (mode 0700) on Linux.                   |
| `EXPIRY_AUDIT_ACTOR_ID`                                  |     | The Data Steward the audit rows name (question 27).                                                              |
| `EXPIRY_RECIPIENT_IDS`                                   |     | Comma-separated Data Steward user ids (question 15).                                                             |
| `EXPIRY_PAGE_BUDGET`                                     |     | Pictures read per run: 1 to 5,000, default 100.                                                                  |
| `EXPIRY_NOTICE_BUDGET`                                   |     | Notes written per run: at least the number of recipients, at most 5,000, default 100.                            |
| `EXPIRY_MAX_MINUTES`                                     |     | No new picture after this many minutes: 1 to 45, default 40 (the unit allows 50).                                |

A refusal prints one line: a fixed message that names the setting or argument, never its
value. Any other error prints only its class name and code (for example
`PrismaClientKnownRequestError P2034`). No URL, storage key, customer id or error text is
printed.

## 7. Exit codes and counters

| Exit | Meaning                                                                                                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Done; or disabled (no `EXPIRY_MODE`); or another run holds the lock.                                                                                                                                                                                    |
| 1    | Refused or failed: a setting, the production guard, the bucket rule, the self-test, the database login, no eligible recipient, the audit actor not eligible (at the start or during the run), the run lock lost during the run, or an unexpected error. |
| 2    | Done, but something is left: a page failed or is on hold, a document was deferred, a document changed under the run, or a recipient stopped being eligible. While any page is on hold every run exits 2.                                                |

A finished run prints one JSON line of counters (`Stats` in `worker.ts`):

| Counter             | Meaning                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| `busy`              | true: another run held the lock and nothing was done.                                                |
| `customers`         | Customers looked at.                                                                                 |
| `scans`             | Pictures handed to the reader.                                                                       |
| `cached`            | Pictures answered from the cache.                                                                    |
| `failed`            | Pictures (or note transactions) that failed for a reason not about the picture; now on hold.         |
| `held`              | Pictures skipped because they are on hold after an earlier failure.                                  |
| `refused`           | Documents with a content refusal (reader refused the picture, type, size, too many pages, two sets). |
| `changed`           | Documents that changed while the run looked at them.                                                 |
| `recipientsChanged` | Documents skipped because a recipient stopped being eligible.                                        |
| `candidates`        | Notes due (preview counts them too).                                                                 |
| `inserted`          | Note rows written.                                                                                   |
| `deferred`          | Documents left for a later run (page budget, note budget, time limit).                               |

## 8. Set-up and activation (only after the owner's answers)

Nothing here has been done, and nothing here has been tried. It replaces the bundle's
RUNBOOK, which named settings and a production switch that no longer exist.

**Before anything.** The owner answers part 4 and the answers are recorded in
`docs/HANDOVER.md` §4. The code is changed to match them first.

**Step one of the new notification kind (the two-step rule).** Migration
`20261217120000_notification_document_expiry` adds `DOCUMENT_EXPIRY` to `NotificationKind` on
its own. A Prisma client that does not know an enum value throws when it reads a row holding
one, so the build that READS the value must be production's rollback target before any build
WRITES it. This branch is step one: the inbox can show the kind, and nothing writes it. It is
merged and deployed through the normal process (`docs/HANDOVER.md` §2) and passes smoke, as
`TEMIX_DAILY_SUMMARY` was (`docs/OPERATIONS.md`, "Deploy order of its alert").

**The host.** A private Linux machine with:

- a non-login user and group `nmwc-expiry`;
- a read-only checkout of the repository at `/opt/nmwc-crm`, at **exactly the commit production
  serves**, with `npm ci` (the worker needs `tsx`, which is a development dependency) and a
  generated Prisma client;
- a Node release at `/usr/bin/node` where `node:sqlite` loads without a flag (only Node
  24.14.1 was used here, where it prints an "experimental" warning; Node 22 was not checked);
- Python with a virtual environment holding `scripts/document-expiry/requirements.txt`
  (exact pins: Pillow 12.2.0, numpy 2.3.1; installing with hashes and a minimum release age is
  still open);
- Tesseract 5 with English language data;
- `/etc/nmwc/expiry.env`, owned by root, mode 0600, filled from `worker.env.example`, outside
  the checkout.

**The database login.** Any login that is not a superuser and does not own `AuditLog`. It
needs to read customers, attachments and users, and to insert audit rows and notification
rows. Which login is the owner's decision (question 28); none is created by this branch.
The connection must be a **direct** one, not the provider's pooled host: the worker allows
only one run at a time with a lock that lives on one database session, and behind a connection
pooler that lock neither holds nor is released. The worker refuses a host whose first label
ends in `-pooler` and a connection string with `pgbouncer=true`; it cannot recognise any other
pooler, so the person who sets it up must check.

**The storage token.** A new token, read-only, limited to the photo bucket. Not the app's.

**The unit files.** Copy `scripts/document-expiry/nmwc-expiry.service` and `nmwc-expiry.timer`
to `/etc/systemd/system/`. In the service, replace `EXPECT_HOST_HERE` and `EXPECT_BUCKET_HERE`
with the database host and the bucket, so that both are named in the reviewed unit file, not
next to the credentials. Set `EXPIRY_STATE` to a file in `/var/lib/nmwc-expiry` (the unit's
`StateDirectory`, mode 0700). Then `systemctl daemon-reload`, and run
`systemd-analyze verify` and `systemd-analyze security nmwc-expiry.service`. Do not enable the
timer yet.

**Order of first runs.**

1. Leave `EXPIRY_MODE` empty and run `systemctl start nmwc-expiry.service`: the journal must
   say "Document reader disabled".
2. Preview on a **disposable** database first. Preview writes `PHOTO_VIEW` audit rows, and
   audit rows can never be deleted. Check the counters, the audit rows (`source` is
   `script:document-expiry:<run id>`) and that no note was written.
3. Preview on production only after the owner has answered question 27 and approved it, with
   small budgets.
4. **Step two:** a separate one-line commit sets `DOCUMENT_EXPIRY_NOTIFY_ENABLED = true` (and
   its unit test). It is deployed only after step one has served production and passed smoke,
   and only once the owner has approved notify mode. The host's checkout moves to that commit
   only **after** production serves it.
5. `EXPIRY_MODE=notify`, one manual run, check the inbox of one recipient, then
   `systemctl enable --now nmwc-expiry.timer`.

**Watching it.** Nothing in the CRM watches it (question 3). Watch the unit's result and the
counters in the journal (`journalctl -u nmwc-expiry.service`): exit 1, a growing `failed` or
`held`, or a `deferred` that never falls.

## 9. Roll-back

- **Stop the worker:** `systemctl disable --now nmwc-expiry.timer`, then
  `systemctl stop nmwc-expiry.service`, then empty `EXPIRY_MODE` in `/etc/nmwc/expiry.env`.
  The app is not affected: it never calls the worker.
- **The host follows production, never leads it.** The host's checkout moves only after
  production serves the same commit, and when production is rolled back the host is rolled
  back first (or stopped). Otherwise a newer checkout could write rows the rolled-back build
  cannot read.
- **Rolling production back past the build that reads `DOCUMENT_EXPIRY`** (the build that
  ships migration `20261217120000_notification_document_expiry`): first stop the worker, then
  delete the `DOCUMENT_EXPIRY` notification rows (`DELETE FROM "Notification" WHERE kind =
'DOCUMENT_EXPIRY'`, under the production safeguards of `docs/HANDOVER.md` §5). There are
  none while the switch is off.
- **Do not reverse the migration.** The enum value stays; it is harmless with no rows.
- **Audit rows stay.** `PHOTO_VIEW` rows are append-only by design and are not removed.
- **Retiring it:** revoke the storage token and the database login, and delete the cache file
  as the retention answer says (question 29).

## 10. Tests in the repository

| Test                                          | What it covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/unit/document-expiry.test.ts`          | `run()` with injected fakes: selection, revision, cache, holds and back-off, refusals, budgets, the time limit, recipients, the actor, P2034 retry, audit before read.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `tests/unit/document-expiry-scan.test.ts`     | The real `scan()` against a Node stub: protocol, exit codes, time-out, oversized output, early exit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tests/unit/document-expiry-main.test.ts`     | `main.ts` refusals through a child process (no network).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `tests/unit/document-expiry-source.test.ts`   | Source pins: only `GetObjectCommand`; no import that reaches the app's database; the production bucket constant matches `lib/r2.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tests/unit/document-expiry-step-one.test.ts` | Step one: the migration is enum-only with its header; the inbox label; not e-mailed and not in the must-act list; the switch is off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tests/integration/document-expiry.test.ts`   | The real `run()` on a throw-away Postgres (CI's db-tests job, `RUN_DOCUMENT_EXPIRY=1`), with fake storage and reader: what it reads and skips, the audit row before each read with its `source`, preview writes no notice, notify rows with empty outbox columns and no other table changed, once per recipient, revision and band, a replaced page, held and refused pages, two document sets, the Serializable transaction and a real P2034 retry, the lock, the owner-login refusal, a run as `nmwc_app`, and the outbox marking the rows `SKIPPED_KIND`. It refuses a database holding customers it did not make. |
| `scripts/document-expiry/test_scan.py`        | The reader without Tesseract; an optional class runs only where Tesseract is installed. Run: `python -I -B -m unittest discover -s scripts/document-expiry -p "test_scan.py"`. No CI job runs it.                                                                                                                                                                                                                                                                                                                                                                                                                     |

## Not built on purpose (open)

- a database login made for the worker alone;
- a heartbeat in `/api/health`;
- a CI job for the Python tests;
- a way to upload a renewed credit document for an existing customer;
- typed expiry dates;
- a "verified date" a Data Steward can record;
- a choice of bell placement ("must act" or "for information");
- a summary note instead of one note per document;
- running the reader under another user, without network;
- any change to the reading rules (date pattern, document words, ID-card crop, year window,
  the multi-page "wrong" rule);
- turning a sideways or upside-down picture upright before reading (the 2026-12-19 run on
  made-up pictures: such pages are "not recognised", so they give a review note);
- a start-up self-test that reads drawn text (today it lists the language, asks the version
  and reads a blank picture, so a reader that starts but cannot recognise text is found only
  at the first page: held, exit 2).
