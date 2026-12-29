#!/usr/bin/env node
// 隔空手势烟测：Vite dev 空白页 + 假摄像头，直接驱动 HandController：
// 验证 MediaPipe bundle/wasm/模型能加载，detectForVideo 循环能跑起来并回调状态。
import { createServer } from 'vite';
import { chromium } from 'playwright';

const PORT = 4303;
const server = await createServer({ root: process.cwd(), server: { port: PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'silent' });
await server.listen();
const browser = await chromium.launch({
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--enable-unsafe-swiftshader'],
});
let failed = false;
try {
  const ctx = await browser.newContext({ permissions: ['camera'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('[console error]', m.text().slice(0, 160)); });
  page.on('requestfailed', (r) => console.log('[requestfailed]', r.url().slice(0, 120), r.failure()?.errorText));
  await page.goto(`http://127.0.0.1:${PORT}/__blank.html`, { waitUntil: 'load' });
  await page.evaluate(async (port) => {
    const { HandController } = await import('/src/gesture.ts');
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    document.body.appendChild(video);
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    document.body.appendChild(canvas);
    window.__gesture = { statuses: [], errors: [] };
    const ctrl = new HandController({
      baseUrl: `http://127.0.0.1:${port}/`,
      video,
      canvas,
      events: { onStatus: (s) => window.__gesture.statuses.push(s) },
    });
    window.__gesture.ctrl = ctrl;
    await ctrl.start();
  }, PORT);
  await page.waitForFunction(() => window.__gesture.statuses.length > 0, null, { timeout: 120000 }).catch(() => {});
  await page.waitForTimeout(800);
  const st = await page.evaluate(() => ({
    statuses: window.__gesture.statuses.slice(0, 3),
    active: window.__gesture.ctrl?.active,
    video: { w: document.querySelector('video').videoWidth, h: document.querySelector('video').videoHeight, ready: document.querySelector('video').readyState },
  }));
  console.log('gesture:', JSON.stringify(st));
  await page.evaluate(() => window.__gesture.ctrl.stop());
  const after = await page.evaluate(() => window.__gesture.ctrl.active);
  console.log('stopped active:', after);
  if (!st.statuses.length) { failed = true; console.error('no gesture status received (model failed to load / camera failed)'); }
} catch (err) {
  failed = true;
  console.error('GESTURE E2E FAILED:', err);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
