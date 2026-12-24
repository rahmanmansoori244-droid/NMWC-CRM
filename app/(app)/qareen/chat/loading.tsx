import { NAVY, Face } from '@/components/qareen/parts';
import { t } from '@/lib/qareen/i18n';

/** Qareen (2026-12): while the chat is fetched. Both languages: no cookie, no data. */
export default function Loading() {
  return (
    <main className="flex w-full flex-col bg-slate-100">
      <div className="mx-auto w-full max-w-lg">
        <div className={`flex h-[6.5rem] items-end gap-2.5 rounded-b-3xl px-3 pb-3 ${NAVY}`}>
          <Face size="sm" />
          <div role="status" className="min-w-0 text-base font-extrabold leading-tight">
            <p lang="en">{t('en', 'chat.title')}</p>
            <p lang="ar" dir="rtl">
              {t('ar', 'chat.title')}
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-3 px-3 pt-6">
          <div className="h-10 w-3/5 animate-pulse self-end rounded-2xl bg-slate-200 motion-reduce:animate-none" />
          <div className="h-24 w-4/5 animate-pulse rounded-2xl bg-slate-200 motion-reduce:animate-none" />
          <div className="h-10 w-2/5 animate-pulse self-end rounded-2xl bg-slate-200 motion-reduce:animate-none" />
        </div>
      </div>
    </main>
  );
}
