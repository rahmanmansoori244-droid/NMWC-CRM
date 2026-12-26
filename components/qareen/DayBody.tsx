'use client';

/**
 * Qareen (2026-12): the day under its navy top: the strip of chips, what the server drew (guide,
 * "Ask Qareen", the data banner), the engine's cards in the engine's order, and its last line.
 * The live list of shops near him takes the place of the morning's.
 *
 * One card is the CRM's own, under the shops near him: his customers whose records lack something.
 * Those of today's plan come with the page; those near him, when there are any, take their place.
 */
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { chipCount } from '@/lib/qareen/day-view';
import type { QareenLang } from '@/lib/qareen/lang';
import { drawn, type OpensOf, type OwnCard } from '@/lib/qareen/own-shops';
import type { ReadyDay, Section } from '@/lib/qareen/schema';
import { gotPhotoSinceLoad, sentSinceLoad } from '@/lib/saved-since-load';
import { cn } from '@/lib/utils';
import { JumpContext } from './JumpLink';
import { NearbyCard } from './NearbyCard';
import { SectionCard, lookOf } from './SectionCard';
import { Words } from './parts';

type ChipSpec = { index: number; id: string; title: string; count: number | null };
/** Where a card's head must be to be "the one he is at": under the top bar and the strip. */
const AT_PX = 140;
/** What this tab knows and the page does not (lib/qareen/own-shops.ts). */
const SINCE_LOAD = { sent: sentSinceLoad, gotPhoto: gotPhotoSinceLoad };
const SCROLL_KEYS = /^(Arrow(Up|Down)|Page(Up|Down)|Home|End| )$/;
const cardAt = (index: number) => document.getElementById(`q-s${index}`);

