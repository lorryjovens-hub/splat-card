#!/usr/bin/env node
// Mineradio 舞台集成烟测：进入 #/stage → iframe 加载 Mineradio + 桥接面板 → 模拟桥接发图 → 主应用生成 3D → 回传快照到舞台。
import { createServer } from 'vite';
import { chromium } from 'playwright';
const PORT = 4312;
const server = await createServer({ root: process.cwd(), server: { port: PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'silent' });
await server.listen();
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'] });
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.on('pageerror', (e) => console.log('[host pageerror]', e.message.slice(0, 140)));
  await page.goto(`http://127.0.0.1:${PORT}/?fallback=1&still=1&quality=fast#/create`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (document.getElementById('stat-count')?.textContent || '0') !== '0' && document.getElementById('overlay').hidden, null, { timeout: 90000 });
  console.log('host ready:', await page.textContent('#stat-count'));
  await page.evaluate(() => { location.hash = '#/stage'; });
  await page.waitForFunction(() => {
    const f = document.getElementById('stage-frame');
    return f && (f.getAttribute('src') || '').includes('mineradio') && f.contentDocument && f.contentDocument.URL.includes('/mineradio/');
  }, null, { timeout: 30000 });
  console.log('iframe lazy-loaded on entering stage: true');
  const frame = page.frames().find((fr) => fr.url().includes('/mineradio/index.html'));
  if (!frame) throw new Error('mineradio frame missing');
  await frame.waitForSelector('#fx-panel', { state: 'attached', timeout: 30000 });
  await frame.waitForSelector('#splatbridge-panel', { state: 'attached', timeout: 15000 });
  console.log('mineradio frame + bridge panel loaded:', await frame.evaluate(() => ({ title: document.title, panel: !!document.getElementById('splatbridge-panel'), embedded: !!document.querySelector('#fx-panel #splatbridge-panel'), canvas: document.querySelectorAll('canvas').length })));
  // 主应用的 3D 画布是否真的被搬进舞台文档
  await page.waitForTimeout(900);
  const adopted = await frame.evaluate(() => !!document.getElementById('canvas'));
  console.log('3d canvas adopted into Mineradio stage:', adopted);
  if (!adopted) throw new Error('canvas not adopted into stage');
  // 面板控件：时间→夜、氛围→萤火（主应用状态随之改变）
  await frame.evaluate(() => { document.querySelector('#sb-time button[data-t="night"]').click(); document.querySelector('#sb-ambient button[data-a="firefly"]').click(); });
  await page.waitForTimeout(300);
  console.log('host state after panel control:', await page.evaluate(() => ({ time: document.getElementById('time-val').textContent, ambient: document.getElementById('ambient-val').textContent })));
  // 用当前示例图作为 stage 发图
  const img = await page.evaluate(async () => {
    const c = document.getElementById('canvas');
    const t = document.createElement('canvas'); t.width = 160; t.height = 120;
    t.getContext('2d').fillStyle = '#3a4a8a'; t.getContext('2d').fillRect(0, 0, 160, 120);
    return t.toDataURL('image/jpeg', 0.8);
  });
  await page.evaluate((image) => window.postMessage({ source: 'splatcard', type: 'splat-generate', image, title: 'stage test' }, '*'), img);
  await frame.waitForFunction(() => document.getElementById('splatbridge-3d')?.classList.contains('show'), null, { timeout: 30000 });
  const st = await frame.evaluate(() => ({ src: (document.getElementById('splatbridge-3d')?.getAttribute('src') || '').slice(0, 30), bg: !!document.getElementById('splatbridge-bg') }));
  console.log('3d snapshot back in stage:', st);
  await page.click('#btn-stage-exit');
  await page.waitForFunction(() => document.querySelector('[data-view="stage"]')?.hidden === true && document.querySelector('[data-view="create"]')?.hidden === false, null, { timeout: 5000 });
  console.log('exit stage ok; canvas back home:', await page.evaluate(() => !!document.querySelector('.stage #canvas')), '| iframe unloaded:', await page.evaluate(() => (document.getElementById('stage-frame').getAttribute('src') || '') === 'about:blank'));
} catch (err) {
  failed = true;
  console.error('STAGE E2E FAILED:', err);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
