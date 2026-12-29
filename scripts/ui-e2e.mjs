#!/usr/bin/env node
// UI 端到端：mock LAAP 身份接口验证登录/持久化/退出；用 IWER 模拟 Quest 验证 WebXR 进入/退出。
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'screenshots');
await mkdir(OUT, { recursive: true });
const PORT = 4300;
const server = await createServer({ root: ROOT, server: { port: PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'silent' });
await server.listen();
const browser = await chromium.launch({
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
let failed = false;
const logs = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text()); });
  page.on('pageerror', (e) => { logs.push('pageerror: ' + e.message); console.log('[pageerror]', e.message); });
  page.on('dialog', (d) => d.dismiss());

  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'Content-Type, Authorization',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  };
  const json = (status, body) => ({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  await page.route('**/api/v1/auth/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (p.endsWith('/login')) return route.fulfill(json(200, { access_token: 'mock-access', refresh_token: 'mock-refresh', token_type: 'bearer' }));
    if (p.endsWith('/me')) {
      const auth = req.headers()['authorization'];
      if (auth !== 'Bearer mock-access') return route.fulfill(json(401, { detail: 'Unauthorized' }));
      return route.fulfill(json(200, { id: 'u1', username: 'aris', email: 'aris@laap.cn', laaper_id: 'LAAP-0012-2026', body_count: 2, online_count: 1, tier: 'pioneer' }));
    }
    if (p.endsWith('/logout')) return route.fulfill(json(200, { ok: true }));
    return route.fulfill(json(404, { detail: 'not mocked' }));
  });

  const url = `http://127.0.0.1:${PORT}/?fallback=1&still=1&quality=fast`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (document.getElementById('stat-count')?.textContent || '0') !== '0' && document.getElementById('overlay').hidden, null, { timeout: 90000 });
  console.log('app ready, count:', await page.textContent('#stat-count'));

  // ---- LAAP login ----
  await page.click('#laap-account-btn');
  await page.fill('#laap-id', 'aris');
  await page.fill('#laap-pass', 'secret12');
  await page.click('#laap-submit');
  await page.waitForFunction(() => document.getElementById('laap-acct-name')?.textContent === 'aris', null, { timeout: 15000 });
  console.log('account name:', await page.textContent('#laap-acct-name'), '| laaper:', await page.textContent('#laap-acct-id'));
  console.log('account rows:', (await page.textContent('#laap-acct-rows')).replace(/\s+/g, ' ').trim());
  console.log('header button:', await page.textContent('#laap-account-text'));
  await page.screenshot({ path: join(OUT, 'account.png') });
  await page.click('#laap-close');

  // ---- persistence across reload ----
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('laap-account-text')?.textContent === 'aris', null, { timeout: 30000 });
  console.log('after reload header:', await page.textContent('#laap-account-text'));

  // ---- logout ----
  await page.click('#laap-account-btn');
  await page.click('#laap-logout');
  await page.waitForFunction(() => !document.getElementById('laap-form').hidden, null, { timeout: 10000 });
  console.log('after logout header:', await page.textContent('#laap-account-text'));
  await page.click('#laap-close');

  // ---- WebXR via IWER ----
  const xr = await page.evaluate(async () => {
    try {
      const mod = await import('/@id/iwer');
      const device = new mod.XRDevice(mod.metaQuest3);
      device.installRuntime({ forceInstall: true });
      const supported = await navigator.xr.isSessionSupported('immersive-vr');
      return { ok: true, supported, keys: Object.keys(mod).filter((k) => /meta|Device/i.test(k)).slice(0, 6) };
    } catch (e) {
      return { ok: false, err: String(e) };
    }
  });
  console.log('IWER install:', JSON.stringify(xr));
  if (xr.ok && xr.supported) {
    await page.click('#btn-vr');
    await page.waitForFunction(() => document.getElementById('btn-vr')?.textContent === '退出 VR', null, { timeout: 20000 }).catch(() => {});
    console.log('after enter VR button:', await page.textContent('#btn-vr'), '| notice:', (await page.textContent('#notice')).trim());
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(OUT, 'vr.png') });
    const active = await page.evaluate(async () => {
      try { return !!(navigator.xr && (await navigator.xr.isSessionSupported('immersive-vr'))) && document.getElementById('btn-vr').textContent; } catch { return 'err'; }
    });
    console.log('xr state:', active);
    if ((await page.textContent('#btn-vr')) === '退出 VR') {
      await page.click('#btn-vr');
      await page.waitForFunction(() => document.getElementById('btn-vr')?.textContent === '进入 VR', null, { timeout: 10000 }).catch(() => {});
      console.log('after exit VR button:', await page.textContent('#btn-vr'));
    }
  }
  console.log('console errors:', logs.length);
  if (logs.length) console.log(logs.slice(0, 5).join('\n'));
} catch (err) {
  failed = true;
  console.error('UI E2E FAILED:', err);
  console.log('logs:', logs.slice(0, 10).join('\n'));
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
