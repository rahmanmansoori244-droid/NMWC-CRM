/**
 * Qareen (2026-12): the words the CRM owns on Qareen's two screens, English and Arabic. Everything
 * about his work comes from the engine and is not here. The texts are the owner's: do not reword
 * one.
 *
 * Approved word for word, in English only: chat.privacy, the three answer.* lines, and notice.limit,
 * notice.rest, notice.long and notice.busy; and on 2026-12-24 notice.signedOut, notice.noSignal,
 * notice.lastNotSent, nearby.notFound and lang.notChanged; and on 2026-12-26 the new words of
 * notice.limit and chat.history, notice.others, update.* and gap.*. All the others, and everything in
 * Arabic, are drafts until he has seen sample pages, and the Arabic waits for a native reader
 * (docs/handover/04-PENDING-WORK.md, A11).
 */
import type { QareenLang } from './lang';

const EN = {
  'nav.qareen': 'Qareen',
  'lang.label': 'Language',
  'lang.en': 'English',
  'lang.ar': 'العربية',
  'lang.notChanged': 'The language was not changed. Try again.',
  'day.loading': 'Getting your day ready…',
  'day.ask': 'Ask Qareen',
  'day.notes': 'You told me:',
  'day.noteFrom': 'from {date}',
  'day.noteOn': 'for {date}',
  'day.noteDone': 'Done',
  'day.noteFailed': 'That note could not be closed. Try again.',
  'day.showAll': 'Show all {n}',
  'day.showFewer': 'Show fewer',
  'day.earlierChats': 'Your earlier chats',
  'common.retry': 'Try again',
  'state.notLinked.title': 'Qareen is not set up for you yet',
  'state.notLinked.body':
    'Your manager will tell you when it is ready. Everything else in the CRM works as usual.',
  'state.notInPilot.title': 'Qareen is not open for you yet',
  'state.notInPilot.body':
    'Your manager will tell you when it is ready. Everything else in the CRM works as usual.',
  'state.notCovered.title': 'Qareen does not cover your work yet',
  'state.notCovered.body': 'Everything else in the CRM works as usual.',
  'state.notReady.title': 'Your page for today is not ready yet',
  'state.notReady.body': 'It is made each morning once the sales data is in. Try again later.',
  'state.dayOff.title': 'No page today',
  'state.dayOff.body': 'Qareen makes a page for working days only.',
  'state.dayOff.next': 'Your next page is for {date}.',
  'state.switchedOff.title': 'Qareen is switched off for you',
  'state.switchedOff.body': 'Ask your manager if you think this is a mistake.',
  'state.unreachable.title': 'Qareen cannot be reached just now',
  'state.unreachable.body':
    'Your other work in the CRM is not affected. Try again in a few minutes.',
  'state.notConnected': 'Qareen is not connected on this copy of the CRM.',
  'chat.back': 'Back to my day',
  'chat.title': 'Ask Qareen',
  'chat.privacy':
    "Qareen is the company's AI helper. Everything you write here is saved and the BI team can read it. It can be wrong — the cards on your page are the correct figures.",
  'chat.history': 'Your chats of the last 30 days are shown here.',
  'chat.dataTo': 'Your figures run to {date}.',
  'chat.earlier': 'Show earlier messages',
  'chat.empty':
    'Ask about your sales, a shop, your plan or who to collect from — or tell me something to remember.',
  'chat.placeholder': 'Ask me, or tell me something…',
  'chat.send': 'Send',
  'chat.writing': 'Qareen is writing…',
  'chat.checkAgain': 'Tap to check again',
  'chat.beforeCorrection': "Before today's correction of your page:",
  'chat.closedNotReady': "You can ask again once today's page is ready.",
  'chat.closedDayOff': 'You can ask again on your next working day.',
  'chat.you': 'You:',
  'chat.qareen': 'Qareen:',
  'chat.today': 'Today',
  'chat.yesterday': 'Yesterday',
  'chat.left.one': '1 question left today',
  'chat.left.two': '2 questions left today',
  'chat.left.few': '{n} questions left today',
  'chat.left.many': '{n} questions left today',
  'chat.left.other': '{n} questions left today',
  'answer.failed':
    "Sorry — I could not answer this time. It does not count against today's questions. Please try again.",
  'answer.refused':
    'I cannot help with that one. Ask me about your sales, your customers, your plan or what to collect.',
  'answer.unfinished': 'I could not finish looking that up. Please ask again in a simpler way.',
  'notice.limit': 'That is all for today — I am back with your next page.',
  'notice.rest': "Qareen's chat is resting just now. Your page still works.",
  'notice.others': 'Others are asking just now. Send it again in a few seconds.',
  'notice.long': 'That message is too long. Please send it in shorter parts.',
  'notice.busy': 'I am still answering your last question — a moment, please.',
  'notice.sendFailed': 'Could not send. Your words are still in the box — try again.',
  'notice.signedOut': 'Your sign-in has ended. Sign in again.',
  'notice.noSignal': 'No signal. Try again when you have signal.',
  'notice.lastNotSent': 'Your last question was not sent.',
  'nearby.notice':
    'Qareen uses your location to find shops near you. Your positions today are kept for 90 days and BI can see them.',
  'nearby.allow': 'Use my location',
  'nearby.openMaps': 'Open in Maps',
  'nearby.denied': 'Location is off — showing the shops suggested for your route.',
  'nearby.notFound': 'Your position was not found. These are the shops suggested for your route.',
  'nearby.refresh': 'Refresh',
  'update.nearTitle': 'Customer data to update near you',
  'update.planTitle': "Customer data to update on today's plan",
  'update.count': 'Shops with something missing: {n}',
  'update.away': '{m} m away',
  'update.awayKm': '{km} km away',
  'update.inArea': 'in {area}',
  'update.open': 'Update',
  'update.how': 'Do it while you are at the shop: the form takes the location where you stand.',
  // Near to the labels of the update form (EnrichmentForm.tsx), which is English.
  'gap.location': 'Location',
  'gap.shopPhoto': 'Shop photo',
  'gap.address': 'Address',
  'gap.phone': 'Phone',
  'gap.contact': 'Contact person',
  'gap.channel': 'Channel',
  'gap.visitDay': 'Visit day',
  'gap.signboard': 'Signboard photo',
  'gap.subChannel': 'Sub-channel',
  'gap.crNumber': 'CR number',
  'gap.crCopy': 'CR document photo',
  'gap.more': '+{n}',
} as const;