function JumpChips({
  chips,
  tapped,
  onTap,
  onScroll,
}: {
  chips: ChipSpec[];
  /** The card that a tap led to. Its chip keeps the light while the page glides there, until he moves it himself. */
  tapped: number | null;
  onTap: (index: number) => void;
  onScroll: () => void;
}) {
  const strip = useRef<HTMLUListElement>(null);
  const [passed, setPassed] = useState<number | null>(null);
  const lit = tapped ?? passed;

  useEffect(() => {
    let waiting = 0;
    const look = () => {
      waiting = 0;
      let at: number | null = null;
      for (const { index } of chips) {
        const top = cardAt(index)?.getBoundingClientRect().top;
        if (top !== undefined && top <= AT_PX) at = index;
      }
      const { scrollHeight } = document.documentElement;
      const atEnd = window.scrollY > 0 && window.innerHeight + window.scrollY >= scrollHeight - 3;
      setPassed(atEnd ? (chips.at(-1)?.index ?? null) : at);
    };
    const later = () => {
      waiting ||= requestAnimationFrame(look);
    };
    const byKey = (e: KeyboardEvent) => {
      if (SCROLL_KEYS.test(e.key)) onScroll();
    };
    window.addEventListener('scroll', later, { passive: true });
    window.addEventListener('wheel', onScroll, { passive: true });
    window.addEventListener('touchmove', onScroll, { passive: true });
    window.addEventListener('keydown', byKey);
    return () => {
      cancelAnimationFrame(waiting);
      window.removeEventListener('scroll', later);
      window.removeEventListener('wheel', onScroll);
      window.removeEventListener('touchmove', onScroll);
      window.removeEventListener('keydown', byKey);
    };
  }, [chips, onScroll]);

  // The strip follows. By the difference of the two rectangles: right in Arabic too, and it never
  // moves the page (scrollIntoView on a chip would, while he scrolls).
  useEffect(() => {
    const box = strip.current;
    const chip = box?.querySelector<HTMLElement>('[aria-current]');
    if (!box || !chip) return;
    const [b, c] = [box.getBoundingClientRect(), chip.getBoundingClientRect()];
    box.scrollLeft += c.left + c.width / 2 - (b.left + b.width / 2);
  }, [lit]);

  return (
    <div className="sticky top-14 z-20 bg-slate-100/95 after:pointer-events-none after:absolute after:inset-y-0 after:end-0 after:w-10 after:bg-gradient-to-r after:from-slate-100/0 after:to-slate-100 rtl:after:bg-gradient-to-l">
      <ul
        ref={strip}
        role="list"
        className="flex gap-2 overflow-x-auto px-3 py-2 pe-10 [scrollbar-width:none]"
      >
        {chips.map(({ index, id, title, count }) => {
          const on = lit === index;
          const [Icon] = lookOf(id);
          return (
            <li key={index} className="shrink-0">
              <a
                href={`#q-s${index}`}
                aria-current={on ? 'true' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  onTap(index);
                }}
                className={cn(
                  'inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-bold',
                  on
                    ? 'border-brand-700 bg-brand-700 text-white'
                    : 'border-slate-200 bg-white text-slate-700'
                )}
              >
                <Icon aria-hidden="true" className={cn('h-4 w-4', !on && 'text-brand-600')} />
                <span>{title}</span>
                {count !== null && (
                  <span className={cn('rounded-full px-1.5', on ? 'bg-white/15' : 'bg-slate-100')}>
                    {count}
                  </span>
                )}
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type Card = { index: number; section: Section | null; near: boolean };
/**
 * The engine's cards in its order. The card about his location takes the place of the engine's
 * `nearby`; a morning without one still gets it, before the selling tip or at the end.
 */
function cardsOf(sections: Section[]): Card[] {
  const at = sections.findIndex((s) => s.id === 'nearby');
  const cards: Card[] = sections.map((section, index) => ({ index, section, near: index === at }));
  if (at < 0) {
    const tip = sections.findIndex((s) => s.id === 'coach');
    const place = tip < 0 ? cards.length : tip;
    cards.splice(place, 0, { index: sections.length, section: null, near: true });
  }
  return cards;
}

export function DayBody({
  account,
  lang,
  day,
  agreed,
  sections,
  boardBars,
  toUpdate,
  opens,
  footer,
  hero,
  children,
}: {
  account: string;
  lang: QareenLang;
  /** The day on which the server drew this page. */
  day: string;
  agreed: boolean;
  sections: Section[];
  boardBars: ReadyDay['boardBars'];
  /** The CRM's own card for today's plan; null: none. */
  toUpdate: OwnCard | null;
  /** For each section, for each of its rows: the customer whom the name opens. Null: none does. */
  opens: readonly OpensOf[] | null;
  footer: string | null;
  /** The navy top: its card leads to a card down here. */
  hero: ReactNode;
  children: ReactNode;
}) {
  const [nearTitle, setNearTitle] = useState<string | null>(null);
  const [tapped, setTapped] = useState<number | null>(null);
  const [nearToUpdate, setNearToUpdate] = useState<OwnCard | null>(null);
  const cards = useMemo(() => cardsOf(sections), [sections]);
  // Next keeps a page he has seen: without what he has done since, on the form he came back from.
  const own = useMemo(() => {
    const card = nearToUpdate ?? toUpdate;
    return card && drawn(lang, card, SINCE_LOAD);
  }, [lang, nearToUpdate, toUpdate]);
  // `sections.length` may be the place of the card about his location (cardsOf).
  const ownIndex = sections.length + 1;
  const chips = useMemo(
    () =>
      cards.flatMap(({ index, section, near }): ChipSpec[] => {
        const title = (near ? nearTitle : null) ?? section?.title;
        const count = section ? chipCount(section) : null;
        const mine = near ? own?.section : undefined;
        return [
          ...(title ? [{ index, id: section?.id ?? 'nearby', title, count }] : []),
          ...(mine ? [{ index: ownIndex, id: mine.id, title: mine.title, count: null }] : []),
        ];
      }),
    [cards, nearTitle, own, ownIndex]
  );

  const jump = (index: number) => {
    const card = cardAt(index);
    if (!card) return;
    setTapped(index);
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    card.scrollIntoView?.({ block: 'start', behavior: still ? 'auto' : 'smooth' });
    card.focus({ preventScroll: true });
  };
  const letGo = useCallback(() => setTapped(null), []);

  return (
    <JumpContext.Provider value={jump}>
      {hero}
      <JumpChips chips={chips} tapped={tapped} onTap={jump} onScroll={letGo} />
      {children}
      {cards.map(({ index, section, near }) =>
        near ? (
          // One key wherever it stands: a redraw must not open it anew and send a second position.
          <Fragment key="near">
            <NearbyCard
              account={account}
              lang={lang}
              day={day}
              agreed={agreed}
              morning={section}
              index={index}
              onTitle={setNearTitle}
              onToUpdate={setNearToUpdate}
            />
            {own && <SectionCard lang={lang} index={ownIndex} {...own} opens={own.updates} />}
          </Fragment>
        ) : (
          section && (
            <SectionCard
              key={index}
              lang={lang}
              section={section}
              index={index}
              boardBars={boardBars}
              opens={opens?.[index]}
            />
          )
        )
      )}
      <p
        id="qareen-end"
        className="whitespace-pre-line px-4 pb-6 pt-4 text-center text-xs text-slate-600"
      >
        {footer && <Words lang={lang} text={footer} />}
      </p>
    </JumpContext.Provider>
  );
}
