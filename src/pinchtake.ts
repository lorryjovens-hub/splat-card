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
  img: HTMLImageElement;
  rect: Rect;
  origin: { x: number; y: number };
  particles?: number;
  duration?: number;
}

export interface PinchFx {
  play(opts: CollectOptions): Promise<void>;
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

    // 从照片采样颜色（小图足够）
    const sw = 120;
    const sh = 90;
    const sc = document.createElement('canvas');
    sc.width = sw;
    sc.height = sh;
    const sctx = sc.getContext('2d', { willReadFrequently: true });
    if (!sctx) return Promise.resolve();
    sctx.drawImage(opts.img, 0, 0, sw, sh);
    const px = sctx.getImageData(0, 0, sw, sh).data;

    const N = opts.particles ?? 1500;
    const dur = opts.duration ?? 900;
    const parts: Array<{
      sx: number; sy: number; dx: number; dy: number;
      nx: number; ny: number; r: number; g: number; b: number;
      delay: number; life: number; swirl: number; size: number;
    }> = [];
    for (let i = 0; i < N; i++) {
      const u = Math.random();
      const v = Math.random();
      const si = (Math.min(sh - 1, Math.floor(v * sh)) * sw + Math.min(sw - 1, Math.floor(u * sw))) * 4;
      const sx = opts.rect.x + u * opts.rect.w;
      const sy = opts.rect.y + v * opts.rect.h;
      const dx = opts.origin.x - sx;
      const dy = opts.origin.y - sy;
      const len = Math.hypot(dx, dy) || 1;
      parts.push({
        sx, sy, dx, dy,
        nx: -dy / len, ny: dx / len,
        r: px[si], g: px[si + 1], b: px[si + 2],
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

  return { play, clear };
}
