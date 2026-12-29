#!/usr/bin/env node
// 新玩法 UI 烟测：时间/氛围/雪景球/徽章收藏册/短片导出/AR 按钮可见性。
import { createServer } from 'vite';
import { chromium } from 'playwright';
const PORT = 4306;
const server = await createServer({ root: process.cwd(), server: { port: PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'silent' });
await server.listen();
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const problems = [];
const page_errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.on('pageerror', (e) => page_errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('INFO:')) problems.push(m.text().slice(0, 140)); });
  await page.goto(`http://127.0.0.1:${PORT}/?fallback=1&still=1&quality=fast`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (document.getElementById('stat-count')?.textContent || '0') !== '0' && document.getElementById('overlay').hidden, null, { timeout: 90000 });
  const log = (k, v) => console.log(k, JSON.stringify(v));

  // 时间
  await page.click('#seg-time button[data-t="dawn"]');
  log('time dawn:', await page.textContent('#time-val'));
  await page.click('#seg-time button[data-t="night"]');
  log('time night:', await page.textContent('#time-val'));

  // 氛围
  await page.click('#seg-ambient button[data-a="firefly"]');
  await page.waitForTimeout(600);
  log('ambient:', await page.textContent('#ambient-val'));
  await page.screenshot({ path: 'screenshots/ambient-firefly.png' });

  // 雪景球
  await page.click('#seg-globe button[data-g="on"]');
  await page.waitForTimeout(500);
  log('globe:', { val: await page.textContent('#globe-val'), shakeVisible: await page.evaluate(() => !document.getElementById('btn-shake').hidden) });
  await page.screenshot({ path: 'screenshots/snowglobe.png' });
  await page.click('#btn-shake');
  await page.waitForTimeout(300);
  log('shake notice:', (await page.textContent('#notice')).trim());

  // 徽章
  await page.click('#btn-badge');
  await page.waitForTimeout(400);
  log('badge:', { count: await page.textContent('#badge-count'), notice: (await page.textContent('#notice')).trim() });
  await page.click('#btn-badges');
  await page.waitForTimeout(300);
  log('badges modal:', await page.evaluate(() => ({ open: !document.getElementById('badges-modal').hidden, items: document.querySelectorAll('#badges-grid .badge-item').length })));
  await page.screenshot({ path: 'screenshots/badges.png' });
  await page.click('#badges-close');

  // 短片导出（无头 MediaRecorder 可能不支持，记录结果不判失败）
  await page.click('#btn-clip');
  await page.waitForFunction(() => {
    const t = document.getElementById('notice')?.textContent || '';
    return t.includes('已导出短片') || t.includes('短片导出失败') || t.includes('不支持短片导出');
  }, null, { timeout: 25000 }).catch(() => {});
  log('clip notice:', (await page.textContent('#notice')).trim());

  log('ar btn hidden:', await page.evaluate(() => document.getElementById('btn-ar').hidden));
  log('page errors:', page_errors.slice(0, 4));
  log('console errors:', problems.slice(0, 4));
} catch (err) {
  console.error('FEATURES E2E FAILED:', err);
  process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
}
