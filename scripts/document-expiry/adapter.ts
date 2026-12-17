import { execFile } from 'node:child_process';
import path from 'node:path';
const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
import { resultSchema, type Reading, type Slot } from './policy';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { r2, R2_BUCKET } from '../../lib/r2';

export const LIMIT = 12000000;
export async function bytesFor(key: string, size: number) {
  const result = await r2().send(
    new GetObjectCommand({ Bucket: R2_BUCKET, Key: key, Range: 'bytes=0-' + LIMIT }),
    { abortSignal: AbortSignal.timeout(45000) }
  );
  if (!result.Body) throw new Error('Missing body');
  const chunks: Buffer[] = [];
  let count = 0;
  try {
    for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
      count += chunk.length;
      if (count > LIMIT || count > size) throw new Error('Size limit');
      chunks.push(Buffer.from(chunk));
    }
    if (count !== size) throw new Error('Incomplete object');
    return Buffer.concat(chunks);
  } finally {
    if ('destroy' in result.Body) result.Body.destroy();
  }
}
export function scan(
  binary: string,
  slot: Slot,
  expected: string | null,
  bytes: Buffer
): Promise<Reading> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('OCR process failed'));
    const child = execFile(
      binary,
      ['-I', '-B', path.resolve('scripts/document-expiry/scan.py')],
      {
        timeout: 120000,
        killSignal: 'SIGKILL',
        maxBuffer: 16384,
        env: {
          NODE_ENV: 'production',
          PATH: process.env.PATH,
          LANG: 'C.UTF-8',
          OMP_THREAD_LIMIT: '1',
          OPENBLAS_NUM_THREADS: '1',
        },
      },
      (err, out) => {
        if (err) return fail();
        try {
          resolve(resultSchema.parse(JSON.parse(out)));
        } catch {
          fail();
        }
      }
    );
    child.stdin?.on('error', fail);
    child.stdin?.write(JSON.stringify({ slot, expected }) + '\n');
    child.stdin?.end(bytes);
  });
}
export function openCache(file: string) {
  const db = new DatabaseSync(file);
  db.exec(
    'PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS readings (key TEXT PRIMARY KEY, payload TEXT NOT NULL, touched INTEGER NOT NULL)'
  );
  db.prepare('DELETE FROM readings WHERE touched < ?').run(Date.now() - 30 * 86400000);
  db.exec(
    'CREATE TABLE IF NOT EXISTS sent (key TEXT PRIMARY KEY,touched INTEGER NOT NULL);CREATE TABLE IF NOT EXISTS failures (key TEXT PRIMARY KEY,untilMs INTEGER NOT NULL)'
  );
  db.prepare('DELETE FROM sent WHERE touched < ?').run(Date.now() - 365 * 86400000);
  db.prepare('DELETE FROM failures WHERE untilMs <= ?').run(Date.now());
  const get = db.prepare('SELECT payload FROM readings WHERE key=?');
  const touch = db.prepare('UPDATE readings SET touched=? WHERE key=? AND touched<?');
  const put = db.prepare('INSERT OR REPLACE INTO readings (key,payload,touched) VALUES (?,?,?)');
  return {
    sent(key: string) {
      const exists = db.prepare('SELECT 1 FROM sent WHERE key=?').get(key);
      if (exists)
        db.prepare('UPDATE sent SET touched=? WHERE key=? AND touched<?').run(
          Date.now(),
          key,
          Date.now() - 86400000
        );
      return !!exists;
    },
    mark(key: string) {
      db.prepare('INSERT OR REPLACE INTO sent VALUES (?,?)').run(key, Date.now());
    },
    defer(key: string) {
      db.prepare('INSERT OR REPLACE INTO failures VALUES (?,?)').run(key, Date.now() + 6 * 3600000);
    },
    waiting(key: string) {
      return !!db.prepare('SELECT 1 FROM failures WHERE key=? AND untilMs>?').get(key, Date.now());
    },
    get(key: string): Reading | undefined {
      const row = get.get(key);
      if (!row) return;
      touch.run(Date.now(), key, Date.now() - 86400000);
      return resultSchema.parse(JSON.parse(String(row.payload)));
    },
    put(key: string, value: Reading) {
      put.run(key, JSON.stringify(resultSchema.parse(value)), Date.now());
    },
    close() {
      db.close();
    },
  };
}
