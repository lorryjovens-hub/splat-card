/**
 * 记忆雪景球：给卡片套上一层玻璃球 + 球内雪花。摇一摇 → 雪花/星尘炸开再落下来。
 * 纯 2D 叠加层，卡片本身仍可交互。
 */

interface Flake {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  tone: number;
  phase: number;
}

export class SnowGlobe {
  private ctx: CanvasRenderingContext2D | null;
  private on = false;
  private raf = 0;
  private last = 0;
  private parts: Flake[] = [];
  private w = 0;
  private h = 0;
  private dpr = 1;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d');
  }

  get enabled(): boolean {
    return this.on;
  }

  setEnabled(on: boolean): void {
    if (this.on === on) return;
    this.on = on;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (!on) {
      this.parts = [];
      const c = this.canvas;
      this.ctx?.clearRect(0, 0, c.width, c.height);
      return;
    }
    this.syncSize();
    this.initFlakes();
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  /** 摇一摇：给雪花一个爆发式速度 */
  shake(strength = 1): void {
    if (!this.on) return;
    for (const p of this.parts) {
      const ang = Math.random() * Math.PI * 2;
      const sp = (120 + Math.random() * 320) * strength;
      p.vx += Math.cos(ang) * sp;
      p.vy += Math.sin(ang) * sp - 120 * strength;
    }
  }

  private geometry(): { cx: number; cy: number; R: number } {
    const R = Math.min(this.w, this.h) * 0.42;
    return { cx: this.w / 2, cy: this.h * 0.46, R };
  }

  private syncSize(): { w: number; h: number; cx: number; cy: number; R: number } {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(r.width * dpr));
    const H = Math.max(1, Math.round(r.height * dpr));
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
      this.parts = [];
    }
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = r.width;
    this.h = r.height;
    this.dpr = dpr;
    return { w: r.width, h: r.height, ...this.geometry() };
  }

  private initFlakes(): void {
    if (this.parts.length) return;
    const { cx, cy, R } = this.geometry();
    const n = 130;
    for (let i = 0; i < n; i++) {
      const ang = Math.random() * Math.PI * 2;
      const rad = Math.sqrt(Math.random()) * R * 0.86;
      this.parts.push({
        x: cx + Math.cos(ang) * rad,
        y: cy + Math.sin(ang) * rad,
        vx: (Math.random() - 0.5) * 30,
        vy: Math.random() * 20,
        r: 1 + Math.random() * 2.4,
        tone: Math.random(),
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  private frame = (now: number): void => {
    if (!this.on) return;
    this.raf = requestAnimationFrame(this.frame);
    const ctx = this.ctx;
    if (!ctx) return;
    const { w, h, cx, cy, R } = this.syncSize();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    ctx.clearRect(0, 0, w, h);

    // ---- 球内：暗角 + 雪 ----
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();

    const inner = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.08, cx, cy, R);
    inner.addColorStop(0, 'rgba(255,255,255,0.10)');
    inner.addColorStop(0.55, 'rgba(255,255,255,0.015)');
    inner.addColorStop(1, 'rgba(110,140,255,0.14)');
    ctx.fillStyle = inner;
    ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

    // 底部积雪/柔光
    const floor = ctx.createRadialGradient(cx, cy + R * 0.85, 0, cx, cy + R * 0.85, R * 0.8);
    floor.addColorStop(0, 'rgba(235,242,255,0.30)');
    floor.addColorStop(1, 'rgba(235,242,255,0)');
    ctx.fillStyle = floor;
    ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

    // 雪花物理
    const rr = R - 5;
    for (const p of this.parts) {
      const sway = Math.sin(now * 0.0011 + p.phase) * 14;
      p.vx += (sway - p.vx) * 0.9 * dt;
      p.vy += (26 + p.tone * 18 - p.vy) * 0.55 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      // 圆形边界反弹
      const dx = p.x - cx;
      const dy = p.y - cy;
      const d = Math.hypot(dx, dy);
      if (d > rr) {
        const nx = dx / d;
        const ny = dy / d;
        p.x = cx + nx * rr;
        p.y = cy + ny * rr;
        const vn = p.vx * nx + p.vy * ny;
        p.vx -= 1.55 * vn * nx;
        p.vy -= 1.55 * vn * ny;
        p.vx *= 0.72;
        p.vy *= 0.72;
      }
      const a = 0.45 + 0.5 * p.tone;
      ctx.fillStyle = p.tone > 0.8 ? 'rgba(255,240,210,' + a + ')' : 'rgba(255,255,255,' + a + ')';
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
      if (p.tone > 0.86) {
        ctx.fillStyle = 'rgba(255,255,255,0.18)';
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // ---- 玻璃球体：边缘、高光、反光 ----
    const rim = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
    rim.addColorStop(0, 'rgba(255,255,255,0.85)');
    rim.addColorStop(0.35, 'rgba(200,215,255,0.25)');
    rim.addColorStop(0.65, 'rgba(160,180,255,0.18)');
    rim.addColorStop(1, 'rgba(255,255,255,0.6)');
    ctx.strokeStyle = rim;
    ctx.lineWidth = Math.max(2, R * 0.018);
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.stroke();

    // 左上高光弧
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = Math.max(1.5, R * 0.02);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.86, Math.PI * 1.12, Math.PI * 1.42);
    ctx.stroke();
    // 右下反光弧
    ctx.strokeStyle = 'rgba(200,220,255,0.32)';
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.9, Math.PI * 0.15, Math.PI * 0.36);
    ctx.stroke();

    // 顶部玻璃反光斑
    const spec = ctx.createRadialGradient(cx - R * 0.42, cy - R * 0.55, 0, cx - R * 0.42, cy - R * 0.55, R * 0.32);
    spec.addColorStop(0, 'rgba(255,255,255,0.42)');
    spec.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = spec;
    ctx.beginPath();
    ctx.arc(cx - R * 0.42, cy - R * 0.55, R * 0.32, 0, Math.PI * 2);
    ctx.fill();
  };
}
