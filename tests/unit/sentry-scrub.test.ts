/**
 * B6: the Sentry scrubber is a data-protection control, so it is tested rather
 * than asserted. Every runtime (server, client, Edge) shares this function —
 * `sentry.edge.config.ts` had no scrubbing at all until 2026-09-14, which is
 * exactly the kind of drift a single tested implementation prevents.
 */
import { describe, it, expect } from 'vitest';
import { QAREEN_ACTIONS, scrub, scrubBreadcrumb, scrubEvent, scrubSpan } from '@/lib/sentry-scrub';
import { isValidPhoneFormat } from '@/lib/phone';
import { scrubEmails, scrubString } from '@/lib/scrub';
import { fastestMs, seededStrings } from '../support/seeded-strings';
import type { Breadcrumb, ErrorEvent, Event as SentryEvent, spanToJSON } from '@sentry/nextjs';

describe('scrub', () => {
  // Not "every written form": lib/scrub.ts lists the ones it misses, and the
  // table further down holds that list to lib/phone.ts.
  it('redacts Omani phone numbers, contiguous and with the country code', () => {
    expect(scrub('called +96891234567 twice')).toBe('called [phone] twice');
    expect(scrub('96891234567')).toBe('[phone]');
    expect(scrub('91234567')).toBe('[phone]');
  });

  it('redacts commercial-registration and customer-code style digit runs', () => {
    // A bare 8-12 digit run is indistinguishable from a phone; both are personal
    // data here, so the pattern deliberately catches CR numbers too.
    expect(scrub('CR 1234567890 on file')).toBe('CR [phone] on file');
  });

  it('redacts e-mail addresses', () => {
    expect(scrub('contact ali.said@example.com now')).toBe('contact [email] now');
  });

  it('leaves short numbers and ordinary text alone', () => {
    expect(scrub('route C4 visit 3 of 7')).toBe('route C4 visit 3 of 7');
  });

  // PostgreSQL quotes the whole record it refused: a raw statement's error ends with it,
  // a model statement's has it in the engine's own words, quotes escaped.
  it('cuts off a record the database refused, whatever its values hold, and keeps what comes before', () => {
    const record = '(c1, ZZ Shop (Seeb), Example Person, pays late,\ncall "the brother"). See, null)';
    const raw = `Raw query failed. Code: \`23514\`. Message: \`ERROR: new row for relation "Branch" violates check constraint "Branch_gps_in_oman"\nDETAIL: Failing row contains ${record}.\``;
    const model = `PostgresError { code: "23514", message: "new row for relation \\"Customer\\" violates check constraint \\"Customer_crNumberNorm_shape\\"", severity: "ERROR", detail: Some("Failing row contains ${record}."), column: None, hint: None }`;
    expect(scrub(raw)).toBe(
      'Raw query failed. Code: `23514`. Message: `ERROR: new row for relation "Branch" violates check constraint "Branch_gps_in_oman"\nDETAIL: Failing row contains [record]'
    );
    expect(scrub(model)).toBe(
      'PostgresError { code: "23514", message: "new row for relation \\"Customer\\" violates check constraint \\"Customer_crNumberNorm_shape\\"", severity: "ERROR", detail: Some("Failing row contains [record]'
    );
  });
});

describe('scrubEvent', () => {
  const event = (): ErrorEvent =>
    ({
      request: {
        url: 'https://nmwc-cm.vercel.app/customers?phone=91234567&q=Al+Nahda&token=abc123',
        headers: { authorization: 'Bearer secret-token', cookie: 'session=abc', 'user-agent': 'x' },
        cookies: { session: 'abc' },
        data: 'primaryPhone=96891234567&contactPerson=Ali',
      },
      exception: {
        values: [{ type: 'Error', value: 'Unique constraint failed: primaryPhoneNorm=+96891234567' }],
      },
      breadcrumbs: [
        { message: 'submitted 91234567', data: { email: 'ali@example.com', route: 'C4' } },
      ],
      user: { id: 'u1', ip_address: '10.0.0.1' },
    }) as unknown as ErrorEvent;

  it('drops credentials entirely', () => {
    const e = scrubEvent(event());
    expect(e.request?.headers?.authorization).toBeUndefined();
    expect(e.request?.headers?.cookie).toBeUndefined();
    expect(e.request?.cookies).toBeUndefined();
    // a non-sensitive header survives, so debugging still works
    expect(e.request?.headers?.['user-agent']).toBe('x');
  });

  it('redacts sensitive query parameters wholesale and scrubs the rest of the URL', () => {
    const url = scrubEvent(event()).request!.url!;
    expect(url).toContain('phone=%5Bredacted%5D');
    expect(url).toContain('token=%5Bredacted%5D');
    expect(url).not.toContain('91234567');
    expect(url).not.toContain('abc123');
    // The path stays, or the report is useless.
    expect(url).toContain('/customers');
    // `q` USED to be asserted here as "a harmless search term". It is not: it is
    // the customer search box, where a salesman types a shop's legal name or its
    // phone number, and it is the single most personal string this application
    // puts in a URL. SEC-14d redacts it.
    expect(url).not.toContain('Al+Nahda');
    expect(url).toContain('q=%5Bredacted%5D');
  });

  it('drops the request body, and scrubs the exception message and breadcrumbs', () => {
    const e = scrubEvent(event());
    // Dropped, not pattern-scrubbed (review of the recheck fixes, 2026-09-28): the
    // patterns cannot recognise a password.
    expect(e.request).not.toHaveProperty('data');
    // the leading "+" is consumed by the pattern, so nothing of the number survives
    expect(e.exception?.values?.[0]?.value).toBe(
      'Unique constraint failed: primaryPhoneNorm=[phone]'
    );
    expect(e.breadcrumbs?.[0]?.message).toBe('submitted [phone]');
    expect(e.breadcrumbs?.[0]?.data?.email).toBe('[email]');
    expect(e.breadcrumbs?.[0]?.data?.route).toBe('C4');
  });

  it('drops a request body whatever its shape, a password in it included', () => {
    const bodies: unknown[] = [
      'username=ali&password=Opensesame2026',
      { username: 'ali', password: 'Opensesame2026' },
      [['password', 'Opensesame2026']],
    ];
    for (const data of bodies) {
      const e = scrubEvent({ request: { method: 'POST', url: 'https://nmwc-cm.vercel.app/login', data } } as unknown as ErrorEvent);
      expect(e.request).not.toHaveProperty('data');
      expect(e.request?.method).toBe('POST');
    }
  });

  it('drops the raw arguments of a console breadcrumb and walks every breadcrumb, span and extra deeply', () => {
    const err = { message: 'failed for +96891234567', name: 'Error', stack: 'Error: failed for +96891234567\n    at x' };
    const e = scrubEvent({
      breadcrumbs: [
        { category: 'console', level: 'error', message: ' ⨯ Error: failed for +96891234567', data: { arguments: [' ⨯', err], logger: 'console' } },
        { category: 'app', data: { last: { href: '/customers?q=Ali+Said', emails: ['ali@example.com'] } } },
      ],
      spans: [{ description: 'lookup', data: { 'app.paths': ['/customers?q=Ali+Said'], nested: { phone: '91234567' } } }],
      extra: { lastSearch: { href: '/customers?q=Ali+Said' }, note: 'call 91234567' },
    } as unknown as SentryEvent);
    expect(e.breadcrumbs?.[0]).toEqual({
      category: 'console',
      level: 'error',
      message: ' ⨯ Error: failed for [phone]',
      data: { logger: 'console' },
    });
    expect(e.breadcrumbs?.[1]?.data).toEqual({ last: { href: '/customers?q=[redacted]', emails: ['[email]'] } });
    expect(e.spans?.[0]?.data).toEqual({ 'app.paths': ['/customers?q=[redacted]'], nested: { phone: '[phone]' } });
    expect(e.extra).toEqual({ lastSearch: { href: '/customers?q=[redacted]' }, note: 'call [phone]' });
  });

  it('drops the IP address but keeps the user id', () => {
    const e = scrubEvent(event());
    expect(e.user?.ip_address).toBeUndefined();
    expect(e.user?.id).toBe('u1');
  });

  it('survives a malformed URL and an event with nothing in it', () => {
    const bad = { request: { url: 'not a url 91234567' } } as unknown as ErrorEvent;
    expect(scrubEvent(bad).request?.url).toBe('not a url [phone]');
    expect(() => scrubEvent({} as ErrorEvent)).not.toThrow();
  });
});

/**
 * SEC-14d — the two halves the earlier control missed.
 *
 * (1) The pattern claimed Omani mobiles "in any written form" and matched almost
 *     none of them: the spaced form this repo's own go-live fixture uses, the
 *     dashed form, and Arabic-Indic numerals all survived, and lib/phone.ts
 *     proves the system deliberately accepts all three. Seven-digit CR numbers
 *     survived too, while the test above used ten.
 * (2) The scrubber ran on `beforeSend` only. Sentry routes performance
 *     transactions to `beforeSendTransaction`, which nothing set, so ~1 request
 *     in 10 shipped its full URL to a processor outside Oman unredacted.
 */
