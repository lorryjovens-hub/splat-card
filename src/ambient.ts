/**
 * 「活卡片」环境微粒子层：萤火 / 尘埃 / 雪花 / 樱瓣 / 星屑。
 * 随视角做轻微视差，不拦截交互。
 */
export type AmbientMode = 'off' | 'firefly' | 'dust' | 'snow' | 'petal' | 'star';

export const AMBIENT_MODES: AmbientMode[] = ['off', 'firefly', 'dust', 'snow', 'petal', 'star'];
export const AMBIENT_LABELS: Record<AmbientMode, string> = {
  off: '关',
  firefly: '萤火',
  dust: '尘埃',
  snow: '雪花',
  petal: '樱瓣',
  star: '星屑',
};

interface P {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  phase: number;
  speed: number;
  depth: number;
  rot: number;
  vr: number;
  tone: number;
}

const SPRITE_SIZE = 32;

export class AmbientLayer {
  private ctx: CanvasRenderingContext2D | null;
  private mode: AmbientMode = 'off';
  private parts: P[] = [];
  private raf = 0;
  private last = 0;
  private yawS = 0;
  private pitchS = 0;
  private yawT = 0;
  private pitchT = 0;
  private energy = 0;
  private sprites = new Map<number, HTMLCanvasElement>();
  private w = 0;
  private h = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d');
  }

  get current(): AmbientMode {
    return this.mode;
  }

  /** 外部（渲染器 + 音乐）传入当前取景角度（弧度）与音乐能量 0..1 */
  setView(yaw: number, pitch: number, energy = 0): void {
    this.yawT = yaw;
    this.pitchT = pitch;
    this.energy = Math.max(0, Math.min(1, energy));
  }

  setMode(mode: AmbientMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.parts = [];
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (mode === 'off') {
      const c = this.canvas;
      this.ctx?.clearRect(0, 0, c.width, c.height);
      return;
    }
    this.syncSize();
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private syncSize(): { w: number; h: number } {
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
    return { w: r.width, h: r.height };
  }

  private sprite(r: number, g: number, b: number): HTMLCanvasElement {
    const key = ((r >> 4) << 12) | ((g >> 4) << 6) | (b >> 4);
    let s = this.sprites.get(key);
    if (!s) {
      s = document.createElement('canvas');
      s.width = SPRITE_SIZE;
      s.height = SPRITE_SIZE;
      const c = s.getContext('2d')!;
      const grad = c.createRadialGradient(16, 16, 0, 16, 16, 16);
      grad.addColorStop(0, 'rgba(255,255,255,0.95)');
      grad.addColorStop(0.28, `rgba(${r},${g},${b},0.8)`);
      grad.addColorStop(0.68, `rgba(${r},${g},${b},0.22)`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      c.fillStyle = grad;
      c.fillRect(0, 0, SPRITE_SIZE, SPRITE_SIZE);
      this.sprites.set(key, s);
    }
    return s;
  }

  private make(): P {
    const { w, h } = this;
    const rnd = Math.random;
    return {
      x: rnd() * w,
      y: rnd() * h,
      vx: (rnd() - 0.5) * 14,
      vy: (rnd() - 0.5) * 10,
      size: 1.5 + rnd() * 3,
      phase: rnd() * Math.PI * 2,
      speed: 0.6 + rnd() * 1.4,
      depth: 0.5 + rnd() * 1.2,
      rot: rnd() * Math.PI * 2,
      vr: (rnd() - 0.5) * 1.6,
      tone: rnd(),
    };
  }

  private count(): number {
    switch (this.mode) {
      case 'firefly':
        return 22;
      case 'petal':
        return 26;
      case 'snow':
        return 90;
      case 'star':
        return 80;
      case 'dust':
        return 70;
      default:
        return 0;
    }
  }

  private frame = (now: number): void => {
    if (this.mode === 'off') return;
    this.raf = requestAnimationFrame(this.frame);
    const ctx = this.ctx;
    if (!ctx) return;
    const { w, h } = this.syncSize();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    // 视角平滑跟随
    this.yawS += (this.yawT - this.yawS) * 0.08;
    this.pitchS += (this.pitchT - this.pitchS) * 0.08;

    if (this.parts.length !== this.count()) {
      this.parts = Array.from({ length: this.count() }, () => this.make());
    }

    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    const mode = this.mode;
    const boost = 1 + this.energy * 0.9;
    for (const p of this.parts) {
      let size = p.size;
      let alpha = 0.6;
      // 视差（越"近"的粒子移得越多）
      const px = p.x - this.yawS * 26 * p.depth;
      const py = p.y + this.pitchS * 20 * p.depth;

      switch (mode) {
        case 'firefly': {
          const sx = Math.sin(now * 0.00035 * p.speed + p.phase);
          const sy = Math.cos(now * 0.00028 * p.speed + p.phase * 1.7);
          p.x += (sx * 16 + p.vx * 0.3) * dt;
          p.y += (sy * 10 + p.vy * 0.3) * dt;
          size = (10 + p.size * 3) * (1 + this.energy * 0.45);
          alpha = Math.min(1, (0.25 + 0.75 * (0.5 + 0.5 * Math.sin(now * 0.0022 * p.speed + p.phase * 2))) * (0.8 + this.energy * 0.5));
          const sp = this.sprite(255, 228, 130);
          ctx.globalAlpha = Math.max(0, Math.min(1, alpha * 0.9));
          ctx.drawImage(sp, px - size / 2, py - size / 2, size, size);
          continue;
        }
        case 'dust': {
          p.x += (Math.sin(now * 0.0004 + p.phase) * 8 + p.vx) * dt;
          p.y -= (4 + p.speed * 3) * dt;
          size = 2.2 + p.size * 0.7;
          alpha = 0.18 + 0.22 * (0.5 + 0.5 * Math.sin(now * 0.001 + p.phase));
          const sp = this.sprite(235, 226, 210);
          ctx.globalAlpha = alpha;
          ctx.drawImage(sp, px - size / 2, py - size / 2, size, size);
          continue;
        }
        case 'snow': {
          p.x += (Math.sin(now * 0.0011 + p.phase) * 22 + p.vx * 0.6) * dt;
          p.y += (22 + p.speed * 24) * boost * dt;
          if (p.y > h + 10) {
            p.y = -10;
            p.x = Math.random() * w;
          }
          size = 2.5 + p.size * 1.1;
          alpha = 0.55 + 0.35 * p.tone;
          const sp = this.sprite(255, 255, 255);
          ctx.globalAlpha = alpha;
          ctx.drawImage(sp, px - size / 2, py - size / 2, size, size);
          continue;
        }
        case 'petal': {
          p.x += (Math.sin(now * 0.0009 * p.speed + p.phase) * 26 + p.vx * 0.5) * dt;
          p.y += (18 + p.speed * 16) * boost * dt;
          p.rot += p.vr * dt;
          if (p.y > h + 14) {
            p.y = -14;
            p.x = Math.random() * w;
          }
          ctx.globalAlpha = 0.55 + 0.3 * p.tone;
          ctx.fillStyle = p.tone > 0.5 ? 'rgba(255,186,200,0.9)' : 'rgba(255,220,228,0.9)';
          const s = 4 + p.size;
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(p.rot + Math.sin(now * 0.001 + p.phase) * 0.8);
          ctx.beginPath();
          ctx.ellipse(0, 0, s, s * 0.45, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          continue;
        }
        case 'star': {
          p.x += Math.sin(now * 0.0003 + p.phase) * 2 * dt;
          size = 2 + p.size * 0.7;
          alpha = Math.min(1, (0.2 + 0.8 * (0.5 + 0.5 * Math.sin(now * 0.0018 * p.speed + p.phase * 3))) * (0.85 + this.energy * 0.4));
          const sp = this.sprite(p.tone > 0.7 ? 255 : 220, p.tone > 0.7 ? 236 : 230, 255);
          ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
          ctx.drawImage(sp, px - size / 2, py - size / 2, size, size);
          if (p.size > 3.6) {
            ctx.strokeStyle = `rgba(255,250,240,${0.35 + 0.4 * alpha})`;
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            ctx.moveTo(px - size * 2.2, py);
            ctx.lineTo(px + size * 2.2, py);
            ctx.moveTo(px, py - size * 2.2);
            ctx.lineTo(px, py + size * 2.2);
            ctx.stroke();
          }
          continue;
        }
        default:
          continue;
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  };
}
