#!/usr/bin/env node
// v2 端到端：AI 生图 → 3D（stub 图像）、多页路由、社区发布/点赞/评论/重播、世界模型引擎（mock 后端）。
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const DATA = '/tmp/splatcard-comm-e2e';
try { rmSync(DATA, { recursive: true, force: true }); } catch {}
process.env.SHARP_URL = 'http://127.0.0.1:8793';
process.env.COMMUNITY_URL = 'http://127.0.0.1:8794';
process.env.ASSETS_URL = 'http://127.0.0.1:8795';
const sharp = spawn('python3', ['server/sharp_server.py', '--mock', '--port', '8793'], { stdio: 'ignore' });
const comm = spawn('python3', ['server/community_server.py', '--mock-auth', '--port', '8794', '--data-dir', DATA], { stdio: 'ignore' });
const assetsSrv = spawn('python3', ['server/asset_server.py', '--port', '8795', '--data-dir', DATA + '-assets'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUp(url) { for (let i = 0; i < 40; i++) { try { const r = await fetch(url); if (r.ok) return true; } catch {} await sleep(150); } return false; }
const up1 = await waitUp('http://127.0.0.1:8793/api/world/health');
const up2 = await waitUp('http://127.0.0.1:8794/community-api/health');
const up3 = await waitUp('http://127.0.0.1:8795/assets-api/health');
console.log('backends:', { sharp: up1, community: up2 });

const PORT = 4309;
const server = await createServer({ root: process.cwd(), server: { port: PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'silent' });
await server.listen();
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const problems = [];
let failed = false;
const TINY_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==', 'base64');
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('INFO:')) problems.push(m.text().slice(0, 120)); });
  await page.addInitScript(() => {
    try {
      localStorage.setItem('splatcard.laap.session', JSON.stringify({ accessToken: 'mock-access', refreshToken: null, user: { id: 'mock-user', username: '测试用户', laaper_id: 'LAAP-0001-2026' } }));
    } catch {}
  });
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ id: 'mock-user', username: '测试用户', email: 't@laap.cn', laaper_id: 'LAAP-0001-2026', body_count: 1 }) }));
  await page.route('**/image.pollinations.ai/**', (route) => route.fulfill({ status: 200, contentType: 'image/jpeg', body: TINY_JPEG }));
  await page.goto(`http://127.0.0.1:${PORT}/?fallback=1&still=1&quality=fast#/create`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (document.getElementById('stat-count')?.textContent || '0') !== '0' && document.getElementById('overlay').hidden, null, { timeout: 90000 });
  console.log('1 create ready:', await page.textContent('#stat-count'));
  // 本地生成配乐 + 频谱
  await page.click('#btn-music');
  await page.waitForTimeout(700);
  console.log('1b music:', await page.evaluate(() => ({ btn: document.getElementById('btn-music').textContent, status: document.getElementById('music-status').textContent, playing: document.body.classList.contains('playing'), lyrics: document.querySelectorAll('#lyric-lines .lyric-line').length, track: document.getElementById('lyric-track').textContent })));
  await page.click('#btn-music');
  await page.waitForTimeout(300);
  console.log('1c stopped playing:', await page.evaluate(() => document.body.classList.contains('playing')));

  // AI 生图 → 3D
  await page.fill('#ai-prompt', '暮色山谷，萤火，电影感');
  await page.click('#btn-ai-gen');
  await page.waitForFunction(() => (document.getElementById('ai-status')?.textContent || '').includes('已变成 3D 卡片'), null, { timeout: 60000 });
  console.log('2 ai gen:', (await page.textContent('#ai-status')).trim(), '| title:', await page.textContent('#card-title'));

  // 世界模型引擎
  await page.click('#seg-engine button[data-e="world"]');
  await page.waitForFunction(() => (document.getElementById('info-engine')?.textContent || '') === '世界模型' && document.getElementById('overlay').hidden, null, { timeout: 30000 }).catch(() => {});
  console.log('3 world engine:', { engine: await page.textContent('#info-engine'), count: await page.textContent('#stat-count') });
  // 引擎：Meshy 网格（mock GLB → 采样成高斯）
  await page.click('#seg-engine button[data-e="meshy"]');
  await page.waitForFunction(() => (document.getElementById('info-engine')?.textContent || '').includes('Meshy'), null, { timeout: 30000 });
  console.log('3b meshy engine:', { engine: await page.textContent('#info-engine'), count: await page.textContent('#info-count'), groups: await page.locator('details.pg').count(), glbBtn: await page.evaluate(() => !document.getElementById('btn-glb')?.hidden) });
  // 引擎：Seed3D（统一 Job 接口 mock）
  await page.click('#seg-engine button[data-e="seed3d"]');
  await page.waitForFunction(() => (document.getElementById('info-engine')?.textContent || '').includes('Seed3D'), null, { timeout: 30000 });
  console.log('3c seed3d engine:', { engine: await page.textContent('#info-engine'), count: await page.textContent('#info-count') });
  // 分享卡片（舞台快照 → 海报 PNG）
  await page.click('#btn-share');
  await page.waitForFunction(() => (document.getElementById('share-status')?.textContent || '').includes('已就绪'), null, { timeout: 30000 });
  console.log('3d share:', await page.evaluate(() => ({ status: document.getElementById('share-status').textContent, img: (document.getElementById('share-preview').src || '').slice(0, 14), modal: !document.getElementById('share-modal').hidden })));
  await page.click('#share-close');
  // 发布分享页 → /w/:id 页面（重新打开分享弹窗）
  await page.click('#btn-share');
  await page.waitForFunction(() => (document.getElementById('share-status')?.textContent || '').includes('已就绪'), null, { timeout: 30000 });
  await page.click('#share-publish');
  await page.waitForFunction(() => (document.getElementById('share-link-note')?.textContent || '').includes('#/w/'), null, { timeout: 20000 });
  console.log('3e share published:', (await page.textContent('#share-link-note')).slice(0, 60));
  const shareHash = await page.evaluate(() => (document.getElementById('share-link-note').textContent.match(/#\/w\/[a-f0-9]+/) || [''])[0]);
  await page.evaluate((h) => { location.hash = h; }, shareHash);
  await page.waitForFunction(() => document.querySelector('[data-view="work"]')?.hidden === false && (document.getElementById('work-poster')?.getAttribute('src') || '').includes('/assets-api/files/'), null, { timeout: 15000 });
  console.log('3f work page:', { title: await page.textContent('#work-title'), poster: (await page.getAttribute('#work-poster', 'src') || '').slice(0, 40) });
  await page.click('#work-back');
  await page.waitForFunction(() => location.hash === '#/create' && document.querySelector('[data-view="create"]')?.hidden === false, null, { timeout: 10000 });
  await page.click('#seg-engine button[data-e="browser"]');
  await page.waitForTimeout(800);
  await page.click('#seg-engine button[data-e="browser"]');
  await page.waitForTimeout(600);

  // 社区
  await page.click('.side-nav a[data-nav="community"]');
  await page.waitForFunction(() => (document.getElementById('comm-status')?.textContent || '').includes('已连接'), null, { timeout: 15000 });
  console.log('4 community:', (await page.textContent('#comm-status')).trim(), '| note:', (await page.textContent('#comm-publish-note')).trim());
  await page.fill('#comm-title', 'AI 卡片测试');
  await page.fill('#comm-desc', '来自端到端测试');
  await page.click('#btn-comm-publish');
  await page.waitForFunction(() => document.querySelectorAll('.comm-card').length >= 1, null, { timeout: 15000 });
  console.log('5 published cards:', await page.locator('.comm-card').count(), '| title:', await page.textContent('.comm-card-title'));
  await page.click('.comm-like');
  await page.waitForFunction(() => (document.querySelector('.comm-like')?.textContent || '').includes('1'), null, { timeout: 8000 });
  console.log('6 liked:', (await page.textContent('.comm-like')).trim());
  await page.locator('.comm-card-actions button', { hasText: '评论' }).first().click();
  await page.waitForFunction(() => document.getElementById('comm-detail')?.hidden === false, null, { timeout: 8000 });
  await page.fill('#comm-comment-input', '好看！');
  await page.click('#comm-comment-send');
  await page.waitForFunction(() => (document.getElementById('comm-comments')?.textContent || '').includes('好看'), null, { timeout: 8000 });
  console.log('7 comment ok:', (await page.textContent('#comm-comments')).trim().slice(0, 40));
  await page.click('#comm-detail-close');
  await page.locator('.comm-card-actions button', { hasText: '重播 3D' }).first().click();
  await page.waitForFunction(() => location.hash === '#/create' && document.querySelector('[data-view="create"]')?.hidden === false && document.getElementById('overlay').hidden, null, { timeout: 30000 });
  console.log('8 replay -> create:', await page.textContent('#card-title'), await page.textContent('#stat-count'));
  // 带配乐的作品重播会进入播放态（歌词舞台），先退出再导航
  await page.waitForTimeout(700);
  const replayPlaying = await page.evaluate(() => document.body.classList.contains('playing'));
  console.log('8b replay playing:', replayPlaying);
  if (replayPlaying) {
    await page.evaluate(() => document.getElementById('btn-music').click());
    await page.waitForTimeout(400);
  }

  // 设置 / 我的
  await page.click('.side-nav a[data-nav="settings"]');
  await page.waitForFunction(() => document.querySelector('[data-view="settings"]')?.hidden === false);
  console.log('9 settings:', { ig: await page.textContent('#ig-val'), world: await page.textContent('#world-val'), meshy: await page.textContent('#meshy-val'), seed3d: await page.textContent('#seed3d-val'), comm: await page.textContent('#comm-cfg-val'), tbGroups: await page.locator('.tb-group').count() });
  await page.click('.side-nav a[data-nav="me"]');
  await page.waitForFunction(() => document.querySelector('[data-view="me"]')?.hidden === false);
  console.log('10 me:', (await page.textContent('#me-account-body')).trim().slice(0, 60), '| badges:', await page.textContent('#me-badges-count'));
  await page.screenshot({ path: 'screenshots/v2-me.png' });

  // 3D 歌单架
  await page.click('.side-nav a[data-nav="shelf"]');
  await page.waitForFunction(() => document.querySelector('[data-view="shelf"]')?.hidden === false && document.querySelectorAll('.shelf-item').length >= 4, null, { timeout: 15000 });
  console.log('12 shelf:', await page.evaluate(() => ({ items: document.querySelectorAll('.shelf-item').length, title: document.getElementById('shelf-title').textContent })));
  await page.click('#btn-shelf-play');
  await page.waitForFunction(() => document.body.classList.contains('playing') && document.querySelector('[data-view="create"]')?.hidden === false, null, { timeout: 15000 });
  console.log('13 shelf play -> lyric stage:', await page.evaluate(() => ({ playing: document.body.classList.contains('playing'), lines: document.querySelectorAll('#lyric-lines .lyric-line').length })));
  await page.evaluate(() => document.getElementById('btn-music').click());
  await page.waitForTimeout(300);

  // 手机底栏
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const mobile = await page.evaluate(() => ({ nav: getComputedStyle(document.querySelector(".bottomnav")).display, sidebar: getComputedStyle(document.querySelector('.sidebar')).display }));
  console.log('11 mobile nav:', mobile);
  if (!(mobile.nav === 'flex' && mobile.sidebar === 'none')) { failed = true; console.error('mobile nav check failed'); }
  const errs = problems.filter((p) => !p.includes('webgl context lost'));
  console.log('page problems:', errs.slice(0, 5));
} catch (err) {
  failed = true;
  console.error('V2 E2E FAILED:', err);
  console.log('problems:', problems.slice(0, 8));
} finally {
  await browser.close();
  await server.close();
  sharp.kill('SIGTERM');
  comm.kill('SIGTERM');
  assetsSrv.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
