// @vitest-environment node
/**
 * Owner rule 12 (2026-12-19): which papers a sent-back request still waits for
 * (lib/returned-work.ts). Which they are is proven on Postgres
 * (tests/integration/renewed-papers-rule12.test.ts). Here, what is asked of it:
 *
 *   - the list and its words ask one and the same thing, so they cannot disagree;
 *   - a value is taken apart only where it is a list. Postgres is free to ask it of a
 *     row that is no paper, and one such value would then fail the whole list. No
 *     plan seen so far does, so no test on rows can show it;
 *   - nothing is asked about no request, and the papers come in the one order they
 *     are named in, without a name that is none of the four.
 */
import { describe, it, expect, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { countOpenReturned, openReturnedIds, papersStillToSend } from '@/lib/returned-work';

type Db = Parameters<typeof openReturnedIds>[0];

/** The statement a read sends, as text, and the rows it is answered with. */
async function asked<T>(run: (db: Db) => Promise<T>, rows: unknown[] = []) {
  const $queryRaw = vi.fn(async (..._args: [TemplateStringsArray, ...unknown[]]) => rows);
  const answer = await run({ $queryRaw } as unknown as Db);
  const texts = $queryRaw.mock.calls.map(
    ([strings, ...values]) => Prisma.sql(strings, ...(values as Prisma.Sql[])).sql
  );
  return { answer, texts };
}
/** What stands between the bracket `opening` ends with and the one that closes it. */
function inside(text: string, opening: string): string {
  const start = text.indexOf(opening) + opening.length;
  expect(text.split(opening), opening).toHaveLength(2);
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    depth += text[i] === '(' ? 1 : text[i] === ')' ? -1 : 0;
    if (depth === 0) return text.slice(start, i);
  }
  throw new Error(`never closed: ${opening}`);
}

describe('what a sent-back paper request still waits for', () => {
  const reads = {
    list: (db: Db) => openReturnedIds(db, 'u1'),
    count: (db: Db) => countOpenReturned(db, 'u1'),
    words: (db: Db) => papersStillToSend(db, 'u1', ['e1', 'e2']),
  };

  it('the list, the count and the words ask the same of the same rows', async () => {
    const [list, count, words] = await Promise.all(
      Object.values(reads).map(async (run) => (await asked<unknown>(run)).texts[0]!)
    );
    const papers = inside(list!, 'OR EXISTS (');
    expect(papers).toContain('jsonb_array_elements');
    expect(inside(count!, 'OR EXISTS (')).toBe(papers);
    expect(inside(words!, 'OR EXISTS (')).toBe(papers);
    expect(inside(words!, 'ARRAY(')).toBe(papers);
  });

  it('only a list is ever taken apart', async () => {
    for (const [name, run] of Object.entries(reads)) {
      const [text] = (await asked<unknown>(run)).texts;
      const apart = text!.split('jsonb_array_elements(').slice(1);
      expect(apart.length, name).toBeGreaterThan(0);
      for (const rest of apart) {
        expect(rest.trim().replace(/\s+/g, ' '), name).toMatch(
          /^CASE WHEN jsonb_typeof\(e\."attachmentChanges"\) = 'array' THEN e\."attachmentChanges" ELSE '\[\]'::jsonb END \)/
        );
      }
    }
  });

  it('asks nothing about no request', async () => {
    const { answer, texts } = await asked((db) => papersStillToSend(db, 'u1', []));
    expect(answer).toEqual(new Map());
    expect(texts).toEqual([]);
  });

  it('gives the papers in their one order, each once, and no name that is none of the four', async () => {
    const { answer } = await asked(reads.words, [
      { id: 'e1', kinds: ['TAX_CARD', 'ID_CARD', 'TAX_CARD', 'PASSPORT', null] },
      { id: 'e2', kinds: [null] },
    ]);
    expect(answer).toEqual(
      new Map([
        ['e1', ['ID_CARD', 'TAX_CARD']],
        ['e2', []],
      ])
    );
  });
});