describe('the written forms a salesman actually types', () => {
  it.each([
    ['+968 2444 5555', 'spaced, the form used by this repo own go-live fixture'],
    ['+968\u00a02444\u00a05555', 'non-breaking spaces, what a paste from Word gives'],
    ['968-9123-4567', 'dashed'],
    ['+968 (9123) 4567', 'parenthesised'],
    ['\u0669\u0661\u0662\u0663\u0664\u0665\u0666\u0667', 'Arabic-Indic, contiguous'],
    ['\u0669\u0661\u0662\u0663 \u0664\u0665\u0666\u0667', 'Arabic-Indic, four plus four'],
    // F19 (2026-09-29): lib/phone.ts accepts Persian digits too, so they are redacted too.
    ['\u06f9\u06f1\u06f2\u06f3\u06f4\u06f5\u06f6\u06f7', 'Persian, contiguous'],
    ['\u06f9\u06f1\u06f2\u06f3 \u06f4\u06f5\u06f6\u06f7', 'Persian, four plus four'],
    ['\u06f9\u06f1\u06f2\u06f3-\u06f4\u06f5\u06f6\u06f7', 'Persian, dashed'],
    ['\u0669\u0661\u0662\u0663\u06f4\u06f5\u06f6\u06f7', 'Arabic-Indic and Persian, mixed'],
    ['\u0669\u0661\u0662\u0663 \u06f4\u06f5\u06f6\u06f7', 'mixed, four plus four'],
    ['+968 \u06f9\u06f1\u06f2\u06f3 \u06f4\u06f5\u06f6\u06f7', 'country code, Persian digits'],
    ['+968 9123 \u06f4\u06f5\u06f6\u06f7', 'country code, ASCII and Persian'],
    // Review of phase 2: the country code in Arabic-Indic or Persian digits, and the
    // thin and narrow no-break spaces a paste from a phone or a PDF can carry.
    ['+\u0669\u0666\u0668 \u0669\u0661 \u0662\u0663 \u0664\u0665 \u0666\u0667', 'country code and number in Arabic-Indic digits, in twos'],
    ['+\u06f9\u06f6\u06f8 \u06f9\u06f1 \u06f2\u06f3 \u06f4\u06f5 \u06f6\u06f7', 'country code and number in Persian digits, in twos'],
    ['\u06f9\u06f6\u06f8-\u06f9\u06f1\u06f2-\u06f3\u06f4\u06f5\u06f6\u06f7', 'Persian, dashed, country code without the plus'],
    ['+\u0669\u0666\u0668 9123 4567', 'Arabic-Indic country code, ASCII number'],
    ['+968\u202f9123\u202f4567', 'narrow no-break spaces'],
    ['+968\u20099123\u20094567', 'thin spaces'],
    ['9123\u20094567', 'a bare mobile, thin space'],
    ['\u0669\u0661\u0662\u0663\u202f\u0664\u0665\u0666\u0667', 'Arabic-Indic, four plus four, narrow no-break space'],
    // Review of phase 2, second pass: the 00 typed on the same keyboard. Matched in
    // ASCII only, it let arm 5 start inside it and the last four digits survived.
    ['\u0660\u0660\u0669\u0666\u0668 \u0669\u0661\u0662\u0663 \u0664\u0665\u0666\u0667', '00 and country code in Arabic-Indic digits, four plus four'],
    ['\u06f0\u06f0\u06f9\u06f6\u06f8 \u06f9\u06f1\u06f2\u06f3 \u06f4\u06f5\u06f6\u06f7', '00 and country code in Persian digits, four plus four'],
    ['\u0660\u0660\u0669\u0666\u0668\u0669\u0661\u0662\u0663 \u0664\u0665\u0666\u0667', 'Arabic-Indic, the first half run on from the country code'],
    ['\u06f0\u06f0\u06f9\u06f6\u06f8 \u06f9\u06f1\u06f2\u06f3\u06f4\u06f5\u06f6\u06f7', 'Persian, the number contiguous after a space'],
    ['0\u06f0\u0669\u06f6\u0668 9123 4567', 'the 00 and the 968 each in two scripts'],
  ])('redacts %s (%s)', (input) => {
    expect(scrub(input)).not.toMatch(/[0-9\u0660-\u0669\u06f0-\u06f9]{4}/);
    expect(scrub(input)).toContain('[phone]');
  });

  it('redacts a Persian-digit number inside free text, as it would sit in a note', () => {
    expect(scrub('owner mobile \u06f9\u06f1\u06f2\u06f3\u06f4\u06f5\u06f6\u06f7 after 5pm')).toBe(
      'owner mobile [phone] after 5pm'
    );
  });

  it('redacts the whole number when the 00 is typed in Arabic-Indic or Persian digits', () => {
    // It came out as 'note \u0660[phone] \u0664\u0665\u0666\u0667 end': arm 5 took the
    // second 0, the 968 and the first half, and nothing took the rest.
    expect(scrub('note \u0660\u0660\u0669\u0666\u0668 \u0669\u0661\u0662\u0663 \u0664\u0665\u0666\u0667 end')).toBe(
      'note [phone] end'
    );
    expect(scrub('note \u06f0\u06f0\u06f9\u06f6\u06f8 \u06f9\u06f1\u06f2\u06f3 \u06f4\u06f5\u06f6\u06f7 end')).toBe(
      'note [phone] end'
    );
  });

  it('redacts a seven-digit CR number, the length the go-live fixtures use', () => {
    // The old pattern started at eight, and the old test happened to use ten.
    expect(scrub('CR 1234567 on file')).toBe('CR [phone] on file');
  });

  it('still leaves ordinary text alone', () => {
    // The over-redaction guard. A pattern that eats these is worse than useless,
    // because it makes every report unreadable and someone turns it off.
    expect(scrub('route C4 visit 3 of 7')).toBe('route C4 visit 3 of 7');
    expect(scrub('total 9000 - 1000')).toBe('total 9000 - 1000');
    expect(scrub('2026-09-15T08:00:00Z')).toContain('2026');
    expect(scrub('lat 23.5880 lng 58.3829')).toContain('23.5880');
  });

  it.each([
    'R2 key 2026/09/15/usr_abc/SHOP/12345678-a8ae-47e3-9652-fad123456789.jpg',
    'key 2026/09/15/u1/CR/0f0e0d0c-1b2a-4c3d-8e9f-001122334455.png',
    'attachment cmf3x9k2a0000abcdefghijkl updated',
  ])('leaves an identifier this system minted itself intact: %s', (line) => {
    // About one UUID in 43 has an all-decimal first group, so roughly 3.4% of
    // photograph object keys carried an 8-digit run the phone pattern ate. That
    // key is the ONLY evidence in the photo.finalize.key_mismatch warning, which
    // records a signed-in user finalizing against somebody else's presign prefix.
    // Redacting a server-minted id protects nobody and destroys the log line.
    expect(scrub(line)).toBe(line);
  });

  it('still redacts a real number sitting beside an identifier', () => {
    // The guard must not become a hole: parking the UUID does not park the rest.
    expect(scrub('uuid 12345678-1234-1234-1234-123456789012 and phone 91234567')).toBe(
      'uuid 12345678-1234-1234-1234-123456789012 and phone [phone]'
    );
  });

  it.each([
    'Transaction already closed: 20000ms',
    'promoted 3308 of 3312 rows in 1842 ms',
    'P2028: transaction timed out after 5000',
    'connect ETIMEDOUT 10.0.0.1:5432',
    'batch cmf3x9k2a0000abcd finished, 20129 rows',
    'dump 505432 bytes, 6825 rows, 25 tables',
    'migration 20260914150000_audit_immutability applied',
    'sla escalate: 12 edits, 3 breached, took 4210ms',
    'HTTP 503 from https://nmwc-cm.vercel.app/api/health',
  ])('leaves the operator diagnostic %s intact', (line) => {
    // These matter more than a log line. lib/heartbeat.ts scrubs a failed cron
    // job's error with scrubAndTruncate BEFORE writing it to
    // CronHeartbeat.lastDetail, and the bearer health payload reads it back — so
    // that string is the ONLY diagnostic an operator gets for a job that failed
    // overnight. A pattern that reduces it to "[phone]" costs a recovery.
    expect(scrub(line)).toBe(line);
  });
});

/**
 * Review of phase 2: lib/phone.ts said every form it accepts is redacted here, and
 * several were not. Each notation below is one isValidPhoneFormat accepts; it is
 * either redacted, or one of the gaps lib/scrub.ts lists as NOT covered. A gap
 * that closes fails here until it moves to the redacted half and leaves that list;
 * a redacted form that starts leaking fails here too. A notation found later that
 * is in neither half goes into one of them, and into that list if it leaks.
 */
