import { SH_C0, type Gaussians } from './gaussian';
import { clamp, quatToMat3 } from './math';

/** 3DGS 标准 PLY（binary_little_endian）：x y z nx ny nz f_dc_0..2 opacity scale_0..2 rot_0..3 */
export function encodePly(g: Gaussians): Uint8Array {
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    `element vertex ${g.count}`,
    'property float x',
    'property float y',
    'property float z',
    'property float nx',
    'property float ny',
    'property float nz',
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
    'end_header',
    '',
  ].join('\n');
  const headerBytes = new TextEncoder().encode(header);
  const strideFloats = 17;
  const out = new Uint8Array(headerBytes.length + g.count * strideFloats * 4);
  out.set(headerBytes, 0);
  const view = new DataView(out.buffer, headerBytes.length);
  let o = 0;
  for (let i = 0; i < g.count; i++) {
    const c = i * 3;
    const q = quatToMat3([g.rotations[i * 4], g.rotations[i * 4 + 1], g.rotations[i * 4 + 2], g.rotations[i * 4 + 3]]);
    view.setFloat32(o, g.centers[c], true); o += 4;
    view.setFloat32(o, g.centers[c + 1], true); o += 4;
    view.setFloat32(o, g.centers[c + 2], true); o += 4;
    // 法线 = 旋转矩阵第三列（高斯最短轴）
    view.setFloat32(o, q[2], true); o += 4;
    view.setFloat32(o, q[5], true); o += 4;
    view.setFloat32(o, q[8], true); o += 4;
    view.setFloat32(o, (g.colors[c] - 0.5) / SH_C0, true); o += 4;
    view.setFloat32(o, (g.colors[c + 1] - 0.5) / SH_C0, true); o += 4;
    view.setFloat32(o, (g.colors[c + 2] - 0.5) / SH_C0, true); o += 4;
    view.setFloat32(o, logit(clamp(g.opacity[i], 1e-4, 1 - 1e-4)), true); o += 4;
    view.setFloat32(o, Math.log(Math.max(g.scales[c], 1e-9)), true); o += 4;
    view.setFloat32(o, Math.log(Math.max(g.scales[c + 1], 1e-9)), true); o += 4;
    view.setFloat32(o, Math.log(Math.max(g.scales[c + 2], 1e-9)), true); o += 4;
    view.setFloat32(o, g.rotations[i * 4], true); o += 4;
    view.setFloat32(o, g.rotations[i * 4 + 1], true); o += 4;
    view.setFloat32(o, g.rotations[i * 4 + 2], true); o += 4;
    view.setFloat32(o, g.rotations[i * 4 + 3], true); o += 4;
  }
  return out;
}

/** antimatter15 / SuperSplat 常用的 .splat 格式，每点 32 字节。 */
export function encodeSplat(g: Gaussians): Uint8Array {
  const out = new ArrayBuffer(g.count * 32);
  const f32 = new Float32Array(out);
  const u8 = new Uint8Array(out);
  for (let i = 0; i < g.count; i++) {
    const fo = i * 8;
    const c = i * 3;
    f32[fo] = g.centers[c];
    f32[fo + 1] = g.centers[c + 1];
    f32[fo + 2] = g.centers[c + 2];
    f32[fo + 3] = g.scales[c];
    f32[fo + 4] = g.scales[c + 1];
    f32[fo + 5] = g.scales[c + 2];
    const bo = i * 32 + 24;
    u8[bo] = clamp(Math.round(g.colors[c] * 255), 0, 255);
    u8[bo + 1] = clamp(Math.round(g.colors[c + 1] * 255), 0, 255);
    u8[bo + 2] = clamp(Math.round(g.colors[c + 2] * 255), 0, 255);
    u8[bo + 3] = clamp(Math.round(g.opacity[i] * 255), 0, 255);
    for (let k = 0; k < 4; k++) {
      u8[bo + 4 + k] = clamp(Math.round(g.rotations[i * 4 + k] * 128 + 128), 0, 255);
    }
  }
  return new Uint8Array(out);
}

function logit(p: number): number {
  return Math.log(p / (1 - p));
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
