import { describe, expect, it } from 'vitest';
import { classifyHandPose, HAND_CONNECTIONS, type Landmark } from '../src/gesture';

/** 生成一只"张开"的手（图像坐标 0..1，y 向下），再按需折叠手指 */
function makeHand(folded: number[] = []): Landmark[] {
  const wrist = { x: 0.5, y: 0.9 };
  const fingers: Record<string, Landmark[]> = {
    thumb: [{ x: 0.42, y: 0.82 }, { x: 0.36, y: 0.78 }, { x: 0.3, y: 0.74 }, { x: 0.24, y: 0.7 }],
    index: [{ x: 0.46, y: 0.74 }, { x: 0.44, y: 0.64 }, { x: 0.43, y: 0.58 }, { x: 0.42, y: 0.52 }],
    middle: [{ x: 0.5, y: 0.72 }, { x: 0.5, y: 0.6 }, { x: 0.5, y: 0.54 }, { x: 0.5, y: 0.48 }],
    ring: [{ x: 0.54, y: 0.74 }, { x: 0.55, y: 0.63 }, { x: 0.56, y: 0.56 }, { x: 0.57, y: 0.5 }],
    pinky: [{ x: 0.58, y: 0.77 }, { x: 0.6, y: 0.68 }, { x: 0.61, y: 0.62 }, { x: 0.62, y: 0.56 }],
  };
  const pts: Landmark[] = new Array(21);
  pts[0] = wrist;
  const slots: Array<[string, number[]]> = [
    ['thumb', [1, 2, 3, 4]],
    ['index', [5, 6, 7, 8]],
    ['middle', [9, 10, 11, 12]],
    ['ring', [13, 14, 15, 16]],
    ['pinky', [17, 18, 19, 20]],
  ];
  for (const [name, idx] of slots) {
    const f = fingers[name];
    idx.forEach((slot, k) => {
      const base = f[0];
      // 折叠：把指节往掌根收（指尖比指节更靠近手腕 → 判为未伸出）
      if (folded.includes(['thumb', 'index', 'middle', 'ring', 'pinky'].indexOf(name)) && k >= 1) {
        const toward = [0.35, 0.6, 0.8][k - 1];
        pts[slot] = { x: base.x + (wrist.x - base.x) * toward, y: base.y + (wrist.y - base.y) * toward };
      } else {
        pts[slot] = { ...f[k] };
      }
    });
  }
  return pts;
}

describe('classifyHandPose', () => {
  it('detects an open hand', () => {
    const p = classifyHandPose(makeHand([]));
    expect(p.extended).toBe(4);
    expect(p.gesture).toBe('open');
    expect(p.pinchRatio).toBeGreaterThan(0.42);
  });

  it('detects a pinch (thumb tip close to index tip)', () => {
    const lm = makeHand([]);
    lm[4] = { x: 0.42, y: 0.62 };
    lm[8] = { x: 0.41, y: 0.62 };
    const p = classifyHandPose(lm);
    expect(p.gesture).toBe('pinch');
    expect(p.pinchRatio).toBeLessThan(0.42);
  });

  it('detects a fist', () => {
    const lm = makeHand([0, 1, 2, 3, 4]);
    // 拇指收拢但离食指不近，避免被判定为捏合
    lm[4] = { x: 0.32, y: 0.88 };
    lm[8] = { x: 0.46, y: 0.86 };
    const p = classifyHandPose(lm);
    expect(p.extended).toBe(0);
    expect(p.gesture).toBe('fist');
  });

  it('detects a pointing hand', () => {
    const lm = makeHand([2, 3, 4]);
    lm[4] = { x: 0.34, y: 0.84 };
    const p = classifyHandPose(lm);
    expect(p.extended).toBe(1);
    expect(p.gesture).toBe('point');
  });

  it('exposes 21 hand connections', () => {
    expect(HAND_CONNECTIONS.length).toBe(21);
    for (const [a, b] of HAND_CONNECTIONS) {
      expect(a).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThan(21);
    }
  });
});
