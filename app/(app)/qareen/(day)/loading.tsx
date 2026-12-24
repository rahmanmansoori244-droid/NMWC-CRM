import { NAVY, Face } from '@/components/qareen/parts';
import { t } from '@/lib/qareen/i18n';

/**
 * Qareen (2026-12): while the day is fetched. In both languages, so no cookie is read and nothing
 * is waited for. `animate-pulse` stands in loading files only (the accessibility suite waits
 * until none is left); on a phone that is asked for less motion the blocks stand still.
 */
export default function Loading() {
  return (
    <main className="flex w-full flex-col bg-slate-100">
      <div className="mx-auto w-full max-w-lg">
        <div className={`rounded-b-3xl px-3.5 pb-5 pt-3 ${NAVY}`}>
          <div className="flex items-center gap-2.5">
            <Face />
            <div role="status" className="min-w-0 text-sm font-bold leading-snug">
              <p lang="en">{t('en', 'day.loading')}</p>
              <p lang="ar" dir="rtl">
                {t('ar', 'day.loading')}
              </p>
            </div>
          </div>
          <div className="mt-3 h-16 animate-pulse rounded-2xl bg-white/10 motion-reduce:animate-none" />
          <div className="mt-2.5 h-36 animate-pulse rounded-2xl bg-white/10 motion-reduce:animate-none" />
        </div>
        {[48, 64, 40].map((h, i) => (
          <div
            key={i}
            style={{ height: `${h * 4}px` }}
            className="mx-3 mt-3 animate-pulse rounded-2xl bg-slate-200/70 motion-reduce:animate-none"
          />
        ))}
      </div>
    </main>
  );
}
