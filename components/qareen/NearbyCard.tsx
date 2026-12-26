'use client';

/**
 * Qareen (2026-12): shops near him. His position is asked of the phone only from the button on
 * this card, or at an opening once he has pressed it here before AND the browser allows it. One
 * position for an opening or a refresh, while the page is in front of him, and no more until the
 * next. The notice stands beside the button in every state. The numbers go into one call to our own server
 * (services/qareen-actions.ts) and are kept nowhere: not here, not in an address, not in a log.
 *
 * By itself the phone is asked only if this server says so (FreshDay.tsx mayLocate): on a page that
 * is his and today's, not on another man's that the browser kept nor on one that came alive a day
 * late; and from 06:00 to 20:00 (owner, 2026-12-23), so never when the page renews itself at
 * midnight. A no of his browser takes his yes back: after it he has to press here again.
 *
 * Working days only (owner, 2026-12-22): this card is not drawn on his day off, and a page left
 * open past midnight asks for nothing and sends nothing; the server checks the day once more.
 */
import { LoaderCircle, LocateFixed, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { GPS_START_WAIT_MS } from '@/lib/gps-listen';
import {
  askServer,
  hasAgreed,
  hasRefused,
  noteAgreed,
  noteRefusal,
  type Reply,
} from '@/lib/qareen/browser';
import { t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import type { NearbyForHim, OwnCard } from '@/lib/qareen/own-shops';
import type { Section } from '@/lib/qareen/schema';
import { cn } from '@/lib/utils';
import { BLUE_BUTTON, CARD, SmallLine } from './parts';
import { SectionCard } from './SectionCard';
import { useFocusGoesOn } from './use-focus';
import { useFreshDay } from './use-fresh-day';
import { useLive } from './use-return';

/** An older browser has no such question, or throws at it: unknown. */
async function browserSays(): Promise<PermissionState | 'unknown'> {
  try {
    return (await navigator.permissions.query({ name: 'geolocation' })).state;
  } catch {
    return 'unknown';
  }
}

type Here =
  | { kind: 'here'; lat: number; lon: number; accuracyM: number }
  /** Unavailable, no answer from the sky in time, or `refused`. */
  | { kind: 'none'; refused: boolean }
  /** The browser's own question was left open. */
  | { kind: 'unanswered' };
function whereHeIs(): Promise<Here> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve({ kind: 'none', refused: false });
    const giveUp = setTimeout(() => resolve({ kind: 'unanswered' }), GPS_START_WAIT_MS);
    const end = (h: Here) => {
      clearTimeout(giveUp);
      resolve(h);
    };
    navigator.geolocation.getCurrentPosition(
      ({ coords: { latitude, longitude, accuracy } }) =>
        end({ kind: 'here', lat: latitude, lon: longitude, accuracyM: Math.round(accuracy) }),
      ({ code }) => end({ kind: 'none', refused: code === 1 }),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 }
    );
  });
}

const inSight = () => document.visibilityState === 'visible';

