// @vitest-environment node
/**
 * Qareen (2026-12): the words the CRM owns on Qareen's screens (lib/qareen/i18n.ts), in English
 * and in Arabic. The engine sends codes and finished sentences; these are the words around them.
 * What this file holds them to:
 *
 *   - whatever the engine may answer, he reads a line of ours for it, in the language he chose;
 *   - both languages say the same: no text, no gap to fill and no number stands in one only;
 *   - the lines the owner approved stand letter for letter, and no text of ours names a company,
 *     a price, an offer or a cap;
 *   - a date is written from its own digits: no clock, no time zone and no locale of the phone.
 *
 * Both tables are read from the source, so a text that is added later is held to the same.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { ChatLog } from '@/components/qareen/ChatLog';
import { StateCard } from '@/components/qareen/StateCard';
import { chat, startChat, type ChatState } from '@/lib/qareen/chat-state';
import { dateLine, dayHeading, noteDate, questionsLeft, t, type StringKey } from '@/lib/qareen/i18n';
import { ANSWER_CODES, NOT_TAKEN, QUICK_IDS, STATUSES, type ChatPage, type Turn } from '@/lib/qareen/schema';

const LANGS = ['en', 'ar'] as const;
type Lang = (typeof LANGS)[number];

/** One of the two tables as it is written: every key with its text. */
function written(name: 'EN' | 'AR'): Map<string, string> {
  const file = 'lib/qareen/i18n.ts';
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const out = new Map<string, string>();
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && n.name.getText(sf) === name && n.initializer) {
      const table = ts.isAsExpression(n.initializer) ? n.initializer.expression : n.initializer;
      for (const p of ts.isObjectLiteralExpression(table) ? table.properties : []) {
        if (!ts.isPropertyAssignment(p) || !ts.isStringLiteralLike(p.name) || !ts.isStringLiteralLike(p.initializer)) {
          throw new Error(`${name}: not a key with a text: ${p.getText(sf)}`);
        }
        out.set(p.name.text, p.initializer.text);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
const TEXTS: Record<Lang, Map<string, string>> = { en: written('EN'), ar: written('AR') };
const KEYS = [...TEXTS.en.keys()] as StringKey[];
/** For each text that holds one: what the pattern finds in it. */
const found = (lang: Lang, pattern: RegExp): Record<string, string[]> =>
  Object.fromEntries(
    [...TEXTS[lang]].map(([k, v]) => [k, v.match(pattern) ?? []] as const).filter(([, hits]) => hits.length > 0)
  );

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the two tables', () => {
  it('hold the same texts, and each is printed as it is written', () => {
    expect(KEYS.length).toBeGreaterThan(60);
    expect([...TEXTS.ar.keys()].sort()).toEqual([...KEYS].sort());
    for (const lang of LANGS) {
      for (const key of KEYS) expect(t(lang, key), `${key}, ${lang}`).toBe(TEXTS[lang].get(key));
    }
  });

  it('no text is empty or begins or ends with a space', () => {
    for (const lang of LANGS) {
      expect([...TEXTS[lang]].filter(([, v]) => v === '' || v !== v.trim())).toEqual([]);
    }
  });

  it('what has to be filled in is the same in both languages', () => {
    const gaps = found('en', /\{\w+\}/g);
    expect(Object.keys(gaps).length).toBeGreaterThan(5);
    // One question and two have their own lines, without a gap, in both.
    expect(found('ar', /\{\w+\}/g)).toEqual(gaps);
  });

  it('nothing that is the engine’s to say is among them: no brand, no tagline, no question to tap', () => {
    const engines = new RegExp(['brand', 'tagline', 'quick', 'question', ...QUICK_IDS].join('|'), 'i');
    expect(engines.test('head.tagline')).toBe(true);
    expect(KEYS.filter((k) => engines.test(k))).toEqual([]);
  });

  it('there is no notice that Qareen is "off": the engine never says why it rests', () => {
    expect(KEYS.filter((k) => k.startsWith('notice.')).sort()).toEqual([
      'notice.busy',
      'notice.lastNotSent',
      'notice.limit',
      'notice.long',
      'notice.noSignal',
      'notice.others',
      'notice.rest',
      'notice.sendFailed',
      'notice.signedOut',
    ]);
  });
});

