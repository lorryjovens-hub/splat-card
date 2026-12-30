/** Meshy「图片 → 3D 网格」（Image to 3D，见 docs/MESHY.md）：
 *  后端代理 /api/meshy 调 Meshy v2 接口拿回 GLB；前端把网格三角形采样成高斯点，
 *  交给我们的 SplatViewer 渲染成 3D 卡片，并保留 GLB 供下载。 */
import type { Gaussians } from './gaussian';

export interface MeshyConfig {
  /** 自建后端地址（留空 = 同站 /api，即 sharp_server 代理） */
  base: string;
  /** Meshy API Key（留空 = 走代理；填了就在浏览器直连 api.meshy.ai） */
  key: string;
}

export interface MeshyHealth {
  meshy: boolean;
  mock: boolean;
  mode: 'proxy' | 'custom' | 'direct' | 'none';
}

const MESHY_CFG_KEY = 'splatcard.meshy';

export function loadMeshyConfig(): MeshyConfig {
  try {
    const j = JSON.parse(localStorage.getItem(MESHY_CFG_KEY) || '{}') as { base?: unknown; key?: unknown };
    return { base: typeof j.base === 'string' ? j.base : '', key: typeof j.key === 'string' ? j.key : '' };
  } catch {
    return { base: '', key: '' };
  }
}

export function saveMeshyConfig(c: MeshyConfig): void {
  try {
    localStorage.setItem(MESHY_CFG_KEY, JSON.stringify({ base: c.base.trim(), key: c.key.trim() }));
  } catch {
    /* 隐私模式等忽略 */
  }
}

async function proxyHealth(url: URL | string, timeoutMs: number): Promise<{ meshy: boolean; mock: boolean } | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const j = (await res.json()) as { ok?: boolean; meshy?: boolean; mock?: boolean };
    if (!j.ok) return null;
    return { meshy: !!(j.meshy || j.mock), mock: !!j.mock };
  } catch {
    return null;
  }
}

/** 探测顺序：同站代理 → 自定义后端 → 直连 Key（仅浏览器内存配置）。 */
export async function detectMeshy(baseUrl: string): Promise<MeshyHealth> {
  const site = await proxyHealth(new URL('api/meshy/health', baseUrl), 1800);
  if (site?.meshy) return { meshy: true, mock: site.mock, mode: 'proxy' };
  const cfg = loadMeshyConfig();
  if (cfg.base) {
    const custom = await proxyHealth(cfg.base.replace(/\/+$/, '') + '/api/meshy/health', 2500);
    if (custom?.meshy) return { meshy: true, mock: custom.mock, mode: 'custom' };
  }
  if (cfg.key) return { meshy: true, mock: false, mode: 'direct' };
  return { meshy: false, mock: false, mode: 'none' };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('图片读取失败'));
    fr.readAsDataURL(blob);
  });
}

/** 浏览器直连 Meshy openapi v2（图片 base64/URL → 任务 → 轮询 → GLB）。跨域被拦时需改用后端代理。 */
async function runMeshyDirect(image: Blob, key: string): Promise<MeshyResult> {
  const data = await blobToDataUrl(image);
  const base = 'https://api.meshy.ai/openapi/v2/image-to-3d';
  const res = await fetch(base, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ image_url: data, should_texture: true, enable_pbr: false }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`Meshy API ${res.status}：${t.slice(0, 200)}（若被跨域拦截，请改用本机后端并填后端地址）`);
  }
  const created = (await res.json()) as { result?: string; id?: string };
  const tid = created.result || created.id;
  if (!tid) throw new Error('Meshy 未返回任务 id');
  const deadline = Date.now() + 15 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5000));
    const sr = await fetch(`${base}/${tid}`, { headers: { Authorization: `Bearer ${key}` } });
    if (!sr.ok) throw new Error(`Meshy 轮询 ${sr.status}`);
    const st = (await sr.json()) as { status?: string; model_urls?: Record<string, string>; task_error?: { message?: string } };
    if (st.status === 'SUCCEEDED') {
      const urls = st.model_urls || {};
      if (!urls.glb) throw new Error('Meshy 结果没有 GLB');
      const gr = await fetch(urls.glb);
      if (!gr.ok) throw new Error('下载 GLB 失败');
      return { glb: new Uint8Array(await gr.arrayBuffer()), taskId: tid, mock: false, formats: Object.keys(urls) };
    }
    if (st.status === 'FAILED' || st.status === 'CANCELED') {
      throw new Error(`Meshy 任务失败：${st.task_error?.message || st.status}`);
    }
  }
  throw new Error('Meshy 生成超时（15 分钟）');
}