describe('every notation lib/phone.ts accepts is redacted, or is a gap lib/scrub.ts names', () => {
  it.each([
    '+96891234567',
    '0096891234567',
    '+968 9123 4567',
    '968-9123-4567',
    '+968 (9123) 4567',
    '968 91 23 45 67',
    '+968 2444 5555',
    '91234567',
    '9123 4567',
    '7123-4567',
    '\u0669\u0661\u0662\u0663\u0664\u0665\u0666\u0667',
    '\u06f9\u06f1\u06f2\u06f3 \u06f4\u06f5\u06f6\u06f7',
    '+\u0669\u0666\u0668 \u0669\u0661 \u0662\u0663 \u0664\u0665 \u0666\u0667',
    '+\u06f9\u06f6\u06f8 \u06f9\u06f1 \u06f2\u06f3 \u06f4\u06f5 \u06f6\u06f7',
    '+968\u202f9123\u202f4567',
    '9123\u20094567',
    '\u0660\u0660\u0669\u0666\u0668 \u0669\u0661\u0662\u0663 \u0664\u0665\u0666\u0667',
    '\u06f0\u06f0\u06f9\u06f6\u06f8 \u06f9\u06f1\u06f2\u06f3 \u06f4\u06f5\u06f6\u06f7',
    '0\u06f0\u0669\u06f6\u0668 9123 4567',
    // A landline is a gap in ASCII digits only: arm 5 takes any Arabic 4+4.
    '\u0662\u0664\u0664\u0664 \u0665\u0665\u0665\u0665',
  ])('redacted: %s', (input) => {
    expect(isValidPhoneFormat(input)).toBe(true);
    expect(scrub(input)).toBe('[phone]');
  });

  it.each([
    ['91 23 45 67', 'a bare number grouped 2-2-2-2'],
    ['\u0669\u0661 \u0662\u0663 \u0664\u0665 \u0666\u0667', 'a bare number grouped 2-2-2-2, Arabic-Indic'],
    ['912 345 67', 'a bare number grouped 3-3-2'],
    ['9123 45 67', 'a bare number grouped 4-2-2'],
    ['9123  4567', 'two separators between the halves of a bare number'],
    ['(9123) 4567', 'the first half of a bare number in brackets'],
    ['9-1-2-3-4-5-6-7', 'a separator between every digit'],
    ['2444 5555', 'a bare landline in ASCII digits'],
    ['9123 \u06f4\u06f5\u06f6\u06f7', 'a bare 4+4 mobile, one half in each script'],
    ['9123\u0664\u0665\u0666\u0667', 'a bare contiguous mobile in two scripts'],
    ['+968\u20029123\u20024567', 'another Unicode space (an en space)'],
    ['+968 - 9123 - 4567', 'more than two separators between two digits'],
    // H10: lib/phone.ts ignores the invisible bidi and format characters.
    ['+968‎ 9123‎4567', 'an invisible format character between the digits'],
  ])('a listed gap, left as typed: %s (%s)', (input) => {
    expect(isValidPhoneFormat(input)).toBe(true);
    expect(scrub(input)).toBe(input);
  });

  it('a number wrapped in invisible bidi marks (H10) is redacted inside them', () => {
    const pasted = '‪+968 9123 4567‬';
    expect(isValidPhoneFormat(pasted)).toBe(true);
    expect(scrub(pasted)).toBe('‪[phone]‬');
  });

  it.each([
    ['tel91234567', '91234567'],
    ['id_9123 4567', '9123 4567'],
  ])('a listed gap, left as typed: a bare ASCII number glued to a letter or an underscore (%s)', (line, number) => {
    expect(isValidPhoneFormat(number)).toBe(true);
    expect(scrub(line)).toBe(line);
  });
});

describe('the search term in every carrier that leaks it', () => {
  it('redacts q in a navigation breadcrumb, which is a bare path', () => {
    // `scrubUrl` cannot help here: `data.to` is not a parseable absolute URL, and
    // a legal name is not a digit run, so the pattern scrub never touched it.
    const e = {
      breadcrumbs: [
        { category: 'navigation', data: { to: '/customers?q=Ali+Said+Al+Balushi&status=ACTIVE' } },
      ],
    } as unknown as ErrorEvent;
    const to = scrubEvent(e).breadcrumbs?.[0]?.data?.to as string;
    expect(to).not.toContain('Ali');
    // A non-sensitive parameter survives, or the breadcrumb stops being useful.
    expect(to).toContain('status=ACTIVE');
  });

  it('redacts q in a fetch breadcrumb URL', () => {
    const e = {
      breadcrumbs: [
        { category: 'fetch', data: { url: 'https://nmwc-cm.vercel.app/customers?q=Ali+Said&_rsc=x' } },
      ],
    } as unknown as ErrorEvent;
    const url = scrubEvent(e).breadcrumbs?.[0]?.data?.url as string;
    expect(url).not.toContain('Ali');
    expect(url).toContain('_rsc=x');
  });
});

describe('transaction events go through the same scrubber', () => {
  // ErrorEvent pins type to an error kind, so intersecting it with a transaction
  // type collapses to never. The base Event is the one that carries both.
  type TxEvent = SentryEvent & { type: 'transaction' };

  const tx = (): TxEvent =>
    ({
      type: 'transaction',
      transaction: 'GET /customers?q=Ali+Said&phone=91234567',
      request: { url: 'https://nmwc-cm.vercel.app/customers?q=Ali+Said', query_string: 'q=Ali+Said&status=ACTIVE' },
      contexts: { trace: { data: { 'http.query': 'q=Ali+Said', 'http.method': 'GET' } } },
      spans: [
        { description: 'GET /customers?q=Ali+Said', data: { 'db.statement': 'phone=91234567' } },
      ],
    }) as unknown as TxEvent;

  it('redacts the transaction name', () => {
    const t = scrubEvent(tx());
    expect(t.transaction).not.toContain('Ali');
    expect(t.transaction).not.toContain('91234567');
    // The route itself must survive — that is the whole value of the event.
    expect(t.transaction).toContain('/customers');
  });

  it('redacts the query string, the trace data and every span', () => {
    const t = scrubEvent(tx());
    expect(JSON.stringify(t)).not.toContain('Ali');
    expect(JSON.stringify(t)).not.toContain('91234567');
    expect(t.request?.query_string).toContain('status=ACTIVE');
    expect((t.contexts?.trace?.data as Record<string, unknown>)['http.method']).toBe('GET');
  });

  it('keeps the event type, so the generic signature really is generic', () => {
    const pin: 'transaction' = scrubEvent(tx()).type;
    expect(pin).toBe('transaction');
  });
});

/**
 * The alert webhook URL rides out on Sentry's own fetch instrumentation, not on
 * anything this code logs: every outgoing request becomes a span and a breadcrumb,
 * and Sentry's sanitiser strips the query but keeps the path — where Slack, Teams
 * and Discord keep the secret (adversarial review, 2026-09-24). The shapes below
 * are the ones @sentry/node's fetch integration and the OpenTelemetry HTTP
 * semantic conventions produce.
 */
describe('the alert webhook URL never reaches Sentry', () => {
  const HOOK = 'https://hooks.example.test/services/T0AB12CD/B0EF34GH/zzSecretTokenzz';
  const PATH = '/services/T0AB12CD/B0EF34GH/zzSecretTokenzz';
  const SECRET_PARTS = [HOOK, PATH, 'zzSecretTokenzz', 'B0EF34GH/zz'];

  const withHook = <T,>(url: string | undefined, fn: () => T): T => {
    const before = process.env.ALERT_WEBHOOK_URL;
    if (url === undefined) delete process.env.ALERT_WEBHOOK_URL;
    else process.env.ALERT_WEBHOOK_URL = url;
    try {
      return fn();
    } finally {
      if (before === undefined) delete process.env.ALERT_WEBHOOK_URL;
      else process.env.ALERT_WEBHOOK_URL = before;
    }
  };

  const eventCarrying = (url: string, path: string) =>
    ({
      type: 'transaction',
      transaction: 'GET /api/cron/sla-escalate',
      contexts: { trace: { data: { 'url.full': url } } },
      spans: [
        {
          description: `POST ${url}`,
          data: { 'url.full': url, 'http.url': url, 'url.path': path, 'http.target': path, 'http.method': 'POST' },
        },
      ],
      breadcrumbs: [{ category: 'fetch', message: `POST ${url}`, data: { url, method: 'POST', status_code: 200 } }],
      exception: { values: [{ type: 'TypeError', value: `Failed to parse URL from ${url}` }] },
      request: { url, query_string: `note=${path}` },
    }) as unknown as SentryEvent;

  it('redacts the configured URL, its query-less form and its bare path, in every carrier', () => {
    const out = withHook(HOOK, () => JSON.stringify(scrubEvent(eventCarrying(HOOK, PATH))));
    for (const part of SECRET_PARTS) expect(out, `must not carry ${part}`).not.toContain(part);
    expect(out).toContain('[alert-webhook]');
    // What is NOT secret survives, or the event stops being useful.
    expect(out).toContain('/api/cron/sla-escalate');
    expect(out).toContain('POST');
  });

  it('catches the form Sentry actually records — the query stripped off', () => {
    // A bridge that authenticates in the query is covered by the query-pair rule;
    // this is the reverse: the configured URL HAS a query, the recorded one does not.
    const configured = `${HOOK}?thread=ops`;
    const out = withHook(configured, () => JSON.stringify(scrubEvent(eventCarrying(HOOK, PATH))));
    for (const part of SECRET_PARTS) expect(out, `must not carry ${part}`).not.toContain(part);
  });

  it('redacts a secret carried in the QUERY under a key the parameter list does not know', () => {
    // `token`, `key` and `secret` are caught by name; a bridge signing its URL with
    // `?sig=` is not, and the undici span records the query on its own as `url.query`.
    const signed = 'https://bridge.example.com/hook?sig=f00dfacecafebeef1234';
    const event = {
      type: 'transaction',
      spans: [{ description: 'POST', data: { 'url.query': '?sig=f00dfacecafebeef1234' } }],
    } as unknown as SentryEvent;
    const out = withHook(signed, () => JSON.stringify(scrubEvent(event)));
    expect(out).not.toContain('f00dfacecafebeef1234');
  });

  it('redacts a secret carried in the HOSTNAME, which the fetch span records on its own', () => {
    // A Pipedream-style trigger has no path and no query: the host IS the token,
    // and undici's span sets `server.address` to it (review, 2026-09-24).
    const hostToken = 'https://eo2abc3def4ghi5.m.pipedream.net';
    const event = {
      type: 'transaction',
      spans: [
        {
          description: 'POST',
          data: { 'server.address': 'eo2abc3def4ghi5.m.pipedream.net', 'url.full': `${hostToken}/` },
        },
      ],
    } as unknown as SentryEvent;
    const out = withHook(hostToken, () => JSON.stringify(scrubEvent(event)));
    expect(out).not.toContain('eo2abc3def4ghi5');
  });

  it('does not treat a SHORT path or query as the secret, or it would redact everything', () => {
    // `https://bridge.example.com/api?x` added `/api` and `x` as fragments, and every
    // event lost every `/api` and every letter x (review, 2026-09-24). The URL itself
    // is still redacted — here in the query-stripped form Sentry records, which with
    // a host AND a path this short only the origin+path fragment can catch.
    const short = 'https://b.io/api?x';
    const event = {
      transaction: 'GET /api/health',
      breadcrumbs: [{ message: 'fixed the xyz index', data: { url: 'https://b.io/api' } }],
    } as unknown as SentryEvent;
    const out = withHook(short, () => scrubEvent(event));
    expect(out.transaction).toBe('GET /api/health');
    expect(out.breadcrumbs![0]!.message).toBe('fixed the xyz index');
    expect(JSON.stringify(out)).not.toContain('b.io/api');
  });

  it('is a no-op when no webhook is configured — the client and the Edge', () => {
    const out = withHook(undefined, () =>
      JSON.stringify(scrubEvent(eventCarrying('https://nmwc-cm.vercel.app/api/health', '/api/health')))
    );
    expect(out).toContain('/api/health');
    expect(out).not.toContain('[alert-webhook]');
  });
});

