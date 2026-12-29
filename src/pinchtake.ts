/**
 * PinchDrop 玩法的"捏起颜色"粒子特效：
 * 从照片上采样颜色，粒子从照片处飞向捏合点并收拢，然后消失。
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function stageRectOf(img: HTMLImageElement, stage: HTMLElement): Rect {
  const ir = img.getBoundingClientRect();
  const sr = stage.getBoundingClientRect();
  return { x: ir.left - sr.left, y: ir.top - sr.top, w: ir.width, h: ir.height };
}

export interface CollectOptions {
  stage: HTMLElement;
  /** 照片取色模式：img + rect */
  img?: HTMLImageElement;
  rect?: Rect;
  origin: { x: number; y: number };
  /** 真·点云捏取：直接用高斯点云的舞台坐标 + 颜色（CSS 像素） */
  points?: Array<{ x: number; y: number; r: number; g: number; b: number }>;
  particles?: number;
  duration?: number;
}

export interface BloomOptions {
  stage: HTMLElement;
  /** 用于取色的图（照片/工作图），缺省用暖金+淡紫+玫瑰的浪漫配色 */
  source?: CanvasImageSource | null;
  /** 卡片宽高比，默认 4/3 */
  aspect?: number;
}

export interface PinchFx {
  play(opts: CollectOptions): Promise<void>;
  bloom(opts: BloomOptions): Promise<void>;
  clear(): void;
}

