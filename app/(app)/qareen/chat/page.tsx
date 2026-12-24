import { ChatView } from '@/components/qareen/ChatView';
import { getQareenChat } from '@/lib/qareen/client';
import { qareenVisitor } from '@/lib/qareen/page';

export const metadata = { title: 'Ask Qareen · NMWC' };

/**
 * Qareen (2026-12): the chat. Always the same component, whatever the engine answered: what he
 * sees and what he has written must never go because of an answer. The account as its key: a page
 * drawn for another man keeps nothing of the first one's.
 */
export default async function QareenChatPage() {
  const { actor, lang, drawnOn } = await qareenVisitor();
  const page = await getQareenChat(actor, lang);
  return <ChatView key={actor.id} account={actor.id} lang={lang} day={drawnOn} page={page} />;
}