/**
 * F1 (2026-10-05): the Gmail app password (GMAIL_APP_PASSWORD) opens the whole
 * sending mailbox. lib/email/transport.ts never logs or throws it; this is the
 * backstop for anything that carries it into an event anyway. Exact value only,
 * in the forms it can be written: as stored, without its spaces, and in Google's
 * four groups of four. Synthetic, zero-entropy value (gitleaks).
 */
describe('the Gmail app password never reaches Sentry', () => {
  type SpanJSON = ReturnType<typeof spanToJSON>;
  const SPACED = 'qqqq rrrr ssss tttt';
  const COMPACT = 'qqqqrrrrsssstttt';

  const withPassword = <T,>(value: string | undefined, fn: () => T): T => {
    const before = process.env.GMAIL_APP_PASSWORD;
    if (value === undefined) delete process.env.GMAIL_APP_PASSWORD;
    else process.env.GMAIL_APP_PASSWORD = value;
    try {
      return fn();
    } finally {
      if (before === undefined) delete process.env.GMAIL_APP_PASSWORD;
      else process.env.GMAIL_APP_PASSWORD = before;
    }
  };
  const eventQuoting = (text: string) =>
    ({
      type: undefined,
      message: `smtp login failed: ${text}`,
      exception: { values: [{ type: 'Error', value: `Invalid login ${text}` }] },
      breadcrumbs: [{ category: 'console', message: `auth ${text}`, data: { arg: text } }],
      extra: { config: { auth: { pass: text } } },
      contexts: { trace: { data: { note: text } } },
    }) as unknown as SentryEvent;

  it.each([
    ['stored with spaces, quoted with spaces', SPACED, SPACED],
    ['stored with spaces, quoted without', SPACED, COMPACT],
    ['stored without spaces, quoted in groups', COMPACT, SPACED],
    ['stored without spaces, quoted as stored', COMPACT, COMPACT],
  ])('%s', (_name, stored, quoted) => {
    const out = withPassword(stored, () => JSON.stringify(scrubEvent(eventQuoting(quoted))));
    expect(out).not.toContain(SPACED);
    expect(out).not.toContain(COMPACT);
    expect(out).toContain('[app-password]');
    expect(out).toContain('smtp login failed');
  });

  it('a span carrying it is scrubbed too', () => {
    const span = { description: `AUTH PLAIN ${COMPACT}`, data: { 'smtp.pass': COMPACT }, span_id: 'a'.repeat(16), trace_id: 'b'.repeat(32), start_timestamp: 1 } as unknown as SpanJSON;
    const out = withPassword(SPACED, () => JSON.stringify(scrubSpan(span)));
    expect(out).not.toContain(COMPACT);
  });

  it('unset, or too short to be one, nothing is replaced', () => {
    expect(withPassword(undefined, () => JSON.stringify(scrubEvent(eventQuoting('plain text'))))).not.toContain('[app-password]');
    // A short value would replace ordinary words in every event.
    const out = withPassword('abc', () => JSON.stringify(scrubEvent(eventQuoting('abc abc'))));
    expect(out).not.toContain('[app-password]');
  });
});

// "Every runtime wires both hooks" lived here as a regex over the raw file, which a
// comment quoting `beforeSend: scrubEvent` satisfied. It is now
// tests/unit/sentry-scrub-guard.test.ts: comments stripped, the init call parsed,
// sendDefaultPii and a fourth init site checked too.

/**
 * N07 / X-OPS-2 (auditor recheck, 2026-09-27). The whole-envelope proof is
 * tests/unit/sentry-envelope.test.ts; these pin the rules one at a time.
 */
describe('request headers are an allowlist', () => {
  const withHeaders = (headers: Record<string, string>) =>
    scrubEvent({ request: { headers } } as unknown as ErrorEvent).request!.headers!;

  it('drops the Referer, Vercel geolocation, the OIDC token and anything unknown', () => {
    const out = withHeaders({
      referer: 'https://nmwc-cm.vercel.app/customers?q=Ali+Said',
      'x-vercel-ip-city': 'Muscat',
      'x-vercel-ip-latitude': '23.5880',
      'x-vercel-ip-longitude': '58.3829',
      'x-vercel-ip-country': 'OM',
      'x-vercel-oidc-token': 'eyJhbGciOi.jwt.value',
      'next-url': '/customers?q=Ali+Said',
      'x-some-header-added-next-year': 'anything',
      authorization: 'Bearer secret',
      cookie: 'session=abc',
    });
    expect(out).toEqual({});
  });

  it('keeps what debugging uses, whatever the case of the name', () => {
    const out = withHeaders({
      'User-Agent': 'Mozilla/5.0 (Android 14)',
      Accept: 'text/x-component',
      'content-type': 'text/plain;charset=UTF-8',
      rsc: '1',
      'next-action': '7f3a9c0d1e2b',
      'next-router-prefetch': '1',
      'x-vercel-id': 'iad1::abcde-1695849871234-f00',
      Referer: 'https://nmwc-cm.vercel.app/customers?q=Ali',
    });
    expect(Object.keys(out).sort()).toEqual(
      ['Accept', 'User-Agent', 'content-type', 'next-action', 'next-router-prefetch', 'rsc', 'x-vercel-id'].sort()
    );
    expect(out['User-Agent']).toBe('Mozilla/5.0 (Android 14)');
  });

  it('so is the copy the SDK puts on a traced request, cookies included; nothing beside it goes', () => {
    const copy = {
      'http.request.header.x_some_header_added_next_year': 'anything',
      'http.request.header.x_vercel_proxied_for': '203.0.113.9',
      'http.request.header.x-vercel-sc-headers': 'Bearer secret',
      'http.request.header.cookie.nmwc_qareen_lang': 'ar',
      'http.request.header.cookie': '[Filtered]',
      'http.request.header.referer': 'https://nmwc-cm.vercel.app/customers?q=Ali+Said',
    };
    const kept = {
      'http.request.header.user_agent': 'Mozilla/5.0 (Android 14)',
      'http.request.header.accept': 'text/x-component',
      'http.request.header.content_type': 'text/plain;charset=UTF-8',
      'http.request.header.rsc': '1',
      'http.request.header.next_action': '7f3a9c0d1e2b',
      'http.request.header.next-router-prefetch': '1',
      'http.request.header.x_vercel_id': 'iad1::abcde-1695849871234-f00',
      'http.request.method': 'GET',
      'http.response.header.content_type': 'text/html',
      'http.route': '/customers',
    };
    const data = () => ({ ...copy, ...kept });
    const event = { contexts: { trace: { data: data() }, other: { deep: data() } }, spans: [{ data: data() }], extra: { seen: data() } };
    const e = scrubEvent(event as unknown as SentryEvent);
    expect(e).toEqual({ contexts: { trace: { data: kept }, other: { deep: kept } }, spans: [{ data: kept }], extra: { seen: kept } });
    const alone = { span_id: 's', trace_id: 't', start_timestamp: 0, data: data() } as unknown as ReturnType<typeof spanToJSON>;
    expect(scrubSpan(alone).data).toEqual(kept);
  });
});

