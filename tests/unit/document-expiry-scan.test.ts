// @vitest-environment node
/**
 * The boundary between adapter.ts scan() and the reader child process, run for
 * real against a Node stand-in (tests/support/document-expiry-scan-stub.cjs), so
 * no Python or tesseract is needed: the stdin protocol, the strict result, each
 * exit code, the time-out, too much output, an early exit while the picture is
 * still being written, and the child's environment.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { resolve } from 'node:path';
import {
  blankPng,
  readerEnv,
  scan,
  SCAN_ARGS_PREFIX,
  SCAN_PY,
  ScanFailed,
  ScanRefused,
} from '../../scripts/document-expiry/adapter';

const STUB = resolve('tests/support/document-expiry-scan-stub.cjs');
const NODE = process.execPath;
const TESS = resolve('fake-bin/tesseract');
const opts = { tesseract: TESS, timeoutMs: 15_000 };
const bytes = Buffer.from('picture bytes');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const stub = (...args: string[]) => [STUB, ...args];

async function failure(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

// Each case starts a Node process: generous on a loaded Windows machine.
describe('scan(): the reader contract', { timeout: 60_000 }, () => {
  it('sends one JSON header line then the bytes, and parses one strict result', async () => {
    const header = JSON.stringify({ slot: 'VAT_CERT', expected: '1234567' });
    const r = await scan(NODE, stub('ok', header, sha(bytes)), 'VAT_CERT', '1234567', bytes, opts);
    expect(r).toEqual({
      dates: ['2027-01-31'],
      wrong: false,
      mismatch: false,
      blank: false,
      recognised: true,
      number: true,
    });
    const nullHeader = JSON.stringify({ slot: 'ID_CARD', expected: null });
    await expect(
      scan(NODE, stub('ok', nullHeader, sha(bytes)), 'ID_CARD', null, bytes, opts)
    ).resolves.toBeTruthy();
    // A header that does not match makes the stub exit 5: proves the stub checks it.
    expect(
      await failure(scan(NODE, stub('ok', nullHeader, sha(bytes)), 'TAX_CARD', null, bytes, opts))
    ).toBeInstanceOf(ScanFailed);
  });

  it('exit code 3 is a refusal of the picture (permanent)', async () => {
    expect(await failure(scan(NODE, stub('exit', '3'), 'CR', null, bytes, opts))).toBeInstanceOf(
      ScanRefused
    );
  });

  it('exit code 4, any other code, and a time-out are temporary failures', async () => {
    const four = await failure(scan(NODE, stub('exit', '4'), 'CR', null, bytes, opts));
    expect(four).toBeInstanceOf(ScanFailed);
    expect((four as ScanFailed).code).toBe('READER_FAILED');
    for (const code of ['1', '2', '5', '137']) {
      const e = await failure(scan(NODE, stub('exit', code), 'CR', null, bytes, opts));
      expect(e, code).toBeInstanceOf(ScanFailed);
      expect(e, code).not.toBeInstanceOf(ScanRefused);
      expect((e as ScanFailed).code, code).toBe('EXIT');
    }
    const started = Date.now();
    const hang = await failure(
      scan(NODE, stub('hang'), 'CR', null, bytes, { ...opts, timeoutMs: 800 })
    );
    expect((hang as ScanFailed).code).toBe('TIMEOUT');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('too much output, an extra key or output that is not JSON is a failure, never a reading', async () => {
    for (const [b, code] of [
      ['flood', 'OUTPUT'],
      ['extra', 'OUTPUT'],
      ['garbage', 'OUTPUT'],
    ] as const) {
      const e = await failure(scan(NODE, stub(b), 'CR', null, bytes, opts));
      expect(e, b).toBeInstanceOf(ScanFailed);
      expect((e as ScanFailed).code, b).toBe(code);
    }
  });

  it('an early exit while the picture is still being written: the exit code decides', async () => {
    const big = Buffer.alloc(8_000_000, 7);
    expect(await failure(scan(NODE, stub('exit', '3'), 'CR', null, big, opts))).toBeInstanceOf(
      ScanRefused
    );
    expect(
      ((await failure(scan(NODE, stub('exit', '4'), 'CR', null, big, opts))) as ScanFailed).code
    ).toBe('READER_FAILED');
  });

  it('a binary that cannot start is a temporary failure', async () => {
    const e = await failure(scan(resolve('no-such-binary-here'), [], 'CR', null, bytes, opts));
    expect((e as ScanFailed).code).toBe('SPAWN');
  });

  it('the child gets the reader environment and nothing else', async () => {
    await expect(scan(NODE, stub('env', TESS), 'CR', null, bytes, opts)).resolves.toBeTruthy();
    const tessdata = resolve('fake-share/tessdata');
    await expect(
      scan(NODE, stub('env', TESS, tessdata), 'CR', null, bytes, { ...opts, tessdata })
    ).resolves.toBeTruthy();
    const env = readerEnv({ tesseract: TESS });
    expect(Object.keys(env).sort()).toEqual([
      'EXPIRY_TESSERACT',
      'LANG',
      'OMP_THREAD_LIMIT',
      'OPENBLAS_NUM_THREADS',
      'PATH',
    ]);
  });

  it('production runs scan.py, resolved from the module, in isolated mode without bytecode', () => {
    expect(SCAN_ARGS_PREFIX.slice(0, 2)).toEqual(['-I', '-B']);
    expect(SCAN_ARGS_PREFIX[2]).toBe(SCAN_PY);
    expect(SCAN_PY).toBe(resolve('scripts/document-expiry/scan.py'));
  });

  it('the self-test picture is a valid, white PNG of at least 80 px a side', () => {
    const png = blankPng();
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );
    expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(80);
    expect(png.readUInt32BE(20)).toBeGreaterThanOrEqual(80);
    const idatLen = png.readUInt32BE(33);
    expect(png.subarray(37, 41).toString('ascii')).toBe('IDAT');
    const rows = inflateSync(png.subarray(41, 41 + idatLen));
    const width = png.readUInt32BE(16);
    for (let y = 0; y < rows.length / (width + 1); y++) {
      expect(rows[y * (width + 1)]).toBe(0);
      expect(
        rows.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)).every((v) => v === 0xff)
      ).toBe(true);
    }
  });
});
