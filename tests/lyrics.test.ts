import { describe, expect, it } from 'vitest';
import { generateLyrics, lyricTotal } from '../src/lyrics';
import { MUSIC_STYLES } from '../src/music';

describe('AI lyrics generator', () => {
  it('is deterministic for same inputs', () => {
    const a = generateLyrics('暮色山谷', '看海的小屋 黄昏', 'dream');
    const b = generateLyrics('暮色山谷', '看海的小屋 黄昏', 'dream');
    expect(a).toEqual(b);
  });
  it('produces 8 timed lines for each style with increasing start times', () => {
    for (const st of MUSIC_STYLES) {
      const lines = generateLyrics('测试', '测试', st);
      expect(lines.length).toBe(8);
      for (let i = 0; i < lines.length; i++) {
        expect(lines[i].end).toBeGreaterThan(lines[i].start);
        if (i) expect(lines[i].start).toBeCloseTo(lines[i - 1].end);
      }
      expect(lyricTotal(lines)).toBeCloseTo(lines[7].end);
    }
  });
  it('substitutes title or keyword into the lyrics', () => {
    const text = generateLyrics('暮色山谷', '玻璃小屋 萤火', 'calm').map((l) => l.text).join('\n');
    expect(text.includes('暮色山谷') || text.includes('玻璃小屋')).toBe(true);
  });
});