describe('every context is scrubbed, not only trace.data', () => {
  it('replaces the raw request path Next files under contexts.nextjs with the route template', () => {
    const e = scrubEvent({
      contexts: {
        nextjs: { request_path: '/customers?q=Ali+Said', router_path: '/customers', router_kind: 'App Router', route_type: 'render' },
      },
    } as unknown as ErrorEvent);
    expect(e.contexts?.nextjs).toEqual({ request_path: '/customers', router_path: '/customers', router_kind: 'App Router', route_type: 'render' });
  });

  it('without a route template, keeps the path and drops the query and fragment', () => {
    const e = scrubEvent({ contexts: { nextjs: { request_path: '/customers/abc?q=Ali#top' } } } as unknown as ErrorEvent);
    expect(e.contexts?.nextjs?.request_path).toBe('/customers/abc');
  });

  it('scrubs strings at any depth in any context, and leaves numbers and booleans alone', () => {
    const e = scrubEvent({
      contexts: {
        state: { lastSearch: '/customers?q=Ali+Said', nested: { list: ['call 91234567', 'ali@example.com'] }, count: 3, ok: true },
      },
    } as unknown as ErrorEvent);
    expect(e.contexts?.state).toEqual({
      lastSearch: '/customers?q=[redacted]',
      nested: { list: ['call [phone]', '[email]'] },
      count: 3,
      ok: true,
    });
  });

  it('never rewrites the trace ids Sentry joins events on', () => {
    // The country-code arm of the phone pattern has no word boundary, so `968`
    // plus eight digits inside a hex id would otherwise become "[phone]".
    const ids = { trace_id: 'ab96812345678cdef0123456789abcde', span_id: '9681234567812345', parent_span_id: 'f96812345678aaaa' };
    const e = scrubEvent({ contexts: { trace: { ...ids, data: { 'http.target': '/customers?q=Ali' } } } } as unknown as SentryEvent);
    expect(e.contexts?.trace).toMatchObject(ids);
    expect(e.contexts?.trace?.data?.['http.target']).toBe('/customers?q=[redacted]');
  });
});

describe('the sampling context the envelope header is built from', () => {
  it('has its transaction name scrubbed, its ids kept, and the shared original left alone', () => {
    const dsc = { trace_id: 'ab96812345678cdef0123456789abcde', public_key: 'k', transaction: 'lookup /customers?q=Ali+Said' };
    const e = scrubEvent({ sdkProcessingMetadata: { dynamicSamplingContext: dsc, other: 1 } } as unknown as SentryEvent);
    expect(e.sdkProcessingMetadata).toEqual({
      dynamicSamplingContext: { trace_id: 'ab96812345678cdef0123456789abcde', public_key: 'k', transaction: 'lookup /customers?q=[redacted]' },
      other: 1,
    });
    // The span that produced it may hand the same object to the next event.
    expect(dsc.transaction).toBe('lookup /customers?q=Ali+Said');
  });
});

describe('item 10: the Reference on the error screen is searchable in Sentry', () => {
  // Every error boundary shows `Reference: <digest>`. The server's report is the
  // only one with the real message; tagging both reports with the digest is what
  // lets a quoted reference find it.
  const withDigest = (digest: unknown) => Object.assign(new Error('boom'), { digest });

  it('tags the event with the digest of the error that caused it', () => {
    const out = scrubEvent({ exception: { values: [{ value: 'boom' }] } } as ErrorEvent, {
      originalException: withDigest('2847590223'),
    });
    expect(out.tags?.digest).toBe('2847590223');
  });

  it('is not scrubbed as a phone number, which a 7-12 digit digest otherwise would be', () => {
    expect(scrub('2847590223')).toBe('[phone]');
    const out = scrubEvent({} as ErrorEvent, { originalException: withDigest('2847590223') });
    expect(out.tags?.digest).toBe('2847590223');
  });

  it('an error Next raised itself is tagged by its hash, the part the server also knows', () => {
    // The browser shows `<hash>@E<code>`; the server's report has `<hash>`. One tag
    // value for both, so a quoted Reference finds the server's report too.
    const out = scrubEvent({} as ErrorEvent, { originalException: withDigest('2847590223@E394') });
    expect(out.tags?.digest).toBe('2847590223');
  });

  it('keeps the tags the event already had', () => {
    const out = scrubEvent({ tags: { runtime: 'node' } } as unknown as ErrorEvent, {
      originalException: withDigest('abc123'),
    });
    expect(out.tags).toEqual({ runtime: 'node', digest: 'abc123' });
  });

  it('tags nothing when there is no digest, or when it is not digest-shaped', () => {
    for (const hint of [undefined, {}, { originalException: new Error('x') }, { originalException: 'str' }]) {
      expect(scrubEvent({} as ErrorEvent, hint as never).tags?.digest).toBeUndefined();
    }
    // Anything that is not a short hash stays out of a tag, whatever it carries.
    for (const bad of ['ali.said@example.com', 'has space', 'x'.repeat(65), 42]) {
      expect(scrubEvent({} as ErrorEvent, { originalException: withDigest(bad) }).tags?.digest).toBeUndefined();
    }
  });
});

/**
 * Post-merge review (2026-09-29): the browser SDK names a clicked element with
 * `htmlTreeAsString`, which copies its aria-label, title and alt VALUES into the
 * string. These are the four elements the review found carrying a customer's
 * name, code or search term, written exactly as the SDK writes them.
 */
describe('the words on screen that the SDK copies into a selector', () => {
  const LEAKS = [
    {
      what: 'the approvals checkbox, a legal name (BulkApprovalQueue)',
      raw: 'input.mt-1.h-5.w-5.rounded.border-slate-300.text-brand-600.focus:ring-brand-500[aria-label="Select edit for ZQX Al Noor Trading LLC"][type="checkbox"]',
      clean: 'input.mt-1.h-5.w-5.rounded.border-slate-300.text-brand-600.focus:ring-brand-500[aria-label][type="checkbox"]',
    },
    {
      what: 'the Search filter chip, the search term (CustomerFiltersClient)',
      raw: 'button.rounded-full.p-0.5.text-brand-500.hover:bg-brand-200[aria-label="Remove filter Search: ZQX Khalid Shop"][type="button"]',
      clean: 'button.rounded-full.p-0.5.text-brand-500.hover:bg-brand-200[aria-label][type="button"]',
    },
    {
      what: 'the customer card, a legal name and a code (CustomerCard)',
      raw: 'a.block.rounded-lg[aria-label="ZQX Al Maha Foodstuff · NMWC-018702"]',
      clean: 'a.block.rounded-lg[aria-label]',
    },
    {
      what: 'a saved view, the whole query in its title (CustomerFiltersClient)',
      raw: 'button.flex-1.truncate.text-left.text-sm[type="button"][title="q=ZQX+Khalid+Shop&status=ACTIVE"]',
      clean: 'button.flex-1.truncate.text-left.text-sm[type="button"][title]',
    },
  ];
  const planted = /ZQX|018702|Khalid|Noor|Maha/;

  it.each(LEAKS)('a click breadcrumb on $what keeps the element and loses the words', ({ raw, clean }) => {
    const e = scrubEvent({ breadcrumbs: [{ category: 'ui.click', message: raw }] } as unknown as ErrorEvent);
    expect(e.breadcrumbs?.[0]?.message).toBe(clean);
  });

  it('reaches the same string in every carrier scrubText runs on, at any depth', () => {
    const [a, b, c, d] = LEAKS.map((l) => l.raw);
    const e = scrubEvent({
      type: 'transaction',
      transaction: a,
      breadcrumbs: [{ category: 'ui.input', message: b, data: { nested: { list: [c] } } }],
      spans: [{ description: c, data: { 'lcp.element': d, 'cls.source.1': [a] } }],
      contexts: { trace: { data: { 'lcp.element': b } }, custom: { deep: { deeper: { el: d } } } },
      extra: { lastClick: a },
      sdkProcessingMetadata: { dynamicSamplingContext: { trace_id: 't', public_key: 'k', transaction: b } },
    } as unknown as SentryEvent);
    expect(JSON.stringify(e)).not.toMatch(planted);
    expect(e.transaction).toBe(LEAKS[0]!.clean);
    expect((e.sdkProcessingMetadata?.dynamicSamplingContext as { transaction?: string }).transaction).toBe(LEAKS[1]!.clean);
  });

  it('strips a label on an ancestor too, and keeps the elements around it', () => {
    const e = scrubEvent({
      breadcrumbs: [{ category: 'ui.click', message: 'li.row[aria-label="ZQX Al Noor"] > button.x[type="button"][title="ZQX Noor"] > svg' }],
    } as unknown as ErrorEvent);
    expect(e.breadcrumbs?.[0]?.message).toBe('li.row[aria-label] > button.x[type="button"][title] > svg');
  });

  it('strips alt, and a label the SDK wrote with a quote or a bracket inside it', () => {
    // The SDK does not escape a value, so a legal name with quotes in it must not
    // end the match early and leave the rest of the name behind.
    const e = scrubEvent({
      breadcrumbs: [
        { category: 'ui.click', message: 'img.logo[alt="ZQX Noor logo"]' },
        { category: 'ui.click', message: 'input.c[aria-label="Select edit for ZQX "Noor"] Trading"][type="checkbox"]' },
        { category: 'ui.click', message: 'div[aria-label="ZQX Noor"] > input[aria-label="ZQX "Maha" LLC"]' },
      ],
    } as unknown as ErrorEvent);
    expect(e.breadcrumbs?.map((x) => x.message)).toEqual([
      'img.logo[alt]',
      'input.c[aria-label][type="checkbox"]',
      'div[aria-label] > input[aria-label]',
    ]);
  });

  it('removes to the end a value that never closes, rather than leave any of it', () => {
    const e = scrubEvent({ breadcrumbs: [{ message: 'button[aria-label="Remove filter Search: ZQX Kha' }] } as unknown as ErrorEvent);
    expect(e.breadcrumbs?.[0]?.message).toBe('button[aria-label]');
  });

  it('leaves type, name, ids, classes and ordinary text alone', () => {
    // The over-redaction guard: a selector that loses everything stops telling
    // anyone which control failed.
    const line = 'form#customer-form > input.w-full[type="search"][name="q"]';
    expect(scrubEvent({ breadcrumbs: [{ category: 'ui.input', message: line }] } as unknown as ErrorEvent).breadcrumbs?.[0]?.message).toBe(line);
    const prose = 'Warning: <div title="x"> received a title of 3 [not an attribute]';
    expect(scrubEvent({ breadcrumbs: [{ message: prose }] } as unknown as ErrorEvent).breadcrumbs?.[0]?.message).toBe(prose);
  });

  it('redacts q after a quote as well, and still after ? and & (the old query-pair rule)', () => {
    const e = scrubEvent({
      breadcrumbs: [
        { message: 'chose view "q=ZQX+Khalid&status=ACTIVE"' },
        { message: "chose view 'q=ZQX+Khalid'" },
        { category: 'navigation', data: { to: '/customers?status=ACTIVE&q=ZQX+Khalid' } },
      ],
    } as unknown as ErrorEvent);
    expect(e.breadcrumbs?.map((x) => x.message ?? x.data?.to)).toEqual([
      'chose view "q=[redacted]&status=ACTIVE"',
      "chose view 'q=[redacted]'",
      '/customers?status=ACTIVE&q=[redacted]',
    ]);
  });
});

