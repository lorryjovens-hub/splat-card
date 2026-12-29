import { SH_C0, type Gaussians } from './gaussian';
import { flipYMat3, normalizeQuat, quatFromMat3, quatToMat3, clamp } from './math';

interface Prop {
  name: string;
  type: string;
  size: number;
  offset: number;
}

const TYPE_SIZE: Record<string, number> = {
  char: 1, int8: 1, uchar: 1, uint8: 1,
  short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4,
  float: 4, float32: 4,
  double: 8, float64: 8,
};

function readScalar(view: DataView, offset: number, type: string): number {
  switch (type) {
    case 'char': case 'int8': return view.getInt8(offset);
    case 'uchar': case 'uint8': return view.getUint8(offset);
    case 'short': case 'int16': return view.getInt16(offset, true);
    case 'ushort': case 'uint16': return view.getUint16(offset, true);
    case 'int': case 'int32': return view.getInt32(offset, true);
    case 'uint': case 'uint32': return view.getUint32(offset, true);
    case 'float': case 'float32': return view.getFloat32(offset, true);
    case 'double': case 'float64': return view.getFloat64(offset, true);
    default: throw new Error(`不支持的 PLY 类型：${type}`);
  }
}

/**
 * 解析标准 3DGS PLY（SHARP / graphdeco 输出）。
 * 约定：f_dc 为 SH 直流项，opacity 为 logit，scale 为对数，rot 为 w,x,y,z。
 * 结果会被平移到原点、缩放到约 1 个单位，并把 OpenCV（y 向下）翻成 y 向上。
 */