describe('a text with a gap', () => {
  it('is filled with the value as it is, also one that looks like a pattern or like a gap', () => {
    expect(t('en', 'day.noteFrom', { date: 'Mon 3 Mar' })).toBe('from Mon 3 Mar');
    expect(t('en', 'day.noteFrom', { date: '$& $1 {date}' })).toBe('from $& $1 {date}');
    expect(t('ar', 'day.showAll', { n: 14 })).toBe('عرض الكل (14)');
    expect(t('en', 'day.showAll', { n: 0 })).toBe('Show all 0');
  });

  it('keeps the gap in sight when nothing is given for it', () => {
    expect(t('en', 'day.showAll')).toBe('Show all {n}');
    expect(t('en', 'day.showAll', { date: 'Mon 3 Mar' })).toBe('Show all {n}');
  });
});

describe('whatever the engine answers, he reads why, in his language', () => {
  /** What stands on the screen, without its markup. */
  const read = (screen: ReactElement): string =>
    renderToStaticMarkup(screen)
      .replace(/<[^>]*>/g, ' ')
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();

  const TURN: Turn = {
    day: '2031-03-04',
    turn: 3,
    question: 'How did I do?',
    questionDir: 'ltr',
    state: 'answered',
    answer: 'Well enough',
    answerDir: 'ltr',
    answerCode: null,
    beforeCorrection: false,
  };
  const page = (messages: Turn[]): ChatState => {
    const body: ChatPage = {
      status: 'ready',
      today: '2031-03-04',
      messages,
      nextBefore: null,
      available: true,
      left: 5,
      maxChars: 500,
      pending: null,
      retry: null,
      quickQuestions: [],
      dataTo: null,
    };
    return startChat({ state: 'answered', body }, 0);
  };
  const log = (lang: Lang, s: ChatState) => {
    const nothing = () => {};
    const props = { lang, s, waits: null, live: true, quiet: false, logRef: { current: null }, onEarlier: nothing, onCheck: nothing, onAgain: nothing };
    return read(createElement(ChatLog, props));
  };

  const CARD: Record<Exclude<(typeof STATUSES)[number], 'ready'>, StringKey[]> = {
    not_ready: ['state.notReady.title', 'state.notReady.body'],
    no_page_today: ['state.dayOff.title', 'state.dayOff.body'],
    not_linked: ['state.notLinked.title', 'state.notLinked.body'],
    not_covered: ['state.notCovered.title', 'state.notCovered.body'],
    switched_off: ['state.switchedOff.title', 'state.switchedOff.body'],
    not_in_pilot: ['state.notInPilot.title', 'state.notInPilot.body'],
    not_salesman: ['state.notLinked.title', 'state.notLinked.body'],
  };
  it.each(STATUSES.filter((s) => s !== 'ready'))('the status %s has a card', (kind) => {
    for (const lang of LANGS) {
      const words = CARD[kind].map((key) => t(lang, key)).join(' ');
      expect(read(createElement(StateCard, { lang, kind })), lang).toBe(words);
    }
  });

  const SAID: Record<(typeof NOT_TAKEN)[number], StringKey[]> = {
    busy: ['notice.busy'],
    // The chat is closed then: that his words were not sent is not to be seen from the box.
    limited: ['notice.limit', 'notice.lastNotSent'],
    allowance: ['notice.limit', 'notice.lastNotSent'],
    resting: ['notice.rest'],
    too_long: ['notice.long'],
    // Only an empty box is answered so, and an empty box is never sent.
    empty: [],
  };
  it.each(NOT_TAKEN)('a question that was not taken, %s, is explained under the chat', (outcome) => {
    const typed = chat(page([TURN]), { type: 'typed', text: 'And today?' });
    const sent = chat(typed, { type: 'send', id: 'one' });
    const s = chat(sent, { type: 'asked', reply: { kind: 'answered', body: { outcome } }, sentAt: 0 });
    for (const lang of LANGS) {
      const notices = KEYS.filter((k) => k.startsWith('notice.')).filter((k) => log(lang, s).includes(t(lang, k)));
      expect(notices, lang).toEqual(SAID[outcome]);
    }
  });

  const INSTEAD: Record<NonNullable<Turn['answerCode']>, StringKey> = {
    failed: 'answer.failed',
    refused: 'answer.refused',
    unfinished: 'answer.unfinished',
    unknown: 'state.unreachable.title',
  };
  it.each([...ANSWER_CODES, 'unknown'] as const)('a turn without an answer, %s, says so in its place', (answerCode) => {
    const s = page([{ ...TURN, state: 'failed', answer: null, answerCode }]);
    for (const lang of LANGS) {
      expect(log(lang, s), lang).toContain(`${t(lang, 'chat.qareen')} ${t(lang, INSTEAD[answerCode])}`);
    }
  });
});

