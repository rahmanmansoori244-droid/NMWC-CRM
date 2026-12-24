/**
 * Qareen's own language, for its screens only (the rest of the CRM is English).
 * Safe in the browser: no secret, no server import.
 */
export type QareenLang = 'en' | 'ar';

export const QAREEN_LANG_COOKIE = 'nmwc_qareen_lang';
export const ONE_YEAR_S = 365 * 24 * 60 * 60;

/** Anything but 'ar' reads English: a missing, old or made-up cookie never fails a page. */
export const asQareenLang = (raw: unknown): QareenLang => (raw === 'ar' ? 'ar' : 'en');

/**
 * Holds the account that pressed "Use my location" on this phone, never a place. Another man's
 * sign-in here is asked again. It goes when his browser refuses the location.
 */
export const QAREEN_LOCATION_COOKIE = 'nmwc_qareen_loc';
