/** Qareen (2026-12): steers the stand-in engine for one salesman, and asks what it has seen. */
import type { Plan, Seen } from './fake-qareen';
import { QAREEN_PORT } from './qareen-env';

const ENGINE = `http://127.0.0.1:${QAREEN_PORT}/__fake`;

/** From now on the engine answers this salesman like this. Only what is named changes. */
export async function planQareen(user: { id: string }, plan: Plan): Promise<void> {
  const body = JSON.stringify({ id: user.id, plan });
  const res = await fetch(`${ENGINE}/plan`, { method: 'POST', body });
  if (!res.ok) throw new Error(`the stand-in engine answered ${res.status}`);
}

export type SeenByQareen = {
  /** Every signed call made for him. A position is written down as "(position)". */
  seen: Seen[];
  turns: { turn: number; requestId: string; question: string }[];
  positions: number;
  /** Of all salesmen: calls that carried a browser's headers, and calls with a bad signature. */
  browserCalls: number;
  unsigned: number;
};
export async function seenByQareen(user: { id: string }): Promise<SeenByQareen> {
  const res = await fetch(`${ENGINE}/seen?id=${encodeURIComponent(user.id)}`);
  return (await res.json()) as SeenByQareen;
}