export interface MeshyResult {
  glb: Uint8Array;
  taskId: string;
  mock: boolean;
  formats: string[];
}

async function runMeshyProxy(image: Blob, url: string): Promise<MeshyResult> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': image.type || 'image/jpeg' },
    body: image,
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`Meshy 后端 ${res.status}：${t.slice(0, 240)}`);
  }
  const j = (await res.json()) as { ok?: boolean; glb?: string; mock?: boolean; taskId?: string; formats?: string[]; error?: string };
  if (!j.ok || !j.glb) throw new Error(j.error || 'Meshy 后端没有返回 GLB（确认 server/sharp_server.py 已更新并配置 MESHY_API_KEY）');
  return { glb: b64ToBytes(j.glb), taskId: j.taskId || '', mock: !!j.mock, formats: j.formats || [] };
}

/** 依次尝试：同站代理 → 自定义后端 → 直连 Key。 */
export async function runMeshy(image: Blob, baseUrl: string): Promise<MeshyResult> {
  const cfg = loadMeshyConfig();
  const siteUrl = new URL('api/meshy', baseUrl).href;
  const targets: string[] = [siteUrl];
  if (cfg.base) targets.push(cfg.base.replace(/\/+$/, '') + '/api/meshy');
  let lastErr: unknown = null;
  for (const target of targets) {
    try {
      return await runMeshyProxy(image, target);
    } catch (err) {
      lastErr = err;
    }
  }
  if (cfg.key) return runMeshyDirect(image, cfg.key);
  if (lastErr) throw lastErr;
  throw new Error('Meshy 后端不可用（配置后端地址或 API Key 后重试）');
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface Gltf {
  meshes?: { primitives?: { attributes?: Record<string, number>; indices?: number; material?: number }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  materials?: { pbrMetallicRoughness?: { baseColorTexture?: { index: number } } }[];
  textures?: { source?: number }[];
  images?: { bufferView?: number; mimeType?: string }[];
}

const COMP: Record<number, { size: number; get: (dv: DataView, o: number) => number }> = {
  5120: { size: 1, get: (dv, o) => dv.getInt8(o) },
  5121: { size: 1, get: (dv, o) => dv.getUint8(o) },
  5122: { size: 2, get: (dv, o) => dv.getInt16(o, true) },
  5123: { size: 2, get: (dv, o) => dv.getUint16(o, true) },
  5125: { size: 4, get: (dv, o) => dv.getUint32(o, true) },
  5126: { size: 4, get: (dv, o) => dv.getFloat32(o, true) },
};
const NCOMP: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function readAccessor(gltf: Gltf, bin: DataView, idx: number): { data: Float32Array; comps: number } {
  const acc = gltf.accessors?.[idx];
  if (!acc || acc.bufferView == null) throw new Error('GLB accessor 无效');
  const comp = COMP[acc.componentType];
  const comps = NCOMP[acc.type] || 1;
  const bv = gltf.bufferViews?.[acc.bufferView];
  if (!comp || !bv) throw new Error('GLB accessor 类型不支持');
  const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = bv.byteStride || comps * comp.size;
  const count = acc.count;
  const out = new Float32Array(count * comps);
  const norm = acc.componentType === 5121 ? 255 : acc.componentType === 5123 ? 65535 : 1;
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < comps; c++) {
      let v = comp.get(bin, base + i * stride + c * comp.size);
      if (acc.normalized) v /= norm;
      out[i * comps + c] = v;
    }
  }
  return { data: out, comps };
}

function parseGLB(bytes: Uint8Array): { gltf: Gltf; bin: DataView; binBytes: Uint8Array } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) throw new Error('不是有效的 GLB 文件');
  let off = 12;
  let gltf: Gltf | null = null;
  let bin: DataView | null = null;
  let binBytes: Uint8Array | null = null;
  while (off + 8 <= bytes.byteLength) {
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
    const start = off + 8;
    if (type === 0x4e4f534a) {
      gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + len))) as Gltf;
    } else if (type === 0x004e4942) {
      binBytes = bytes.subarray(start, start + len);
      bin = new DataView(bytes.buffer, bytes.byteOffset + start, len);
    }
    off = start + len;
  }
  if (!gltf || !bin || !binBytes) throw new Error('GLB 缺少 JSON/BIN 块');
  return { gltf, bin, binBytes };
}

type Tex = { data: Uint8ClampedArray; w: number; h: number };

