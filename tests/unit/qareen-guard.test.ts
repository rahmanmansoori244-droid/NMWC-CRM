// @vitest-environment node
/**
 * Qareen (2026-12): the structure that keeps its promises.
 *
 * The behaviour is tested in qareen-client.test.ts and qareen-identity-actions.test.ts. What no
 * behaviour test can see is the next file somebody writes: one that reads the signing key a
 * second time, calls the engine from the layout (and with it slows every page of the CRM), keeps
 * a salesman's answer in a cache another salesman could be served from, or reports an error with
 * his words in it. So this file pins who may name what.
 *
 * Every check reads comment-stripped source or the parser's tree, and every detector is run on a
 * made-up bad line and a made-up good one first: a check that finds nothing to read must still be
 * able to fail.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { stripComments } from '../support/strip-comments';

vi.mock('@/lib/db', () => ({ prisma: {}, directPrisma: {} }));
vi.mock('@/lib/auth', () => ({ auth: async () => null }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/headers', () => ({ cookies: async () => ({}) }));

import { buildCsp } from '@/lib/csp';
import { HOME_BY_ROLE } from '@/lib/role-home';
import { QAREEN_ACTIONS } from '@/lib/sentry-scrub';

const TIMEOUT = 60_000;
const ACTIONS = 'services/qareen-actions.ts';
/** The morning job (vercel.json): it asks for nobody. */
const MORNING = 'app/api/cron/qareen-morning/route.ts';
/** RoutePro's plan, as the CRM keeps it for Today. It never calls the engine. */
const PLAN = 'lib/route-plan-db.ts';
/**
 * The modules that run on the server only: one calls the engine, one asks for the key, one says who
 * asks, one makes the list of accounts.
 */
const SERVER_ONLY = ['accounts', 'client', 'config', 'identity'].map((n) => `lib/qareen/${n}.ts`);
/** Where the screens and their route stand. */
const SCREENS = ['components/qareen', 'app/(app)/qareen', 'app/api/qareen'];

function filesOf(dir: string, kind: RegExp): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return [];
    const full = path.posix.join(dir, name);
    if (statSync(full).isDirectory()) return filesOf(full, kind);
    return kind.test(name) && !name.endsWith('.d.ts') ? [full] : [];
  });
}
const walk = (dir: string): string[] => filesOf(dir, /\.tsx?$/);
const cache = new Map<string, string>();
function src(file: string): string {
  let s = cache.get(file);
  if (s === undefined) {
    s = stripComments(readFileSync(file, 'utf8'), file);
    cache.set(file, s);
  }
  return s;
}
function parse(file: string, code: string): ts.SourceFile {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind);
}
function each(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (c) => each(c, visit));
}

/** Every module a file imports, re-exports or loads later, types included: repo-relative, no extension. */
function importsOf(file: string, code: string): string[] {
  const out: string[] = [];
  each(parse(file, code), (n) => {
    let spec: ts.Node | undefined;
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) spec = n.moduleSpecifier;
    else if (ts.isCallExpression(n)) {
      const loads = n.expression.kind === ts.SyntaxKind.ImportKeyword || n.expression.getText() === 'require';
      if (loads) spec = n.arguments[0];
    } else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument)) spec = n.argument.literal;
    if (!spec || !ts.isStringLiteralLike(spec)) return;
    const s = spec.text;
    if (s.startsWith('@/')) out.push(s.slice(2));
    else if (s.startsWith('.')) out.push(path.posix.join(path.posix.dirname(file), s));
  });
  return out;
}
const isClientFile = (code: string) => {
  const first = parse('x.tsx', code).statements[0];
  return !!first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === 'use client';
};

let APP: string[] = [];
let QAREEN: string[] = [];
const imports = new Map<string, string[]>();
const clientFiles: string[] = [];
// The whole tree is read and parsed once, here, with its own budget: under a parallel run on
// Windows that alone comes near the 5 s of a single case.
beforeAll(() => {
  const roots = readdirSync('.').filter((n) => /\.(ts|tsx|mjs|cjs|js)$/.test(n) && !n.endsWith('.d.ts'));
  APP = [...roots, ...['app', 'components', 'lib', 'services', 'scripts'].flatMap(walk)];
  QAREEN = [...walk('lib/qareen'), ACTIONS, ...SCREENS.flatMap(walk)];
  for (const f of APP) {
    imports.set(f, importsOf(f, src(f)));
    if (isClientFile(src(f))) clientFiles.push(f);
  }
}, TIMEOUT);
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the files are there: no check below passes on nothing', () => {
  it('finds Qareen’s modules and the rest of the app', () => {
    const modules = ['accounts', 'client', 'config', 'identity', 'lang', 'schema'].map((n) => `lib/qareen/${n}.ts`);
    expect(walk('lib/qareen')).toEqual(expect.arrayContaining(modules));
    expect(APP).toContain(MORNING);
    expect(APP).toEqual(expect.arrayContaining([...QAREEN, 'next.config.ts', 'middleware.ts', 'app/(app)/layout.tsx']));
    expect(APP.length).toBeGreaterThan(300);
  });
});

