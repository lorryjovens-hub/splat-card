import { describe, expect, it } from 'vitest';
import { MUSIC_LABELS, MUSIC_STYLES, hashString, mulberry32 } from '../src/music';

describe('music generative helpers', () => {
  it('exposes four styles with labels', () => {
    expect(MUSIC_STYLES).toEqual(['calm', 'dream', 'epic', 'rain']);
    expect(MUSIC_LABELS.calm).toBe('静谧');
  });
  it('hashes strings deterministically and differs', () => {
    expect(hashString('暮色山谷')).toBe(hashString('暮色山谷'));
    expect(hashString('a')).not.toBe(hashString('b'));
  });
  it('mulberry32 is deterministic for same seed and in [0,1)', () => {
    const a = mulberry32(hashString('seed-1'));
    const b = mulberry32(hashString('seed-1'));
    for (let i = 0; i < 50; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});