export type StringKey = keyof typeof EN;

const AR: Record<StringKey, string> = {
  'nav.qareen': 'قرين',
  'lang.label': 'اللغة',
  'lang.en': 'English',
  'lang.ar': 'العربية',
  'lang.notChanged': 'لم تتغيّر اللغة. حاول مرة أخرى.',
  'day.loading': 'جارٍ تجهيز يومك…',
  'day.ask': 'اسأل قرين',
  'day.notes': 'قلتَ لي:',
  'day.noteFrom': 'منذ {date}',
  'day.noteOn': 'ليوم {date}',
  'day.noteDone': 'تمّ',
  'day.noteFailed': 'تعذّر إغلاق هذه الملاحظة. حاول مرة أخرى.',
  'day.showAll': 'عرض الكل ({n})',
  'day.showFewer': 'عرض أقل',
  'day.earlierChats': 'محادثاتك السابقة',
  'common.retry': 'حاول مرة أخرى',
  'state.notLinked.title': 'لم يُجهَّز قرين لك بعد',
  'state.notLinked.body': 'سيُبلغك مديرك حين يصبح جاهزًا. كل ما عدا ذلك في النظام يعمل كالمعتاد.',
  'state.notInPilot.title': 'قرين غير متاح لك بعد',
  'state.notInPilot.body': 'سيُبلغك مديرك حين يصبح جاهزًا. كل ما عدا ذلك في النظام يعمل كالمعتاد.',
  'state.notCovered.title': 'قرين لا يغطي عملك بعد',
  'state.notCovered.body': 'كل ما عدا ذلك في النظام يعمل كالمعتاد.',
  'state.notReady.title': 'صفحتك لهذا اليوم ليست جاهزة بعد',
  'state.notReady.body': 'تُجهَّز كل صباح بعد وصول بيانات المبيعات. حاول مرة أخرى لاحقًا.',
  'state.dayOff.title': 'لا توجد صفحة اليوم',
  'state.dayOff.body': 'يُجهّز قرين صفحة لأيام العمل فقط.',
  'state.dayOff.next': 'صفحتك القادمة ليوم {date}.',
  'state.switchedOff.title': 'أُوقف قرين عن حسابك حاليًا',
  'state.switchedOff.body': 'اسأل مديرك إن كنت ترى أن في ذلك خطأ.',
  'state.unreachable.title': 'تعذّر الوصول إلى قرين الآن',
  'state.unreachable.body': 'باقي عملك في النظام لا يتأثر. حاول مرة أخرى بعد دقائق.',
  'state.notConnected': 'قرين غير متصل بهذه النسخة من النظام.',
  'chat.back': 'العودة إلى يومي',
  'chat.title': 'اسأل قرين',
  'chat.privacy':
    'قرين مساعد يعمل بالذكاء الاصطناعي تابع للشركة. كل ما تكتبه هنا يُحفظ ويستطيع فريق BI قراءته. وقد يخطئ قرين — الأرقام الصحيحة هي التي في صفحتك.',
  'chat.history': 'تظهر هنا محادثاتك خلال آخر 30 يومًا.',
  'chat.dataTo': 'أرقامك حتى {date}.',
  'chat.earlier': 'عرض الرسائل السابقة',
  'chat.empty':
    'اسألني عن مبيعاتك أو عن محل أو عن خطتك أو عمّن تحصّل منه — أو أخبرني بشيء لأتذكّره.',
  'chat.placeholder': 'اسألني، أو أخبرني بشيء…',
  'chat.send': 'إرسال',
  'chat.writing': 'قرين يكتب…',
  'chat.checkAgain': 'اضغط للتحقق مرة أخرى',
  'chat.beforeCorrection': 'قبل تصحيح صفحتك اليوم:',
  'chat.closedNotReady': 'يمكنك السؤال من جديد حين تجهز صفحة اليوم.',
  'chat.closedDayOff': 'يمكنك السؤال من جديد في يوم عملك القادم.',
  'chat.you': 'أنت:',
  'chat.qareen': 'قرين:',
  'chat.today': 'اليوم',
  'chat.yesterday': 'أمس',
  'chat.left.one': 'بقي لك سؤال واحد اليوم',
  'chat.left.two': 'بقي لك سؤالان اليوم',
  'chat.left.few': 'بقيت لك {n} أسئلة اليوم',
  'chat.left.many': 'بقي لك {n} سؤالًا اليوم',
  'chat.left.other': 'بقي لك {n} سؤال اليوم',
  'answer.failed':
    'عذرًا — لم أستطع الإجابة هذه المرة. لا يُحسب هذا من أسئلة اليوم. حاول مرة أخرى من فضلك.',
  'answer.refused': 'لا أستطيع المساعدة في هذا. اسألني عن مبيعاتك أو عملائك أو خطتك أو ما تحصّله.',
  'answer.unfinished': 'لم أستطع إكمال البحث عن ذلك. اسأل مرة أخرى بطريقة أبسط من فضلك.',
  'notice.limit': 'انتهت أسئلة اليوم — أعود إليك مع صفحتك القادمة.',
  'notice.rest': 'محادثة قرين متوقفة مؤقتًا. صفحتك ما زالت تعمل.',
  'notice.others': 'يسأل آخرون الآن. أرسل سؤالك مرة أخرى بعد ثوانٍ قليلة.',
  'notice.long': 'الرسالة طويلة جدًا. أرسلها على أجزاء أقصر من فضلك.',
  'notice.busy': 'ما زلت أجيب عن سؤالك السابق — لحظة من فضلك.',
  'notice.sendFailed': 'تعذّر الإرسال. كلماتك ما زالت في المربع — حاول مرة أخرى.',
  'notice.signedOut': 'انتهى تسجيل دخولك. سجّل الدخول مرة أخرى.',
  'notice.noSignal': 'لا توجد إشارة. حاول مرة أخرى حين تتوفر الإشارة.',
  'notice.lastNotSent': 'لم يُرسل سؤالك الأخير.',
  'nearby.notice':
    'يستخدم قرين موقعك ليجد المحلات القريبة منك. تُحفظ مواقعك لهذا اليوم لمدة 90 يوماً ويمكن لفريق BI الاطلاع عليها.',
  'nearby.allow': 'استخدم موقعي',
  'nearby.openMaps': 'افتح في الخرائط',
  'nearby.denied': 'تحديد الموقع متوقف في هاتفك — نعرض المحلات المقترحة لخطك.',
  'nearby.notFound': 'تعذّر العثور على موقعك. هذه هي المحلات المقترحة لخطك.',
  'nearby.refresh': 'تحديث',
  'update.nearTitle': 'بيانات عملاء قريبين منك تحتاج إلى تحديث',
  'update.planTitle': 'بيانات عملاء في خطة اليوم تحتاج إلى تحديث',
  'update.count': 'محلات تنقصها بيانات: {n}',
  'update.away': 'على بعد {m} م',
  'update.awayKm': 'على بعد {km} كم',
  'update.inArea': 'في {area}',
  'update.open': 'تحديث البيانات',
  'update.how':
    'حدّث البيانات وأنت في المحل: يأخذ النموذج الموقع من مكان وقوفك. النموذج باللغة الإنجليزية.',
  'gap.location': 'الموقع',
  'gap.shopPhoto': 'صورة المحل',
  'gap.address': 'العنوان',
  'gap.phone': 'الهاتف',
  'gap.contact': 'الشخص المسؤول',
  'gap.channel': 'قناة البيع',
  'gap.visitDay': 'يوم الزيارة',
  'gap.signboard': 'صورة اللوحة',
  'gap.subChannel': 'القناة الفرعية',
  'gap.crNumber': 'رقم السجل التجاري',
  'gap.crCopy': 'صورة السجل التجاري',
  'gap.more': '+{n}',
};