describe('beforeBreadcrumb: a breadcrumb is scrubbed as it is recorded', () => {
  it('cleans a click selector in place and returns the same breadcrumb', () => {
    const b: Breadcrumb = { category: 'ui.click', message: 'a.block[aria-label="ZQX Al Maha · NMWC-018702"]', data: { 'ui.component_name': 'CustomerCard' } };
    const out = scrubBreadcrumb(b);
    expect(out).toBe(b);
    expect(out).toEqual({ category: 'ui.click', message: 'a.block[aria-label]', data: { 'ui.component_name': 'CustomerCard' } });
  });

  it('applies the same rules scrubEvent applies to a breadcrumb it carries', () => {
    const b: Breadcrumb = { category: 'console', message: 'failed for 91234567', data: { arguments: ['failed for', 91234567], logger: 'console' } };
    expect(scrubBreadcrumb(b)).toEqual({ category: 'console', message: 'failed for [phone]', data: { logger: 'console' } });
    const nav: Breadcrumb = { category: 'navigation', data: { from: '/customers', to: '/customers?q=ZQX+Khalid' } };
    expect(scrubBreadcrumb(nav).data).toEqual({ from: '/customers', to: '/customers?q=[redacted]' });
  });

  it("never rewrites the SDK's live data object, and keeps a fetch breadcrumb's span id", () => {
    // At record time a fetch breadcrumb's data IS the SDK's handlerData.fetchData;
    // the tracing handler reads __span from it afterwards to end the fetch span.
    const live = { method: 'GET', url: '/customers?q=ZQX+Khalid', __span: 'a968123456789abc' };
    const b: Breadcrumb = { category: 'fetch', data: live };
    const out = scrubBreadcrumb(b);
    expect(live).toEqual({ method: 'GET', url: '/customers?q=ZQX+Khalid', __span: 'a968123456789abc' });
    expect(out.data).not.toBe(live);
    expect(out.data).toEqual({ method: 'GET', url: '/customers?q=[redacted]', __span: 'a968123456789abc' });
  });
});

describe('beforeSendSpan: a span is scrubbed on its own, without its transaction', () => {
  type SpanJSON = ReturnType<typeof spanToJSON>;
  const span = (): SpanJSON => ({
    span_id: '9681234567812345',
    trace_id: 'ab96812345678cdef0123456789abcde',
    parent_span_id: 'f96812345678aaaa',
    start_timestamp: 1,
    timestamp: 2,
    op: 'ui.interaction.click',
    origin: 'auto.http.browser.inp',
    description: 'input.h-5[aria-label="Select edit for ZQX Al Noor Trading LLC"][type="checkbox"]',
    data: {
      'sentry.op': 'ui.interaction.click',
      transaction: '/customers?q=ZQX+Khalid',
      'lcp.element': 'a.block[aria-label="ZQX Al Maha · NMWC-018702"]',
      'browser.script.source_url': ['https://nmwc-cm.vercel.app/customers?q=ZQX+Khalid'],
      'inp.value': 312,
    },
    links: [{ trace_id: 'ab96812345678cdef0123456789abcde', span_id: '9681234567812345', attributes: { note: 'call 91234567' } }],
  });

  it('scrubs the name, every attribute at any depth, and the links', () => {
    const out = scrubSpan(span());
    expect(JSON.stringify(out)).not.toMatch(/ZQX|018702|Khalid|91234567/);
    expect(out.description).toBe('input.h-5[aria-label][type="checkbox"]');
    expect(out.data).toEqual({
      'sentry.op': 'ui.interaction.click',
      transaction: '/customers?q=[redacted]',
      'lcp.element': 'a.block[aria-label]',
      'browser.script.source_url': ['https://nmwc-cm.vercel.app/customers?q=[redacted]'],
      'inp.value': 312,
    });
    expect(out.links?.[0]?.attributes).toEqual({ note: 'call [phone]' });
  });

  it('keeps the ids, timing and op, which join the span to its trace', () => {
    const out = scrubSpan(span());
    const scrubbed = { description: undefined, data: undefined, links: undefined };
    expect({ ...out, ...scrubbed }).toEqual({ ...span(), ...scrubbed });
    expect(out.links?.[0]).toMatchObject({ trace_id: 'ab96812345678cdef0123456789abcde', span_id: '9681234567812345' });
  });

  it('returns a copy: the SDK hands over the live span attribute object, which must not change', () => {
    const input = span();
    const snapshot = JSON.parse(JSON.stringify(input)) as SpanJSON;
    const out = scrubSpan(input);
    expect(input).toEqual(snapshot);
    expect(out.data).not.toBe(input.data);
  });

  it('survives a span with no description, no data and no links', () => {
    const bare = { span_id: 's', trace_id: 't', start_timestamp: 0 } as unknown as SpanJSON;
    expect(scrubSpan(bare)).toEqual({ span_id: 's', trace_id: 't', start_timestamp: 0, data: {} });
  });
});

