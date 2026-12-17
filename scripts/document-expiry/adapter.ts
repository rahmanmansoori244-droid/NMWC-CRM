/**
 * The document-expiry worker's edges: its own read-only storage client, the
 * reader child process (scan.py) and the reading cache on the worker's host.
 * Nothing here touches the database.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import {
  cachedSchema,
  holdMs,
  MAX_PICTURE_BYTES,
  resultSchema,
  type Cached,
  type Reading,
  type Slot,
} from './policy';

/** scan.py, next to this file: resolved from the module, never from the working directory. */
export const SCAN_PY = fileURLToPath(new URL('./scan.py', import.meta.url));

/** How production starts the reader: isolated mode, no bytecode files, the absolute script path. */
export const SCAN_ARGS_PREFIX: readonly string[] = Object.freeze(['-I', '-B', SCAN_PY]);

/** SHA-256 of scan.py's content: part of the reader version the cache is keyed by. */
export function scanPyDigest(file: string = SCAN_PY): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export type StorageSettings = { accountId: string; accessKeyId: string; secretAccessKey: string };

/**
 * The worker's own storage client, from its own EXPIRY_R2_* settings (never the
 * application's R2_* ones), with lib/r2.ts's options: checksums only when
 * required, path-style URLs, a 3 s connect and 10 s response limit that throws,
 * two attempts, no trace headers. It is only ever used for GetObjectCommand.
 */
export function storageClient(s: StorageSettings): S3Client {
  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${s.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    forcePathStyle: true,
    requestHandler: new NodeHttpHandler({
      connectionTimeout: 3_000,
      requestTimeout: 10_000,
      throwOnRequestTimeout: true,
    }),
    maxAttempts: 2,
  });
  client.middlewareStack.removeByTag('TRACE_CONTEXT_PROPAGATION');
  return client;
}

/**
 * The stored picture's bytes: exactly `size` of them, at most MAX_PICTURE_BYTES,
 * within 45 s. Anything else throws (a temporary failure: the page is held).
 */
export async function bytesFor(client: S3Client, bucket: string, key: string, size: number) {
  const result = await client.send(
    new GetObjectCommand({ Bucket: bucket, Key: key, Range: 'bytes=0-' + MAX_PICTURE_BYTES }),
    { abortSignal: AbortSignal.timeout(45000) }
  );
  if (!result.Body) throw new Error('Missing body');
  const chunks: Buffer[] = [];
  let count = 0;
  try {
    for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
      count += chunk.length;
      if (count > MAX_PICTURE_BYTES || count > size) throw new Error('Size limit');
      chunks.push(Buffer.from(chunk));
    }
    if (count !== size) throw new Error('Incomplete object');
    return Buffer.concat(chunks);
  } finally {
    if ('destroy' in result.Body && typeof result.Body.destroy === 'function')
      result.Body.destroy();
  }
}

/** scan.py exit code 3: the picture itself is refused. Permanent for this revision. */
export class ScanRefused extends Error {
  constructor() {
    super('The reader refused the picture');
    this.name = 'ScanRefused';
  }
}

/**
 * Anything else that went wrong with the reader: exit code 4 (the reader
 * failed), any other code or a signal, a time-out, too much output, output that
 * is not one strict result. Temporary: the page is held and read again later.
 * `code` is a fixed word, safe to print.
 */
export class ScanFailed extends Error {
  readonly code: string;
  constructor(code: 'READER_FAILED' | 'EXIT' | 'SIGNAL' | 'TIMEOUT' | 'OUTPUT' | 'SPAWN') {
    super('The reader failed');
    this.name = 'ScanFailed';
    this.code = code;
  }
}

export type ScanOptions = {
  /** Absolute path of the tesseract binary (EXPIRY_TESSERACT): handed to the child as EXPIRY_TESSERACT. */
  tesseract: string;
  /** TESSDATA_PREFIX, handed on only when set. */
  tessdata?: string;
  /** Kill the reader after this long (ms). */
  timeoutMs?: number;
  /** The most stdout accepted (bytes). */
  maxStdout?: number;
};

export const SCAN_TIMEOUT_MS = 120_000;
export const SCAN_MAX_STDOUT = 16_384;

/**
 * The reader's whole environment: the PATH, a UTF-8 locale, one thread for the
 * maths libraries, where tesseract is, and TESSDATA_PREFIX if set. Nothing else:
 * no credential, no database or storage setting reaches the child. main.ts's
 * start-up check runs tesseract with this same environment.
 */
export function readerEnv(o: Pick<ScanOptions, 'tesseract' | 'tessdata'>): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    LANG: 'C.UTF-8',
    OMP_THREAD_LIMIT: '1',
    OPENBLAS_NUM_THREADS: '1',
    EXPIRY_TESSERACT: o.tesseract,
  };
  if (o.tessdata) env.TESSDATA_PREFIX = o.tessdata;
  return env;
}

/**
 * Read one page. `binary` is the interpreter (EXPIRY_PYTHON) and `argsPrefix` the
 * arguments before nothing else (production: SCAN_ARGS_PREFIX); a test passes
 * node and a stub script. The child gets on stdin one JSON line
 * `{"slot": <slot>, "expected": <CR comparison value or null>}` then the
 * picture's bytes, and answers on stdout with one strict result (exit 0), or
 * exits 3 (picture refused: ScanRefused) or 4 (reader failed: ScanFailed). On
 * POSIX it runs in its own process group, and a time-out kills the whole group
 * (tesseract included).
 */
