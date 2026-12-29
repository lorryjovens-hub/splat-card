#!/usr/bin/env node
// PinchDrop 玩法 UI 烟测：假摄像头开启手势 → 出现照片浮层 → 点「跳过」→ 展开 3D（canvas 可见）。
import { createServer } from 'vite';
import { chromium } from 'playwright';
const PORT = 4304;
const server = await createServer({ root: process.cwd(), server: { port: PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'silent' });
await server.listen();
const browser = await chromium.launch({
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
let failed = false;
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, permissions: ['camera'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto(`http://127.0.0.1:${PORT}/?fallback=1&still=1&quality=fast`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (document.getElementById('stat-count')?.textContent || '0') !== '0' && document.getElementById('overlay').hidden, null, { timeout: 90000 });
  await page.click('#btn-gesture');
  await page.waitForFunction(() => document.getElementById('pinch-photo')?.hidden === false, null, { timeout: 60000 });
  console.log('photo overlay shown:', await page.textContent('#pinch-photo-tip'));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'screenshots/pinchtake-photo.png' });
  await page.click('#pinch-skip');
  await page.waitForFunction(() => document.getElementById('pinch-photo')?.hidden === true && getComputedStyle(document.getElementById('canvas')).opacity === '1', null, { timeout: 20000 });
  console.log('after skip: photo hidden, canvas visible, stage=', await page.evaluate(() => document.getElementById('gesture-panel').hidden ? 'panel-hidden' : 'panel-visible'));
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'screenshots/pinchtake-scene.png' });
  // 生成特效开关
  const fx1 = await page.evaluate(() => ({ text: document.getElementById('btn-fx').textContent, on: document.getElementById('btn-fx').classList.contains('on') }));
  await page.click('#btn-fx');
  const fx2 = await page.evaluate(() => ({ text: document.getElementById('btn-fx').textContent, on: document.getElementById('btn-fx').classList.contains('on'), ls: localStorage.getItem('splatcard.fx') }));
  await page.click('#btn-fx');
  const fx3 = await page.evaluate(() => ({ text: document.getElementById('btn-fx').textContent, on: document.getElementById('btn-fx').classList.contains('on') }));
  console.log('fx toggle:', JSON.stringify({ fx1, fx2, fx3 }));
  if (!(fx1.on === true && fx2.on === false && fx2.ls === '0' && fx3.on === true)) { failed = true; console.error('fx toggle state mismatch'); }
} catch (err) {
  failed = true;
  console.error('PINCHTAKE E2E FAILED:', err);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
