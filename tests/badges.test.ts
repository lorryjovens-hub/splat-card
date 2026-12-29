import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteBadge, loadBadges, saveBadge } from '../src/badges';

function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

const make = (title: string) => ({ title, thumb: 'data:image/jpeg;base64,xx', dataUrl: 'data:image/jpeg;base64,yy', depthScale: 0.32, quality: 'fast' });

describe('memory badges', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('saves and lists newest first', () => {
    expect(loadBadges()).toEqual([]);
    saveBadge(make('first'));
    saveBadge(make('second'));
    const list = loadBadges();
    expect(list.map((b) => b.title)).toEqual(['second', 'first']);
    expect(list[0].id).toBeTruthy();
    expect(list[0].createdAt).toBeGreaterThan(0);
  });

  it('caps the collection at 12 badges', () => {
    for (let i = 0; i < 15; i++) saveBadge(make(`b${i}`));
    const list = loadBadges();
    expect(list.length).toBe(12);
    expect(list[0].title).toBe('b14');
  });

  it('deletes a badge by id', () => {
    const b = saveBadge(make('keep'));
    saveBadge(make('gone'));
    deleteBadge(loadBadges().find((x) => x.title === 'gone')!.id);
    expect(loadBadges().map((x) => x.title)).toEqual(['keep']);
    expect(b.id).toBeTruthy();
  });

  it('survives corrupted storage', () => {
    localStorage.setItem('splatcard.badges', '{not json');
    expect(loadBadges()).toEqual([]);
  });
});