export function scan(
  binary: string,
  argsPrefix: readonly string[],
  slot: Slot,
  expected: string | null,
  bytes: Buffer,
  options: ScanOptions
): Promise<Reading> {
  const timeoutMs = options.timeoutMs ?? SCAN_TIMEOUT_MS;
  const maxStdout = options.maxStdout ?? SCAN_MAX_STDOUT;
  const posix = process.platform !== 'win32';
  return new Promise((resolve, reject) => {
    let settled = false;
    let failure: ScanFailed | null = null;
    const chunks: Buffer[] = [];
    let size = 0;
    const child = spawn(binary, [...argsPrefix], {
      // Exactly these variables (NodeJS.ProcessEnv's declared NODE_ENV is not one of them).
      env: readerEnv(options) as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'ignore'],
      detached: posix,
      windowsHide: true,
    });
    const kill = () => {
      try {
        if (posix && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      failure ??= new ScanFailed('TIMEOUT');
      kill();
    }, timeoutMs);
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    child.on('error', () => finish(() => reject(new ScanFailed('SPAWN'))));
    child.stdout!.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxStdout) {
        failure ??= new ScanFailed('OUTPUT');
        kill();
        return;
      }
      chunks.push(chunk);
    });
    child.on('close', (code, signal) =>
      finish(() => {
        if (failure) return reject(failure);
        if (code === 0) {
          try {
            resolve(resultSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
          } catch {
            reject(new ScanFailed('OUTPUT'));
          }
          return;
        }
        if (code === 3) return reject(new ScanRefused());
        if (code === 4) return reject(new ScanFailed('READER_FAILED'));
        reject(new ScanFailed(signal ? 'SIGNAL' : 'EXIT'));
      })
    );
    // A child that exits before reading everything breaks the pipe: its exit code decides.
    child.stdin!.on('error', () => {});
    child.stdin!.write(JSON.stringify({ slot, expected }) + '\n');
    child.stdin!.end(bytes);
  });
}

/** A white greyscale PNG, for the start-up self-test: a page with nothing to read. */
export function blankPng(width = 120, height = 120): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const rows = Buffer.alloc((width + 1) * height, 0xff);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0; // filter: none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const DAY = 86_400_000;

/**
 * The reading cache, one SQLite file on the worker's host (EXPIRY_STATE):
 *   readings  key -> a page's content result (a reading or a refusal), kept 30
 *             days after it was last used
 *   sent      key -> a notice already written for (recipient, revision, stage),
 *             kept 365 days after it was last seen
 *   failures  key -> consecutive failures of a page and until when it is held;
 *             forgotten on success, or 30 days after the hold ended
 * `clock` is the run's clock, so a test can move time.
 */
export function openCache(file: string, clock: () => Date = () => new Date()) {
  // Loaded here, not at import: importing this module must not need node:sqlite.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(file);
  const now = () => clock().getTime();
  db.exec(
    'PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;' +
      'CREATE TABLE IF NOT EXISTS readings (key TEXT PRIMARY KEY, payload TEXT NOT NULL, touched INTEGER NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS sent (key TEXT PRIMARY KEY, touched INTEGER NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS failures (key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, untilMs INTEGER NOT NULL)'
  );
  db.prepare('DELETE FROM readings WHERE touched < ?').run(now() - 30 * DAY);
  db.prepare('DELETE FROM sent WHERE touched < ?').run(now() - 365 * DAY);
  db.prepare('DELETE FROM failures WHERE untilMs < ?').run(now() - 30 * DAY);
  const getReading = db.prepare('SELECT payload FROM readings WHERE key=?');
  const touchReading = db.prepare('UPDATE readings SET touched=? WHERE key=? AND touched<?');
  const putReading = db.prepare(
    'INSERT OR REPLACE INTO readings (key,payload,touched) VALUES (?,?,?)'
  );
  return {
    sent(key: string) {
      const exists = db.prepare('SELECT 1 FROM sent WHERE key=?').get(key);
      if (exists)
        db.prepare('UPDATE sent SET touched=? WHERE key=? AND touched<?').run(
          now(),
          key,
          now() - DAY
        );
      return !!exists;
    },
    mark(key: string) {
      db.prepare('INSERT OR REPLACE INTO sent VALUES (?,?)').run(key, now());
    },
    /** Is this page held after a failure? */
    held(key: string) {
      return !!db.prepare('SELECT 1 FROM failures WHERE key=? AND untilMs>?').get(key, now());
    },
    /** Record one more failure of this page and hold it (6 h, 24 h, 72 h, then 7 days). Returns the count. */
    fail(key: string) {
      const row = db.prepare('SELECT attempts FROM failures WHERE key=?').get(key);
      const attempts = (row ? Number(row.attempts) : 0) + 1;
      db.prepare('INSERT OR REPLACE INTO failures (key,attempts,untilMs) VALUES (?,?,?)').run(
        key,
        attempts,
        now() + holdMs(attempts)
      );
      return attempts;
    },
    /** How many consecutive failures this page has (0 when none). */
    attempts(key: string) {
      const row = db.prepare('SELECT attempts FROM failures WHERE key=?').get(key);
      return row ? Number(row.attempts) : 0;
    },
    get(key: string): Cached | undefined {
      const row = getReading.get(key);
      if (!row) return;
      touchReading.run(now(), key, now() - DAY);
      return cachedSchema.parse(JSON.parse(String(row.payload)));
    },
    /** Store a page's content result, and forget its failures. */
    put(key: string, value: Cached) {
      putReading.run(key, JSON.stringify(cachedSchema.parse(value)), now());
      db.prepare('DELETE FROM failures WHERE key=?').run(key);
    },
    close() {
      db.close();
    },
  };
}
export type Cache = ReturnType<typeof openCache>;