export function NearbyCard({
  account,
  lang,
  day,
  agreed,
  morning,
  index,
  onTitle,
  onToUpdate,
}: {
  account: string;
  lang: QareenLang;
  /** The day on which the server drew this page (drawn.day of FreshDay.tsx). */
  day: string;
  /** He pressed the button here before, on this phone and as himself. */
  agreed: boolean;
  /** The engine's own card of this morning, his route's list; null when the day has none. */
  morning: Section | null;
  index: number;
  /** The title of an answered list, for its chip. */
  onTitle?: (title: string) => void;
  /** His own customers near him whose records lack something: a card of its own, not drawn here. */
  onToUpdate?: (card: OwnCard | null) => void;
}) {
  const page = useFreshDay();
  const live = useLive();
  // 'ask': nothing is known of where he is. 'near': a list came for his position. 'off': his browser
  // or his phone refuses it. 'none': the phone has none, or did not find it in time.
  const [mode, setMode] = useState<'ask' | 'near' | 'off' | 'none'>('ask');
  const [list, setList] = useState<{ section: Section; ofRoute: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const locked = useRef(false);
  const theButton = useRef<HTMLButtonElement>(null);
  const tapped = useFocusGoesOn(() => theButton.current);

  /** Draws an answered list. Without one everything stays as it is: no error card, no words. */
  function take(r: Reply<NearbyForHim>): boolean {
    if (!alive.current) return false;
    if (r.kind === 'answered' && 'toUpdate' in r.body) onToUpdate?.(r.body.toUpdate);
    if (r.kind === 'signed_out' || r.kind === 'other_account') page.leave();
    else if (r.kind === 'another_day') page.turned();
    else if (r.kind === 'answered' && 'section' in r.body && r.body.section) {
      const { section, ofRoute } = r.body;
      setList({ section, ofRoute });
      onTitle?.(section.title);
      return true;
    } else if (r.kind === 'answered' && 'status' in r.body) page.again();
    return false;
  }
  const routeList = async (refused = false) => {
    if (refused) noteRefusal(true);
    const body = refused ? { day, refused } : { day };
    take(await askServer<NearbyForHim>('nearby', account, body));
  };

  /** Only while he looks at it: not from the background, not after midnight. */
  const looksOn = () => alive.current && inSight() && page.stillToday();
  async function locate() {
    if (locked.current || !looksOn()) return;
    locked.current = true;
    setBusy(true);
    // Whose page it is, and of which day, may just be asked of the server: that is waited for.
    // Without an answer it goes on, for he pressed himself, and the server refuses what is wrong.
    const hisPage = (await page.certain()) !== 'no';
    const here = hisPage && looksOn() ? await whereHeIs() : null;
    if (here?.kind === 'here' && looksOn()) {
      noteRefusal(false);
      const { lat, lon, accuracyM } = here;
      const at = { day, lat, lon, accuracyM };
      const answer = await askServer<NearbyForHim>('location', account, at);
      if (answer.kind === 'answered') noteAgreed(account);
      const came = take(answer);
      // He was found: an older "refused" or "not found" is over, also when no list has come for it.
      setMode((now) => (came || now === 'near' ? 'near' : 'ask'));
    } else if (here?.kind === 'none' && alive.current) {
      setMode(here.refused ? 'off' : 'none');
      await routeList(here.refused);
    }
    locked.current = false;
    setBusy(false);
  }

  useEffect(() => {
    alive.current = true;
    let left = false;
    const open = async () => {
      const says = await browserSays();
      if (left) return;
      if (says === 'granted' && (agreed || hasAgreed(account)) && !hasRefused()) {
        // By itself: here no answer is not enough.
        if ((await page.mayLocate()) && !left) await locate();
        return;
      }
      if (says === 'denied') setMode('off');
      if (says === 'denied' || says === 'unknown') return routeList(says === 'denied');
      // 'prompt', or allowed for the CRM's own forms only: nothing until he presses.
    };
    // An opening in the background is an opening once he sees it.
    const onSight = () => {
      if (!inSight()) return;
      document.removeEventListener('visibilitychange', onSight);
      void open();
    };
    document.addEventListener('visibilitychange', onSight);
    onSight();
    return () => {
      left = true;
      alive.current = false;
      document.removeEventListener('visibilitychange', onSight);
    };
    // Once per opening: not for a redraw, not for another language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The language changed while an answered list stands here: the same list again, no new position.
  const listedIn = useRef(lang);
  useEffect(() => {
    if (listedIn.current === lang) return;
    listedIn.current = lang;
    if (list) void routeList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  const shown = list?.section ?? morning;
  const button = (
    <button
      ref={theButton}
      type="button"
      disabled={!live || busy}
      aria-busy={busy}
      onClick={() => {
        tapped();
        void locate();
      }}
      className={cn(BLUE_BUTTON, 'mt-2.5 w-full')}
    >
      {busy ? (
        <LoaderCircle aria-hidden="true" className="h-[18px] w-[18px] motion-safe:animate-spin" />
      ) : mode === 'near' ? (
        <RotateCw aria-hidden="true" className="h-[18px] w-[18px]" />
      ) : (
        <LocateFixed aria-hidden="true" className="h-[18px] w-[18px]" />
      )}
      {/* In an element of its own: a browser that translates the page moves bare texts, and React
          could not put the next picture in front of this one. */}
      <span>{t(lang, mode === 'near' ? 'nearby.refresh' : 'nearby.allow')}</span>
    </button>
  );
  const notice = t(lang, 'nearby.notice');
  // Why his route's list stands here: this morning's, or one that the engine marks as such. Neither
  // line would be true under shops near a position of his, nor where nothing was looked for; and
  // "Location is off" only where it is refused.
  const ofRoute = list === null || list.ofRoute;
  const reason = mode === 'off' ? 'nearby.denied' : mode === 'ask' ? null : 'nearby.notFound';
  const top =
    mode === 'ask' ? (
      <div className="my-2 rounded-2xl border border-sky-200 bg-sky-50 px-3.5 py-3 text-sm leading-snug text-sky-900">
        <p>{notice}</p>
        {button}
      </div>
    ) : null;
  const bottom = (
    <>
      {shown && ofRoute && reason && <SmallLine>{t(lang, reason)}</SmallLine>}
      {mode !== 'ask' && (
        <>
          <SmallLine>{notice}</SmallLine>
          {button}
        </>
      )}
    </>
  );
  if (shown) {
    return <SectionCard lang={lang} section={shown} index={index} top={top} bottom={bottom} />;
  }
  // No list yet, and no approved title for the card: the notice and the button alone.
  return (
    <section id={`q-s${index}`} tabIndex={-1} className={CARD}>
      {top}
      {bottom}
    </section>
  );
}
