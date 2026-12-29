import {
  type Quat,
  clamp,
  cross3,
  normalize3,
  normalizeQuat,
  quatFromMat3,
} from './math';

/** 与 3DGS / SHARP 的 .ply 约定一致：opacity 存 logit，scale 存 log。 */
export const SH_C0 = 0.28209479177387814;

export interface Gaussians {
  count: number;
  /** 3n, world space (x right, y up, z forward). */
  centers: Float32Array;
  /** 6n: xx, xy, xz, yy, yz, zz */
  cov: Float32Array;
  /** 3n, 0..1 sRGB */
  colors: Float32Array;
  /** n, 0..1 */
  opacity: Float32Array;
  /** 3n, linear */
  scales: Float32Array;
  /** 4n, quaternion w,x,y,z */
  rotations: Float32Array;
}

export interface BuildOptions {
  /** 像素采样步长（至少 1）。 */
  stride: number;
  /** 深度起伏相对画面宽度的比例（1 = 整个宽度那么深）。 */
  depthScale: number;
  /** 单点高斯在切线方向的 1σ 尺寸，相对采样间距。 */
  discScale?: number;
  /** 法线方向的厚度，相对切线 1σ 尺寸。 */
  thickness?: number;
  /** 整体不透明度。 */
  alpha?: number;
}

/** 把深度图（任意浮点范围）线性归一到 0..1，数值越大越靠近相机。 */
export function normalizeDepth(raw: Float32Array, loPct = 0.02, hiPct = 0.98): Float32Array {
  const n = raw.length;
  const out = new Float32Array(n);
  if (!n) return out;
  const bins = 4096;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = raw[i];
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || max - min < 1e-9) {
    out.fill(0.5);
    return out;
  }
  const hist = new Uint32Array(bins);
  const scale = (bins - 1) / (max - min);
  for (let i = 0; i < n; i++) {
    const v = raw[i];
    if (!Number.isFinite(v)) continue;
    hist[Math.min(bins - 1, Math.floor((v - min) * scale))]++;
  }
  const loTarget = n * loPct;
  const hiTarget = n * hiPct;
  let acc = 0;
  let lo = min;
  let hi = max;
  let loFound = false;
  for (let b = 0; b < bins; b++) {
    acc += hist[b];
    if (!loFound && acc >= loTarget) {
      lo = min + (b / (bins - 1)) * (max - min);
      loFound = true;
    }
    if (acc >= hiTarget) {
      hi = min + (b / (bins - 1)) * (max - min);
      break;
    }
  }
  if (hi - lo < 1e-6) hi = lo + 1e-6;
  const inv = 1 / (hi - lo);
  for (let i = 0; i < n; i++) {
    const v = raw[i];
    out[i] = Number.isFinite(v) ? clamp((v - lo) * inv, 0, 1) : 0;
  }
  return out;
}

/**
 * RGB-D → 3D 高斯。
 * depth: W*H, 0..1, 1 = 最近。画布坐标 u 向右、v 向下；
 * 世界坐标 x∈[-0.5, 0.5]，y 向上，z 指向相机前方（近处为负）。
 */
