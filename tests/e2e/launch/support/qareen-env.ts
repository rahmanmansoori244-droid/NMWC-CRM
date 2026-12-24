/**
 * Qareen (2026-12): the settings of its engine for the one server this suite starts, and for
 * nothing else: they are never put into the shell, a file or a deployment. The address is this
 * machine's and the key is the published test key, which the real engine refuses.
 *
 * Kept here and not in playwright.launch.config.ts: tests/unit/qareen-guard.test.ts lets only two
 * modules of the app, and no file beside it, name them.
 */
import { VECTOR, vectorKey } from '../../../support/qareen-vector';

/** Where the stand-in for the engine listens (fake-qareen.ts). */
export const QAREEN_PORT = Number(process.env.E2E_QAREEN_PORT ?? 55616);

/** The step `qareen`. VERCEL_ENV empty: on a named preview the code would ignore all three. */
export const QAREEN_ENGINE = {
  NMWC_ENGINE_URL: `http://127.0.0.1:${QAREEN_PORT}`,
  NMWC_ENGINE_KEY_ID: VECTOR.keyId,
  NMWC_ENGINE_KEY: vectorKey(),
  VERCEL_ENV: '',
};
/** Every other step: empty beats whatever a .env file holds, so nothing of Qareen is there. */
export const QAREEN_OFF = { NMWC_ENGINE_URL: '', NMWC_ENGINE_KEY_ID: '', NMWC_ENGINE_KEY: '' };
