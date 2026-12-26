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
import { hisShops } from '@/lib/his-shops';
import { getQareenDay } from '@/lib/qareen/client';
import { waitsForMore } from '@/lib/qareen/day-view';
import type { QareenLang } from '@/lib/qareen/lang';
import { askedOf, opensOf, ownCard } from '@/lib/qareen/own-shops';
import { qareenVisitor } from '@/lib/qareen/page';
import type { DayAnswer, QareenResult } from '@/lib/qareen/schema';

export const metadata = { title: 'Qareen · NMWC' };

/**
 * Qareen (2026-12): a salesman's day, drawn from ONE call to its engine and one read of the CRM's own
 * customers: which shops of today's plan lack something in their record, and whom the names on his
 * cards open. Without an answer to the second it is drawn as the engine sent it. In a folder of its
 * own, `(day)`, so that its loading screen is not also the chat's.
 */
export default async function QareenPage() {
  const { actor, lang, agreed, drawnOn } = await qareenVisitor();
  const answer = await getQareenDay(actor, lang);
  const waiting = waitsForMore(answer);
  const day = answer.state === 'answered' && answer.body.status === 'ready' ? answer.body : null;
  const found = day && (await hisShops(actor.id, askedOf(day.planShops, day.sections)));
  return (
    // The account as the key: a page drawn for another man keeps nothing of the first one's.
    <QareenRoot key={actor.id} lang={lang}>
      <FreshDay account={actor.id} lang={lang} drawn={{ day: drawnOn, waiting }}>
        {screenOf(answer, { account: actor.id, lang }, drawnOn, agreed, found)}
      </FreshDay>
    </QareenRoot>
  );
}

function screenOf(
  answer: QareenResult<DayAnswer>,
  who: { account: string; lang: QareenLang },
  drawnOn: string,
  agreed: boolean,
  found: Awaited<ReturnType<typeof hisShops>>
): ReactNode {
  const { lang } = who;
  if (answer.state !== 'answered') return <StateScreen {...who} kind={answer.state} />;
  const { body } = answer;
  if (body.status === 'not_ready' || body.status === 'no_page_today') {
    return <WaitingScreen {...who} day={body} drawnOn={drawnOn} agreed={agreed} />;
  }
  if (body.status !== 'ready') return <StateScreen {...who} kind={body.status} />;
  // The codes of his plan end here: what a component is handed can go to the phone.
  const { planShops, ...day } = body;
  const { sections, guide, notes, chat, banner, footer, boardBars } = day;
  const mayAsk = chat.available && chat.left !== 0;
  return (
    <>
      <DayBody
        {...who}
        day={drawnOn}
        agreed={agreed}
        sections={sections}
        boardBars={boardBars}
        toUpdate={ownCard(false, planShops, found)}
        opens={opensOf(planShops, sections, found)}
        footer={footer}
        hero={<Hero {...who} day={day} />}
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
