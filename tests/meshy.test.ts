import { describe, expect, it } from 'vitest';
import { meshToGaussians } from '../src/meshy';

/** 构造一个最小 GLB：立方体 + 顶点色（同 server/sharp_server.py 的 make_mock_glb）。 */
function makeMockGlb(): Uint8Array {
  const pos = [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5,
    -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5];
  const cols: number[] = [];
  for (let i = 0; i < 8; i++) cols.push(0.9, 0.5 + 0.05 * i, 0.3 + 0.05 * i);
  const idx = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
    1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0];
  const bin = new Float32Array([...pos, ...cols]);
  const idxBytes = new Uint8Array(new Uint16Array(idx).buffer);
  const binBytes = new Uint8Array(bin.byteLength + 72);
  binBytes.set(new Uint8Array(bin.buffer), 0);
  binBytes.set(idxBytes, 192);
  const gltf = {
    asset: { version: '2.0' },
    meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, indices: 2 }] }],
    buffers: [{ byteLength: binBytes.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 96 },
      { buffer: 0, byteOffset: 96, byteLength: 96 },
      { buffer: 0, byteOffset: 192, byteLength: 72 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 8, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
  };
  let j = new TextEncoder().encode(JSON.stringify(gltf));
  const pad = (4 - (j.length % 4)) % 4;
  if (pad) { const nj = new Uint8Array(j.length + pad); nj.set(j); nj.fill(0x20, j.length); j = nj; }
  const total = 12 + 8 + j.length + 8 + binBytes.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, j.length, true); dv.setUint32(16, 0x4e4f534a, true);
  out.set(j, 20);
  const off = 20 + j.length;
  dv.setUint32(off, binBytes.length, true); dv.setUint32(off + 4, 0x004e4942, true);
  out.set(binBytes, off + 8);
  return out;
}

describe('meshy mesh → gaussian sampler', () => {
  it('samples a GLB cube into normalised gaussians with vertex colours', async () => {
    const g = await meshToGaussians(makeMockGlb(), 3000);
    expect(g.count).toBe(3000);
    expect(g.centers.length).toBe(3000 * 3);
    expect(g.colors.length).toBe(3000 * 3);
    for (let i = 0; i < g.centers.length; i++) {
      expect(Math.abs(g.centers[i])).toBeLessThanOrEqual(1);
    }
    for (let i = 0; i < 300; i++) {
      expect(g.colors[i]).toBeGreaterThanOrEqual(0);
      expect(g.colors[i]).toBeLessThanOrEqual(1);
    }
    expect(g.opacity[0]).toBeGreaterThan(0.5);
    expect(g.cov[0]).toBeGreaterThan(0);
  });
  it('rejects non-GLB bytes with a clear error', async () => {
    await expect(meshToGaussians(new Uint8Array(32), 1000)).rejects.toThrow(/GLB/);
  });
});