async function loadTextures(gltf: Gltf, binBytes: Uint8Array): Promise<Map<number, Tex>> {
  const out = new Map<number, Tex>();
  const images = gltf.images || [];
  const cache = new Map<number, Tex | null>();
  for (let mi = 0; mi < (gltf.materials || []).length; mi++) {
    const mat = gltf.materials?.[mi];
    const info = mat?.pbrMetallicRoughness?.baseColorTexture;
    if (!info) continue;
    const src = gltf.textures?.[info.index]?.source;
    if (src == null || !images[src]) continue;
    if (!cache.has(src)) {
      try {
        const img = images[src];
        if (img.bufferView == null) {
          cache.set(src, null);
        } else {
          const bv = gltf.bufferViews?.[img.bufferView];
          if (!bv) throw new Error('no bufferView');
          const raw = binBytes.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
          const bmp = await createImageBitmap(new Blob([raw as unknown as BlobPart], { type: img.mimeType || 'image/png' }));
          const S = 128;
          const c = document.createElement('canvas');
          c.width = S;
          c.height = S;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          if (!ctx) throw new Error('no 2d ctx');
          ctx.drawImage(bmp, 0, 0, S, S);
          bmp.close?.();
          cache.set(src, { data: ctx.getImageData(0, 0, S, S).data, w: S, h: S });
        }
      } catch {
        cache.set(src, null);
      }
    }
    const tex = cache.get(src);
    if (tex) out.set(mi, tex);
  }
  return out;
}