describe('how many questions are left', () => {
  it.each([
    [0, 'بقي لك 0 سؤال اليوم'],
    [1, 'بقي لك سؤال واحد اليوم'],
    [2, 'بقي لك سؤالان اليوم'],
    [3, 'بقيت لك 3 أسئلة اليوم'],
    [10, 'بقيت لك 10 أسئلة اليوم'],
    [11, 'بقي لك 11 سؤالًا اليوم'],
    [99, 'بقي لك 99 سؤالًا اليوم'],
    [100, 'بقي لك 100 سؤال اليوم'],
  ])('%i in Arabic, in the form that its number asks for', (n, line) => {
    expect(questionsLeft('ar', n)).toBe(line);
  });

  it.each([
    [1, '1 question left today'],
    [2, '2 questions left today'],
    [5, '5 questions left today'],
  ])('%i in English', (n, line) => {
    expect(questionsLeft('en', n)).toBe(line);
  });
});

describe('dates', () => {
  /** Every month, every day of the week. Monday is written as the engine writes it. */
  const LINES: Array<[string, string, string]> = [
    ['2031-01-05', 'Sun 5 Jan', 'الأحد 5 يناير'],
    ['2031-02-03', 'Mon 3 Feb', 'الإثنين 3 فبراير'],
    ['2031-03-04', 'Tue 4 Mar', 'الثلاثاء 4 مارس'],
    ['2031-04-02', 'Wed 2 Apr', 'الأربعاء 2 أبريل'],
    ['2031-05-01', 'Thu 1 May', 'الخميس 1 مايو'],
    ['2031-06-06', 'Fri 6 Jun', 'الجمعة 6 يونيو'],
    ['2031-07-05', 'Sat 5 Jul', 'السبت 5 يوليو'],
    ['2031-08-31', 'Sun 31 Aug', 'الأحد 31 أغسطس'],
    ['2031-09-01', 'Mon 1 Sep', 'الإثنين 1 سبتمبر'],
    ['2031-10-14', 'Tue 14 Oct', 'الثلاثاء 14 أكتوبر'],
    ['2031-11-19', 'Wed 19 Nov', 'الأربعاء 19 نوفمبر'],
    ['2031-12-25', 'Thu 25 Dec', 'الخميس 25 ديسمبر'],
    ['2032-02-29', 'Sun 29 Feb', 'الأحد 29 فبراير'],
  ];

  it.each(LINES)('%s is "%s" and "%s"', (iso, en, ar) => {
    expect(dateLine('en', iso)).toBe(en);
    expect(dateLine('ar', iso)).toBe(ar);
  });

  it('are the same in whatever time zone they are drawn: the server’s, the phone’s, any', () => {
    for (const zone of ['UTC', 'Asia/Muscat', 'Pacific/Auckland', 'America/Los_Angeles']) {
      vi.stubEnv('TZ', zone);
      expect(LINES.map(([iso]) => dateLine('en', iso)), zone).toEqual(LINES.map(([, en]) => en));
      expect(dayHeading('en', '2031-03-03', '2031-03-04'), zone).toBe('Yesterday');
    }
  });

  it('the days of the chat read Today, Yesterday, or their date; over a new year and a leap day too', () => {
    expect(dayHeading('en', '2031-03-04', '2031-03-04')).toBe('Today');
    expect(dayHeading('ar', '2031-03-04', '2031-03-04')).toBe('اليوم');
    expect(dayHeading('en', '2030-12-31', '2031-01-01')).toBe('Yesterday');
    expect(dayHeading('ar', '2030-12-31', '2031-01-01')).toBe('أمس');
    expect(dayHeading('en', '2032-02-29', '2032-03-01')).toBe('Yesterday');
    expect(dayHeading('en', '2032-02-28', '2032-03-01')).toBe('Sat 28 Feb');
    // Later than the engine's today: a date, never "Yesterday".
    expect(dayHeading('en', '2031-03-05', '2031-03-04')).toBe('Wed 5 Mar');
  });

  it('while it is not known which day it is, no day is called today or yesterday', () => {
    expect(dayHeading('en', '2031-03-04', '')).toBe('Tue 4 Mar');
    expect(dayHeading('ar', '2031-03-03', '')).toBe('الإثنين 3 مارس');
  });

  it('a note’s date is printed as the engine wrote it; a bare one is still made readable', () => {
    expect(noteDate('en', 'Tue 4 Mar')).toBe('Tue 4 Mar');
    expect(noteDate('ar', 'الثلاثاء 4 مارس')).toBe('الثلاثاء 4 مارس');
    expect(noteDate('en', 'after 2031-03-04')).toBe('after 2031-03-04');
    expect(noteDate('en', '2031-03-04')).toBe('Tue 4 Mar');
    expect(noteDate('ar', '2031-03-04')).toBe('الثلاثاء 4 مارس');
  });

  it('digits are Western everywhere, in Arabic too', () => {
    const OTHER = /[\u0660-\u0669\u06f0-\u06f9]/;
    expect(OTHER.test('٣ أسئلة')).toBe(true);
    const made = LINES.map(([iso]) => dateLine('ar', iso));
    for (let n = 0; n <= 120; n++) made.push(questionsLeft('ar', n));
    expect([...TEXTS.ar.values(), ...TEXTS.en.values(), ...made].filter((v) => OTHER.test(v))).toEqual([]);
  });
});