const STRINGS: Record<QareenLang, Record<StringKey, string>> = { en: EN, ar: AR };

export function t(
  lang: QareenLang,
  key: StringKey,
  vars: Record<string, string | number> = {}
): string {
  return STRINGS[lang][key].replace(/\{([a-z]+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole
  );
}

/*
 * Dates the CRM writes itself. Fixed names, as in lib/tz.ts and for its reason: the server and the
 * phone draw the same page, and their Intl differ (React then throws). Monday is written as the
 * engine writes it. The date is a calendar date without a zone: its own digits are read, no clock
 * is asked.
 */
const WEEKDAY = {
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  ar: ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
} as const;
const MONTH = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  ar: [
    'يناير',
    'فبراير',
    'مارس',
    'أبريل',
    'مايو',
    'يونيو',
    'يوليو',
    'أغسطس',
    'سبتمبر',
    'أكتوبر',
    'نوفمبر',
    'ديسمبر',
  ],
} as const;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Days since 1 January 1970, for a YYYY-MM-DD. */
function dayNumber(iso: string): number {
  const [, y, m, d] = ISO_DAY.exec(iso) ?? [];
  return Date.UTC(Number(y), Number(m) - 1, Number(d)) / 86_400_000;
}

/** "Tue 16 Dec" / "الثلاثاء 16 ديسمبر" for a YYYY-MM-DD. */
export function dateLine(lang: QareenLang, iso: string): string {
  const d = new Date(dayNumber(iso) * 86_400_000);
  return `${WEEKDAY[lang][d.getUTCDay()]} ${d.getUTCDate()} ${MONTH[lang][d.getUTCMonth()]}`;
}

/** The engine writes a note's dates itself; a bare ISO date (never seen) is still made readable. */
export const noteDate = (lang: QareenLang, written: string): string =>
  ISO_DAY.test(written) ? dateLine(lang, written) : written;

/**
 * The heading over a day of the chat. `today` is the engine's, never the phone's; '' while it is
 * not known (a chat left open over night), and then every heading is a date.
 */
export function dayHeading(lang: QareenLang, day: string, today: string): string {
  const ago = today === '' ? null : dayNumber(today) - dayNumber(day);
  if (ago === 0) return t(lang, 'chat.today');
  return ago === 1 ? t(lang, 'chat.yesterday') : dateLine(lang, day);
}

/** "3 questions left today", in the plural form of the language. */
export function questionsLeft(lang: QareenLang, n: number): string {
  const english = n === 1 ? 'one' : n === 2 ? 'two' : 'other';
  const form = lang === 'ar' ? new Intl.PluralRules('ar').select(n) : english;
  return t(lang, form === 'zero' ? 'chat.left.other' : `chat.left.${form}`, { n });
}