/** 把 GLB 网格（三角形）按面积采样成高斯点云：保留纹理颜色，归一化到 card 尺寸。 */
export async function meshToGaussians(glb: Uint8Array, samples = 18000): Promise<Gaussians> {
  const { gltf, bin, binBytes } = parseGLB(glb);
  const texs = await loadTextures(gltf, binBytes);
  interface Tri {
    p: number[]; // 9
    c: number[]; // 9
    uv?: number[]; // 6
    tex: Tex | null;
  }
  const tris: Tri[] = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const mesh of gltf.meshes || []) {
    for (const prim of mesh.primitives || []) {
      if (prim.attributes?.POSITION == null) continue;
      const P = readAccessor(gltf, bin, prim.attributes.POSITION);
      const I = prim.indices != null ? readAccessor(gltf, bin, prim.indices).data : null;
      let C: { data: Float32Array; comps: number } | null = null;
      if (prim.attributes.COLOR_0 != null) C = readAccessor(gltf, bin, prim.attributes.COLOR_0);
      let UV: Float32Array | null = null;
      if (prim.attributes.TEXCOORD_0 != null) UV = readAccessor(gltf, bin, prim.attributes.TEXCOORD_0).data;
      const tex = prim.material != null ? (texs.get(prim.material) ?? null) : null;
      const nv = P.data.length / 3;
      const triCount = I ? Math.floor(I.length / 3) : Math.floor(nv / 3);
      for (let t = 0; t < triCount; t++) {
        const i0 = I ? I[t * 3] : t * 3;
        const i1 = I ? I[t * 3 + 1] : t * 3 + 1;
        const i2 = I ? I[t * 3 + 2] : t * 3 + 2;
        const p = [
          P.data[i0 * 3], P.data[i0 * 3 + 1], P.data[i0 * 3 + 2],
          P.data[i1 * 3], P.data[i1 * 3 + 1], P.data[i1 * 3 + 2],
          P.data[i2 * 3], P.data[i2 * 3 + 1], P.data[i2 * 3 + 2],
        ];
        for (const x of p) if (!Number.isFinite(x)) throw new Error('网格含无效顶点');
        const c: number[] = [];
        if (C) {
          const cc = C.comps;
          for (const id of [i0, i1, i2]) c.push(C.data[id * cc], C.data[id * cc + 1], C.data[id * cc + 2]);
        } else {
          c.push(0.82, 0.82, 0.86, 0.82, 0.82, 0.86, 0.82, 0.82, 0.86);
        }
        const uv = UV ? [UV[i0 * 2], UV[i0 * 2 + 1], UV[i1 * 2], UV[i1 * 2 + 1], UV[i2 * 2], UV[i2 * 2 + 1]] : undefined;
        tris.push({ p, c, uv, tex });
        for (let k = 0; k < 3; k++) {
          const x = p[k * 3], y = p[k * 3 + 1], z = p[k * 3 + 2];
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
      }
    }
  }
  if (!tris.length) throw new Error('GLB 里没有可用的三角网格');
  if (!(maxX - minX > 0 || maxY - minY > 0 || maxZ - minZ > 0)) throw new Error('网格尺寸为 0');

  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  const size = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  const k = 0.9 / size;
  // 世界坐标：y 向上、z 朝观察者（glTF 同向）；将中心归零并缩放
  for (const tr of tris) {
    for (let i = 0; i < 9; i += 3) {
      tr.p[i] = (tr.p[i] - cx) * k;
      tr.p[i + 1] = (tr.p[i + 1] - cy) * k;
      tr.p[i + 2] = (tr.p[i + 2] - cz) * k;
    }
  }

  // 面积权重
  const areas = new Float32Array(tris.length);
  let totalArea = 0;
  for (let t = 0; t < tris.length; t++) {
    const p = tris[t].p;
    const ax = p[3] - p[0], ay = p[4] - p[1], az = p[5] - p[2];
    const bx = p[6] - p[0], by = p[7] - p[1], bz = p[8] - p[2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    areas[t] = 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
    totalArea += areas[t];
  }
  if (!(totalArea > 1e-9)) throw new Error('网格面积为 0');
  const cum = new Float32Array(tris.length);
  let acc = 0;
  for (let t = 0; t < tris.length; t++) {
    acc += areas[t];
    cum[t] = acc;
  }

  const count = Math.max(1000, Math.floor(samples));
  const centers = new Float32Array(count * 3);
  const cov = new Float32Array(count * 6);
  const colors = new Float32Array(count * 3);
  const opacity = new Float32Array(count);
  const scales = new Float32Array(count * 3);
  const rotations = new Float32Array(count * 4);
  const spacing = Math.sqrt(totalArea / count);
  const s = Math.max(0.003, spacing * 0.75);
  const s2 = s * s;

  let seed = 0x9e3779b9;
  const rnd = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pickTri = (u: number): number => {
    let lo = 0, hi = tris.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < u) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  for (let n = 0; n < count; n++) {
    const tr = tris[pickTri(rnd() * totalArea)];
    const r1 = Math.sqrt(rnd());
    const r2 = rnd();
    const w0 = 1 - r1, w1 = r1 * (1 - r2), w2 = r1 * r2;
    const p = tr.p;
    const ci = n * 3;
    centers[ci] = w0 * p[0] + w1 * p[3] + w2 * p[6];
    centers[ci + 1] = w0 * p[1] + w1 * p[4] + w2 * p[7];
    centers[ci + 2] = w0 * p[2] + w1 * p[5] + w2 * p[8];

    let r = 0.82, g = 0.82, b = 0.86;
    if (tr.tex && tr.uv) {
      const uv = tr.uv;
      const u = w0 * uv[0] + w1 * uv[2] + w2 * uv[4];
      const v = w0 * uv[1] + w1 * uv[3] + w2 * uv[5];
      const uu = u - Math.floor(u);
      const vv = v - Math.floor(v);
      const tx = Math.min(tr.tex.w - 1, Math.max(0, Math.floor(uu * tr.tex.w)));
      const ty = Math.min(tr.tex.h - 1, Math.max(0, Math.floor(vv * tr.tex.h)));
      const pi = (ty * tr.tex.w + tx) * 4;
      r = tr.tex.data[pi] / 255; g = tr.tex.data[pi + 1] / 255; b = tr.tex.data[pi + 2] / 255;
    } else {
      const c = tr.c;
      r = w0 * c[0] + w1 * c[3] + w2 * c[6];
      g = w0 * c[1] + w1 * c[4] + w2 * c[7];
      b = w0 * c[2] + w1 * c[5] + w2 * c[8];
    }
    colors[ci] = r; colors[ci + 1] = g; colors[ci + 2] = b;

    const oi = n * 6;
    cov[oi] = s2; cov[oi + 1] = 0; cov[oi + 2] = 0;
    cov[oi + 3] = s2; cov[oi + 4] = 0; cov[oi + 5] = s2;
    scales[ci] = s; scales[ci + 1] = s; scales[ci + 2] = s;
    rotations[n * 4] = 1; rotations[n * 4 + 1] = 0; rotations[n * 4 + 2] = 0; rotations[n * 4 + 3] = 0;
    opacity[n] = 0.95;
  }

  return { count, centers, cov, colors, opacity, scales, rotations };
}


// ---------- Seed3D 1.0（字节 Seed，经统一 Job 接口 /api/generate + /api/jobs） ----------
export interface Seed3dHealth {
  ready: boolean;
  mock: boolean;
}

export async function detectSeed3d(baseUrl: string): Promise<Seed3dHealth> {
  try {
    const r = await fetch(new URL('api/engines', baseUrl), { signal: AbortSignal.timeout(1800) });
    if (!r.ok) return { ready: false, mock: false };
    const j = (await r.json()) as { engines?: { id: string; ready?: boolean; mock?: boolean }[] };
    const e = (j.engines || []).find((x) => x.id === 'seed3d');
    return { ready: !!e?.ready, mock: !!e?.mock };
  } catch {
    return { ready: false, mock: false };
  }
}

/** 提交 Seed3D 任务（POST /api/generate?engine=seed3d）并轮询 /api/jobs/{id}，拿到 GLB。 */
export async function runSeed3dJob(
  image: Blob,
  baseUrl: string,
  onProgress?: (p: { status?: string; stage?: string; progress?: number }) => void,
): Promise<MeshyResult> {
  const r = await fetch(new URL('api/generate?engine=seed3d', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': image.type || 'image/jpeg' },
    body: image,
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`Seed3D 后端 ${r.status}：${t.slice(0, 200)}`);
  }
  const c = (await r.json()) as { jobId?: string; error?: string };
  if (!c.jobId) throw new Error(c.error || 'Seed3D 未返回 jobId');
  const deadline = Date.now() + 16 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, 1200));
    const s = await fetch(new URL(`api/jobs/${c.jobId}`, baseUrl));
    if (!s.ok) throw new Error(`查询任务失败 ${s.status}`);
    const j = (await s.json()) as {
      job?: {
        status?: string; error?: string; stage?: string; progress?: number;
        result?: { glb?: string; mock?: boolean; taskId?: string; formats?: string[] };
      };
    };
    const job = j.job;
    if (!job) throw new Error('Seed3D 任务丢失');
    onProgress?.({ status: job.status, stage: job.stage, progress: job.progress });
    if (job.status === 'canceled') throw new Error('任务已取消');
    if (job.status === 'succeeded') {
      const res = job.result || {};
      if (!res.glb) throw new Error('Seed3D 没有返回 GLB');
      return { glb: b64ToBytes(res.glb), taskId: res.taskId || c.jobId, mock: !!res.mock, formats: res.formats || [] };
    }
    if (job.status === 'failed') throw new Error(job.error || 'Seed3D 生成失败');
  }
  throw new Error('Seed3D 生成超时');
}