describe('the owner’s texts', () => {
  const APPROVED: Array<[StringKey, string, string]> = [
    [
      'chat.privacy',
      "Qareen is the company's AI helper. Everything you write here is saved and the BI team can read it. It can be wrong — the cards on your page are the correct figures.",
      'قرين مساعد يعمل بالذكاء الاصطناعي تابع للشركة. كل ما تكتبه هنا يُحفظ ويستطيع فريق BI قراءته. وقد يخطئ قرين — الأرقام الصحيحة هي التي في صفحتك.',
    ],
    [
      'nearby.notice',
      'Qareen uses your location to find shops near you. Your positions today are kept for 90 days and BI can see them.',
      'يستخدم قرين موقعك ليجد المحلات القريبة منك. تُحفظ مواقعك لهذا اليوم لمدة 90 يوماً ويمكن لفريق BI الاطلاع عليها.',
    ],
    [
      'notice.limit',
      'That is all for today — I am back with your next page.',
      'انتهت أسئلة اليوم — أعود إليك مع صفحتك القادمة.',
    ],
    [
      'notice.rest',
      "Qareen's chat is resting just now. Your page still works.",
      'محادثة قرين متوقفة مؤقتًا. صفحتك ما زالت تعمل.',
    ],
    [
      'notice.long',
      'That message is too long. Please send it in shorter parts.',
      'الرسالة طويلة جدًا. أرسلها على أجزاء أقصر من فضلك.',
    ],
    [
      'notice.busy',
      'I am still answering your last question — a moment, please.',
      'ما زلت أجيب عن سؤالك السابق — لحظة من فضلك.',
    ],
    [
      'answer.failed',
      "Sorry — I could not answer this time. It does not count against today's questions. Please try again.",
      'عذرًا — لم أستطع الإجابة هذه المرة. لا يُحسب هذا من أسئلة اليوم. حاول مرة أخرى من فضلك.',
    ],
    [
      'answer.refused',
      'I cannot help with that one. Ask me about your sales, your customers, your plan or what to collect.',
      'لا أستطيع المساعدة في هذا. اسألني عن مبيعاتك أو عملائك أو خطتك أو ما تحصّله.',
    ],
    [
      'answer.unfinished',
      'I could not finish looking that up. Please ask again in a simpler way.',
      'لم أستطع إكمال البحث عن ذلك. اسأل مرة أخرى بطريقة أبسط من فضلك.',
    ],
    // These five on 2026-12-24.
    [
      'notice.signedOut',
      'Your sign-in has ended. Sign in again.',
      'انتهى تسجيل دخولك. سجّل الدخول مرة أخرى.',
    ],
    [
      'nearby.notFound',
      'Your position was not found. These are the shops suggested for your route.',
      'تعذّر العثور على موقعك. هذه هي المحلات المقترحة لخطك.',
    ],
    [
      'notice.noSignal',
      'No signal. Try again when you have signal.',
      'لا توجد إشارة. حاول مرة أخرى حين تتوفر الإشارة.',
    ],
    [
      'lang.notChanged',
      'The language was not changed. Try again.',
      'لم تتغيّر اللغة. حاول مرة أخرى.',
    ],
    ['notice.lastNotSent', 'Your last question was not sent.', 'لم يُرسل سؤالك الأخير.'],
  ];
  it.each(APPROVED)('%s stands letter for letter', (key, en, ar) => {
    expect(t('en', key)).toBe(en);
    expect(t('ar', key)).toBe(ar);
  });

  it('no company is named: the only names are Qareen, the CRM, BI, AI and Maps', () => {
    /** Words with a capital that do not begin a sentence. */
    const names = (text: string) =>
      [...text.matchAll(/[A-Z][\w-]*/g)]
        .filter((m) => !/(?:^|[.!?:] )$/.test(text.slice(0, m.index)))
        .map((m) => m[0]);
    expect(names('Qareen asks Acme-7 for it. Then it answers.')).toEqual(['Acme-7']);
    const english = new Set([...TEXTS.en.values()].flatMap(names));
    expect([...english].sort()).toEqual(['AI', 'BI', 'CRM', 'I', 'Maps', 'Qareen']);
    // In Arabic every name of ours is Arabic but one, and the button to English says so in English.
    const latin = found('ar', /(?<!\{)\b[A-Za-z]+\b/g);
    expect(latin).toEqual({ 'lang.en': ['English'], 'chat.privacy': ['BI'], 'nearby.notice': ['BI'] });
    for (const lang of LANGS) expect(found(lang, /https?:|www\.|@|\.com\b/gi)).toEqual({});
  });

  it('no price, no offer and no cap: the only numbers are the days a chat and a position are kept, and one or two questions', () => {
    const kept = { 'chat.history': ['30'], 'nearby.notice': ['90'] };
    expect(found('en', /\d+/g)).toEqual({ ...kept, 'chat.left.one': ['1'], 'chat.left.two': ['2'] });
    expect(found('ar', /\d+/g)).toEqual(kept);
    const offers = /\b(?:OMR|rials?|baisas?|prices?|offers?|discounts?|promotions?|bonus|free|cap|budget|maximum)\b|%/gi;
    expect('A free crate at a discount of 5%'.match(offers)).toEqual(['free', 'discount', '%']);
    expect(found('en', offers)).toEqual({});
    expect(found('ar', /ريال|بيسة|سعر|أسعار|عروض|خصم|تخفيض|مجان|ميزانية|%|٪/g)).toEqual({});
  });
});