describe('the e-mail scrub is linear and redacts what it always did (adversarial pass after phase 2, finding 5)', () => {
  // The pattern lib/scrub.ts used before: the output the linear scan must keep.
  const OLD_EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
  const before = (s: string) => s.replace(OLD_EMAIL, '[email]');

  it('same output as the old pattern on a seeded random corpus of 100,000 strings', () => {
    // Single characters, and pieces that make addresses and near misses likely.
    const PIECES = [...'ab1_.+-@@ /?=%[]', '\u00e9', '\0', 'x@y.z', '@b.', '.c'];
    const wrong: string[] = [];
    let redacted = 0;
    let twoOrMore = 0;
    for (const s of seededStrings(5, 100_000, PIECES, 16)) {
      const want = before(s);
      if (want !== s) redacted++;
      if (want.split('[email]').length > 2) twoOrMore++;
      if (scrubEmails(s) !== want) wrong.push(s);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    // Not vacuous: a third of the corpus holds an address (33,606 with this
    // seed), and 6,330 strings hold two or more.
    expect(redacted).toBeGreaterThan(25_000);
    expect(twoOrMore).toBeGreaterThan(4_000);
  });

  it('keeps what the narrower rewrite first proposed would have let through', () => {
    // (?<![\w.+-])[\w.+-]{1,64}@… missed a local part over 64 characters, and
    // a second address glued on after a '+'.
    expect(scrubEmails('x'.repeat(80) + '@example.com')).toBe('[email]');
    expect(scrubEmails('a@b.c+d@e.f')).toBe(before('a@b.c+d@e.f'));
    expect(scrubEmails('a@b.c+d@e.f')).not.toContain('@');
    expect(scrubString('mail ali.said@example.com, not a@b or @x.y')).toBe(
      'mail [email], not a@b or @x.y'
    );
  });

  // Each took 0.8 to 1.4 s through the old pattern in local runs (Node 24);
  // through the scan each takes well under a millisecond, so 50 ms leaves room
  // for a slow CI runner and still fails the quadratic version by an order of
  // magnitude.
  const HOSTILE: Array<[string, string]> = [
    ['20,000 word characters', 'a'.repeat(20_000)],
    ['20,000 word characters, then @', 'a'.repeat(20_000) + '@'],
    ['a. to 20,000 characters', 'a.'.repeat(10_000)],
    ['a+ to 20,000 characters, then @b', 'a+'.repeat(10_000) + '@b'],
    ['a@ then 20,000 domain characters and no dot', 'a@' + 'b'.repeat(20_000)],
  ];
  it.each(HOSTILE)('%s scrubs in under 50 ms', (_name, s) => {
    expect(fastestMs(() => scrubEmails(s))).toBeLessThan(50);
    expect(fastestMs(() => scrubString(s))).toBeLessThan(50);
  });
});

/**
 * Qareen (2026-12): a salesman's questions, the answers, his notes and who he is pass through
 * this server on their way to and from another NMWC system. They are ordinary words, so no
 * pattern recognises them: they are removed by where they stand. The whole-envelope proof, with
 * the real SDK and the real client, is tests/unit/sentry-envelope.test.ts; these pin the rules.
 */
describe('Qareen: his words, who he is and the call itself stay out of Sentry', () => {
  type SpanJSON = ReturnType<typeof spanToJSON>;
  const HOST = 'engine.example.test';
  const ENGINE = `https://${HOST}/api/v1/qareen`;
  const W = {
    question: 'How much does Blue Door owe me',
    answer: 'Blue Door owes you the July bill',
    note: 'bring the cooler key to Blue Door',
    keyId: 'made-up-id-01',
    timestamp: '1766102400000',
    actor: Buffer.from(JSON.stringify({ v: 1, id: 'cqareenfixture0000000001' })).toString('base64url'),
    signature: `v1=${'c5'.repeat(32)}`,
    host: HOST,
  };
  const HEADERS = {
    'X-Qareen-Key-Id': W.keyId,
    'x-qareen-timestamp': W.timestamp,
    'X-QAREEN-Actor': W.actor,
    'X-Qareen-Signature': W.signature,
  };
  const left = (out: unknown) => {
    const text = JSON.stringify(out);
    return Object.entries(W).filter(([, v]) => text.includes(v)).map(([k]) => k);
  };
  /** One event with his words in every place an event has for words. */
  const everywhere = (): SentryEvent =>
    structuredClone({
      message: W.answer,
      logentry: { message: W.question, params: [W.note] },
      request: { headers: { ...HEADERS, 'user-agent': 'u' }, data: W.question },
      extra: {
        'server_action_form_data.text': W.question,
        server_action_result: { body: { answer: W.answer } },
        note: W.note,
      },
      tags: { q: W.question },
      fingerprint: [W.question],
      user: { id: 'u1', username: W.note, segment: W.answer },
      contexts: { trace: { trace_id: 't', span_id: 's' }, state: { draft: W.question } },
      exception: {
        values: [
          {
            type: 'Error',
            value: `${W.question} ${W.answer} ${W.note}`,
            mechanism: { type: 'x', handled: false, data: { said: W.note } },
            stacktrace: { frames: [{ filename: 'a.ts', lineno: 7, function: 'f', vars: { text: W.question } }] },
          },
        ],
      },
      breadcrumbs: [
        {
          category: 'http',
          level: 'info',
          message: W.question,
          data: {
            url: `${ENGINE}/me/chat?lang=en`,
            'http.query': `?lang=${W.keyId}`,
            'http.method': 'POST',
            status_code: 200,
            headers: HEADERS,
            request_body: { text: W.question },
            response_body: W.answer,
          },
        },
        { category: 'console', level: 'error', message: W.answer, data: { logger: 'console', extra: W.note } },
        { category: 'navigation', data: { from: '/today', to: '/qareen', said: W.note } },
      ],
    }) as unknown as SentryEvent;

  const PLACES: Array<[string, Partial<SentryEvent>]> = [
    ['a page, as a build names it', { contexts: { nextjs: { router_path: '/(app)/qareen/page', route_type: 'render' } } }],
    ['a page in a group of its own', { contexts: { nextjs: { router_path: '/(app)/qareen/(day)/page' } } }],
    ['the chat page', { contexts: { nextjs: { router_path: '/(app)/qareen/chat/page', route_type: 'action' } } }],
    ['only the address that was asked for', { contexts: { nextjs: { request_path: '/qareen/chat?_rsc=1' } } }],
    ['the route', { contexts: { nextjs: { router_path: '/api/qareen/[op]' } } }],
    ['a trace of a page', { type: 'transaction', transaction: 'POST /(app)/qareen/page' } as Partial<SentryEvent>],
    ['a trace of a page, by its short name', { transaction: 'RSC GET /qareen' }],
    ['a trace of the route', { transaction: 'POST /api/qareen/[op]' }],
    ['the browser, on the page', { request: { url: 'https://crm.example.test/qareen?x=1' } }],
    ['the browser, by the name of the page', { transaction: '/qareen/chat' }],
    ...QAREEN_ACTIONS.map((name): [string, Partial<SentryEvent>] => [
      `${name}, if a helper writes its name`,
      { transaction: `serverAction/${name}` },
    ]),
  ];

  it.each(PLACES)('%s: every place an event has for words is empty', (_name, place) => {
    const event = everywhere();
    const e = scrubEvent({
      ...event,
      ...place,
      request: { ...event.request, ...place.request },
      contexts: { ...event.contexts, ...place.contexts },
    } as SentryEvent);
    expect(left(e)).toEqual([]);
    expect(JSON.stringify(e)).not.toMatch(/x-qareen-|server_action_/i);
  });

  it('so it is in an event that is only a warning', () => {
    const e = scrubEvent({ ...everywhere(), level: 'warning', transaction: 'POST /(app)/qareen/page' });
    expect(left(e)).toEqual([]);
  });

  it('what is worth having stays: the kind of error, where, on which page, its Reference, and how the call ended', () => {
    const event = everywhere();
    event.transaction = 'POST /(app)/qareen/chat/page';
    event.contexts!.nextjs = { router_path: '/(app)/qareen/chat/page', request_path: '/qareen/chat?_rsc=1', route_type: 'action' };
    const e = scrubEvent(event as ErrorEvent, {
      originalException: Object.assign(new Error('x'), { digest: '2847590223' }),
    });
    expect(e).toEqual({
      transaction: 'POST /(app)/qareen/chat/page',
      message: '[qareen]',
      request: { headers: { 'user-agent': 'u' } },
      tags: { digest: '2847590223' },
      user: { id: 'u1' },
      contexts: {
        trace: { trace_id: 't', span_id: 's' },
        nextjs: { router_path: '/(app)/qareen/chat/page', request_path: '/(app)/qareen/chat/page', route_type: 'action' },
      },
      exception: {
        values: [
          {
            type: 'Error',
            value: '[qareen]',
            mechanism: { type: 'x', handled: false },
            stacktrace: { frames: [{ filename: 'a.ts', lineno: 7, function: 'f' }] },
          },
        ],
      },
      breadcrumbs: [
        {
          category: 'http',
          level: 'info',
          data: { url: '[engine]/api/v1/qareen/me/chat', 'http.method': 'POST', status_code: 200 },
        },
        { category: 'console', level: 'error', data: {} },
        { category: 'navigation', data: { from: '/today', to: '/qareen' } },
      ],
    });
  });

  it('what Sentry’s server-action helper records goes from any event, whatever page it names', () => {
    const e = scrubEvent({
      extra: { 'server_action_form_data.text': W.question, server_action_result: { answer: W.answer }, kept: 'yes' },
    } as unknown as ErrorEvent);
    expect(e.extra).toEqual({ kept: 'yes' });
  });

  it('on another page’s event, a call to the engine keeps its path, method and status, and nothing else', () => {
    const crumb = {
      url: `${ENGINE}/me/chat?before=${W.keyId}`,
      'http.query': `?before=${W.keyId}`,
      'http.method': 'GET',
      status_code: 200,
      headers: HEADERS,
      request_body: W.question,
      response_body: W.answer,
      'server.address': HOST,
    };
    const e = scrubEvent({ transaction: 'GET /customers', breadcrumbs: [{ category: 'http', data: crumb }] } as unknown as ErrorEvent);
    const kept = { url: '[engine]/api/v1/qareen/me/chat', 'http.method': 'GET', status_code: 200 };
    expect(e.breadcrumbs?.[0]?.data).toEqual(kept);
    // As recorded in the browser too, where it waits for whatever event comes next.
    expect(scrubBreadcrumb({ category: 'http', data: crumb }).data).toEqual(kept);
  });

  /** The two spans one call makes: the SDK's own, and Next's around it. */
  const SPANS = [
    {
      description: `POST ${ENGINE}/me/chat`,
      data: {
        'sentry.op': 'http.client',
        'sentry.origin': 'auto.http.otel.node_fetch',
        'http.request.method': 'POST',
        'url.full': `${ENGINE}/me/chat?lang=en`,
        'url.path': '/api/v1/qareen/me/chat',
        'url.query': '?lang=en',
        'server.address': HOST,
        'server.port': 443,
        'network.peer.address': '192.0.2.7',
        'http.request.header.x-qareen-actor': [W.actor],
        'http.request.header.x_qareen_signature': [W.signature],
        'http.response.status_code': 202,
      },
    },
    {
      description: `fetch POST ${ENGINE}/me/chat?lang=en`,
      data: {
        'http.url': `${ENGINE}/me/chat?lang=en`,
        'http.method': 'POST',
        'net.peer.name': HOST,
        'next.span_name': `fetch POST ${ENGINE}/me/chat?lang=en`,
      },
    },
  ];
  const CLEAN = [
    {
      description: 'POST [engine]/api/v1/qareen/me/chat',
      data: {
        'sentry.op': 'http.client',
        'sentry.origin': 'auto.http.otel.node_fetch',
        'http.request.method': 'POST',
        'url.full': '[engine]/api/v1/qareen/me/chat',
        'url.path': '/api/v1/qareen/me/chat',
        'http.response.status_code': 202,
      },
    },
    {
      description: 'fetch POST [engine]/api/v1/qareen/me/chat',
      data: { 'http.url': '[engine]/api/v1/qareen/me/chat', 'http.method': 'POST' },
    },
  ];

  it('so do its spans, inside a trace and on their own', () => {
    const e = scrubEvent({ type: 'transaction', transaction: 'GET /customers', spans: structuredClone(SPANS) } as unknown as SentryEvent);
    expect(e.spans).toEqual(CLEAN);
    expect(SPANS.map((s) => scrubSpan(structuredClone(s) as unknown as SpanJSON))).toEqual(CLEAN);
  });

  it('the headers go wherever they are written out: in a text, in a text inside a text, in a list, by name', () => {
    const object = JSON.stringify(HEADERS);
    const texts = [
      `sent X-Qareen-Key-Id: ${W.keyId}, x-qareen-timestamp=${W.timestamp} and x-qareen-actor: ${W.actor}`,
      `bad headers ${object}`,
      `bad request ${JSON.stringify({ init: object })}`,
      `${W.actor} did not match ${W.signature}`,
      `cannot reach https://${HOST}/api/v1/qareen/me/day?lang=en now`,
    ];
    const flat = Object.entries(HEADERS).flat();
    const e = scrubEvent({
      transaction: 'GET /customers',
      message: texts.join(' | '),
      exception: { values: texts.map((value) => ({ type: 'Error', value })) },
      breadcrumbs: [{ message: texts[0], data: { url: 'https://other.example.test/', list: flat, pairs: Object.entries(HEADERS) } }],
      extra: {
        flat,
        call: { headers: HEADERS, kept: 1 },
        attributes: { 'http.request.header.x_qareen_key_id': W.keyId },
      },
    } as unknown as ErrorEvent);
    expect(left(e)).toEqual([]);
    expect(e.extra?.call).toEqual({ headers: {}, kept: 1 });
    expect(e.extra?.attributes).toEqual({});
    expect(e.exception?.values?.[4]?.value).toBe('cannot reach [engine]/api/v1/qareen/me/day now');
    expect(e.breadcrumbs?.[0]?.data?.url).toBe('https://other.example.test/');
  });

  it('what the browser notes on a page of Qareen loses its words at once: it may leave with a later page’s event', () => {
    const noted = () => [
      scrubBreadcrumb({ category: 'console', level: 'error', message: W.question, data: { logger: 'console', said: W.answer } }),
      scrubBreadcrumb({ category: 'fetch', data: { method: 'POST', url: '/api/qareen/ask', status_code: 200, body: W.note, __span: 'a1' } }),
    ];
    try {
      window.history.replaceState(null, '', '/qareen/chat?x=1');
      expect(noted()).toEqual([
        { category: 'console', level: 'error', data: {} },
        { category: 'fetch', data: { method: 'POST', url: '/api/qareen/ask', status_code: 200, __span: 'a1' } },
      ]);
    } finally {
      window.history.replaceState(null, '', '/');
    }
    // On any other page a breadcrumb is as it was.
    expect(noted()[0]).toEqual({ category: 'console', level: 'error', message: W.question, data: { logger: 'console', said: W.answer } });
  });

  it('an event of any other page loses nothing, even one whose name looks alike', () => {
    const plain = {
      message: 'v1=abc and a kept message',
      extra: { kept: 'yes', list: ['a', 'b'], server_action: 'kept' },
      tags: { a: 'b' },
      fingerprint: ['x'],
      user: { id: 'u1', segment: 's' },
      contexts: { custom: { a: 'b' }, trace: { trace_id: 't', data: { 'server.address': 'db.example.test' } } },
      exception: {
        values: [
          {
            type: 'Error',
            value: 'kept',
            mechanism: { type: 'x', data: { a: 1 } },
            stacktrace: { frames: [{ filename: 'a.ts', vars: { a: 1 } }] },
          },
        ],
      },
      breadcrumbs: [
        { category: 'console', message: 'kept', data: { logger: 'console' } },
        { category: 'http', data: { url: 'https://photos.example.test/x', 'http.query': '?x=1', 'server.address': 'a' } },
      ],
      spans: [
        {
          description: 'GET https://other.example.test/api/v1/other',
          data: { 'url.full': 'https://other.example.test/api/v1/other?a=1', 'server.address': 'other.example.test' },
        },
        {
          description: 'GET https://other.example.test/api/v1/qareenish',
          data: { 'url.path': '/api/v1/qareenish', 'server.address': 'other.example.test' },
        },
      ],
    };
    const others = ['GET /customers', 'GET /(app)/today/page', 'GET /qareenish', 'GET /customers/qareen'];
    for (const transaction of [...others, 'POST /api/forms/[form]']) {
      const event = { ...structuredClone(plain), transaction } as unknown as SentryEvent;
      const before = structuredClone(event);
      expect(scrubEvent(event), transaction).toEqual(before);
    }
  });

  it.each([
    ['a header that never ends', `x-qareen-actor: ${'b'.repeat(200_000)}`],
    ['a header name again and again', 'x-qareen-key-id'.repeat(13_000)],
    ['a header name and quotes', `x-qareen-actor${'\\"'.repeat(100_000)}`],
    ['a signature that never ends', `v1=${'a'.repeat(200_000)}`],
    ['an address that never ends', `qareen https://${'a'.repeat(200_000)}`],
    ['addresses without a path', `qareen ${'https://a'.repeat(22_000)}`],
    ['groups that never close', `/qareenish ${' /(a)'.repeat(40_000)}`],
  ])('reads %s in no time', (_name, text) => {
    const event = () => scrubEvent({ transaction: text, message: text } as unknown as SentryEvent);
    expect(fastestMs(event)).toBeLessThan(250);
  });
});

/**
 * Part 2 (2026-12): "Shops near you". A salesman's position passes through one call of his phone
 * and one of this server, and must not stay in an error report of either. It goes by the names of
 * its parts and never by the look of a number: shop positions are written in texts and under names
 * of their own, and a report about a shop must stay readable.
 */
describe('Qareen: where a salesman stands stays out of Sentry', () => {
  const AT = { lat: 20.123456, lon: 57.654321, accuracyM: 12 };
  /** As a browser hands it over. */
  const FIX = { coords: { latitude: 20.123456, longitude: 57.654321, accuracy: 12 }, timestamp: 1 };
  const NUMBERS = /20\.1234|57\.6543/;

  it('it is gone from an event of any page, however deep it lies, and what stands beside it is not', () => {
    const e = scrubEvent({
      transaction: 'GET /customers',
      contexts: { geo: { ...FIX, kept: 1 }, state: { list: [{ at: AT, kept: 2 }] } },
      extra: { position: AT, kept: 'yes', deep: { deeper: [[{ ...AT, name: 'x' }]] } },
      breadcrumbs: [{ category: 'app', data: { ...AT, kept: 3, nested: [FIX] } }],
      spans: [{ description: 'locate', data: { ...AT, kept: 4 } }],
    } as unknown as SentryEvent);
    expect(JSON.stringify(e)).not.toMatch(NUMBERS);
    expect(e.contexts).toEqual({ geo: { timestamp: 1, kept: 1 }, state: { list: [{ at: {}, kept: 2 }] } });
    expect(e.extra).toEqual({ position: {}, kept: 'yes', deep: { deeper: [[{ name: 'x' }]] } });
    expect(e.breadcrumbs?.[0]?.data).toEqual({ kept: 3, nested: [{ timestamp: 1 }] });
    expect(e.spans?.[0]?.data).toEqual({ kept: 4 });
  });

  it.each(['lat', 'lon', 'accuracyM', 'coords'])('each part goes by itself: %s', (name) => {
    const e = scrubEvent({ extra: { [name]: 20.123456, kept: 1 } } as unknown as SentryEvent);
    expect(e.extra).toEqual({ kept: 1 });
  });

  it('it is gone from a breadcrumb as it is recorded, and from a span that travels on its own', () => {
    const crumb: Breadcrumb = { category: 'fetch', data: { url: '/api/customers', body: AT, last: [FIX] } };
    expect(scrubBreadcrumb(crumb).data).toEqual({ url: '/api/customers', body: {}, last: [{ timestamp: 1 }] });
    const span = { description: 'locate', data: { ...AT, 'sentry.op': 'task' } } as unknown as ReturnType<typeof spanToJSON>;
    expect(scrubSpan(span).data).toEqual({ 'sentry.op': 'task' });
  });

  it('a shop’s position in a text, or under a name of its own, stays as it was', () => {
    const shop = { gpsLat: 23.588, gpsLng: 58.3829, latest: 'a', flat: 'b', long: 'c', lonely: 'd', coordsSource: 'e' };
    const e = scrubEvent({ message: 'lat 23.5880 lng 58.3829', extra: { ...shop } } as unknown as SentryEvent);
    expect(e.message).toBe('lat 23.5880 lng 58.3829');
    expect(e.extra).toEqual(shop);
  });
});
