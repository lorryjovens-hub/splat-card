#!/usr/bin/env node
// 端到端检查：用 vite preview 起站点，无头 Chromium 打开页面，等深度模型跑完，
// 截图、模拟拖拽旋转、验证导出文件。用法：node scripts/e2e.mjs
//
// 注意：无头 Chromium 用 SwiftShader 软件光栅化，WebGL 在高负载下可能丢上下文；
// 以 stat-count / 导出文件 / 控制台错误为准，画面效果请在真实 GPU 浏览器或手机上确认。
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { preview } from 'vite';
import { chromium } from 'playwright';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'screenshots');
const PORT = 4173;
await mkdir(OUT, { recursive: true });

const server = await preview({
  root: ROOT,
  preview: { port: PORT, strictPort: true, host: '127.0.0.1' },
  logLevel: 'silent',
});
const ARGS = ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const logs = [];
let failed = false;

async function waitCard(page, timeout = 240000) {
  await page.waitForFunction(
    () => {
      const cnt = document.getElementById('stat-count')?.textContent || '';
      const ov = document.getElementById('overlay');
      return cnt && cnt !== '0' && ov && ov.hidden;
    },
    null,
    { timeout },
  );
}

async function openPage(browser, context, query) {
  const page = await browser.newPage(context);
  page.on('console', (m) => {
    const line = `[${m.type()}] ${m.text()}`;
    logs.push(line);
    if (m.type() === 'error') console.log(line);
  });
  page.on('pageerror', (e) => {
    logs.push('[pageerror] ' + e.message);
    console.log('[pageerror]', e.message);
  });
  page.on('requestfailed', (r) => console.log('[requestfailed]', r.url(), r.failure()?.errorText));
  await page.goto(`http://127.0.0.1:${PORT}/?${query}`, { waitUntil: 'domcontentloaded' });
  return page;
}

try {
  // ---------- 桌面 ----------
  let browser = await chromium.launch({ args: ARGS });
  let page = await openPage(browser, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, 'quality=fast');
  await waitCard(page);
  console.log('stat-count:', await page.textContent('#stat-count'));
  console.log('info-engine:', await page.textContent('#info-engine'));
  console.log('info-res:', await page.textContent('#info-res'));
  console.log('info-time:', await page.textContent('#info-time'));
  console.log('info-model:', await page.textContent('#info-model'));
  console.log('notice:', (await page.textContent('#notice')).trim());
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(OUT, 'desktop.png') });
  console.log('saved screenshots/desktop.png');

  // 暂停自动旋转后拖拽，降低软件光栅化压力
  await page.click('#btn-auto');
  const box = await page.locator('#canvas').boundingBox();
  if (box) {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 200, cy + 40, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(OUT, 'desktop-rotated.png') });
    console.log('saved screenshots/desktop-rotated.png');
  }

  for (const [btn, name] of [
    ['#btn-ply', 'test.ply'],
    ['#btn-splat', 'test.splat'],
    ['#btn-png', 'test.png'],
  ]) {
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click(btn)]);
    const path = join(OUT, name);
    await download.saveAs(path);
    console.log('download', name, (await stat(path)).size, 'bytes');
  }
  await browser.close();

  // ---------- 手机视口 ----------
  browser = await chromium.launch({ args: ARGS });
  page = await openPage(browser, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 'quality=fast&still=1');
  await waitCard(page);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(OUT, 'mobile.png'), fullPage: true });
  console.log('saved screenshots/mobile.png | mobile stat-count:', await page.textContent('#stat-count'));
  await browser.close();

  const errs = logs.filter((l) => l.startsWith('[error]') || l.startsWith('[pageerror]'));
  console.log('console errors:', errs.length);
  await writeFile(join(OUT, 'console.log'), logs.join('\n'));
} catch (err) {
  failed = true;
  console.error('E2E FAILED:', err);
  await writeFile(join(OUT, 'console.log'), logs.join('\n')).catch(() => {});
} finally {
  await server.httpServer.close();
}
process.exit(failed ? 1 : 0);