describe('the settings and the key', () => {
  const names = (code: string) => /NMWC_ENGINE_/.test(code);
  const isPublic = (code: string) => /NEXT_PUBLIC_[A-Z0-9_]*(?:ENGINE|QAREEN)/i.test(code);

  it('only the config and the client name the three variables', () => {
    expect(names("const k = process.env['NMWC_ENGINE_KEY'];")).toBe(true);
    expect(names(stripComments('// NMWC_ENGINE_KEY is read elsewhere\nconst x = 1;'))).toBe(false);
    expect(APP.filter((f) => names(src(f))).sort()).toEqual([
      'lib/qareen/client.ts',
      'lib/qareen/config.ts',
    ]);
  });

  it('no script in plain JavaScript names them either', () => {
    const plain = filesOf('scripts', /\.[cm]?js$/);
    expect(plain.length).toBeGreaterThan(3);
    expect(plain.filter((f) => names(src(f)))).toEqual([]);
  });

  it('the documents name them as the code reads them, and nowhere give the engine’s address', () => {
    const READ = ['NMWC_ENGINE_URL', 'NMWC_ENGINE_KEY_ID', 'NMWC_ENGINE_KEY'];
    const misnamed = (text: string) =>
      (text.match(/NMWC_ENGINE_[A-Z]+(?:_[A-Z]+)*/g) ?? []).filter((n) => !READ.includes(n));
    // A line that speaks of the engine may show this app's own address, or Google's, and no other.
    const addressed = (text: string) =>
      text
        .split('\n')
        .filter((l) => /NMWC_ENGINE_|\bengine\b/i.test(l))
        .flatMap((l) => l.match(/https?:\/\/[\w-]+(?:\.[\w-]+)+/g) ?? [])
        .filter((a) => !/^https:\/\/(?:nmwc-cm\.vercel\.app|www\.google\.com)$/.test(a));
    expect(misnamed('set NMWC_ENGINE_ORIGIN and `NMWC_ENGINE_KEY_ID`; all `NMWC_ENGINE_*`')).toEqual(['NMWC_ENGINE_ORIGIN']);
    const line = '# The engine, https://engine.example.test/x, asked by https://nmwc-cm.vercel.app';
    expect(addressed(line)).toEqual(['https://engine.example.test']);

    const docs = ['.env.example', ...readdirSync('.').filter((n) => n.endsWith('.md')), ...filesOf('docs', /\.md$/)];
    const text = new Map(docs.map((f) => [f, readFileSync(f, 'utf8')]));
    expect(docs.filter((f) => names(text.get(f)!))).toEqual(
      expect.arrayContaining(['.env.example', 'docs/OPERATIONS.md', 'docs/CREDENTIAL-ROTATION.md', 'docs/SECRETS-INVENTORY.md'])
    );
    expect(docs.flatMap((f) => misnamed(text.get(f)!).map((n) => `${f}: ${n}`))).toEqual([]);
    expect(docs.flatMap((f) => addressed(text.get(f)!).map((a) => `${f}: ${a}`))).toEqual([]);
  });

  it('none of them can reach the browser: no NEXT_PUBLIC_ name, in the code or the example file', () => {
    expect(isPublic('process.env.NEXT_PUBLIC_NMWC_ENGINE_URL')).toBe(true);
    expect(isPublic('process.env.NEXT_PUBLIC_SENTRY_DSN')).toBe(false);
    expect(APP.filter((f) => isPublic(src(f)))).toEqual([]);
    expect(isPublic(readFileSync('.env.example', 'utf8'))).toBe(false);
  });

  it('the example file holds the three names, each on its own line and empty', () => {
    const lines = readFileSync('.env.example', 'utf8').split('\n').filter((l) => l.includes('NMWC_ENGINE_') && !l.startsWith('#'));
    expect(lines).toEqual(['NMWC_ENGINE_URL=', 'NMWC_ENGINE_KEY_ID=', 'NMWC_ENGINE_KEY=']);
  });

  const firstIsServerOnly = (code: string) => {
    const first = parse('x.ts', code).statements[0];
    return (
      !!first &&
      ts.isImportDeclaration(first) &&
      !first.importClause &&
      (first.moduleSpecifier as ts.StringLiteral).text === 'server-only'
    );
  };
  it('the four server modules say so in their first statement, and the build refuses them in a page’s code', () => {
    expect(firstIsServerOnly("import 'server-only';\nimport x from 'y';")).toBe(true);
    expect(firstIsServerOnly("import x from 'y';\nimport 'server-only';")).toBe(false);
    expect(SERVER_ONLY.filter((f) => !firstIsServerOnly(src(f)))).toEqual([]);
  });

  /** For each place that names `NMWC_ENGINE_KEY`: the function it stands in. */
  function readersOfTheKey(code: string): string[] {
    const out: string[] = [];
    each(parse('x.ts', code), (n) => {
      const text = ts.isIdentifier(n) || ts.isStringLiteralLike(n) ? n.text : '';
      if (text !== 'NMWC_ENGINE_KEY') return;
      let p: ts.Node = n.parent;
      while (p && !ts.isFunctionDeclaration(p) && !ts.isSourceFile(p)) p = p.parent;
      out.push(ts.isFunctionDeclaration(p) ? (p.name?.text ?? '?') : 'the module');
    });
    return out;
  }
  it('the key’s value is used in one place, where a call is signed', () => {
    const twice = "const k = process.env.NMWC_ENGINE_KEY; function f() { return process.env['NMWC_ENGINE_KEY']; }";
    expect(readersOfTheKey(twice)).toEqual(['the module', 'f']);
    expect(readersOfTheKey('process.env.NMWC_ENGINE_KEY_ID')).toEqual([]);
    expect(readersOfTheKey(src('lib/qareen/client.ts'))).toEqual(['sign']);
    // The config only asks whether it is there.
    expect(readersOfTheKey(src('lib/qareen/config.ts'))).toEqual(['qareenConfigured']);
  });

  it('no module of Qareen exports the key or anything that hands it out', async () => {
    const KEY = 'z'.repeat(43);
    vi.stubEnv('NMWC_ENGINE_URL', 'https://engine.example.test');
    vi.stubEnv('NMWC_ENGINE_KEY_ID', 'made-up');
    vi.stubEnv('NMWC_ENGINE_KEY', KEY);
    vi.stubEnv('VERCEL_ENV', '');
    vi.resetModules();
    const config = (await import('@/lib/qareen/config')) as Record<string, unknown>;
    const client = await import('@/lib/qareen/client');
    expect(Object.keys(config)).toEqual(['qareenConfigured']);
    expect((config.qareenConfigured as () => unknown)()).toBe(true);
    const signed = client.sign({
      method: 'GET',
      url: new URL('https://engine.example.test/x'),
      actor: null,
      bytes: null,
      timestamp: 1,
    });
    const modules = [
      config,
      client,
      await import('@/lib/qareen/accounts'),
      await import('@/lib/qareen/identity'),
      await import('@/lib/qareen/lang'),
      await import('@/lib/qareen/schema'),
    ];
    const values = modules.flatMap((m) => Object.values(m as Record<string, unknown>));
    expect(values.length).toBeGreaterThan(15);
    const plain = values.map((v) => (typeof v === 'function' ? String(v) : JSON.stringify(v)));
    expect([...plain, JSON.stringify(signed)].filter((v) => v?.includes(KEY))).toEqual([]);
  }, TIMEOUT);
});