export function buildFromDepth(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  depth: Float32Array,
  opts: BuildOptions,
): Gaussians {
  const stride = Math.max(1, Math.floor(opts.stride));
  const discScale = opts.discScale ?? 0.55;
  const thickness = opts.thickness ?? 0.35;
  const alpha = opts.alpha ?? 1;
  const D = opts.depthScale;
  const cols = Math.ceil(width / stride);
  const rows = Math.ceil(height / stride);
  const count = cols * rows;

  const centers = new Float32Array(count * 3);
  const cov = new Float32Array(count * 6);
  const colors = new Float32Array(count * 3);
  const opacity = new Float32Array(count);
  const scales = new Float32Array(count * 3);
  const rotations = new Float32Array(count * 4);

  const pxWorld = 1 / width;
  const worldH = height / width;
  const samplePx = stride / width;
  const su = discScale * samplePx;
  const sv = su;
  const sn = thickness * su;
  const su2 = su * su;
  const sv2 = sv * sv;
  const sn2 = sn * sn;

  const dAt = (u: number, v: number): number => {
    const cu = u < 0 ? 0 : u >= width ? width - 1 : u;
    const cv = v < 0 ? 0 : v >= height ? height - 1 : v;
    return depth[cv * width + cu];
  };

  let k = 0;
  for (let j = 0; j < rows; j++) {
    const v = j * stride;
    for (let i = 0; i < cols; i++) {
      const u = i * stride;
      const d = dAt(u, v);
      const z = (0.5 - d) * D;
      const x = ((u + 0.5) * pxWorld) - 0.5;
      const y = (0.5 * worldH) - (v + 0.5) * pxWorld;

      // 深度梯度（世界单位），裁剪避免边缘处的法线尖刺。
      const dddu = (dAt(u + 1, v) - dAt(u - 1, v)) * 0.5;
      const dddv = (dAt(u, v + 1) - dAt(u, v - 1)) * 0.5;
      const gx = clamp(-D * dddu * width * 0.5, -3, 3);
      const gy = clamp(D * dddv * width * 0.5, -3, 3);
      const n = normalize3([-gx, -gy, 1]);
      // 切线：t1 = normalize(cross(up, n)) = normalize(nz, 0, -nx)
      const t1 = normalize3([n[2], 0, -n[0]]);
      const t2 = cross3(n, t1);

      // R = [t1 t2 n]（列向量），行主序矩阵。
      const R = [
        t1[0], t2[0], n[0],
        t1[1], t2[1], n[1],
        t1[2], t2[2], n[2],
      ];
      const q = quatFromMat3(R);
      const ci = k * 3;
      centers[ci] = x;
      centers[ci + 1] = y;
      centers[ci + 2] = z;
      scales[ci] = su;
      scales[ci + 1] = sv;
      scales[ci + 2] = sn;
      rotations[k * 4] = q[0];
      rotations[k * 4 + 1] = q[1];
      rotations[k * 4 + 2] = q[2];
      rotations[k * 4 + 3] = q[3];

      // Σ = R diag(su², sv², sn²) Rᵀ；R 的列是 t1, t2, n。
      const r00 = R[0], r01 = R[1], r02 = R[2];
      const r10 = R[3], r11 = R[4], r12 = R[5];
      const r20 = R[6], r21 = R[7], r22 = R[8];
      // M = R diag(s²)
      const m00 = r00 * su2, m01 = r01 * sv2, m02 = r02 * sn2;
      const m10 = r10 * su2, m11 = r11 * sv2, m12 = r12 * sn2;
      const m20 = r20 * su2, m21 = r21 * sv2, m22 = r22 * sn2;
      const oi = k * 6;
      cov[oi] = m00 * r00 + m01 * r01 + m02 * r02;
      cov[oi + 1] = m00 * r10 + m01 * r11 + m02 * r12;
      cov[oi + 2] = m00 * r20 + m01 * r21 + m02 * r22;
      cov[oi + 3] = m10 * r10 + m11 * r11 + m12 * r12;
      cov[oi + 4] = m10 * r20 + m11 * r21 + m12 * r22;
      cov[oi + 5] = m20 * r20 + m21 * r21 + m22 * r22;

      const pi = (v * width + u) * 4;
      colors[ci] = rgba[pi] / 255;
      colors[ci + 1] = rgba[pi + 1] / 255;
      colors[ci + 2] = rgba[pi + 2] / 255;
      opacity[k] = alpha;
      k++;
    }
  }

  return { count, centers, cov, colors, opacity, scales, rotations };
}

/** 从深度图生成一个柔和的兜底深度（模型加载失败时使用）。0..1，1 = 近。 */
export function fallbackDepth(rgba: Uint8ClampedArray, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height);
  for (let v = 0; v < height; v++) {
    const ny = (v + 0.5) / height - 0.5;
    for (let u = 0; u < width; u++) {
      const nx = (u + 0.5) / width - 0.5;
      const i = (v * width + u) * 4;
      const luma = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
      const cx = nx * 1.1;
      const cy = ny * 1.1;
      const radial = clamp(1 - Math.sqrt(cx * cx + cy * cy), 0, 1);
      const d = clamp(0.55 * radial + 0.45 * luma, 0, 1);
      out[v * width + u] = d;
    }
  }
  return out;
}

/** 导出 .ply 时使用：把线性 scale / 归一化四元数写回结构。 */
export function makeGaussians(opts: {
  count: number;
  centers: Float32Array;
  cov: Float32Array;
  colors: Float32Array;
  opacity: Float32Array;
  scales: Float32Array;
  rotations: Float32Array;
}): Gaussians {
  return { ...opts };
}

/** 简单校验，测试里用。 */
export function isFiniteGaussians(g: Gaussians): boolean {
  for (let i = 0; i < g.centers.length; i++) if (!Number.isFinite(g.centers[i])) return false;
  for (let i = 0; i < g.cov.length; i++) if (!Number.isFinite(g.cov[i])) return false;
  return true;
}

export type { Quat };
export { normalizeQuat };
