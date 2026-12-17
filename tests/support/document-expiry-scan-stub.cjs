/**
 * A stand-in for scripts/document-expiry/scan.py, for tests/unit/document-expiry-scan.test.ts:
 * it speaks the reader's side of the contract so adapter.ts scan() can be run
 * against a real child process without Python or tesseract.
 *
 *   node document-expiry-scan-stub.cjs <behaviour> [arguments]
 *
 * Behaviours:
 *   ok <header json> <sha256 of the bytes>  read stdin; exit 0 with a result only
 *                                          when the header line and the bytes match,
 *                                          else exit 5
 *   env <tesseract path> [tessdata]         exit 0 with a result only when the
 *                                          environment is exactly the reader's
 *                                          (PATH, LANG, the two thread limits,
 *                                          EXPIRY_TESSERACT, TESSDATA_PREFIX when
 *                                          given), else exit 6
 *   exit <code>                             exit at once with that code, reading nothing
 *   hang                                    never answer
 *   flood                                   print far more than the reader may
 *   extra                                   print a result with one key too many
 *   garbage                                 print something that is not JSON
 */
'use strict';
const { createHash } = require('node:crypto');

const [behaviour, a, b] = process.argv.slice(2);
const RESULT = {
  dates: ['2027-01-31'],
  wrong: false,
  mismatch: false,
  blank: false,
  recognised: true,
  number: true,
};

function readAll() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

async function main() {
  switch (behaviour) {
    case 'ok': {
      const all = await readAll();
      const nl = all.indexOf(10);
      const header = all.subarray(0, nl).toString('utf8');
      const bytes = all.subarray(nl + 1);
      const sha = createHash('sha256').update(bytes).digest('hex');
      if (header !== a || sha !== b) process.exit(5);
      process.stdout.write(JSON.stringify(RESULT));
      return;
    }
    case 'env': {
      await readAll();
      // On Windows libuv adds these to every child's environment whatever the parent
      // passes; the worker runs on Linux, where the child sees exactly what it is given.
      const windowsAdds = new Set(
        process.platform === 'win32'
          ? [
              'HOMEDRIVE',
              'HOMEPATH',
              'LOGONSERVER',
              'SYSTEMDRIVE',
              'SYSTEMROOT',
              'TEMP',
              'USERDOMAIN',
              'USERNAME',
              'USERPROFILE',
              'WINDIR',
            ]
          : []
      );
      const keys = Object.keys(process.env)
        .filter((k) => k.toUpperCase() !== 'PATH' && !windowsAdds.has(k.toUpperCase()))
        .sort();
      const want = ['EXPIRY_TESSERACT', 'LANG', 'OMP_THREAD_LIMIT', 'OPENBLAS_NUM_THREADS'];
      if (b) want.push('TESSDATA_PREFIX');
      const ok =
        JSON.stringify(keys) === JSON.stringify(want) &&
        (!b || process.env.TESSDATA_PREFIX === b) &&
        process.env.EXPIRY_TESSERACT === a &&
        process.env.LANG === 'C.UTF-8' &&
        process.env.OMP_THREAD_LIMIT === '1' &&
        process.env.OPENBLAS_NUM_THREADS === '1';
      if (!ok) process.exit(6);
      process.stdout.write(JSON.stringify(RESULT));
      return;
    }
    case 'exit':
      process.exit(Number(a));
      return;
    case 'hang':
      setInterval(() => {}, 1000);
      return;
    case 'flood':
      process.stdout.write('x'.repeat(200_000));
      await readAll();
      return;
    case 'extra':
      await readAll();
      process.stdout.write(JSON.stringify({ ...RESULT, identifier: '1' }));
      return;
    case 'garbage':
      await readAll();
      process.stdout.write('not json');
      return;
    default:
      process.exit(9);
  }
}
main();
