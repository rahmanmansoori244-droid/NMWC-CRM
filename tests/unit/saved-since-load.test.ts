/**
 * lib/saved-since-load.ts: the photo that a slot of a customer holds by now, where Next shows the
 * page as it was first drawn. The forms' own use of it: enrichment-phone-copy.test.tsx.
 */
import { describe, expect, it } from 'vitest';
import { forgetPhoto, notePhoto, photoNow } from '@/lib/saved-since-load';

describe('the photo of a slot, by what its page shows', () => {
  it('a slot that nothing was done with: the page is right', () => {
    expect(photoNow('shop:s1', null)).toBeNull();
    expect(photoNow('shop:s1', 'p1')).toBe('p1');
  });

  it('every page from before gets the newest, whatever it shows', () => {
    // Drawn without a photo; he took one, took it again, and took that one off.
    notePhoto('shop:s2', null, 'p1');
    expect(photoNow('shop:s2', null)).toBe('p1');
    notePhoto('shop:s2', null, 'p2');
    expect([null, 'p1', 'p2'].map((drawn) => photoNow('shop:s2', drawn))).toEqual(['p2', 'p2', 'p2']);
    notePhoto('shop:s2', 'p2', null);
    expect([null, 'p1', 'p2'].map((drawn) => photoNow('shop:s2', drawn))).toEqual([null, null, null]);
    // The same picture again: the store knows it by its content, and gives it the same id.
    notePhoto('shop:s2', null, 'p1');
    expect(photoNow('shop:s2', 'p2')).toBe('p1');
  });

  it('one that this tab does not know was put there by somebody else; from then on it is known', () => {
    notePhoto('shop:s3', null, 'p1');
    expect(photoNow('shop:s3', 'p-of-a-manager')).toBe('p-of-a-manager');
    notePhoto('shop:s3', 'p-of-a-manager', 'p2');
    expect(['p1', 'p-of-a-manager'].map((drawn) => photoNow('shop:s3', drawn))).toEqual(['p2', 'p2']);
  });

  it('he took one off and no answer came: the page is right again, whatever was known before', () => {
    notePhoto('shop:s6', null, 'p1');
    forgetPhoto('shop:s6');
    expect([null, 'p1'].map((drawn) => photoNow('shop:s6', drawn))).toEqual([null, 'p1']);
  });

  it('each slot has its own', () => {
    notePhoto('shop:s4', null, 'p1');
    expect(photoNow('signboard:s4', null)).toBeNull();
    expect(photoNow('shop:s5', null)).toBeNull();
  });
});