describe('who may call the engine', () => {
  const serverModules = SERVER_ONLY.map((f) => f.replace(/\.ts$/, ''));

  it('reads every way of importing', () => {
    const code = [
      "import { a } from '@/lib/qareen/client';",
      "import type { B } from '../lib/qareen/config';",
      "export { c } from './d';",
      "const e = import('@/lib/qareen/identity');",
      "type F = import('@/lib/qareen/schema').Turn;",
      "import x from 'react';",
    ].join('\n');
    expect(importsOf('app/page.tsx', code)).toEqual([
      'lib/qareen/client',
      'lib/qareen/config',
      'app/d',
      'lib/qareen/identity',
      'lib/qareen/schema',
    ]);
    expect(isClientFile("'use client';\nimport x from 'y';")).toBe(true);
    expect(isClientFile("import x from 'y';\n'use client';")).toBe(false);
  });

  it('only its two pages, the actions and the morning job do: not the layout, so an engine that is slow or down slows no other page', () => {
    expect(APP.filter((f) => imports.get(f)!.includes('lib/qareen/client'))).toEqual([
      'app/(app)/qareen/(day)/page.tsx',
      'app/(app)/qareen/chat/page.tsx',
      MORNING,
      ACTIONS,
    ]);
    const layout = imports.get('app/(app)/layout.tsx')!;
    expect(layout.length).toBeGreaterThan(3);
    // A yes or no from the settings, for the menu.
    expect(layout.filter((m) => /qareen/i.test(m))).toEqual(['lib/qareen/config']);
  });

  it('the plan for Today is written by the morning job alone: whoever opens Today reads what is kept', () => {
    const writes = (code: string) =>
      /\bkeepPlan\b|\b(?:routePlan|branchPlan)\s*\.\s*(?:create|update|upsert|delete)/.test(code);
    expect(writes('await tx.routePlan.deleteMany({})')).toBe(true);
    expect(writes('await prisma.routePlan.findMany({})')).toBe(false);
    expect(APP.filter((f) => writes(src(f)))).toEqual([MORNING, PLAN]);
    // It asks whether Qareen is connected, and knows nothing else of it.
    expect(imports.get(PLAN)!.filter((m) => /qareen/i.test(m))).toEqual(['lib/qareen/config']);
    expect(
      imports.get('app/(app)/today/page.tsx')!.filter((m) => /qareen|route-plan/i.test(m))
    ).toEqual(['lib/route-plan-db']);
  });

  it('nobody outside Qareen’s own screens does it through an action either', () => {
    const own = (f: string) => SCREENS.some((d) => f.startsWith(`${d}/`));
    expect([own('components/qareen/x.tsx'), own('components/nmwc/TopBar.tsx')]).toEqual([true, false]);
    const asking = APP.filter((f) => imports.get(f)!.includes(ACTIONS.replace(/\.ts$/, '')));
    expect(asking.filter((f) => !own(f))).toEqual([]);
  });

  /**
   * For each call of a function of the client: where its first argument, who is asking, comes
   * from. The name of the function that worked it out, when it is a constant taken straight from
   * `await f()`; otherwise what stands there instead.
   */
  function askers(file: string, code: string): string[] {
    const sf = parse(file, code);
    const fromClient = new Set<string>();
    const constants = new Map<string, string>();
    const awaited = (e?: ts.Expression) =>
      e && ts.isAwaitExpression(e) && ts.isCallExpression(e.expression) && e.expression.arguments.length === 0
        ? e.expression.expression.getText(sf)
        : (e?.getText(sf) ?? 'nothing');
    each(sf, (n) => {
      if (ts.isImportDeclaration(n) && importsOf(file, n.getText(sf)).includes('lib/qareen/client')) {
        const named = n.importClause?.namedBindings;
        if (named && ts.isNamedImports(named)) named.elements.forEach((e) => fromClient.add(e.name.text));
        else fromClient.add('*');
      }
      if (!ts.isVariableDeclaration(n)) return;
      const isConst = !!(n.parent.flags & ts.NodeFlags.Const);
      const bound = ts.isIdentifier(n.name) ? [n.name.text] : n.name.elements.flatMap((e) => (ts.isBindingElement(e) ? [e.name.getText(sf)] : []));
      for (const name of bound) {
        const from = isConst ? awaited(n.initializer) : `let ${name}`;
        // The same name twice in a file: both must be good.
        constants.set(name, constants.has(name) && constants.get(name) !== from ? `${constants.get(name)} or ${from}` : from);
      }
    });
    const out: string[] = [];
    each(sf, (n) => {
      if (!ts.isCallExpression(n)) return;
      const called = n.expression.getText(sf);
      if (!fromClient.has(called) && !(fromClient.has('*') && called.includes('.'))) return;
      const who = n.arguments[0];
      out.push(who && ts.isIdentifier(who) ? (constants.get(who.text) ?? who.text) : awaited(who));
    });
    return out;
  }

  it('whoever does passes on what the identity returned, as it is: no id from anywhere else', () => {
    const bad = `import { askQareen, getQareenDay as day } from '@/lib/qareen/client';
      async function a(input) { const me = { ...(await salesman()), id: input.id }; await askQareen(me, {}); }
      async function b(searchParams) { return day({ v: 1, id: searchParams.id }, 'en'); }
      async function c() { let who = await salesman(); who = other; return day(who, 'en'); }`;
    expect(askers('services/x.ts', bad)).toEqual(['{ ...(await salesman()), id: input.id }', '{ v: 1, id: searchParams.id }', 'let who']);
    const good = `import { askQareen, getQareenDay } from '@/lib/qareen/client';
      async function a() { const me = await salesman(); await askQareen(me, {}); }
      async function b() { const { actor, lang } = await qareenIdentity(); return getQareenDay(actor, lang); }`;
    expect(askers('services/x.ts', good)).toEqual(['salesman', 'qareenIdentity']);

    const callers = APP.filter((f) => f !== MORNING && imports.get(f)!.includes('lib/qareen/client'));
    const found = callers.flatMap((f) => askers(f, src(f)));
    expect(found.length).toBeGreaterThan(3);
    expect([...new Set(found)]).toEqual(['qareenVisitor', 'salesman']);
    // And those two add nothing of their own.
    expect(src('lib/qareen/page.ts')).toMatch(/let actor: QareenActor;\s*try \{\s*actor = await qareenIdentity\(\);\s*\}/);
    expect(src(ACTIONS)).toMatch(/async function salesman\(\): Promise<QareenActor> \{\s*await requireActor\(\);\s*return qareenIdentity\(\);\s*\}/);
  });

  /** What a file takes from the client, by name; '*' for all of it. */
  function takesFromClient(file: string, code: string): string[] {
    return parse(file, code).statements.flatMap((s) => {
      if (!ts.isImportDeclaration(s) || !importsOf(file, s.getText()).includes('lib/qareen/client')) return [];
      const named = s.importClause?.namedBindings;
      return named && ts.isNamedImports(named) ? named.elements.map((e) => (e.propertyName ?? e.name).text) : ['*'];
    });
  }

  it('the three calls that say nobody is asking belong to the morning job, and it makes no other', () => {
    const THREE = ['getQareenHealth', 'getQareenPlan', 'sendQareenAccounts'];
    const both = "import { getQareenHealth as up, sign } from '@/lib/qareen/client';";
    expect(takesFromClient('x.ts', both)).toEqual(['getQareenHealth', 'sign']);
    expect(takesFromClient('x.ts', "import * as c from '@/lib/qareen/client';")).toEqual(['*']);
    expect(takesFromClient(MORNING, src(MORNING))).toEqual(THREE);
    const others = APP.filter((f) => f !== MORNING).flatMap((f) => takesFromClient(f, src(f)));
    expect(others.length).toBeGreaterThan(3);
    expect(others.filter((n) => n === '*' || THREE.includes(n))).toEqual([]);
    // Everybody's names are read in one place, for that job alone, by the builder of a call's actor.
    const LIST = 'lib/qareen/accounts';
    expect(APP.filter((f) => imports.get(f)!.includes(LIST))).toEqual([MORNING, 'lib/qareen/client.ts']);
    expect(src('lib/qareen/client.ts')).toContain("import type { QareenAccount } from './accounts';");
    expect(src(`${LIST}.ts`)).toMatch(/where: \{ role: Role\.SALESMAN \},\s*select: \{ id: true, \.\.\.ACTOR_COLUMNS \}/);
    expect(src(`${LIST}.ts`)).toMatch(/\bactorOf\(u\.id, u\)/);
  });

  it('no component of the browser imports a server module of Qareen, not even its types', () => {
    expect(clientFiles.length).toBeGreaterThan(40);
    expect(clientFiles.filter((f) => imports.get(f)!.some((m) => serverModules.includes(m)))).toEqual([]);
  });

  it('the browser takes only types from the schema, as its header says: no zod in a page', () => {
    const SCHEMA = 'lib/qareen/schema';
    /** Does a file take more than types from it? */
    const takesValues = (file: string, code: string) =>
      parse(file, code).statements.some(
        (s) =>
          ((ts.isImportDeclaration(s) && !s.importClause?.isTypeOnly) || (ts.isExportDeclaration(s) && !s.isTypeOnly)) &&
          importsOf(file, s.getText()).includes(SCHEMA)
      );
    expect(takesValues('components/x.tsx', "import { QUICK_IDS } from '@/lib/qareen/schema';")).toBe(true);
    expect(takesValues('components/x.tsx', "import type { Turn } from '@/lib/qareen/schema';")).toBe(false);
    const users = APP.filter((f) => imports.get(f)!.includes(SCHEMA));
    expect(users.filter((f) => takesValues(f, src(f)))).toEqual(['lib/qareen/client.ts', ACTIONS]);
  });

  it('the browser may still connect to nothing new', () => {
    vi.stubEnv('R2_ACCOUNT_ID', 'made-up-account');
    const directive = (csp: string) => csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('connect-src '));
    const wanted =
      "connect-src 'self' https://made-up-account.r2.cloudflarestorage.com " +
      'https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io';
    expect(directive(buildCsp())).toBe(wanted);
    expect(directive(buildCsp('n0nce'))).toBe(wanted);
  });

  it('a salesman still lands on Today', () => {
    expect(HOME_BY_ROLE.SALESMAN).toBe('/today');
  });
});