// ---------- SeedWorld 4D 世界（豆包 Seed-World-1.0，经统一 Job 接口 /api/generate?engine=seedworld） ----------
export interface SeedworldHealth {
  ready: boolean;
  mock: boolean;
}

export async function detectSeedworld(baseUrl: string): Promise<SeedworldHealth> {
  try {
    const r = await fetch(new URL('api/engines', baseUrl), { signal: AbortSignal.timeout(1800) });
    if (!r.ok) return { ready: false, mock: false };
    const j = (await r.json()) as { engines?: { id: string; ready?: boolean; mock?: boolean }[] };
    const e = (j.engines || []).find((x) => x.id === 'seedworld');
    return { ready: !!e?.ready, mock: !!e?.mock };
  } catch {
    return { ready: false, mock: false };
  }
}

export interface WorldResult {
  videoUrl: string;
  mock: boolean;
  prompt?: string;
}

export async function runSeedworld(
  prompt: string,
  image: string | undefined,
  baseUrl: string,
  onProgress?: (p: { status?: string; stage?: string; progress?: number }) => void,
): Promise<WorldResult> {
  const r = await fetch(new URL('api/generate?engine=seedworld', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, image: image || '' }),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`SeedWorld 后端 ${r.status}：${t.slice(0, 200)}`);
  }
  const c = (await r.json()) as { jobId?: string; error?: string };
  if (!c.jobId) throw new Error(c.error || 'SeedWorld 未返回 jobId');
  const deadline = Date.now() + 16 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, 1500));
    const s = await fetch(new URL(`api/jobs/${c.jobId}`, baseUrl));
    if (!s.ok) throw new Error(`查询任务失败 ${s.status}`);
    const j = (await s.json()) as {
      job?: { status?: string; error?: string; stage?: string; progress?: number; result?: { videoUrl?: string; mock?: boolean; prompt?: string } };
    };
    const job = j.job;
    if (!job) throw new Error('SeedWorld 任务丢失');
    onProgress?.({ status: job.status, stage: job.stage, progress: job.progress });
    if (job.status === 'succeeded') {
      const res = job.result || {};
      return { videoUrl: res.videoUrl || '', mock: !!res.mock, prompt: res.prompt };
    }
    if (job.status === 'canceled') throw new Error('任务已取消');
    if (job.status === 'failed') throw new Error(job.error || 'SeedWorld 生成失败');
  }
  throw new Error('SeedWorld 生成超时');
}
