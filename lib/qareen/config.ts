import 'server-only';

/**
 * Qareen (2026-12): whether this deployment may call the engine. Read on every call, so a test
 * can set the environment; on Vercel a change needs a redeploy. Exports a yes or no and
 * nothing that holds the key.
 */

/** http only for an engine on this same machine (the browser suite's stand-in). */
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

export function qareenConfigured(): boolean {
  // Never on a preview or a pulled development environment, whatever is set there: a test
  // account would ask the live engine.
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') return false;
  if (!process.env.NMWC_ENGINE_KEY_ID?.trim() || !process.env.NMWC_ENGINE_KEY?.trim()) return false;
  try {
    const u = new URL((process.env.NMWC_ENGINE_URL ?? '').trim());
    return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname));
  } catch {
    return false;
  }
}
