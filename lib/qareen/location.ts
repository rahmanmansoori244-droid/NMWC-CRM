import { omanISO } from '@/lib/tz';

/**
 * Qareen (2026-12): the hours for a salesman's location (owner, 2026-12-23). From 06:00 to 20:00 in
 * Oman his phone may be asked without a touch, at any other hour only when he presses the button.
 * The server decides it, by its own clock: a phone's can be wrong.
 */
export function isLocationHour(at: Date = new Date()): boolean {
  const hour = Number(omanISO(at).slice(11, 13));
  return hour >= 6 && hour < 20;
}
