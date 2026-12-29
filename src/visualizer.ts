/**
 * 环形频谱（借鉴 Mineradio 的「频谱圆环 + 节拍脉冲」）：
 * 48 根对数分箱的频谱柱绕卡片一周，颜色随主题强调色，低音驱动轻微脉冲。
 */
const BANDS = 48;
const FMIN = 40;
const FMAX = 12000;

export class SpectrumRing {
  private ctx: CanvasRenderingContext2D | null;
  private raf = 0;
  private vals = new Float32Array(BANDS);
  private w = 0;
  private h = 0;
  private pulse = 0;
  private t0 = performance.now();

  constructor(
    private canvas: HTMLCanvasElement,
    private getFreq: () => Uint8Array | null,
    private isPlaying: () => boolean,
  ) {
    this.ctx = canvas.getContext('2d');
  }

  start(): void {
    if (this.raf) return;
    this.t0 = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      this.draw(now);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private syncSize(): void {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(r.width * dpr));
    const H = Math.max(1, Math.round(r.height * dpr));
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = r.width;
    this.h = r.height;
  }

  private bands(freq: Uint8Array): Float32Array {
    const out = new Float32Array(BANDS);
    const sampleRate = 48000;
    const nyq = sampleRate / 2;
    for (let i = 0; i < BANDS; i++) {
      const f = FMIN * Math.pow(FMAX / FMIN, i / (BANDS - 1));
      const bin = Math.max(1, Math.min(freq.length - 1, Math.round((f / nyq) * freq.length)));
      const lo = Math.max(0, bin - 1);
      const hi = Math.min(freq.length - 1, bin + 1);
      let s = 0;
      for (let k = lo; k <= hi; k++) s += freq[k];
      out[i] = s / ((hi - lo + 1) * 255);
    }
    return out;
  }

  private draw(now: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.syncSize();
    const { w, h } = this;
    ctx.clearRect(0, 0, w, h);
    const cx = w / 2;
    const cy = h * 0.48;
    const R = Math.min(w, h) * 0.34;
    const playing = this.isPlaying();

    const freq = playing ? this.getFreq() : null;
    let bass = 0;
    if (freq) {
      const b = this.bands(freq);
      for (let i = 0; i < BANDS; i++) this.vals[i] += (b[i] - this.vals[i]) * 0.35;
      bass = (this.vals[0] + this.vals[1] + this.vals[2]) / 3;
    } else {
      for (let i = 0; i < BANDS; i++) this.vals[i] *= 0.9;
    }
    this.pulse += (bass - this.pulse) * (bass > this.pulse ? 0.5 : 0.08);
    const t = (now - this.t0) / 1000;
    const breath = playing ? 1 + this.pulse * 0.03 : 1 + Math.sin(t * 0.7) * 0.004;
    const r0 = R * breath;

    ctx.globalCompositeOperation = 'lighter';
    // 底环（玻璃感细环）
    ctx.strokeStyle = 'rgba(160, 180, 255, 0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r0, 0, Math.PI * 2);
    ctx.stroke();

    // 微光圆
    const glow = ctx.createRadialGradient(cx, cy, r0 * 0.82, cx, cy, r0 * 1.28);
    glow.addColorStop(0, 'rgba(0,0,0,0)');
    glow.addColorStop(0.55, `rgba(139, 125, 255, ${0.03 + this.pulse * 0.1})`);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, r0 * 1.3, 0, Math.PI * 2);
    ctx.fill();

    // 频谱柱
    const N = BANDS;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2 - Math.PI / 2;
      const v = playing ? Math.max(0.015, this.vals[i]) : 0.012 + 0.006 * Math.sin(t * 1.2 + i * 0.4);
      const len = 3 + v * 26 * (playing ? 1 : 0.4);
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const x1 = cx + ca * (r0 + 2);
      const y1 = cy + sa * (r0 + 2);
      const x2 = cx + ca * (r0 + 2 + len);
      const y2 = cy + sa * (r0 + 2 + len);
      const hue = 258 - (i / N) * 120;
      const light = 62 + v * 22;
      ctx.strokeStyle = `hsla(${hue}, 85%, ${light}%, ${0.28 + v * 0.62})`;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }
}
