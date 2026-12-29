/**
 * O(n) 计数排序：按视线方向深度（相机空间 z）从近到远排序，
 * 输出顺序为「远 → 近」，供 alpha 混合由远及近绘制。
 */

const BINS = 4096;

export class DepthSorter {
  readonly order: Uint32Array;
  private depths: Float32Array;
  private nearToFar: Uint32Array;
  private counts: Int32Array;

  constructor(private count: number) {
    this.order = new Uint32Array(count);
    this.nearToFar = new Uint32Array(count);
    this.depths = new Float32Array(count);
    this.counts = new Int32Array(BINS + 1);
  }

  /** centers: 3n；f: 单位视线方向；eye: 相机位置。结果写入 this.order（远→近）。 */
  sort(centers: Float32Array, eye: [number, number, number], f: [number, number, number]): void {
    const n = this.count;
    const depths = this.depths;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < n; i++) {
      const dx = centers[i * 3] - eye[0];
      const dy = centers[i * 3 + 1] - eye[1];
      const dz = centers[i * 3 + 2] - eye[2];
      const z = dx * f[0] + dy * f[1] + dz * f[2];
      depths[i] = z;
      if (z < min) min = z;
      if (z > max) max = z;
    }
    const range = max - min;
    if (!(range > 1e-6)) {
      // 全部同深度：保持原始顺序，反向绘制
      for (let i = 0; i < n; i++) this.order[i] = n - 1 - i;
      return;
    }
    const counts = this.counts;
    counts.fill(0);
    const scale = (BINS - 1) / range;
    for (let i = 0; i < n; i++) {
      const b = ((depths[i] - min) * scale) | 0;
      counts[b + 1]++;
    }
    for (let b = 0; b < BINS; b++) counts[b + 1] += counts[b];
    for (let i = 0; i < n; i++) {
      const b = ((depths[i] - min) * scale) | 0;
      this.nearToFar[counts[b]++] = i;
    }
    for (let i = 0; i < n; i++) this.order[i] = this.nearToFar[n - 1 - i];
  }
}