export function parsePly(buffer: ArrayBuffer): Gaussians {
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('ascii');
  const marker = 'end_header';
  // 头部是纯 ASCII，直接在字节里找 "end_header\n" / "end_header\r\n"
  const headText = decoder.decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
  const idx = headText.indexOf(marker);
  if (idx < 0) throw new Error('不是有效的 PLY 文件：找不到 end_header');
  let bodyStart = headText.indexOf('\n', idx);
  bodyStart = bodyStart < 0 ? bytes.length : bodyStart + 1;

  const lines = headText.slice(0, idx).split(/\r?\n/);
  let format = '';
  let count = 0;
  let inVertex = false;
  let vertexFound = false;
  const props: Prop[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('comment')) continue;
    if (line.startsWith('format')) {
      format = line.split(/\s+/)[1];
    } else if (line.startsWith('element')) {
      const [, name, n] = line.split(/\s+/);
      if (name === 'vertex') {
        count = parseInt(n, 10);
        inVertex = true;
        vertexFound = true;
      } else {
        inVertex = false;
      }
    } else if (line.startsWith('property') && inVertex) {
      const parts = line.split(/\s+/);
      if (parts[1] === 'list') throw new Error('不支持 list 属性的 vertex 元素');
      const type = parts[1];
      const name = parts[2];
      const size = TYPE_SIZE[type];
      if (!size) throw new Error(`不支持的 PLY 类型：${type}`);
      props.push({ name, type, size, offset: props.length ? props[props.length - 1].offset + props[props.length - 1].size : 0 });
    }
  }
  if (format !== 'binary_little_endian') throw new Error(`仅支持 binary_little_endian PLY，收到：${format || '未知'}`);
  if (!vertexFound || !count) throw new Error('PLY 里没有 vertex 元素');
  const stride = props.reduce((a, p) => a + p.size, 0);
  if (bytes.length < bodyStart + stride * count) throw new Error('PLY 数据长度不足');

  const byName = new Map(props.map((p) => [p.name, p]));
  const need = (name: string): Prop => {
    const p = byName.get(name);
    if (!p) throw new Error(`PLY 缺少属性：${name}`);
    return p;
  };
  const get = (view: DataView, base: number, name: string): number => {
    const p = need(name);
    return readScalar(view, base + p.offset, p.type);
  };

  const view = new DataView(buffer, bodyStart, stride * count);

  // 第一遍：解出位置与高斯参数，同时求分位数 bbox。
  const rawX = new Float32Array(count);
  const rawY = new Float32Array(count);
  const rawZ = new Float32Array(count);
  const centers = new Float32Array(count * 3);
  const cov = new Float32Array(count * 6);
  const colors = new Float32Array(count * 3);
  const opacity = new Float32Array(count);
  const scales = new Float32Array(count * 3);
  const rotations = new Float32Array(count * 4);

  for (let i = 0; i < count; i++) {
    const base = i * stride;
    rawX[i] = get(view, base, 'x');
    rawY[i] = get(view, base, 'y');
    rawZ[i] = get(view, base, 'z');

    let q = normalizeQuat([
      get(view, base, 'rot_0'),
      get(view, base, 'rot_1'),
      get(view, base, 'rot_2'),
      get(view, base, 'rot_3'),
    ]);
    // OpenCV（y 向下）→ 我们的世界（y 向上）：R' = S R S
    const R = quatToMat3(q);
    q = quatFromMat3(flipYMat3(R));
    const R2 = quatToMat3(q);
    const sx = Math.exp(get(view, base, 'scale_0'));
    const sy = Math.exp(get(view, base, 'scale_1'));
    const sz = Math.exp(get(view, base, 'scale_2'));
    scales[i * 3] = sx; scales[i * 3 + 1] = sy; scales[i * 3 + 2] = sz;
    rotations[i * 4] = q[0]; rotations[i * 4 + 1] = q[1]; rotations[i * 4 + 2] = q[2]; rotations[i * 4 + 3] = q[3];

    const r00 = R2[0], r01 = R2[1], r02 = R2[2];
    const r10 = R2[3], r11 = R2[4], r12 = R2[5];
    const r20 = R2[6], r21 = R2[7], r22 = R2[8];
    const s0 = sx * sx, s1 = sy * sy, s2 = sz * sz;
    const oi = i * 6;
    cov[oi] = r00 * r00 * s0 + r01 * r01 * s1 + r02 * r02 * s2;
    cov[oi + 1] = r00 * r10 * s0 + r01 * r11 * s1 + r02 * r12 * s2;
    cov[oi + 2] = r00 * r20 * s0 + r01 * r21 * s1 + r02 * r22 * s2;
    cov[oi + 3] = r10 * r10 * s0 + r11 * r11 * s1 + r12 * r12 * s2;
    cov[oi + 4] = r10 * r20 * s0 + r11 * r21 * s1 + r12 * r22 * s2;
    cov[oi + 5] = r20 * r20 * s0 + r21 * r21 * s1 + r22 * r22 * s2;

    const f0 = get(view, base, 'f_dc_0');
    const f1 = get(view, base, 'f_dc_1');
    const f2 = get(view, base, 'f_dc_2');
    colors[i * 3] = clamp(0.5 + SH_C0 * f0, 0, 1);
    colors[i * 3 + 1] = clamp(0.5 + SH_C0 * f1, 0, 1);
    colors[i * 3 + 2] = clamp(0.5 + SH_C0 * f2, 0, 1);
    const opRaw = get(view, base, 'opacity');
    opacity[i] = 1 / (1 + Math.exp(-opRaw));
  }

  // 分位数 bbox：抗离群点。
  const qlo = 0.02, qhi = 0.98;
  const sorted = new Float32Array(count);
  const span = (arr: Float32Array): [number, number] => {
    sorted.set(arr);
    sorted.sort();
    return [sorted[Math.floor(count * qlo)], sorted[Math.floor(count * qhi)]];
  };
  const [x0, x1] = span(rawX);
  const [y0, y1] = span(rawY);
  const [z0, z1] = span(rawZ);
  const cx = 0.5 * (x0 + x1), cy = 0.5 * (y0 + y1), cz = 0.5 * (z0 + z1);
  const scale = 1 / Math.max(x1 - x0, y1 - y0, 1e-6);

  for (let i = 0; i < count; i++) {
    centers[i * 3] = (rawX[i] - cx) * scale;
    centers[i * 3 + 1] = -(rawY[i] - cy) * scale;
    centers[i * 3 + 2] = (rawZ[i] - cz) * scale;
    scales[i * 3] *= scale;
    scales[i * 3 + 1] *= scale;
    scales[i * 3 + 2] *= scale;
    // 协方差按 s² 缩放
    const s2 = scale * scale;
    for (let k = 0; k < 6; k++) cov[i * 6 + k] *= s2;
  }

  return { count, centers, cov, colors, opacity, scales, rotations };
}
