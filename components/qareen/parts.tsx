/**
 * Qareen (2026-12): the small parts that its two screens share. No 'use client' line: they are
 * drawn on the server, and bundled where a client component uses them.
 *
 * Class names are written out in full: Tailwind makes only what it finds in app/ and components/,
 * so never move one into lib/ and never build one from pieces. No left or right in a class name:
 * the same markup is read from the other side in Arabic (tests/unit/qareen-guard.test.ts).
 */
import { Compass, Info, type LucideIcon } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { runs } from '@/lib/qareen/bidi';
import type { QareenLang } from '@/lib/qareen/lang';
import type { Chip as ChipData, Note } from '@/lib/qareen/schema';
import { cn } from '@/lib/utils';

/** The navy ground of the top and of the chat's header. The focus ring turns amber on it. */
export const NAVY =
  'bg-gradient-to-b from-brand-900 via-blue-950 to-brand-900 text-white [&_:focus-visible]:!outline-amber-200';
export const CARD =
  'mx-3 mt-3 scroll-mt-32 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm motion-safe:animate-q-rise';
/** The one blue button of a card: location, try again. */
export const BLUE_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-600 px-5 text-sm font-extrabold text-white disabled:opacity-60';

/** The one element with the screens' language and direction: every other page is English. */
export function QareenRoot({ lang, children }: { lang: QareenLang; children: ReactNode }) {
  return (
    <main
      lang={lang}
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="flex min-h-full w-full flex-col bg-slate-100 [contain:inline-size] [overflow-wrap:anywhere] [&_:focus-visible]:outline [&_:focus-visible]:outline-[3px] [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-brand-700"
    >
      <div className="mx-auto flex w-full max-w-lg flex-1 flex-col">{children}</div>
    </main>
  );
}

/** The language to say with a direction of the engine's: a screen reader changes its voice. */
export const voiceOf = (dir: Note['dir']): QareenLang | undefined =>
  dir === 'rtl' ? 'ar' : dir === 'ltr' ? 'en' : undefined;

/**
 * An engine sentence, word for word: amounts, codes and Latin runs keep their own order. One without
 * an Arabic letter on the Arabic page (it was not translated) is read from the left as a whole.
 *
 * Each piece is an element, the plain ones too: a browser that translates the page moves bare
 * texts, and React then fails when it puts another piece in front of one.
 */
export function Words({
  lang,
  text,
  names,
}: {
  lang: QareenLang;
  text: string;
  names?: readonly string[];
}) {
  const whole = lang === 'ar' && !/[\u0600-\u06FF]/.test(text);
  const Around = whole ? 'bdi' : Fragment;
  return (
    <Around>
      {runs(text, whole ? 'en' : lang, names).map((r, i) => {
        if (r.kind === 'plain') return <span key={i}>{r.text}</span>;
        if (r.kind === 'name') {
          return (
            <b key={i} className="font-bold">
              <bdi>{r.text}</bdi>
            </b>
          );
        }
        return (
          <bdi key={i} className={r.kind === 'nowrap' ? 'whitespace-nowrap' : undefined}>
            {r.text}
          </bdi>
        );
      })}
    </Around>
  );
}

const CHIP_TONE: Record<ChipData['tone'], string> = {
  good: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  warn: 'bg-amber-50 text-amber-800 ring-amber-200',
  info: 'bg-sky-50 text-sky-700 ring-sky-200',
  neutral: 'bg-slate-100 text-slate-700 ring-slate-300',
  bad: 'bg-red-50 text-red-700 ring-red-200',
};
export const chipTone = (tone: ChipData['tone']): string => CHIP_TONE[tone];
/** A label of the engine's. `StatusBadge` is not used: it rewrites labels and has no sky. */
export function Chip({ chip }: { chip: ChipData }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-bold ring-1 ring-inset',
        CHIP_TONE[chip.tone]
      )}
    >
      <bdi>{chip.label}</bdi>
    </span>
  );
}

const TINT = {
  blue: 'bg-brand-100 text-brand-700',
  emerald: 'bg-emerald-100 text-emerald-700',
  amber: 'bg-amber-100 text-amber-700',
  violet: 'bg-violet-100 text-violet-700',
  rose: 'bg-rose-100 text-rose-700',
  sky: 'bg-sky-100 text-sky-700',
  slate: 'bg-slate-100 text-slate-600',
} as const;
export type Tint = keyof typeof TINT;
export const tintOf = (tint: Tint): string => TINT[tint];

/** `inline-flex`, not `grid`: a grid must name its columns (unit test phone-list-width). */
export function IconTile({ icon: Icon, tint }: { icon: LucideIcon; tint: Tint }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
        TINT[tint]
      )}
    >
      <Icon className="h-5 w-5" />
    </span>
  );
}

const FACE = {
  lg: ['h-16 w-16', 'h-8 w-8'],
  md: ['h-11 w-11 ring-[3px] ring-white/20', 'h-6 w-6'],
  sm: ['h-9 w-9 ring-2 ring-white/20', 'h-5 w-5'],
  xs: ['h-8 w-8', 'h-[18px] w-[18px]'],
} as const;
/** Qareen's face: the compass. */
export function Face({ size = 'md' }: { size?: keyof typeof FACE }) {
  const [box, icon] = FACE[size];
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-amber-400 to-orange-500 text-white',
        box
      )}
    >
      <Compass className={icon} />
    </span>
  );
}

/** A small grey line with an "i": the engine's `small` texts, and the notice about his location. */
export function SmallLine({ children }: { children: ReactNode }) {
  return (
    <p className="mt-2 flex items-start gap-2 whitespace-pre-line text-xs leading-relaxed text-slate-600">
      <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
