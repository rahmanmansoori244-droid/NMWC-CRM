/**
 * Qareen (2026-12): the engine's sentences are printed as they come. In an Arabic one the browser
 * draws "31-60" backwards, and a product's name with its number in the wrong order, unless each
 * stands in an element of its own; and an amount must not break across two lines. This only says
 * where such pieces are; it changes no letter and reads no meaning.
 */
/** Pieces of a finished sentence. Their texts joined are the sentence, letter for letter. */
export type Run = { text: string; kind: 'plain' | 'isolate' | 'nowrap' | 'name' };

const AMOUNT = String.raw`OMR\s?\d+(?:,\d+)*(?:\.\d+)?`;
const PERCENT = String.raw`\d[\d,.]*%`;
const RANGE = String.raw`\d+(?:[.,]\d+)*(?:-\d+(?:[.,]\d+)*)+%?`;
/**
 * A customer's number with its branch. A branch may hold a space or a dot ("ZZ4401-C7 8TH",
 * "ZZ4401-W.K"): such a rest belongs to the number where the line or its bracket goes on after it.
 */
const CODE = String.raw`\b[A-Z]{1,4}\d{3,}(?:-[A-Z0-9]+)*(?:(?:[ .](?!OMR\s?\d)[A-Z0-9-]+){1,3}(?= · |\))|\b)`;
/**
 * Only in an Arabic sentence: Latin words with the numbers before and among them ("4 Crates 1L",
 * "CLASS Z 2%"). They end where an amount begins: "Blue Door OMR 1,240" is two pieces, and no
 * figure is ever cut in two. And where a sentence ends and the next begins with a shop's name
 * (`names`): "... Colleague Name. Blue Door: ..." is two names, not one.
 */
const latin = (names: string[]) => {
  const end = [String.raw`OMR\s?\d`, ...names.map((n) => String.raw`\.\s` + n)].join('|');
  return String.raw`(?:\d+(?:[.,]\d+)*\s?)?(?!${end})[A-Za-z](?:(?!${end})(?:[A-Za-z0-9 .()/&'%-]|,(?=\d)))*(?!${end})[A-Za-z0-9)%]`;
};
/**
 * Only in an English sentence: Arabic words with the numbers among them. Without it a number after
 * a shop's Arabic name changes sides with the name.
 */
const ARABIC = String.raw`[\u0600-\u06FF](?:[\u0600-\u06FF0-9 .&'-]*[\u0600-\u06FF])?`;
/** Any other number flows with the sentence. Taken in one step, so that no digit is looked at twice. */
const NUMBER = String.raw`(\d[\d,.]*)`;
const NOWRAP = new RegExp(`^(?:${AMOUNT}|${PERCENT}|${RANGE})$`);
/** No sentence is so long, and a text of half a megabyte would hold the whole server process. */
const LONGEST = 5_000;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `names`: the names the engine sent beside the sentence; the longest is looked for first. */
export function runs(text: string, lang: 'en' | 'ar', names: readonly string[] = []): Run[] {
  if (text.length > LONGEST) return [{ text, kind: 'plain' }];
  const known = [...new Set(names)]
    .filter((n) => n.trim() !== '')
    .sort((a, b) => b.length - a.length);
  const escaped = known.map(escape);
  const other = lang === 'ar' ? latin(escaped) : ARABIC;
  const parts = [...escaped, AMOUNT, PERCENT, RANGE, CODE, other, NUMBER];
  const kindOf = (s: string): Run['kind'] =>
    known.includes(s) ? 'name' : NOWRAP.test(s) ? 'nowrap' : 'isolate';
  const out: Run[] = [];
  let last = 0;
  for (const m of text.matchAll(new RegExp(parts.join('|'), 'g'))) {
    if (m[1] !== undefined) continue; // a NUMBER
    if (m.index > last) out.push({ text: text.slice(last, m.index), kind: 'plain' });
    out.push({ text: m[0], kind: kindOf(m[0]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), kind: 'plain' });
  return out;
}
