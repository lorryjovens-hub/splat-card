#!/usr/bin/env node
// 生成成功特效烟测：在空白页里直接驱动 pinchtake.bloom：粒子聚合→消散动画跑完并正常 resolve。
import { createServer } from 'vite';
import { chromium } from 'playwright';
const PORT = 4305;
const server = await createServer({ root: process.cwd(), server: { port: PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'silent' });
await server.listen();
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
let failed = false;
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto(`http://127.0.0.1:${PORT}/__blank.html`, { waitUntil: 'load' });
  const res = await page.evaluate(async () => {
    const mod = await import('/src/pinchtake.ts');
    const stage = document.createElement('div');
    stage.style.cssText = 'position:fixed;inset:0;width:640px;height:400px';
    document.body.appendChild(stage);
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:640px;height:400px';
    stage.appendChild(canvas);
    const src = document.createElement('canvas');
    src.width = 64; src.height = 48;
    const c = src.getContext('2d');
    for (let i = 0; i < 8; i++) { c.fillStyle = ['#ff9a3c','#3c6eff','#ffd27a','#b48cff','#7ae0b0','#ff6f91','#f4efe0','#2a2f55'][i]; c.fillRect(i * 8, 0, 8, 48); }
    const fx = mod.createPinchFx(canvas);
    const t0 = performance.now();
    let frames = 0;
    const probe = () => { frames++; if (performance.now() - t0 < 5000) requestAnimationFrame(probe); };
    requestAnimationFrame(probe);
    await fx.bloom({ stage, source: src, aspect: 4 / 3 });
    return { ms: Math.round(performance.now() - t0), frames, cw: canvas.width, ch: canvas.height };
  });
  console.log('bloom:', JSON.stringify(res));
  if (!(res.ms > 3000 && res.cw === 640 && res.ch === 400 && res.frames > 50)) { failed = true; console.error('bloom did not animate as expected'); }
} catch (err) {
  failed = true;
  console.error('BLOOM E2E FAILED:', err);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
