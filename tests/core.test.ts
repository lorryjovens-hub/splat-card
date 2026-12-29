import { describe, expect, it } from 'vitest';
import {
  SH_C0,
  type Gaussians,
  buildFromDepth,
  fallbackDepth,
  normalizeDepth,
} from '../src/gaussian';
import { DepthSorter } from '../src/sort';
import { encodePly, encodeSplat } from '../src/export';
import { parsePly } from '../src/ply';

function solidImage(w: number, h: number, rgba: [number, number, number, number]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) out.set(rgba, i * 4);
  return out;
}

function gradientDepth(w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = x / Math.max(1, w - 1);
  return out;
}

describe('normalizeDepth', () => {
  it('maps percentiles to 0..1 and preserves order', () => {
    const raw = new Float32Array(1000);
    for (let i = 0; i < 1000; i++) raw[i] = i * 0.01;
    const d = normalizeDepth(raw);
    expect(d[0]).toBe(0);
    expect(d[999]).toBeCloseTo(1, 2);
    expect(d[500]).toBeGreaterThan(d[100]);
    for (const v of d) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('handles constant input', () => {
    const d = normalizeDepth(new Float32Array(8).fill(3.14));
    expect(d[0]).toBeCloseTo(0.5);
  });
});

describe('buildFromDepth', () => {
  it('creates one gaussian per stride sample with matching colors', () => {
    const W = 8;
    const H = 6;
    const rgba = solidImage(W, H, [200, 100, 50, 255]);
    const depth = gradientDepth(W, H);
    const g = buildFromDepth(rgba, W, H, depth, { stride: 2, depthScale: 0.3 });
    expect(g.count).toBe(4 * 3);
    expect(g.centers.length).toBe(g.count * 3);
    expect(g.colors[0]).toBeCloseTo(200 / 255);
    expect(g.colors[1]).toBeCloseTo(100 / 255);
    expect(g.colors[2]).toBeCloseTo(50 / 255);
    for (let i = 0; i < g.count; i++) {
      expect(g.opacity[i]).toBe(1);
      const q = g.rotations.subarray(i * 4, i * 4 + 4);
      expect(Math.hypot(q[0], q[1], q[2], q[3])).toBeCloseTo(1, 5);
      // 中心在画面范围内
      expect(Math.abs(g.centers[i * 3])).toBeLessThanOrEqual(0.5);
      expect(Math.abs(g.centers[i * 3 + 1])).toBeLessThanOrEqual(0.5);
    }
  });

  it('covariance is symmetric positive semi-definite and z increases with disparity', () => {
    const W = 16;
    const H = 16;
    const rgba = solidImage(W, H, [120, 120, 120, 255]);
    const g = buildFromDepth(rgba, W, H, gradientDepth(W, H), { stride: 2, depthScale: 0.4 });
    for (let i = 0; i < g.count; i++) {
      const [xx, xy, xz, yy, yz, zz] = g.cov.subarray(i * 6, i * 6 + 6);
      // 主子式非负 ⇒ 半正定
      expect(xx).toBeGreaterThan(0);
      expect(yy).toBeGreaterThan(0);
      expect(zz).toBeGreaterThan(0);
      expect(xx * yy - xy * xy).toBeGreaterThan(-1e-12);
      expect(yy * zz - yz * yz).toBeGreaterThan(-1e-12);
      const det =
        xx * (yy * zz - yz * yz) - xy * (xy * zz - yz * xz) + xz * (xy * yz - yy * xz);
      expect(det).toBeGreaterThan(-1e-12);
    }
    // 右列（x 大）更深 ⇒ 归一化后 d 更大 ⇒ z = (0.5-d)*D 更小，更近
    const zLeft = g.centers[2];
    const zRight = g.centers[(g.count - 1) * 3 + 2];
    expect(zRight).toBeLessThan(zLeft);
  });

  it('fallbackDepth stays in 0..1 with center brighter', () => {
    const W = 32;
    const H = 32;
    const rgba = solidImage(W, H, [10, 10, 10, 255]);
    const d = fallbackDepth(rgba, W, H);
    const center = d[(16 * W) + 16];
    const corner = d[0];
    expect(center).toBeGreaterThan(corner);
    expect(center).toBeLessThanOrEqual(1);
  });
});

describe('DepthSorter', () => {
  it('orders far to near along the view direction', () => {
    const centers = new Float32Array([0, 0, 2, 0, 0, -1, 0, 0, 0.5, 0, 0, 5]);
    const sorter = new DepthSorter(4);
    sorter.sort(centers, [0, 0, -10], [0, 0, 1]);
    // 深度（eye→点）: 12, 9, 10.5, 15 → 远→近: 索引 3, 0, 2, 1
    expect(Array.from(sorter.order)).toEqual([3, 0, 2, 1]);
  });

  it('handles degenerate depth range', () => {
    const sorter = new DepthSorter(3);
    sorter.sort(new Float32Array(9), [0, 0, 0], [0, 0, 1]);
    expect(Array.from(sorter.order)).toEqual([2, 1, 0]);
  });
});

function makeSample(): Gaussians {
  const W = 4;
  const H = 4;
  const rgba = solidImage(W, H, [255, 128, 0, 255]);
  return buildFromDepth(rgba, W, H, gradientDepth(W, H), { stride: 1, depthScale: 0.3 });
}

describe('PLY export → parse roundtrip', () => {
  it('roundtrips centers, colors, opacity, scales', () => {
    const g = makeSample();
    const buf = encodePly(g);
    const parsed = parsePly(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
    expect(parsed.count).toBe(g.count);
    // 解析会做居中 + 归一化缩放，比较相对关系
    const cx = (parsed.centers[0] + parsed.centers[(g.count - 1) * 3]) / 2;
    expect(Math.abs(cx)).toBeLessThan(0.01);
    for (let i = 0; i < g.count; i++) {
      expect(parsed.colors[i * 3]).toBeCloseTo(g.colors[i * 3], 2);
      expect(parsed.colors[i * 3 + 1]).toBeCloseTo(g.colors[i * 3 + 1], 2);
      expect(parsed.opacity[i]).toBeCloseTo(1, 2);
    }
    // 对角协方差为正且有限
    for (let i = 0; i < parsed.count; i++) {
      expect(parsed.cov[i * 6]).toBeGreaterThan(0);
      expect(parsed.cov[i * 6 + 3]).toBeGreaterThan(0);
      expect(parsed.cov[i * 6 + 5]).toBeGreaterThan(0);
    }
  });

  it('emits standard 3DGS header with 17 float properties', () => {
    const g = makeSample();
    const buf = encodePly(g);
    const head = new TextDecoder().decode(buf.subarray(0, 800));
    expect(head).toContain('format binary_little_endian 1.0');
    expect(head).toContain(`element vertex ${g.count}`);
    expect(head).toContain('property float f_dc_0');
    expect(head).toContain('property float scale_2');
    expect(head).toContain('property float rot_3');
    const bodyBytes = g.count * 17 * 4;
    expect(buf.byteLength).toBe(head.indexOf('end_header\n') + 'end_header\n'.length + bodyBytes);
  });

  it('parses a foreign SHARP-style ply with extra elements', () => {
    const n = 2;
    const header = [
      'ply',
      'format binary_little_endian 1.0',
      `element vertex ${n}`,
      'property float x',
      'property float y',
      'property float z',
      'property float f_dc_0',
      'property float f_dc_1',
      'property float f_dc_2',
      'property float opacity',
      'property float scale_0',
      'property float scale_1',
      'property float scale_2',
      'property float rot_0',
      'property float rot_1',
      'property float rot_2',
      'property float rot_3',
      'element image_size 2',
      'property uint image_size',
      'element intrinsic 9',
      'property float intrinsic',
      'end_header',
      '',
    ].join('\n');
    const headBytes = new TextEncoder().encode(header);
    const buf = new ArrayBuffer(headBytes.length + n * 17 * 4 + 2 * 4 + 9 * 4);
    new Uint8Array(buf).set(headBytes);
    const v = new DataView(buf, headBytes.length);
    let o = 0;
    const f = (x: number) => { v.setFloat32(o, x, true); o += 4; };
    // 两个点：不同颜色，旋转为单位四元数
    f(0); f(0); f(0);
    f((0.2 - 0.5) / SH_C0); f((0.4 - 0.5) / SH_C0); f((0.6 - 0.5) / SH_C0);
    f(2.0); f(Math.log(0.01)); f(Math.log(0.01)); f(Math.log(0.01));
    f(1); f(0); f(0); f(0);
    f(1); f(0); f(2);
    f((0.9 - 0.5) / SH_C0); f((0.1 - 0.5) / SH_C0); f((0.5 - 0.5) / SH_C0);
    f(-3.0); f(Math.log(0.02)); f(Math.log(0.02)); f(Math.log(0.02));
    f(1); f(0); f(0); f(0);
    // 额外元素数据（解析器应忽略）
    v.setUint32(o, 4, true); o += 4;
    v.setUint32(o, 4, true); o += 4;
    const parsed = parsePly(buf);
    expect(parsed.count).toBe(2);
    expect(parsed.colors[0]).toBeCloseTo(0.2, 5);
    expect(parsed.colors[1]).toBeCloseTo(0.4, 5);
    expect(parsed.colors[2]).toBeCloseTo(0.6, 5);
    expect(parsed.colors[3]).toBeCloseTo(0.9, 5);
    expect(parsed.opacity[0]).toBeGreaterThan(0.8);
    expect(parsed.opacity[1]).toBeLessThan(0.2);
    // 第二个点 x 更大（右），但 y 翻转后更靠下
    expect(parsed.centers[3]).toBeGreaterThan(parsed.centers[0]);
  });
});

describe('SPLAT export', () => {
  it('writes 32 bytes per gaussian', () => {
    const g = makeSample();
    const buf = encodeSplat(g);
    expect(buf.byteLength).toBe(g.count * 32);
    const f32 = new Float32Array(buf.buffer, buf.byteOffset, 8);
    expect(f32[0]).toBeCloseTo(g.centers[0], 5);
    const u8 = buf;
    expect(u8[24]).toBe(255);
    expect(u8[25]).toBe(128);
    expect(u8[26]).toBe(0);
    expect(u8[27]).toBe(255);
  });
});
