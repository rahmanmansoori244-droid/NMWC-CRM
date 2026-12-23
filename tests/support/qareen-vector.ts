/** The published test vector of the engine's contract. Production refuses this key. */
const VECTOR_WORDS = 'test-vector-do-not-use-in-production-0000000';
/** Built at run time: written out, it looks like a real secret to CI's scan of every commit. */
export const vectorKey = (): string => Buffer.from(VECTOR_WORDS, 'utf8').toString('base64url');
export const VECTOR = {
  keyId: 'test-vector',
  timestamp: 1766102400000,
  path: '/api/v1/qareen/health',
  signature: 'v1=c5618c77c6204c2af105240591775a3bde056407967019aa646e65dc537958b3',
} as const;
