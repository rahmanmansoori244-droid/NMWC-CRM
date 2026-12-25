import type { ReactNode } from 'react';
import { AskCard } from '@/components/qareen/AskCard';
import { AskFab } from '@/components/qareen/AskFab';
import { DayBody } from '@/components/qareen/DayBody';
import { FreshDay } from '@/components/qareen/FreshDay';
import { GuideCard } from '@/components/qareen/Guide';
import { Hero } from '@/components/qareen/Hero';
import { Notes } from '@/components/qareen/Notes';
import { DataBanner } from '@/components/qareen/SectionCard';
import { QareenRoot } from '@/components/qareen/parts';
import { StateScreen, WaitingScreen } from '@/components/qareen/screens';
import { getQareenDay } from '@/lib/qareen/client';
import { waitsForMore } from '@/lib/qareen/day-view';
import type { QareenLang } from '@/lib/qareen/lang';
import { qareenVisitor } from '@/lib/qareen/page';
import type { DayAnswer, QareenResult } from '@/lib/qareen/schema';

export const metadata = { title: 'Qareen · NMWC' };

/**
 * Qareen (2026-12): a salesman's day, drawn from ONE call to its engine. In a folder of its own,
 * `(day)`, so that its loading screen is not also the chat's.
 */
export default async function QareenPage() {
  const { actor, lang, agreed, drawnOn } = await qareenVisitor();
  const answer = await getQareenDay(actor, lang);
  const waiting = waitsForMore(answer);
  return (
    // The account as the key: a page drawn for another man keeps nothing of the first one's.
    <QareenRoot key={actor.id} lang={lang}>
      <FreshDay account={actor.id} lang={lang} drawn={{ day: drawnOn, waiting }}>
        {screenOf(answer, { account: actor.id, lang }, drawnOn, agreed)}
      </FreshDay>
    </QareenRoot>
  );
}

function screenOf(
  answer: QareenResult<DayAnswer>,
  who: { account: string; lang: QareenLang },
  drawnOn: string,
  agreed: boolean
): ReactNode {
  const { lang } = who;
  if (answer.state !== 'answered') return <StateScreen {...who} kind={answer.state} />;
  const { body } = answer;
  if (body.status === 'not_ready' || body.status === 'no_page_today') {
    return <WaitingScreen {...who} day={body} drawnOn={drawnOn} agreed={agreed} />;
  }
  if (body.status !== 'ready') return <StateScreen {...who} kind={body.status} />;
  const { sections, guide, notes, chat, banner, footer, boardBars } = body;
  const mayAsk = chat.available && chat.left !== 0;
  return (
    <>
      <DayBody
        {...who}
        day={drawnOn}
        agreed={agreed}
        sections={sections}
        boardBars={boardBars}
        footer={footer}
        hero={<Hero {...who} day={body} />}
      >
        <GuideCard lang={lang} guide={guide} planAt={sections.findIndex((s) => s.id === 'plan')}>
          <Notes {...who} notes={notes} />
        </GuideCard>
        <AskCard {...who} questions={mayAsk ? chat.quickQuestions : []} />
        <DataBanner lang={lang} banner={banner} />
      </DayBody>
      <AskFab lang={lang} />
    </>
  );
}