describe('an answer is his alone', () => {
  /** Ways to keep something from one request for the next. */
  function keeps(file: string, code: string): string[] {
    const out: string[] = [];
    const WAYS =
      /['"]use cache|\bunstable_cache\b|\bcache(?:Life|Tag)\b|\bnew (?:Weak)?Map\b|\bglobalThis\b|\brevalidate\s*:/g;
    for (const m of code.matchAll(WAYS)) out.push(m[0]);
    for (const s of parse(file, code).statements) {
      if (ts.isVariableStatement(s) && !(s.declarationList.flags & ts.NodeFlags.Const)) out.push('a module variable');
    }
    return out;
  }

  it('nothing of Qareen’s keeps one between two requests', () => {
    expect(keeps('x.ts', "'use cache';\nconst m = new Map();\nlet last = null;")).toEqual(["'use cache", 'new Map', 'a module variable']);
    expect(keeps('x.ts', "import { cache } from 'react';\nexport const f = cache(async () => { let n = 1; return n; });")).toEqual([]);
    const found = QAREEN.flatMap((f) => keeps(f, src(f)).map((k) => `${f}: ${k}`));
    // One module remembers something, in the browser's own tab and for as long as the document
    // lives: which page objects it has shown and when, how often it has changed something at the
    // engine, the language picked last, that the browser refused the location, for which account the
    // button for it was pressed here (no place), and which question was sent last (its day and
    // number). No answer, no name, no place.
    // And one text of his, `unheard`: a question that was on its way when he left the chat, or that
    // the chat had closed over, with his account. If it was not taken, a chat puts his words back
    // as soon as it has a box; without it a note he believes is saved would be lost without a word.
    // It is handed out once, to that account only, and gone when it was taken, at Sign out and with
    // the document (qareen-browser.test.ts, qareen-chat-return.test.tsx).
    // That drawing on the server writes none of all this: qareen-fresh-day.test.tsx.
    const TAB = 'lib/qareen/browser.ts';
    expect(found.filter((k) => !k.startsWith(TAB))).toEqual([]);
    const own = parse(TAB, src(TAB)).statements.filter(ts.isVariableStatement).flatMap((s) => s.declarationList.declarations.map((d) => d.name.getText()));
    expect(own.filter((n) => !/^[A-Z_]+$/.test(n))).toEqual([
      'changes',
      'shownOn',
      'isKeptCopy',
      'picked',
      'langOf',
      'refused',
      'agreedAs',
      'hasAgreed',
      'sends',
      'sending',
      'lastQuestion',
      'unheard',
    ]);
  });

  /** The constants of a module that begin empty: such a one is there to be filled. */
  function vessels(file: string, code: string): string[] {
    const isEmpty = (e: ts.Expression | undefined): boolean => {
      if (!e) return false;
      if (ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) return isEmpty(e.expression);
      if (ts.isObjectLiteralExpression(e)) return e.properties.length === 0;
      if (ts.isArrayLiteralExpression(e)) return e.elements.length === 0;
      // A Map is found by the case above.
      if (ts.isNewExpression(e)) return !e.arguments?.length && !/Map$/.test(e.expression.getText());
      return ts.isCallExpression(e) && e.expression.getText() === 'Object.create';
    };
    return parse(file, code)
      .statements.filter(ts.isVariableStatement)
      .flatMap((s) => [...s.declarationList.declarations])
      .filter((d) => isEmpty(d.initializer))
      .map((d) => d.name.getText());
  }

  it('and no module of it has an empty object or list that one request could fill for the next', () => {
    const bad = 'const a: Record<string, x> = {};\nconst b = [] as x[];\nconst c = new Set<string>();\nexport const d = Object.create(null);';
    expect(vessels('x.ts', bad)).toEqual(['a', 'b', 'c', 'd']);
    const good = "const a = ['x'] as const;\nconst b = new Set(['x']);\nconst f = () => { const x = {}; return x; };\nconst n = { count: 0 };";
    expect(vessels('x.ts', good)).toEqual([]);
    expect(QAREEN.length).toBeGreaterThan(5);
    expect(QAREEN.flatMap((f) => vessels(f, src(f)).map((v) => `${f}: ${v}`))).toEqual([]);
  });

  it('who is asking is worked out once for one page, by React’s cache, which ends with the request', () => {
    const identity = src('lib/qareen/identity.ts');
    expect(identity).toContain("import { cache } from 'react';");
    expect(identity).toMatch(/export const qareenIdentity = cache\(async \(\)/);
  });
});

describe('nothing of Qareen’s reports by itself', () => {
  const REPORTERS = [
    /\bconsole\s*[.[]/,
    /@sentry\//,
    /\bcapture(?:Exception|Message|Event|RequestError)\b/,
    /\bwithServerActionInstrumentation\b/,
    /\bset(?:Extra|Extras|Context|Tag|Tags)\s*\(/,
  ];
  const reports = (code: string) => REPORTERS.some((r) => r.test(code));

  it('no console line, no error report: what goes out is the one log line of the client', () => {
    expect(reports("console.error('x', text)")).toBe(true);
    expect(reports("import * as Sentry from '@sentry/nextjs';")).toBe(true);
    expect(reports("logger.info(line, 'qareen.call')")).toBe(false);
    expect(QAREEN.filter((f) => reports(src(f)))).toEqual([]);
    expect(QAREEN.filter((f) => /\blogger\b/.test(src(f)))).toEqual(['lib/qareen/client.ts']);
  });

  it('the manual explains every reason the log can give for "cannot be reached"', () => {
    /** The words a failed call, or an answer that is not whole, is logged with. */
    function reasons(code: string): string[] {
      const out = new Set<string>();
      each(parse('x.ts', code), (n) => {
        if (!ts.isCallExpression(n) || !['lost', 'refused'].includes(n.expression.getText())) return;
        each(n.arguments[0]!, (a) => {
          if (ts.isStringLiteral(a) && /^[a-z_]+$/.test(a.text)) out.add(a.text);
        });
      });
      return [...out].sort();
    }
    expect(reasons("lost(ok ? 'slow' : 'network', 'error'); refused('odd', true); found('x');")).toEqual(['network', 'odd', 'slow']);
    const said = [...reasons(src('lib/qareen/client.ts')), ...reasons(src('lib/qareen/schema.ts'))];
    expect(said).toEqual(expect.arrayContaining(['timeout', 'too_large', 'bad_shape', 'other_day']));

    const ops = readFileSync('docs/OPERATIONS.md', 'utf8');
    const from = ops.indexOf('## 5o. Qareen');
    const section = ops.slice(from, ops.indexOf('\n## ', from));
    const words = ['qareen.call', 'left_out', 'unknown:', 'http_error', 'not_found', 'maintenance', 'not_configured'];
    for (const w of words) expect(src('lib/qareen/client.ts') + src('lib/qareen/schema.ts'), w).toContain(w);
    expect([...said, ...words].filter((w) => !section.includes(`\`${w}`))).toEqual([]);
  });

  it('the scrubber knows every action there is, by its name', async () => {
    const actions = (await import('@/services/qareen-actions')) as Record<string, unknown>;
    const exported = Object.keys(actions).filter((k) => typeof actions[k] === 'function');
    expect(exported.length).toBeGreaterThan(4);
    expect([...QAREEN_ACTIONS].sort()).toEqual(exported.sort());
  }, TIMEOUT);
});

describe('the screens', () => {
  /** The utility a class word applies, without its variants (a colon in brackets is not one). */
  function base(word: string): string {
    let depth = 0;
    let cut = 0;
    for (let i = 0; i < word.length; i++) {
      if (word[i] === '[') depth++;
      else if (word[i] === ']') depth--;
      else if (word[i] === ':' && depth === 0) cut = i + 1;
    }
    return word.slice(cut);
  }
  /**
   * Left and right do not turn round in Arabic: `ms- me- ps- pe- start- end- text-start
   * text-end border-s border-e rounded-s rounded-e` do.
   */
  const ONE_SIDED = [
    /^-?(?:ml|mr|pl|pr|left|right)-/,
    /^(?:text|float)-(?:left|right)$/,
    /^(?:border|rounded)-[lr](?:-|$)/,
    /^rounded-[tb][lr](?:-|$)/,
    /^-?space-x-|^divide-x(?:-|$)/,
  ];
  const oneSided = (word: string) => ONE_SIDED.some((r) => r.test(base(word)));
  function problems(file: string, code: string): string[] {
    const out = [...code.matchAll(/\bdangerouslySetInnerHTML\b|\b(?:inner|outer)HTML\b|\binsertAdjacentHTML\b/g)].map((m) => m[0]);
    each(parse(file, code), (n) => {
      if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
      if (!ts.isStringLiteralLike(n) && !ts.isTemplateHead(n) && !ts.isTemplateMiddle(n) && !ts.isTemplateTail(n)) return;
      if (n.parent && (ts.isImportDeclaration(n.parent) || ts.isExportDeclaration(n.parent))) return;
      out.push(...n.text.split(/\s+/).filter(oneSided));
    });
    return out;
  }

  it('the detector reads classes wherever they are written, with their variants', () => {
    const bad = `const TONE = { a: 'border-l-4 p-2' };
      export const X = ({ on }: { on: boolean }) => (
        <p className={cn('md:ml-2 text-left', on && 'rtl:-mr-1', \`right-0 \${on} data-[a=b:c]:pl-3\`)} dangerouslySetInnerHTML={{ __html: 'x' }}>left alone</p>
      );`;
    expect(problems('x.tsx', bad)).toEqual([
      'dangerouslySetInnerHTML',
      'border-l-4',
      'md:ml-2',
      'text-left',
      'rtl:-mr-1',
      'right-0',
      'data-[a=b:c]:pl-3',
    ]);
    const good = `import { y } from './left-hand';
      export const X = () => <p className="ms-2 px-4 text-start border-s-4 rounded-e-lg inset-x-0 start-0 rtl:rotate-180 bottom-[var(--x,0px)] leading-6">y</p>;`;
    expect(problems('x.tsx', good)).toEqual([]);
  });

  it('no markup from a text, and no side that Arabic would not turn round', () => {
    const files = ['components/qareen', 'app/(app)/qareen'].flatMap(walk);
    expect(files.length).toBeGreaterThan(20);
    expect(files.flatMap((f) => problems(f, src(f)).map((p) => `${f}: ${p}`))).toEqual([]);
  });
});

describe('what a page may do on the phone', () => {
  const inBrowser = () =>
    QAREEN.filter((f) => ![...SERVER_ONLY, ACTIONS, 'lib/qareen/page.ts'].includes(f) && !f.startsWith('app/api/'));
  const found = (r: RegExp, code: string) => [...code.matchAll(r)].map((m) => m[0]);

  it('keeps nothing on it, watches no position, repeats nothing on a timer of its own', () => {
    const WAYS = /\b(?:localStorage|sessionStorage|indexedDB|watchPosition|setInterval)\b|\bcaches\.|\bdocument\.cookie\b/g;
    expect(found(WAYS, "localStorage.setItem('x', text); navigator.geolocation.watchPosition(f);")).toEqual(['localStorage', 'watchPosition']);
    expect(inBrowser().length).toBeGreaterThan(20);
    expect(inBrowser().flatMap((f) => found(WAYS, src(f)).map((w) => `${f}: ${w}`))).toEqual([]);
    expect(inBrowser().filter((f) => /\bgetCurrentPosition\b/.test(src(f)))).toEqual(['components/qareen/NearbyCard.tsx']);
  });

  it('every call of a live page goes through the route; only two plain forms name an action', () => {
    expect(QAREEN.filter((f) => f.startsWith('components/') && imports.get(f)!.includes('services/qareen-actions'))).toEqual([
      'components/qareen/LanguageSwitch.tsx',
      'components/qareen/Notes.tsx',
    ]);
    expect(QAREEN.filter((f) => /\bfetch\(/.test(src(f))).sort()).toEqual(['lib/qareen/browser.ts', 'lib/qareen/client.ts']);
  });

  it('only the day has its page drawn again: a redraw without an answer would take his words from the chat', () => {
    expect(QAREEN.filter((f) => /\brouter\.refresh\(/.test(src(f)))).toEqual(['components/qareen/FreshDay.tsx']);
    for (const f of ['ChatView', 'ChatLog']) {
      expect(src(`components/qareen/${f}.tsx`)).not.toMatch(/\buse(?:Router|Transition|ActionState)\b/);
    }
  });

  it('the day has its loading screen for itself; a page drawn for another man keeps nothing of the first', () => {
    expect(existsSync('app/(app)/qareen/loading.tsx')).toBe(false);
    for (const p of ['(day)', 'chat']) {
      expect(existsSync(`app/(app)/qareen/${p}/loading.tsx`), p).toBe(true);
      expect(src(`app/(app)/qareen/${p}/page.tsx`), p).toContain('key={actor.id}');
    }
  });
});