export function createPinchFx(canvas: HTMLCanvasElement): PinchFx {
  const ctx = canvas.getContext('2d');
  let raf = 0;

  function clear(): void {
    cancelAnimationFrame(raf);
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function play(opts: CollectOptions): Promise<void> {
    if (!ctx) return Promise.resolve();
    cancelAnimationFrame(raf);
    const sr = opts.stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(sr.width * dpr));
    const H = Math.max(1, Math.round(sr.height * dpr));
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, sr.width, sr.height);

    // 取色来源：真·点云（points）优先，否则从照片采样
    const pts = opts.points && opts.points.length ? opts.points : null;
    let sw = 0;
    let sh = 0;
    let px: Uint8ClampedArray | null = null;
    if (!pts && opts.img && opts.rect) {
      sw = 120;
      sh = 90;
      const sc = document.createElement('canvas');
      sc.width = sw;
      sc.height = sh;
      const sctx = sc.getContext('2d', { willReadFrequently: true });
      if (!sctx) return Promise.resolve();
      sctx.drawImage(opts.img, 0, 0, sw, sh);
      px = sctx.getImageData(0, 0, sw, sh).data;
    }
    if (!pts && !px) return Promise.resolve();

    const N = opts.particles ?? 1500;
    const dur = opts.duration ?? 900;
    const parts: Array<{
      sx: number; sy: number; dx: number; dy: number;
      nx: number; ny: number; r: number; g: number; b: number;
      delay: number; life: number; swirl: number; size: number;
    }> = [];
    for (let i = 0; i < N; i++) {
      let sx: number;
      let sy: number;
      let r: number;
      let g: number;
      let b: number;
      if (pts) {
        const q = pts[Math.floor(Math.random() * pts.length)];
        sx = q.x;
        sy = q.y;
        r = q.r;
        g = q.g;
        b = q.b;
      } else {
        const u = Math.random();
        const v = Math.random();
        const si = (Math.min(sh - 1, Math.floor(v * sh)) * sw + Math.min(sw - 1, Math.floor(u * sw))) * 4;
        sx = opts.rect!.x + u * opts.rect!.w;
        sy = opts.rect!.y + v * opts.rect!.h;
        r = px![si];
        g = px![si + 1];
        b = px![si + 2];
      }
      const dx = opts.origin.x - sx;
      const dy = opts.origin.y - sy;
      const len = Math.hypot(dx, dy) || 1;
      parts.push({
        sx, sy, dx, dy,
        nx: -dy / len, ny: dx / len,
        r, g, b,
        delay: Math.random() * 260,
        life: 420 + Math.random() * 420,
        swirl: (0.12 + Math.random() * 0.45) * (Math.random() < 0.5 ? 1 : -1),
        size: 1.3 + Math.random() * 2.3,
      });
    }

    const t0 = performance.now();
    return new Promise((resolve) => {
      const frame = (now: number) => {
        const t = now - t0;
        ctx.clearRect(0, 0, sr.width, sr.height);
        ctx.globalCompositeOperation = 'lighter';
        let alive = 0;
        for (const p of parts) {
          const k = (t - p.delay) / p.life;
          if (k < 0) { alive++; continue; }
          if (k >= 1) continue;
          alive++;
          const e = k * k * (3 - 2 * k);
          const len = Math.hypot(p.dx, p.dy);
          const sw = Math.sin(e * Math.PI) * p.swirl * len;
          const x = p.sx + p.dx * e + p.nx * sw;
          const y = p.sy + p.dy * e + p.ny * sw;
          const a = Math.sin(Math.min(1, k * 1.12) * Math.PI);
          ctx.fillStyle = `rgba(${p.r},${p.g},${p.b},${a * 0.9})`;
          ctx.beginPath();
          ctx.arc(x, y, p.size * (1 - 0.45 * k), 0, Math.PI * 2);
          ctx.fill();
        }
        // 捏合点光晕（表示"颜色被攥在手里"）
        const glow = ctx.createRadialGradient(opts.origin.x, opts.origin.y, 0, opts.origin.x, opts.origin.y, 48);
        glow.addColorStop(0, 'rgba(255,255,255,0.5)');
        glow.addColorStop(0.35, 'rgba(185,165,255,0.3)');
        glow.addColorStop(1, 'rgba(185,165,255,0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(opts.origin.x, opts.origin.y, 48, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
        if (t < dur + 350 && alive > 0) {
          raf = requestAnimationFrame(frame);
        } else {
          ctx.clearRect(0, 0, sr.width, sr.height);
          resolve();
        }
      };
      raf = requestAnimationFrame(frame);
    });
  }


  /** 生成成功的浪漫特效：粒子从四周聚拢成"卡片"，停留一瞬，再化作星尘飘散消散 */
  function bloom(opts: BloomOptions): Promise<void> {
    if (!ctx) return Promise.resolve();
    cancelAnimationFrame(raf);
    const sr = opts.stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(sr.width * dpr));
    const H = Math.max(1, Math.round(sr.height * dpr));
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = sr.width;
    const h = sr.height;
    ctx.clearRect(0, 0, w, h);

    const aspect = opts.aspect ?? 4 / 3;
    const cw = Math.max(80, Math.min(w * 0.62, h * 0.62 * aspect));
    const ch = cw / aspect;
    const cx = w / 2;
    const cy = h * 0.46;

    // 取色：把源图缩到 64x64 采样；外加几粒暖金/淡紫/玫瑰/月白的星尘
    let px: Uint8ClampedArray | null = null;
    if (opts.source) {
      const sc = document.createElement('canvas');
      sc.width = 64;
      sc.height = 64;
      const sctx = sc.getContext('2d', { willReadFrequently: true });
      if (sctx) {
        sctx.drawImage(opts.source, 0, 0, 64, 64);
        px = sctx.getImageData(0, 0, 64, 64).data;
      }
    }
    const extra: Array<[number, number, number]> = [
      [255, 217, 160], [201, 180, 255], [255, 194, 209], [255, 247, 230], [168, 224, 255],
    ];
    const N = Math.round(Math.min(1500, Math.max(700, (w * h) / 900)));

    const mkSprite = (r: number, g: number, b: number): HTMLCanvasElement => {
      const s = document.createElement('canvas');
      s.width = 32;
      s.height = 32;
      const c = s.getContext('2d')!;
      const grad = c.createRadialGradient(16, 16, 0, 16, 16, 16);
      grad.addColorStop(0, 'rgba(255,255,255,0.95)');
      grad.addColorStop(0.25, `rgba(${r},${g},${b},0.85)`);
      grad.addColorStop(0.65, `rgba(${r},${g},${b},0.28)`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      c.fillStyle = grad;
      c.fillRect(0, 0, 32, 32);
      return s;
    };
    const sprites = new Map<number, HTMLCanvasElement>();
    const spriteFor = (r: number, g: number, b: number): HTMLCanvasElement => {
      const k = ((r >> 5) << 10) | ((g >> 5) << 5) | (b >> 5);
      let sp = sprites.get(k);
      if (!sp) {
        sp = mkSprite((r & 0xf8) | 7, (g & 0xf8) | 7, (b & 0xf8) | 7);
        sprites.set(k, sp);
      }
      return sp;
    };

    interface P {
      x0: number; y0: number; tx: number; ty: number;
      d1: number; l1: number; d2: number; l2: number;
      r: number; g: number; b: number; sz: number; curl: number; rise: number; tw: number;
    }
    const parts: P[] = [];
    for (let i = 0; i < N; i++) {
      // 目标点：圆角矩形卡片内
      let ux = 0;
      let uy = 0;
      for (let k = 0; k < 8; k++) {
        ux = Math.random() * 2 - 1;
        uy = Math.random() * 2 - 1;
        const rad = 0.18;
        const ax = Math.abs(ux);
        const ay = Math.abs(uy);
        if (ax < 1 - rad || ay < 1 - rad || Math.hypot(ax - (1 - rad), ay - (1 - rad)) <= rad) break;
      }
      const tx = cx + (ux * cw) / 2;
      const ty = cy + (uy * ch) / 2;
      let r: number;
      let g: number;
      let b: number;
      if (px) {
        const iu = Math.min(63, Math.max(0, Math.floor((ux * 0.5 + 0.5) * 63)));
        const iv = Math.min(63, Math.max(0, Math.floor((uy * 0.5 + 0.5) * 63)));
        const si = (iv * 64 + iu) * 4;
        r = px[si];
        g = px[si + 1];
        b = px[si + 2];
        if (Math.random() < 0.12) {
          const e = extra[Math.floor(Math.random() * extra.length)];
          r = e[0]; g = e[1]; b = e[2];
        }
      } else {
        const e = extra[Math.floor(Math.random() * extra.length)];
        r = e[0]; g = e[1]; b = e[2];
      }
      const ang = Math.random() * Math.PI * 2;
      const rad = Math.max(w, h) * (0.52 + Math.random() * 0.5);
      parts.push({
        x0: cx + Math.cos(ang) * rad,
        y0: cy + Math.sin(ang) * rad * 0.8,
        tx, ty,
        d1: Math.random() * 320,
        l1: 900 + Math.random() * 500,
        d2: Math.random() * 420,
        l2: 1300 + Math.random() * 900,
        r, g, b,
        sz: 6 + Math.random() * 9,
        curl: (Math.random() - 0.5) * 2,
        rise: 30 + Math.random() * 110,
        tw: Math.random() * Math.PI * 2,
      });
    }

    const AGG = 1750;
    const HOLD = 260;
    const DISS = 2400;
    const END = AGG + HOLD + DISS;
    const t0 = performance.now();

    return new Promise((resolve) => {
      const frame = (now: number) => {
        const t = now - t0;
        ctx.clearRect(0, 0, w, h);
        ctx.globalCompositeOperation = 'lighter';
        // 背景柔光（聚合时亮起、消散时退去）
        const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(cw, ch) * 0.95);
        const glowK = t < AGG + HOLD ? Math.min(1, t / 700) * 0.16 : Math.max(0, (1 - (t - AGG - HOLD) / DISS)) * 0.16;
        glow.addColorStop(0, `rgba(255,236,214,${glowK})`);
        glow.addColorStop(1, 'rgba(190,170,255,0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, w, h);

        for (const p of parts) {
          const k1 = Math.min(1, Math.max(0, (t - p.d1) / p.l1));
          const e1 = 1 - Math.pow(1 - k1, 3);
          const t2 = t - AGG - HOLD;
          const k2 = Math.min(1, Math.max(0, (t2 - p.d2) / p.l2));
          const e2 = k2 * k2;
          let x: number;
          let y: number;
          let a: number;
          if (t2 < 0) {
            const dx = p.tx - p.x0;
            const dy = p.ty - p.y0;
            const len = Math.hypot(dx, dy) || 1;
            const curl = Math.sin(e1 * Math.PI * 2) * p.curl * 0.16 * len;
            x = p.x0 + dx * e1 + (-dy / len) * curl;
            y = p.y0 + dy * e1 + (dx / len) * curl;
            a = Math.min(1, k1 * 2.2) * (0.72 + 0.28 * Math.sin(t * 0.01 + p.tw));
            if (k1 >= 1) {
              x += Math.sin(t * 0.006 + p.tw) * 1.5;
              y += Math.cos(t * 0.005 + p.tw) * 1.5;
            }
          } else {
            // 消散：向上飘 + 横向散开 + 闪烁变淡
            const ang = p.tw * 1.7;
            const drift = 40 + p.rise * 1.6;
            x = p.tx + Math.cos(ang) * drift * e2 + Math.sin(t2 * 0.0012 + p.tw) * 14 * e2;
            y = p.ty - e2 * (p.rise * 2.2 + 20) + Math.sin(ang) * drift * 0.4;
            a = (1 - e2) * (0.7 + 0.3 * Math.sin(t2 * 0.008 + p.tw));
            if (Math.sin(t2 * 0.004 + p.tw * 3) > 0.65) a = Math.min(1, a + 0.3);
          }
          if (a <= 0.01) continue;
          const size = p.sz * (0.5 + 0.5 * e1) * (1 - 0.3 * e2);
          ctx.globalAlpha = Math.max(0, Math.min(1, a));
          ctx.drawImage(spriteFor(p.r, p.g, p.b), x - size / 2, y - size / 2, size, size);
          if (p.tw > 5.5) {
            ctx.strokeStyle = `rgba(255,250,240,${a * 0.5})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x - size * 1.3, y);
            ctx.lineTo(x + size * 1.3, y);
            ctx.moveTo(x, y - size * 1.3);
            ctx.lineTo(x, y + size * 1.3);
            ctx.stroke();
          }
        }
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        if (t < END) {
          raf = requestAnimationFrame(frame);
        } else {
          ctx.clearRect(0, 0, w, h);
          resolve();
        }
      };
      raf = requestAnimationFrame(frame);
    });
  }

  return { play, bloom, clear };
}
