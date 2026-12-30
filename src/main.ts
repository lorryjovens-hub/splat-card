import './style.css';
import { DepthClient, type DepthProgress } from './depth';
import { makeDemoImage } from './demo';
import { downloadBlob, encodePly, encodeSplat } from './export';
import {
  type Gaussians,
  buildFromDepth,
  fallbackDepth,
  normalizeDepth,
} from './gaussian';
import { detectSharp, runSharp } from './sharp';
import { identityBase, laapLogin, laapLogout, restoreSession, type LaapSession } from './laap-auth';
import { HandController } from './gesture';
import { createPinchFx, stageRectOf } from './pinchtake';
import { SplatViewer, type TimeOfDay } from './viewer';
import { loadImageGen, saveImageGen, generateImage, IMAGE_PROVIDER_LABELS, type ImageGenSettings } from './imagegen';
import { detectWorld, runWorld } from './world';
import { detectMeshy, runMeshy, meshToGaussians, loadMeshyConfig, saveMeshyConfig, detectSeed3d, runSeed3dJob, detectSeedworld, runSeedworld } from './meshy';
import { assetFileUrl, assetsBase, createAsset, deleteAsset, getAsset } from './assets';
import { MeshViewer } from './meshview';
import {
  addComment, assetUrl, communityBase, communityHealth, createPost, deletePost,
  listComments, listPosts, setCommunityBase, toggleLike,
  type CommunityComment, type CommunityPost,
} from './community';
import { AmbientLayer, AMBIENT_LABELS, type AmbientMode } from './ambient';
import { SnowGlobe } from './snowglobe';
import { loadBadges, saveBadge, deleteBadge, type Badge } from './badges';
import { MusicEngine, MUSIC_LABELS, MUSIC_STYLES, type MusicStyle } from './music';
import { SpectrumRing } from './visualizer';
import { generateLyrics, lyricTotal, type LyricLine } from './lyrics';
import { Shelf3D, type ShelfItem } from './shelf';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

interface Quality {
  label: string;
  maxSide: number;
  stride: number;
}
const QUALITIES: Record<string, Quality> = {
  fast: { label: '快速', maxSide: 512, stride: 2 },
  standard: { label: '标准', maxSide: 768, stride: 2 },
  fine: { label: '精细', maxSide: 1024, stride: 2 },
};

type Engine = 'browser' | 'sharp' | 'world' | 'meshy' | 'seed3d';

const IS_MOBILE = navigator.maxTouchPoints > 0 || /Android|iPhone|iPad/i.test(navigator.userAgent);
const baseUrl = new URL(import.meta.env.BASE_URL, window.location.href).href;

const canvas = $<HTMLCanvasElement>('canvas');
const stage = $('stage');
const overlay = $('overlay');
const overlayTitle = $('overlay-title');
const overlaySub = $('overlay-sub');
const overlayBar = $('overlay-bar');
const overlayFill = $('overlay-fill');
const noticeEl = $('notice');
const fileInput = $<HTMLInputElement>('file-input');
const pinchFx = createPinchFx($<HTMLCanvasElement>('pinch-fx'));
const ambient = new AmbientLayer($<HTMLCanvasElement>('ambient-canvas'));
const globe = new SnowGlobe($<HTMLCanvasElement>('globe-canvas'));
const ambientCanvas = $<HTMLCanvasElement>('ambient-canvas');
const globeCanvas = $<HTMLCanvasElement>('globe-canvas');
const TIME_ORDER: TimeOfDay[] = ['dawn', 'noon', 'night'];
const TIME_LABELS: Record<TimeOfDay, string> = { dawn: '晨光', noon: '日光', night: '夜色' };
const TODAY_LABEL: Record<TimeOfDay, string> = { dawn: '晨', noon: '午', night: '夜' };
const music = new MusicEngine();
let musicStyle: MusicStyle = 'calm';
let musicPlaying = false;

const params = new URLSearchParams(window.location.search);
let viewer!: SplatViewer;

const qParam = params.get('quality');
let qualityKey: string = qParam && QUALITIES[qParam] ? qParam : IS_MOBILE ? 'fast' : 'standard';
let engine: Engine = params.get('engine') === 'sharp' ? 'sharp' : params.get('engine') === 'world' ? 'world' : 'browser';
let sharpOk = false;
let worldOk = false;
let meshyOk = false;
let meshyMock = false;
let meshyMode: 'proxy' | 'custom' | 'direct' | 'none' = 'none';
let seed3dOk = false;
let seed3dMock = false;
let seedWorldOk = false;
let seedWorldMock = false;
let worldModeHint = false;
let lastMeshGlb: Uint8Array | null = null;
let depthScale = 0.32;
let autoOn = !params.has('still');
const forceFallback = params.has('fallback');
let lastFile: Blob | null = null;
let lastName = 'splatcard';
let current: Gaussians | null = null;
let currentDepth: { imageData: ImageData; depth: Float32Array; stride: number } | null = null;
let depthClient: DepthClient | null = null;
let token = 0;
let rebuildTimer = 0;
let laapSession: LaapSession | null = null;
let handController: HandController | null = null;

// PinchDrop 玩法状态：scene（正常 3D）/ photo（照片）/ collecting（捏起粒子）/ collected（颜色已捏起，等张开手掌）
type PinchStage = 'scene' | 'photo' | 'collecting' | 'collected';
let pinchStage: PinchStage = 'scene';
let photoUrl: string | null = null;
let pendingReveal = false;
let fxOn = (() => {
  try { return localStorage.getItem('splatcard.fx') !== '0'; } catch { return true; }
})();

function fmtCount(n: number): string {
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e4) return (n / 1e4).toFixed(1) + ' 万';
  return String(n);
}

function fmtMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function showOverlay(title: string, sub = '', progress: number | null = null): void {
  overlay.hidden = false;
  overlayTitle.textContent = title;
  overlaySub.textContent = sub;
  if (progress == null) {
    overlayBar.hidden = true;
  } else {
    overlayBar.hidden = false;
    overlayFill.style.width = `${Math.max(0, Math.min(100, progress))}%`;
  }
}

function hideOverlay(): void {
  overlay.hidden = true;
}

function showNotice(text: string | null): void {
  if (!text) {
    noticeEl.hidden = true;
    return;
  }
  noticeEl.textContent = text;
  noticeEl.hidden = false;
}

function nextFrame(): Promise<void> {
  return new Promise((r) => requestAnimationFrame(() => r()));
}

function setTitle(name: string): void {
  $('card-title').textContent = name || 'SplatCard';
}

function updateInfo(count: number, w: number, h: number, engineLabel: string, ms: number): void {
  $('stat-count').textContent = fmtCount(count);
  $('stat-res').textContent = `${w}×${h}`;
  $('info-count').textContent = fmtCount(count);
  $('info-res').textContent = `${w}×${h}`;
  $('info-engine').textContent = engineLabel;
  $('info-time').textContent = fmtMs(ms);
  $('info-model').textContent =
    engineLabel === 'SHARP 后端'
      ? 'apple/ml-sharp'
      : engineLabel === '轻量兜底'
        ? '轻量兜底（无模型）'
        : 'Depth Anything V2 S';
  $('engine-pill-text').textContent = engineLabel === 'SHARP 后端' ? 'SHARP 后端' : '浏览器深度';
}

function updateQualityUI(): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>('#seg-quality button')) {
    b.classList.toggle('on', b.dataset.q === qualityKey);
  }
}

function updateEngineUI(): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>('#seg-mode button')) {
  b.addEventListener('click', () => {
    const m = b.dataset.m;
    let next: Engine = engine;
    if (m === 'card') {
      next = 'browser';
    } else if (m === 'model') {
      if (seed3dOk) next = 'seed3d';
      else if (meshyOk) next = 'meshy';
      else {
        showNotice('生成高质量真模型需要 Seed3D 或 Meshy：请启动 server/sharp_server.py（--mock 或配置 Key），或在「设置 → Meshy」填后端/API Key。暂用高斯卡片引擎。');
        next = 'browser';
      }
    } else if (m === 'world') {
      worldModeHint = true;
      if (seedWorldOk) {
        next = 'world';
        updateEngineUI();
        const card = document.getElementById('control-world');
        card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        ($<HTMLTextAreaElement>('world-prompt')).focus();
        showNotice('已切到「生成世界」= SeedWorld 4D：写一句描述后点「生成 4D 世界」（生成的是 4D 视频，不是高斯卡片）');
        return;
      }
      if (worldOk) next = 'world';
      else {
        showNotice('生成世界需要 SeedWorld（火山方舟 SEEDWORLD_API_KEY）或旧世界模型后端：启动 server/sharp_server.py 并配置后可用（--mock 可试链路）。');
        next = 'browser';
      }
    }
    if (m === 'card' || m === 'model') worldModeHint = false;
    if (next === engine) { updateEngineUI(); return; }
    engine = next;
    updateEngineUI();
    if (lastFile) void processBlob(lastFile, lastName);
  });
}

for (const b of document.querySelectorAll<HTMLButtonElement>('#seg-engine button')) {
    b.classList.toggle('on', b.dataset.e === engine);
  }
  $('engine-pill-text').textContent = engine === 'sharp' ? 'SHARP 后端' : engine === 'world' ? '世界模型' : engine === 'meshy' ? 'Meshy 网格' : engine === 'seed3d' ? 'Seed3D 网格' : '浏览器深度';
  const mode = worldModeHint || engine === 'world' ? 'world' : engine === 'seed3d' || engine === 'meshy' ? 'model' : 'card';
  for (const mb of document.querySelectorAll<HTMLButtonElement>('#seg-mode button')) mb.classList.toggle('on', mb.dataset.m === mode);
}

function onDepthProgress(p: DepthProgress, myToken: number): void {
  if (myToken !== token) return;
  if (p.type === 'model-progress') {
    const file = p.file || '';
    const pct = typeof p.progress === 'number' ? p.progress : null;
    if (file.includes('.onnx')) {
      showOverlay('正在加载深度模型…', pct != null ? `权重 ${Math.round(pct)}% · 仅首次` : '权重加载中 · 仅首次', pct ?? null);
    } else if (p.status === 'initiate') {
      showOverlay('正在加载深度模型…', file, 0);
    } else if (p.status === 'done') {
      showOverlay('正在估计深度…', 'Depth Anything V2 Small · WASM', null);
    }
  } else if (p.type === 'status' && p.stage === 'infer') {
    showOverlay('正在估计深度…', 'Depth Anything V2 Small · WASM', null);
  }
}

async function processBlob(file: Blob, name: string): Promise<void> {
  const my = ++token;
  lastFile = file;
  lastName = name.replace(/\.[^.]+$/, '') || 'splatcard';
  setTitle(lastName);
  showNotice(null);
  if (photoUrl) {
    URL.revokeObjectURL(photoUrl);
    photoUrl = null;
  }

  try {
    showOverlay('读取图片…');
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(file));
    if (my !== token) {
      bmp.close?.();
      return;
    }

    const q = QUALITIES[qualityKey];
    const scale = Math.min(1, q.maxSide / Math.max(bmp.width, bmp.height));
    const W = Math.max(2, Math.round(bmp.width * scale));
    const H = Math.max(2, Math.round(bmp.height * scale));
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx2d = c.getContext('2d', { willReadFrequently: true })!;
    ctx2d.drawImage(bmp, 0, 0, W, H);
    bmp.close?.();
    const imageData = ctx2d.getImageData(0, 0, W, H);
    const dataUrl = c.toDataURL('image/jpeg', 0.92);
    const t0 = performance.now();

    let g: Gaussians;
    let engineLabel: string;

    if (engine === 'sharp' && sharpOk) {
      showOverlay('SHARP 正在前馈推理…', '百万级高斯 · 由后端 GPU 生成');
      await nextFrame();
      g = await runSharp(file, `${lastName}.jpg`, baseUrl);
      if (my !== token) return;
      engineLabel = 'SHARP 后端';
      currentDepth = null;
    } else if (engine === 'world' && worldOk) {
      showOverlay('世界模型正在重建 3D…', '由后端生成 3DGS（WorldMirror / SHARP / 自配命令）');
      await nextFrame();
      g = await runWorld(file, baseUrl);
      if (my !== token) return;
      engineLabel = '世界模型';
      currentDepth = null;
    } else if (engine === 'meshy' && meshyOk) {
      showOverlay('Meshy 正在生成 3D 模型…', meshyMock ? 'mock 模式：验证 图→GLB→高斯 链路' : '图生 3D 网格（带贴图 GLB），通常几十秒');
      await nextFrame();
      const res = await runMeshy(file, baseUrl);
      if (my !== token) return;
      lastMeshGlb = res.glb;
      const glbBtn = document.getElementById('btn-glb');
      if (glbBtn) glbBtn.hidden = false;
      const mvBtn = document.getElementById('btn-mesh-view');
      if (mvBtn) mvBtn.hidden = false;
      showOverlay('把网格采样成高斯…', '三角网格 → 18,000 个高斯点（保留模型纹理）');
      await nextFrame();
      g = await meshToGaussians(res.glb, 18000);
      if (my !== token) return;
      engineLabel = res.mock ? 'Meshy 网格（mock）' : 'Meshy 网格';
      currentDepth = null;
    } else if (engine === 'seed3d' && seed3dOk) {
      showOverlay('Seed3D 正在生成 3D 模型…', seed3dMock ? 'mock 模式：验证 统一 Job → Seed3D → 高斯 链路' : '字节 Seed3D 1.0：单图生成带纹理 3D 网格（异步任务）');
      await nextFrame();
      const res = await runSeed3dJob(file, baseUrl, (p) => {
        if (p.status === 'running' || p.status === 'queued') {
          const pct = Math.max(1, Math.round((p.progress || 0.1) * 100));
          showOverlay('Seed3D 正在生成 3D 模型…', `${p.stage || '处理中'} · ${pct}%`, pct);
        }
      });
      if (my !== token) return;
      lastMeshGlb = res.glb;
      const glbBtn = document.getElementById('btn-glb');
      if (glbBtn) glbBtn.hidden = false;
      const mvBtn = document.getElementById('btn-mesh-view');
      if (mvBtn) mvBtn.hidden = false;
      showOverlay('把网格采样成高斯…', '三角网格 → 18,000 个高斯点（保留模型纹理）');
      await nextFrame();
      g = await meshToGaussians(res.glb, 18000);
      if (my !== token) return;
      engineLabel = res.mock ? 'Seed3D 网格（mock）' : 'Seed3D 网格';
      currentDepth = null;
    } else {
      showOverlay('正在估计深度…', '首次需要加载约 27MB 的深度模型', 0);
      if (!depthClient) depthClient = new DepthClient(baseUrl);
      let raw: Float32Array;
      let usedFallback = false;
      try {
        if (forceFallback) throw new Error('已通过 ?fallback=1 强制使用轻量深度');
        raw = await depthClient.run(dataUrl, W, H, (p) => onDepthProgress(p, my));
      } catch (err) {
        console.warn('[splat-card] 深度模型不可用，切换兜底深度：', err);
        usedFallback = true;
        raw = fallbackDepth(imageData.data, W, H);
        showNotice(`深度模型不可用（${(err as Error).message}），已切换为轻量兜底深度。`);
      }
      if (my !== token) return;
      const depth = usedFallback ? raw : normalizeDepth(raw);
      showOverlay('正在生成 3D 高斯…', `${W}×${H} · 采样步长 ${q.stride}`);
      await nextFrame();
      if (my !== token) return;
      g = buildFromDepth(imageData.data, W, H, depth, { stride: q.stride, depthScale });
      engineLabel = usedFallback ? '轻量兜底' : '浏览器深度';
      currentDepth = { imageData, depth, stride: q.stride };
    }

    current = g;
    viewer.setGaussians(g);
    updateInfo(g.count, W, H, engineLabel, performance.now() - t0);
    hideOverlay();
    onImageReady();
  } catch (err) {
    if (my !== token) return;
    hideOverlay();
    showNotice(`生成失败：${(err as Error).message}`);
  }
}

function rebuildDepth(): void {
  if (!currentDepth || !current) return;
  const { imageData, depth, stride } = currentDepth;
  current = buildFromDepth(imageData.data, imageData.width, imageData.height, depth, {
    stride,
    depthScale,
  });
  viewer.setGaussians(current);
  $('stat-count').textContent = fmtCount(current.count);
  $('info-count').textContent = fmtCount(current.count);
}

function scheduleRebuild(): void {
  window.clearTimeout(rebuildTimer);
  rebuildTimer = window.setTimeout(rebuildDepth, 60);
}

function setAuto(on: boolean): void {
  autoOn = on;
  viewer.setAutoRotate(on);
  const btn = $<HTMLButtonElement>('btn-auto');
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.textContent = on ? '自动旋转' : '自动旋转 · 关';
}

// ---------- wiring ----------
$('btn-upload').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  fileInput.value = '';
  if (f) void processBlob(f, f.name || 'image');
});

$('btn-sample').addEventListener('click', () => {
  showcaseIdx = (showcaseIdx + 1) % SHOWCASE.length;
  void loadShowcase(showcaseIdx);
});

$('btn-auto').addEventListener('click', () => setAuto(!autoOn));
$('btn-reset').addEventListener('click', () => viewer.resetView());

$('btn-ply').addEventListener('click', () => {
  if (!current) return;
  downloadBlob(new Blob([encodePly(current) as unknown as BlobPart], { type: 'application/octet-stream' }), `${lastName}-splat.ply`);
});
$('btn-splat').addEventListener('click', () => {
  if (!current) return;
  downloadBlob(new Blob([encodeSplat(current) as unknown as BlobPart], { type: 'application/octet-stream' }), `${lastName}.splat`);
});
$('btn-png').addEventListener('click', async () => {
  const blob = await viewer.captureBlob();
  if (blob) downloadBlob(blob, `${lastName}-card.png`);
});
let meshViewer: MeshViewer | null = null;
$('btn-mesh-view').addEventListener('click', () => {
  if (!lastMeshGlb) return;
  const modal = document.getElementById('mesh-modal');
  if (modal) modal.hidden = false;
  const canvas = document.getElementById('mesh-canvas') as HTMLCanvasElement | null;
  if (!canvas) return;
  if (!meshViewer) meshViewer = new MeshViewer(canvas);
  void meshViewer.open(lastMeshGlb, baseUrl).catch((err) => { showNotice('模型查看失败：' + (err as Error).message); });
});
$('mesh-close').addEventListener('click', () => { const m = document.getElementById('mesh-modal'); if (m) m.hidden = true; });
$('mesh-backdrop').addEventListener('click', () => { const m = document.getElementById('mesh-modal'); if (m) m.hidden = true; });
$('btn-glb').addEventListener('click', () => {
  if (!lastMeshGlb) return;
  downloadBlob(new Blob([lastMeshGlb as unknown as BlobPart], { type: 'model/gltf-binary' }), `${lastName}.glb`);
});

const depthRange = $<HTMLInputElement>('range-depth');
depthRange.addEventListener('input', () => {
  depthScale = parseFloat(depthRange.value);
  $('depth-val').textContent = depthScale.toFixed(2);
  scheduleRebuild();
});

for (const b of document.querySelectorAll<HTMLButtonElement>('#seg-quality button')) {
  b.addEventListener('click', () => {
    if (!b.dataset.q || b.dataset.q === qualityKey) return;
    qualityKey = b.dataset.q;
    updateQualityUI();
    if (lastFile) void processBlob(lastFile, lastName);
  });
}

for (const b of document.querySelectorAll<HTMLButtonElement>('#seg-engine button')) {
  b.addEventListener('click', () => {
    if (b.disabled || !b.dataset.e || b.dataset.e === engine) return;
    if (b.dataset.e === 'meshy' && !meshyOk) return;
    if (b.dataset.e === 'seed3d' && !seed3dOk) return;
    engine = b.dataset.e as Engine;
    updateEngineUI();
    if (lastFile) void processBlob(lastFile, lastName);
  });
}

// drag & drop
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  stage.classList.add('dragover');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) stage.classList.remove('dragover');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('dragover');
  const f = e.dataTransfer?.files?.[0];
  if (f && f.type.startsWith('image/')) void processBlob(f, f.name || 'image');
});

window.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items || [];
  for (const it of items) {
    if (it.type.startsWith('image/')) {
      const f = it.getAsFile();
      if (f) {
        void processBlob(f, f.name || 'pasted-image');
        break;
      }
    }
  }
});

// ---------- LAAP account ----------
function renderAccountButton(): void {
  if (document.getElementById('me-account-body')) renderMe();
  const text = $('laap-account-text');
  const btn = $('laap-account-btn');
  const user = laapSession?.user;
  if (user?.username) {
    text.textContent = user.username;
    btn.classList.add('on');
  } else if (laapSession) {
    text.textContent = 'LAAP 已登录';
    btn.classList.add('on');
  } else {
    text.textContent = '登录';
    btn.classList.remove('on');
  }
  btn.title = laapSession ? 'LAAP 账号' : '使用 LAAP 账号登录';
}

function setLaapError(msg: string | null): void {
  const el = $('laap-error');
  if (!msg) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.hidden = false;
}

function openLaapModal(): void {
  $('laap-modal').hidden = false;
  const logged = !!laapSession;
  $('laap-form').hidden = logged;
  $('laap-account').hidden = !logged;
  setLaapError(null);
  if (logged) {
    const u = laapSession?.user || {};
    $('laap-modal-title').textContent = 'LAAP 账号';
    $('laap-modal-sub').textContent = '来自 laap.cn 统一身份';
    $('laap-acct-name').textContent = typeof u.username === 'string' ? u.username : 'LAAPer';
    $('laap-acct-id').textContent = u.laaper_id ? String(u.laaper_id) : u.id ? `ID ${String(u.id)}` : '';
    const rows: Array<[string, string]> = [];
    if (u.email) rows.push(['邮箱', String(u.email)]);
    if (u.laaper_id) rows.push(['LAAPer', String(u.laaper_id)]);
    if (typeof u.body_count === 'number') {
      rows.push(['身体', `${u.body_count} 具${typeof u.online_count === 'number' ? `（${u.online_count} 在线）` : ''}`]);
    }
    if (u.tier) rows.push(['等级', String(u.tier)]);
    const box = $('laap-acct-rows');
    box.innerHTML = '';
    for (const [k, v] of rows) {
      const row = document.createElement('div');
      row.className = 'row';
      const ks = document.createElement('span');
      ks.textContent = k;
      const vb = document.createElement('b');
      vb.textContent = v;
      row.append(ks, vb);
      box.appendChild(row);
    }
  } else {
    $('laap-modal-title').textContent = '登录 LAAP';
    $('laap-modal-sub').textContent = '使用 laap.cn 统一身份登录，登录后显示你的 LAAPer 身份';
    $('laap-id').focus();
  }
}

function closeLaapModal(): void {
  $('laap-modal').hidden = true;
}

function wireLaap(): void {
  $('laap-account-btn').addEventListener('click', openLaapModal);
  $('laap-close').addEventListener('click', closeLaapModal);
  $('laap-backdrop').addEventListener('click', closeLaapModal);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeLaapModal();
  });
  $('laap-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $<HTMLInputElement>('laap-id').value;
    const pass = $<HTMLInputElement>('laap-pass').value;
    const btn = $<HTMLButtonElement>('laap-submit');
    setLaapError(null);
    btn.disabled = true;
    btn.textContent = '登录中…';
    try {
      laapSession = await laapLogin(id, pass, identityBase());
      $<HTMLInputElement>('laap-pass').value = '';
      renderAccountButton();
      openLaapModal();
    } catch (err) {
      setLaapError((err as Error).message);
    } finally {
      btn.disabled = false;
      btn.textContent = '登录';
    }
  });
  $('laap-logout').addEventListener('click', async () => {
    await laapLogout(laapSession, identityBase());
    laapSession = null;
    renderAccountButton();
    openLaapModal();
  });
}

async function restoreLaap(): Promise<void> {
  try {
    laapSession = await restoreSession(identityBase());
  } catch {
    laapSession = null;
  }
  renderAccountButton();
}

// ---------- WebXR ----------
async function setupVR(): Promise<void> {
  const btn = $<HTMLButtonElement>('btn-vr');
  viewer.onXRChange((active) => {
    btn.classList.toggle('on', active);
    btn.textContent = active ? '退出 VR' : '进入 VR';
    const ar = $<HTMLButtonElement>('btn-ar');
    if (ar) {
      ar.classList.toggle('on', active);
      ar.textContent = active ? '退出 AR' : 'AR 放桌面';
    }
  });
  btn.addEventListener('click', async () => {
    if (viewer.xrActive) {
      await viewer.exitVR();
      return;
    }
    try {
      showNotice(null);
      if (!(await SplatViewer.isVRSupported())) {
        showNotice('当前浏览器不支持 WebXR VR 会话。请用头显自带浏览器（PICO Browser / Meta Quest Browser）打开本站，再点「进入 VR」。');
        return;
      }
      await viewer.enterVR();
    } catch (err) {
      showNotice(`进入 VR 失败：${(err as Error).message}`);
    }
  });
}

async function setupAR(): Promise<void> {
  const btn = $<HTMLButtonElement>('btn-ar');
  if (!(await SplatViewer.isARSupported())) return;
  btn.hidden = false;
  viewer.onARStatus((text) => showNotice(text));
  btn.addEventListener('click', async () => {
    if (viewer.xrActive) {
      await viewer.exitVR();
      return;
    }
    try {
      showNotice(null);
      await viewer.enterAR();
    } catch (err) {
      showNotice(`进入 AR 失败：${(err as Error).message}`);
    }
  });
}

// ---------- 一图三时 / 氛围粒子 / 雪景球 / 徽章 / 短片导出 ----------
let ambientMode: AmbientMode = 'off';
let globeOn = false;
let timeOfDay: TimeOfDay = 'noon';
let badges: Badge[] = [];

function setTimeOfDay(mode: TimeOfDay): void {
  timeOfDay = mode;
  viewer.setTimeOfDay(mode);
  const seg = $('seg-time');
  seg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.classList.toggle('on', b.dataset.t === mode));
  $('time-val').textContent = { dawn: '晨', noon: '午', night: '夜' }[mode];
  try { localStorage.setItem('splatcard.time', mode); } catch {}
}

function cycleTime(dir: 1 | -1): void {
  const i = TIME_ORDER.indexOf(timeOfDay);
  setTimeOfDay(TIME_ORDER[(i + dir + TIME_ORDER.length) % TIME_ORDER.length]);
}

function setAmbient(mode: AmbientMode): void {
  ambientMode = mode;
  ambient.setMode(mode);
  const seg = $('seg-ambient');
  seg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.classList.toggle('on', b.dataset.a === mode));
  $('ambient-val').textContent = AMBIENT_LABELS[mode];
  try { localStorage.setItem('splatcard.ambient', mode); } catch {}
}

function setGlobeOn(on: boolean): void {
  globeOn = on;
  globe.setEnabled(on);
  const seg = $('seg-globe');
  seg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.classList.toggle('on', (b.dataset.g === 'on') === on));
  $('globe-val').textContent = on ? '开' : '关';
  $('btn-shake').hidden = !on;
  try { localStorage.setItem('splatcard.globe', on ? '1' : '0'); } catch {}
}

function updateBadgeUI(): void {
  $('badge-count').textContent = `${badges.length} 枚`;
  if (!$('badges-modal').hidden) renderBadges();
}

function renderBadges(): void {
  const grid = $('badges-grid');
  grid.innerHTML = '';
  if (!badges.length) {
    const d = document.createElement('div');
    d.className = 'badge-empty';
    d.textContent = '还没有徽章：生成一张卡片后点「收成徽章」，或用双手张开向中间合拢。';
    grid.appendChild(d);
    return;
  }
  for (const b of badges) {
    const item = document.createElement('div');
    item.className = 'badge-item';
    const img = document.createElement('img');
    img.src = b.thumb;
    img.alt = b.title;
    img.loading = 'lazy';
    const title = document.createElement('div');
    title.className = 'badge-title';
    title.textContent = `${b.title} · ${new Date(b.createdAt).toLocaleDateString()}`;
    const del = document.createElement('button');
    del.className = 'badge-del';
    del.type = 'button';
    del.textContent = '×';
    del.title = '删除';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteBadge(b.id);
      badges = loadBadges();
      updateBadgeUI();
      renderBadges();
    });
    item.addEventListener('click', () => void loadBadge(b));
    item.append(img, title, del);
    grid.appendChild(item);
  }
}

function openBadges(): void {
  badges = loadBadges();
  renderBadges();
  $('badges-modal').hidden = false;
}

async function loadBadge(b: Badge): Promise<void> {
  $('badges-modal').hidden = true;
  try {
    const res = await fetch(b.dataUrl);
    const blob = await res.blob();
    await processBlob(blob, `${b.title}.jpg`);
  } catch (err) {
    showNotice(`重播失败：${(err as Error).message}`);
  }
}

async function makeBadge(): Promise<void> {
  if (!lastFile) return;
  try {
    const bmp = await createImageBitmap(lastFile).catch(() => null);
    if (!bmp) {
      showNotice('收成徽章失败：图片无法读取');
      return;
    }
    const sc = Math.min(1, 768 / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * sc));
    const h = Math.max(1, Math.round(bmp.height * sc));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const dataUrl = c.toDataURL('image/jpeg', 0.82);
    const ts = Math.min(1, 220 / Math.max(w, h));
    const tc = document.createElement('canvas');
    tc.width = Math.max(1, Math.round(w * ts));
    tc.height = Math.max(1, Math.round(h * ts));
    tc.getContext('2d')!.drawImage(c, 0, 0, tc.width, tc.height);
    const thumb = tc.toDataURL('image/jpeg', 0.7);
    saveBadge({ title: lastName, thumb, dataUrl, depthScale, quality: qualityKey });
    badges = loadBadges();
    updateBadgeUI();
    showNotice(`已收成徽章「${lastName}」· 收藏册 ${badges.length} 枚`);
  } catch (err) {
    showNotice(`收成徽章失败：${(err as Error).message}`);
  }
}

async function exportClip(seconds = 4): Promise<void> {
  if (typeof MediaRecorder === 'undefined' || !('captureStream' in HTMLCanvasElement.prototype)) {
    showNotice('当前浏览器不支持短片导出（需要 MediaRecorder + canvas.captureStream）');
    return;
  }
  if (viewer.xrActive) {
    showNotice('请先退出 VR/AR 再导出短片');
    return;
  }
  const stageEl = $('stage');
  const sr = stageEl.getBoundingClientRect();
  const scale = 720 / Math.max(canvas.width, canvas.height);
  const W = Math.max(2, Math.round(canvas.width * scale));
  const H = Math.max(2, Math.round(canvas.height * scale));
  const comp = document.createElement('canvas');
  comp.width = W;
  comp.height = H;
  const ctx = comp.getContext('2d')!;
  const stream = comp.captureStream(30);
  const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const mime = types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 6_000_000 } : undefined);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  const done = new Promise<Blob>((resolve) => {
    rec.onstop = () => resolve(new Blob(chunks, { type: mime || 'video/webm' }));
  });
  const wasAuto = autoOn;
  if (!wasAuto) setAuto(true);
  showNotice(`录制 ${seconds} 秒循环短片…（保持页面在前台）`);
  rec.start(200);
  const glRect = canvas.getBoundingClientRect();
  const t0 = performance.now();
  await new Promise<void>((resolve) => {
    const draw = () => {
      ctx.fillStyle = '#05060a';
      ctx.fillRect(0, 0, W, H);
      // GL 画布（按它在舞台里的位置缩放）
      const gx = ((glRect.left - sr.left) / Math.max(1, sr.width)) * W;
      const gy = ((glRect.top - sr.top) / Math.max(1, sr.height)) * H;
      const gw = (glRect.width / Math.max(1, sr.width)) * W;
      const gh = (glRect.height / Math.max(1, sr.height)) * H;
      ctx.drawImage(canvas, gx, gy, gw, gh);
      ctx.drawImage(ambientCanvas, 0, 0, W, H);
      ctx.drawImage(globeCanvas, 0, 0, W, H);
      if (performance.now() - t0 < seconds * 1000) requestAnimationFrame(draw);
      else resolve();
    };
    requestAnimationFrame(draw);
  });
  rec.stop();
  const blob = await done;
  if (!wasAuto) setAuto(false);
  if (blob.size < 1000) {
    showNotice('短片导出失败：录制结果为空');
    return;
  }
  downloadBlob(blob, `${lastName}-splatcard.webm`);
  showNotice(`已导出短片（${(blob.size / 1024 / 1024).toFixed(1)} MB · ${seconds}s WebM）`);
}

// ---------- 生成成功的粒子聚合/消散特效 ----------
function updateFxUI(): void {
  const b = $<HTMLButtonElement>('btn-fx');
  if (!b) return;
  b.classList.toggle('on', fxOn);
  b.setAttribute('aria-pressed', String(fxOn));
  b.textContent = fxOn ? '粒子聚合消散 · 开' : '粒子聚合消散 · 关';
  $('fx-val').textContent = fxOn ? '开' : '关';
}

function playSuccessFx(): void {
  if (!fxOn) return;
  const stageEl = $('stage');
  let source: HTMLCanvasElement | null = null;
  let aspect = 4 / 3;
  if (currentDepth) {
    const { imageData } = currentDepth;
    aspect = imageData.width / imageData.height;
    source = document.createElement('canvas');
    source.width = imageData.width;
    source.height = imageData.height;
    source.getContext('2d')?.putImageData(imageData, 0, 0);
  }
  void pinchFx.bloom({ stage: stageEl, source, aspect }).catch(() => {});
}

// ---------- PinchDrop 玩法：照片 → 捏起颜色 → 张手展开 3D ----------
function photoObjectUrl(): string {
  if (!lastFile) return '';
  if (!photoUrl) photoUrl = URL.createObjectURL(lastFile);
  return photoUrl;
}

function setPhotoTip(text: string): void {
  $('pinch-photo-tip').textContent = text;
}

function enterPhotoState(): void {
  if (!lastFile) return;
  pinchStage = 'photo';
  pendingReveal = false;
  const el = $('pinch-photo');
  const img = $<HTMLImageElement>('pinch-photo-img');
  img.src = photoObjectUrl();
  el.hidden = false;
  el.classList.remove('collecting');
  setPhotoTip('捏一下照片，把颜色捏起来');
  canvas.style.transition = 'none';
  canvas.style.opacity = '0';
}

function revealScene(instant = false): void {
  pinchStage = 'scene';
  pendingReveal = false;
  pinchFx.clear();
  const el = $('pinch-photo');
  el.hidden = true;
  el.classList.remove('collecting');
  if (instant) {
    canvas.style.transition = 'none';
    canvas.style.opacity = '1';
  } else {
    canvas.style.transition = 'opacity .55s ease';
    canvas.style.opacity = '1';
    viewer.playUnfold(900);
    playSuccessFx();
  }
}

function startCollect(nx: number, ny: number): void {
  if (pinchStage !== 'photo') return;
  pinchStage = 'collecting';
  const stageEl = $('stage');
  const sr = stageEl.getBoundingClientRect();
  const origin = { x: nx * sr.width, y: ny * sr.height };
  const img = $<HTMLImageElement>('pinch-photo-img');
  const el = $('pinch-photo');
  el.classList.add('collecting');
  setPhotoTip('正在捏起颜色…');
  const rect = stageRectOf(img, stageEl);
  // 真·点云捏取：如果高斯已生成，粒子从真实高斯点云的屏幕位置/颜色出发
  const pts = viewer.sampleGaussians(1500);
  void pinchFx.play({ stage: stageEl, img, rect, origin, points: pts.length ? pts : undefined }).then(() => {
    if (pinchStage !== 'collecting') return;
    pinchStage = 'collected';
    el.hidden = true;
    setPhotoTip('颜色已捏起 · 张开手掌展开 3D 场景');
    if (pendingReveal) revealScene();
  });
}

function onImageReady(): void {
  if (handController?.active) {
    enterPhotoState();
  } else {
    pinchStage = 'scene';
    $('pinch-photo').hidden = true;
    canvas.style.transition = 'none';
    canvas.style.opacity = '1';
    playSuccessFx();
  }
}

// ---------- 隔空手势（MediaPipe Hand Landmarker） ----------
async function toggleGesture(): Promise<void> {
  const btn = $<HTMLButtonElement>('btn-gesture');
  const panel = $('gesture-panel');
  const status = $('gesture-status');
  if (handController?.active) {
    handController.stop();
    btn.classList.remove('on');
    btn.textContent = '隔空手势';
    panel.hidden = true;
    if (pinchStage !== 'scene') revealScene(true);
    return;
  }
  panel.hidden = false;
  status.textContent = '正在启动摄像头…';
  try {
    if (!handController) {
      handController = new HandController({
        baseUrl,
        video: $<HTMLVideoElement>('gesture-video'),
        canvas: $<HTMLCanvasElement>('gesture-canvas'),
        events: {
          onPinchStart: (x, y) => {
            if (pinchStage === 'photo') startCollect(x, y);
          },
          onMove: (dx, dy) => {
            if (pinchStage === 'scene') viewer.orbitBy(dx * 320, dy * 320);
          },
          onZoom: (factor) => {
            if (pinchStage === 'scene') viewer.zoomBy(factor);
          },
          onToggleAuto: () => {
            if (pinchStage === 'scene') {
              setAuto(!autoOn);
            } else if (pinchStage === 'collected') {
              revealScene();
            } else if (pinchStage === 'collecting') {
              pendingReveal = true;
            }
          },
          onSwipe: (dir) => {
            if (pinchStage === 'scene') cycleTime(dir === 'left' ? 1 : -1);
          },
          onGather: () => {
            if (pinchStage === 'scene') void makeBadge();
          },
          onReset: () => {
            if (pinchStage === 'scene') {
              viewer.resetView();
              if (globeOn) globe.shake(1);
            }
          },
          onStatus: ({ hands, gesture, fps }) => {
            let text: string;
            if (gesture.startsWith('手势模型加载失败') || gesture.startsWith('正在加载')) {
              text = gesture;
            } else if (pinchStage === 'photo') {
              text = hands > 0 ? '把手放到照片前 · 捏合抓取颜色' : '举起手，捏住照片';
            } else if (pinchStage === 'collecting') {
              text = '正在捏起颜色…';
            } else if (pinchStage === 'collected') {
              text = '颜色已捏起 · 张开手掌展开 3D';
            } else {
              text = hands > 0 ? `${gesture} · ${fps.toFixed(0)}fps` : '举起手试试';
            }
            status.textContent = text;
            if (gesture.startsWith('手势模型加载失败')) {
              showNotice(`隔空手势不可用：${gesture.replace('手势模型加载失败：', '')}`);
              btn.classList.remove('on');
              btn.textContent = '隔空手势';
              panel.hidden = true;
              if (pinchStage !== 'scene') revealScene(true);
            }
          },
        },
      });
    }
    await handController.start();
    btn.classList.add('on');
    btn.textContent = '关闭手势';
    if (current) enterPhotoState();
    status.textContent = '举起手，捏住照片';
  } catch (err) {
    panel.hidden = true;
    btn.classList.remove('on');
    btn.textContent = '隔空手势';
    showNotice(`无法开启隔空手势：${(err as Error).message}`);
    handController?.stop();
  }
}

// ---------- 多视图路由（#/create #/community #/me #/settings） ----------
type ViewName = 'home' | 'create' | 'community' | 'shelf' | 'library' | 'stage' | 'work' | 'me' | 'settings';

function renderMe(): void {
  const body = document.getElementById('me-account-body');
  if (!body) return;
  const u = laapSession?.user;
  if (u) {
    body.textContent = `${u.username ?? '—'}${u.laaper_id ? ' · ' + u.laaper_id : ''}${u.email ? ' · ' + u.email : ''} · 身体 ${u.body_count ?? 0} 具`;
    $('me-login-btn').textContent = '账号管理';
  } else {
    body.textContent = '未登录 · 登录后可发布社区作品、显示 LAAPer 身份';
    $('me-login-btn').textContent = '登录 LAAP';
  }
  badges = loadBadges();
  $('me-badges-count').textContent = `${badges.length} 枚`;
  const grid = $('me-badges-grid');
  grid.innerHTML = '';
  if (!badges.length) {
    const d = document.createElement('div');
    d.className = 'badge-empty';
    d.textContent = '还没有徽章，去创作页收一枚吧';
    grid.appendChild(d);
    return;
  }
  for (const b of badges) {
    const item = document.createElement('div');
    item.className = 'badge-item';
    const img = document.createElement('img');
    img.src = b.thumb;
    img.alt = b.title;
    const tt = document.createElement('div');
    tt.className = 'badge-title';
    tt.textContent = b.title;
    item.append(img, tt);
    item.addEventListener('click', () => void loadBadge(b));
    grid.appendChild(item);
  }
}

let pendingView: ViewName | null = null;
function showView(v: ViewName): void {
  if (pendingView === v) pendingView = null;
  // 舞台是覆盖层：底层保留创作页可见，保证 3D 画布有尺寸可截图
  const keepCreate = v === 'stage';
  for (const sec of document.querySelectorAll<HTMLElement>('[data-view]')) {
    const k = sec.dataset.view;
    if (k === 'stage') sec.hidden = !keepCreate;
    else sec.hidden = keepCreate ? k !== 'create' : k !== v;
  }
  for (const a of document.querySelectorAll<HTMLElement>('[data-nav]')) a.classList.toggle('on', a.dataset.nav === v);
  if (v === 'stage') {
    prepareStageFrame();
    const f = document.getElementById('stage-frame') as HTMLIFrameElement | null;
    const loaded = !!f && (f.getAttribute('src') || '').includes('mineradio') && !!f.contentDocument && f.contentDocument.URL.includes('/mineradio/');
    const loading = document.getElementById('stage-loading');
    if (loading) loading.hidden = loaded;
    if (loaded) {
      adoptCanvasIntoStage();
      void sendStageState();
    }
    let tries = 0;
    const t = window.setInterval(() => {
      if (adoptCanvasIntoStage() || ++tries > 120) window.clearInterval(t);
    }, 150);
  } else {
    // 离开舞台只搬回画布，不再销毁 iframe：第二次进入秒开（首次加载后可复用）
    releaseCanvasFromStage();
  }
  if (v !== 'create') window.scrollTo({ top: 0 });
  if (v === 'community') void loadCommunity();
  if (v === 'shelf') void renderShelf();
  if (v === 'me') renderMe();
  if (v === 'settings') void loadJobs();
  if (v === 'work') void renderWork(currentWorkId);
  if (v === 'library') void loadLibrary();
  if (v === 'create') void startDemoIfNeeded();
  if (v === 'home') void loadHomeFlow();
  if (v === 'settings') syncSettingsUI();
}

function router(): void {
  const h = location.hash.replace(/^#\/?/, '');
  const isWork = h.startsWith('w/');
  currentWorkId = isWork ? h.slice(2).split('/')[0] : '';
  const v: ViewName = isWork
    ? 'work'
    : h === 'community'
      ? 'community'
      : h === 'shelf'
        ? 'shelf'
        : h === 'library'
          ? 'library'
        : h === 'stage'
          ? 'stage'
          : h === 'me'
            ? 'me'
            : h === 'settings'
              ? 'settings'
              : h === '' || h === 'home'
                ? 'home'
                : 'create';
  showView(v);
}

// ---------- AI 生图 → 3D ----------
let imageGen: ImageGenSettings = loadImageGen();
let lastPrompt = '';
let aiBusy = false;

async function loadJobs(): Promise<void> {
  const box = document.getElementById('jobs-list');
  const val = document.getElementById('jobs-val');
  if (!box) return;
  try {
    const r = await fetch(new URL('api/jobs?limit=10', baseUrl), { signal: AbortSignal.timeout(2500) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = (await r.json()) as {
      jobs?: { id: string; engine: string; status: string; stage?: string; durationMs?: number }[];
    };
    const jobs = j.jobs || [];
    if (val) val.textContent = jobs.length ? `最近 ${jobs.length} 条` : '暂无';
    box.innerHTML = jobs.length
      ? jobs
          .map((k) => {
            const live = k.status === 'running' || k.status === 'queued';
            return `<div class="job-row"><span class="job-st ${k.status}">${k.status}</span> · ${k.engine} · ${k.stage || ''}${k.durationMs ? ` · ${(k.durationMs / 1000).toFixed(1)}s` : ''} <code>${k.id.slice(0, 6)}</code>${live ? ` <button class="btn job-cancel" data-id="${k.id}" type="button">取消</button>` : ''}</div>`;
          })
          .join('')
      : '<div class="control-note">还没有任务</div>';
  } catch {
    if (val) val.textContent = '后端未连接';
    box.innerHTML = '<div class="control-note">后端未连接（/api/jobs）—— 启动 server/sharp_server.py 后可见</div>';
  }
}

function syncSettingsUI(): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>('#seg-ig-provider button')) {
    b.classList.toggle('on', b.dataset.p === imageGen.provider);
  }
  const ep = document.getElementById('ig-endpoint') as HTMLInputElement | null;
  const md = document.getElementById('ig-model') as HTMLInputElement | null;
  const ky = document.getElementById('ig-key') as HTMLInputElement | null;
  if (ep) ep.value = imageGen.endpoint;
  if (md) md.value = imageGen.model;
  if (ky) ky.value = imageGen.apiKey;
  $('ig-val').textContent = IMAGE_PROVIDER_LABELS[imageGen.provider];
  $('ig-mode').textContent = IMAGE_PROVIDER_LABELS[imageGen.provider];
  const cb = document.getElementById('comm-base') as HTMLInputElement | null;
  if (cb) cb.value = (() => { try { return localStorage.getItem('splatcard.community') || ''; } catch { return ''; } })();
  const mc = loadMeshyConfig();
  const mb = document.getElementById('meshy-base') as HTMLInputElement | null;
  const mk = document.getElementById('meshy-key') as HTMLInputElement | null;
  if (mb) mb.value = mc.base;
  if (mk) mk.value = mc.key;
  $('comm-cfg-val').textContent = communityBase();
}

async function aiGenerate(): Promise<void> {
  if (aiBusy) return;
  const prompt = $<HTMLTextAreaElement>('ai-prompt').value.trim();
  if (!prompt) {
    showNotice('先写一句画面描述');
    return;
  }
  const aspect = document.querySelector<HTMLButtonElement>('#seg-aspect button.on')?.dataset.a || '4:3';
  aiBusy = true;
  const btn = $<HTMLButtonElement>('btn-ai-gen');
  btn.disabled = true;
  btn.textContent = 'AI 作画中…';
  $('ai-status').textContent = '正在生成图片…';
  try {
    const { blob, provider } = await generateImage(prompt, aspect, imageGen);
    lastPrompt = prompt;
    const title = prompt.slice(0, 24).replace(/[\\/:*?"<>|]/g, ' ').trim() || 'ai-card';
    $('ai-status').textContent = provider === 'pollinations' ? '已生成（Pollinations 免费）· 正在转 3D' : '已生成 · 正在转 3D';
    await processBlob(blob, title);
    $('ai-status').textContent = '已变成 3D 卡片，可继续捏/转/发布';
  } catch (err) {
    $('ai-status').textContent = (err as Error).message;
    showNotice(`AI 生图失败：${(err as Error).message}`);
  } finally {
    aiBusy = false;
    btn.disabled = false;
    btn.textContent = 'AI 生成并变 3D';
  }
}

// ---------- 社区 ----------
let communitySort: 'new' | 'hot' = 'new';
let communityPosts: CommunityPost[] = [];
let communityDetail: CommunityPost | null = null;
let communityComments: CommunityComment[] = [];
let communityOk = false;

function commToken(): string | null {
  return laapSession?.accessToken ?? null;
}

async function currentImageDataUrls(): Promise<{ image: string; thumb: string } | null> {
  if (!lastFile) return null;
  const bmp = await createImageBitmap(lastFile).catch(() => null);
  if (!bmp) return null;
  const sc = Math.min(1, 768 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * sc));
  const h = Math.max(1, Math.round(bmp.height * sc));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  const ts = Math.min(1, 320 / Math.max(w, h));
  const tc = document.createElement('canvas');
  tc.width = Math.max(1, Math.round(w * ts));
  tc.height = Math.max(1, Math.round(h * ts));
  tc.getContext('2d')!.drawImage(c, 0, 0, tc.width, tc.height);
  return { image: c.toDataURL('image/jpeg', 0.82), thumb: tc.toDataURL('image/jpeg', 0.7) };
}

let commQuery = '';
let commHits: Set<string> | null = null;

const indexedPosts = new Set<string>();
function autoIndexCommunityPosts(): void {
  for (const p of communityPosts) {
    const key = String(p.id);
    if (indexedPosts.has(key)) continue;
    indexedPosts.add(key);
    void fetch('/vector-api/upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: `post:${key}`, text: `${p.title} ${p.description || ''} ${p.prompt || ''}`, meta: { type: 'post', id: key, title: p.title } }),
    }).catch(() => indexedPosts.delete(key));
  }
}

function renderCommunityFeed(): void {
  autoIndexCommunityPosts();
  const feed = $('comm-feed');
  feed.innerHTML = '';
  if (!communityPosts.length) {
    const d = document.createElement('div');
    d.className = 'badge-empty';
    d.textContent = communityOk ? '还没有作品，来发布第一张吧。' : '社区后端未连接（本地开发先启动 server/community_server.py）。';
    feed.appendChild(d);
    return;
  }
  const base = communityBase();
  const q = commQuery.trim().toLowerCase();
  const list = q
    ? communityPosts.filter((p) => {
        if (commHits) return commHits.has(String(p.id));
        return `${p.title} ${p.description || ''} ${p.prompt || ''}`.toLowerCase().includes(q);
      })
    : communityPosts;
  for (const post of list) {
    const card = document.createElement('article');
    card.className = 'comm-card comm-clickable';
    card.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      void openPostDetail(post);
    });
    const img = document.createElement('img');
    img.src = assetUrl(post.thumb_url || post.image_url, base);
    img.alt = post.title;
    img.loading = 'lazy';
    const body = document.createElement('div');
    body.className = 'comm-card-body';
    const title = document.createElement('div');
    title.className = 'comm-card-title';
    title.textContent = post.title;
    const by = document.createElement('div');
    by.className = 'comm-card-by';
    by.textContent = `${post.author.name}${post.author.laaper_id ? ' · ' + post.author.laaper_id : ''} · ${new Date(post.created_at).toLocaleDateString()}`;
    const actions = document.createElement('div');
    actions.className = 'comm-card-actions';
    const like = document.createElement('button');
    like.type = 'button';
    like.className = 'btn comm-like' + (post.liked ? ' on' : '');
    like.textContent = `♥ ${post.likes}`;
    like.addEventListener('click', () => void likePost(post));
    const cmt = document.createElement('button');
    cmt.type = 'button';
    cmt.className = 'btn';
    cmt.textContent = `评论 ${post.comments}`;
    cmt.addEventListener('click', () => void openPostDetail(post));
    const replay = document.createElement('button');
    replay.type = 'button';
    replay.className = 'btn';
    replay.textContent = '重播 3D';
    replay.addEventListener('click', () => void replayPost(post));
    actions.append(like, cmt, replay);
    if (post.mine) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn';
      del.textContent = '删除';
      del.addEventListener('click', () => void removePost(post));
      actions.append(del);
    }
    const mm = post.meta?.music as { style?: string } | undefined;
    if (mm?.style && (MUSIC_STYLES as string[]).includes(mm.style)) {
      const mt = document.createElement('div');
      mt.className = 'comm-card-by';
      mt.textContent = `♫ 配乐 · ${MUSIC_LABELS[mm.style as MusicStyle]}`;
      body.append(title, by, mt, actions);
    } else {
      body.append(title, by, actions);
    }
    card.append(img, body);
    feed.appendChild(card);
  }
}

async function loadCommunity(): Promise<void> {
  const base = communityBase();
  const status = $('comm-status');
  if (!status) return;
  status.textContent = '加载中…';
  $('comm-backend-note').textContent = `后端：${base}`;
  try {
    const h = await communityHealth(base);
    communityOk = true;
    status.textContent = `已连接社区（${h.posts ?? 0} 件作品${h.mockAuth ? ' · 体验模式' : ''}）`;
  } catch (err) {
    communityOk = false;
    status.textContent = `社区后端未连接：${(err as Error).message}`;
  }
  try {
    communityPosts = await listPosts(base, communitySort, commToken());
    if (communityOk) status.textContent = `已连接社区 · ${communityPosts.length} 件作品`;
  } catch (err) {
    communityPosts = [];
    if (communityOk) status.textContent = `加载失败：${(err as Error).message}`;
  }
  renderCommunityFeed();
  const note = $('comm-publish-note');
  if (note) {
    note.textContent = laapSession ? `将以 ${laapSession.user?.username ?? 'LAAP 用户'} 发布创作页的当前卡片` : '发布需要先登录 LAAP 账号（右上角「登录」）';
  }
}

async function likePost(post: CommunityPost): Promise<void> {
  const token = commToken();
  if (!token) {
    showNotice('登录 LAAP 账号后才能点赞');
    openLaapModal();
    return;
  }
  try {
    const r = await toggleLike(communityBase(), token, post.id);
    post.likes = r.likes;
    post.liked = r.liked;
    renderCommunityFeed();
    if (communityDetail?.id === post.id) {
      communityDetail.liked = r.liked;
      communityDetail.likes = r.likes;
      renderDetailMeta();
    }
  } catch (err) {
    showNotice((err as Error).message);
  }
}

async function publishToCommunity(): Promise<void> {
  const token = commToken();
  if (!token) {
    showNotice('发布作品需要先登录 LAAP 账号');
    openLaapModal();
    return;
  }
  if (!lastFile || !current) {
    showNotice('先在创作页生成一张卡片');
    return;
  }
  const images = await currentImageDataUrls();
  if (!images) {
    showNotice('读取当前图片失败');
    return;
  }
  const title = ($<HTMLInputElement>('comm-title').value || lastName).trim().slice(0, 60);
  const desc = $<HTMLTextAreaElement>('comm-desc').value.trim();
  try {
    await createPost(communityBase(), token, {
      title,
      description: desc,
      prompt: lastPrompt,
      image: images.image,
      thumb: images.thumb,
      meta: { engine, count: current.count, timeOfDay, ambient: ambientMode, depthScale, quality: qualityKey, music: { style: musicStyle } },
    });
    $<HTMLInputElement>('comm-title').value = '';
    $<HTMLTextAreaElement>('comm-desc').value = '';
    showNotice('已发布到社区');
    await loadCommunity();
  } catch (err) {
    showNotice(`发布失败：${(err as Error).message}`);
  }
}

function renderDetailMeta(): void {
  const body = $('comm-detail-body');
  const post = communityDetail;
  if (!body || !post) return;
  const base = communityBase();
  const img = document.createElement('img');
  img.src = assetUrl(post.image_url, base);
  img.alt = post.title;
  const meta = document.createElement('div');
  meta.className = 'comm-detail-meta';
  const h = document.createElement('h3');
  h.textContent = post.title;
  h.style.margin = '0';
  const by = document.createElement('div');
  by.className = 'comm-card-by';
  by.textContent = `${post.author.name}${post.author.laaper_id ? ' · ' + post.author.laaper_id : ''} · ${new Date(post.created_at).toLocaleString()}`;
  const desc = document.createElement('div');
  desc.textContent = post.description || '';
  const prompt = document.createElement('div');
  prompt.className = 'comm-card-by';
  prompt.textContent = post.prompt ? `提示词：${post.prompt}` : '';
  const acts = document.createElement('div');
  acts.className = 'comm-card-actions';
  const like = document.createElement('button');
  like.type = 'button';
  like.className = 'btn comm-like' + (post.liked ? ' on' : '');
  like.textContent = `♥ ${post.likes}`;
  like.addEventListener('click', () => void likePost(post));
  const replay = document.createElement('button');
  replay.type = 'button';
  replay.className = 'btn primary';
  replay.textContent = '重播这个 3D';
  replay.addEventListener('click', () => void replayPost(post));
  acts.append(like, replay);
  meta.append(h, by, desc, prompt, acts);
  body.replaceChildren(img, meta);
}

function renderComments(): void {
  const list = $('comm-comments');
  list.innerHTML = '';
  if (!communityComments.length) {
    const d = document.createElement('div');
    d.className = 'comm-card-by';
    d.textContent = '还没有评论，来说第一句。';
    list.appendChild(d);
    return;
  }
  for (const c of communityComments) {
    const div = document.createElement('div');
    div.className = 'comm-comment';
    const b = document.createElement('b');
    b.textContent = c.author.name;
    const t = document.createElement('span');
    t.textContent = c.text;
    div.append(b, t);
    list.appendChild(div);
  }
}

async function openPostDetail(post: CommunityPost): Promise<void> {
  communityDetail = post;
  $('comm-detail').hidden = false;
  renderDetailMeta();
  communityComments = [];
  renderComments();
  try {
    communityComments = await listComments(communityBase(), post.id, commToken());
    renderComments();
  } catch (err) {
    showNotice(`评论加载失败：${(err as Error).message}`);
  }
}

async function sendComment(): Promise<void> {
  const token = commToken();
  if (!token) {
    showNotice('登录 LAAP 账号后才能评论');
    openLaapModal();
    return;
  }
  if (!communityDetail) return;
  const input = $<HTMLInputElement>('comm-comment-input');
  const text = input.value.trim();
  if (!text) return;
  try {
    const c = await addComment(communityBase(), token, communityDetail.id, text);
    communityComments.push(c);
    input.value = '';
    communityDetail.comments++;
    renderComments();
  } catch (err) {
    showNotice(`评论失败：${(err as Error).message}`);
  }
}

async function removePost(post: CommunityPost): Promise<void> {
  const token = commToken();
  if (!token) return;
  try {
    await deletePost(communityBase(), token, post.id);
    showNotice('已删除作品');
    await loadCommunity();
  } catch (err) {
    showNotice(`删除失败：${(err as Error).message}`);
  }
}

async function replayPost(post: CommunityPost): Promise<void> {
  try {
    const res = await fetch(assetUrl(post.image_url, communityBase()));
    if (!res.ok) throw new Error(`图片下载失败 HTTP ${res.status}`);
    const blob = await res.blob();
    $('comm-detail').hidden = true;
    communityDetail = null;
    location.hash = '#/create';
    showView('create');
    const m = post.meta || {};
    const td = m.timeOfDay as string | undefined;
    if (td === 'dawn' || td === 'noon' || td === 'night') setTimeOfDay(td);
    const am = m.ambient as AmbientMode | undefined;
    if (am && AMBIENT_LABELS[am]) setAmbient(am);
    lastPrompt = post.prompt || '';
    await processBlob(blob, `${post.title}.jpg`);
    const mm = m.music as { style?: string } | undefined;
    if (mm?.style && (MUSIC_STYLES as string[]).includes(mm.style)) {
      void startMusicPreset(mm.style as MusicStyle, post.title);
    }
  } catch (err) {
    showNotice(`重播失败：${(err as Error).message}`);
  }
}

// ---------- 本地生成配乐 + 环形频谱 ----------
function syncMusicUI(): void {
  const b = document.getElementById('btn-music') as HTMLButtonElement | null;
  if (b) b.textContent = musicPlaying ? '❚❚ 配乐' : '▶ 配乐';
  const seg = document.getElementById('seg-music');
  if (seg) seg.querySelectorAll<HTMLButtonElement>('button').forEach((x) => x.classList.toggle('on', x.dataset.m === musicStyle));
  const st = document.getElementById('music-status');
  if (st) st.textContent = musicPlaying ? `本地生成配乐 · ${MUSIC_LABELS[musicStyle]}` : `本地生成配乐 · ${MUSIC_LABELS[musicStyle]}`;
}

async function toggleMusic(): Promise<void> {
  if (music.isPlaying) {
    music.stop();
    musicPlaying = false;
    stopLyricStage();
    syncMusicUI();
    return;
  }
  try {
    await music.start(musicStyle, `${lastName}${lastPrompt ? '|' + lastPrompt : ''}`);
    musicPlaying = true;
    startLyricStage();
  } catch (err) {
    musicPlaying = false;
    showNotice(`配乐不可用：${(err as Error).message}`);
  }
  syncMusicUI();
}

async function startMusicPreset(style: MusicStyle, seed?: string): Promise<void> {
  musicStyle = style;
  try {
    await music.start(style, seed ?? `${lastName}${lastPrompt ? '|' + lastPrompt : ''}`);
    musicPlaying = true;
    startLyricStage();
  } catch {
    musicPlaying = false;
  }
  syncMusicUI();
}

// ---------- 歌词舞台（播放态全屏沉浸） ----------
let lyricLines: LyricLine[] = [];
let lyricDom: HTMLElement[][] = [];
let lyricRaf = 0;
let lyricT0 = 0;
let lyricCur = -1;
let lyricTotalDur = 0;

function startLyricStage(): void {
  const title = lastName || 'SplatCard';
  lyricLines = generateLyrics(title, lastPrompt, musicStyle);
  lyricTotalDur = lyricTotal(lyricLines) || 40;
  const box = $('lyric-lines');
  box.innerHTML = '';
  lyricDom = [];
  for (const ln of lyricLines) {
    const d = document.createElement('div');
    d.className = 'lyric-line';
    const spans: HTMLElement[] = [];
    for (const ch of Array.from(ln.text)) {
      const sp = document.createElement('span');
      sp.className = 'ch';
      sp.textContent = ch;
      d.appendChild(sp);
      spans.push(sp);
    }
    box.appendChild(d);
    lyricDom.push(spans);
  }
  $('lyric-track').textContent = title;
  $('lyric-meta').textContent = `本地生成配乐 · ${MUSIC_LABELS[musicStyle]} · 歌词舞台`;
  lyricCur = -1;
  lyricT0 = performance.now();
  document.body.classList.add('playing');
  cancelAnimationFrame(lyricRaf);
  const loop = (now: number): void => {
    lyricRaf = requestAnimationFrame(loop);
    const t = ((now - lyricT0) / 1000) % lyricTotalDur;
    let idx = lyricLines.findIndex((l) => t >= l.start && t < l.end);
    if (idx < 0) idx = 0;
    const all = document.querySelectorAll<HTMLElement>('#lyric-lines .lyric-line');
    if (idx !== lyricCur) {
      lyricCur = idx;
      all.forEach((line, i) => {
        line.classList.toggle('cur', i === idx);
        line.classList.toggle('near', Math.abs(i - idx) === 1);
      });
    }
    const ln = lyricLines[idx];
    if (!ln) return;
    const p = Math.max(0, Math.min(1, (t - ln.start) / (ln.end - ln.start)));
    const spans = lyricDom[idx] || [];
    const n = spans.length || 1;
    for (let i = 0; i < spans.length; i++) spans[i].classList.toggle('on', i / n < p);
  };
  lyricRaf = requestAnimationFrame(loop);
}

function stopLyricStage(): void {
  cancelAnimationFrame(lyricRaf);
  lyricRaf = 0;
  document.body.classList.remove('playing');
  const box = document.getElementById('lyric-lines');
  if (box) box.innerHTML = '';
  lyricLines = [];
  lyricDom = [];
  lyricCur = -1;
}

// ---------- 3D 歌单架 ----------
const STYLE_HUES: Record<MusicStyle, number> = { calm: 250, dream: 320, epic: 20, rain: 205 };
let shelf: Shelf3D | null = null;
let shelfItems: ShelfItem[] = [];

function defaultShelfItems(): ShelfItem[] {
  return MUSIC_STYLES.map((st) => ({
    id: 'style-' + st,
    title: MUSIC_LABELS[st],
    subtitle: '本地生成配乐 · 点中心播放',
    hue: STYLE_HUES[st],
    style: st,
    kind: 'style' as const,
  }));
}

async function renderShelf(): Promise<void> {
  const items = defaultShelfItems();
  badges = loadBadges();
  for (const b of badges) {
    items.push({
      id: 'badge-' + b.id,
      title: b.title,
      subtitle: '本机徽章 · 点中心播放',
      cover: b.thumb,
      hue: 262,
      style: 'calm',
      kind: 'badge',
      image: b.dataUrl,
    });
  }
  try {
    const posts = await listPosts(communityBase(), 'hot', commToken());
    for (const p of posts.slice(0, 8)) {
      const ms = (p.meta?.music as { style?: MusicStyle } | undefined)?.style;
      items.push({
        id: 'post-' + p.id,
        title: p.title,
        subtitle: `${p.author.name} · 社区作品`,
        cover: assetUrl(p.thumb_url || p.image_url, communityBase()),
        hue: 190,
        style: ms && (MUSIC_STYLES as string[]).includes(ms) ? ms : 'dream',
        kind: 'post',
        image: assetUrl(p.image_url, communityBase()),
        prompt: p.prompt,
      });
    }
  } catch {
    // 社区不可用：歌单架只有本地风格与徽章
  }
  shelfItems = items;
  if (!shelf) {
    shelf = new Shelf3D(
      $('shelf-3d'),
      (_i, item) => {
        $('shelf-title').textContent = item.title;
        $('shelf-sub').textContent = item.subtitle;
      },
      (item) => void playShelfItem(item),
    );
    $('shelf-3d').addEventListener('dblclick', () => {
      const it = shelf?.current;
      if (it) void playShelfItem(it);
    });
  }
  shelf.setItems(items);
}

async function shelfLoadIntoCreate(item: ShelfItem): Promise<boolean> {
  showView('create');
  location.hash = '#/create';
  if (item.kind === 'style') {
    if (!lastFile) {
      const blob = await makeDemoImage();
      await processBlob(blob, `${MUSIC_LABELS[item.style]} · 示例`);
    }
    return true;
  }
  const src = item.image || item.cover;
  if (!src) return false;
  const res = await fetch(src);
  if (!res.ok) throw new Error(`图片下载失败 HTTP ${res.status}`);
  const blob = await res.blob();
  lastPrompt = item.prompt || '';
  await processBlob(blob, `${item.title}.jpg`);
  return true;
}

async function playShelfItem(item: ShelfItem): Promise<void> {
  try {
    await shelfLoadIntoCreate(item);
    await startMusicPreset(item.style, item.title);
  } catch (err) {
    showNotice(`播放失败：${(err as Error).message}`);
  }
}

// ---------- Mineradio 舞台桥接（iframe + postMessage） ----------
function stageFrameWin(): Window | null {
  const f = document.getElementById('stage-frame') as HTMLIFrameElement | null;
  return f?.contentWindow ?? null;
}

let stageCanvasHome: HTMLElement | null = null;

/** 舞台 iframe 懒加载：进入舞台才加载 Mineradio，避免它的多个 WebGL 画布在主应用启动时抢光手机上下文 */
function prepareStageFrame(): void {
  const f = document.getElementById('stage-frame') as HTMLIFrameElement | null;
  if (!f) return;
  const want = f.dataset.src || './mineradio/index.html?sc=1';
  const cur = f.getAttribute('src');
  if (!cur || cur === 'about:blank') f.setAttribute('src', want);
}

/** 离开舞台：先搬回画布，再把 iframe 置空释放 Mineradio 的 WebGL 上下文 */
function unloadStageFrame(): void {
  const f = document.getElementById('stage-frame') as HTMLIFrameElement | null;
  if (!f) return;
  const cur = f.getAttribute('src') || '';
  if (cur && cur !== 'about:blank') f.setAttribute('src', 'about:blank');
  const loading = document.getElementById('stage-loading');
  if (loading) loading.hidden = false;
}

/** 把主应用的 WebGL 3D 画布真正搬进 Mineradio 舞台（iframe 文档内），实时渲染在高斯卡片层。
 *  只在该 iframe 真正加载了 Mineradio 页面之后才接管，避免被导航冲掉。 */
function adoptCanvasIntoStage(): boolean {
  const f = document.getElementById('stage-frame') as HTMLIFrameElement | null;
  const doc = f?.contentDocument;
  if (!doc || !doc.body) return false;
  if (!doc.URL.includes('/mineradio/')) return false;
  if (canvas.ownerDocument === doc) return true;
  if (!stageCanvasHome) stageCanvasHome = canvas.parentElement;
  doc.body.appendChild(canvas);
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:4;display:block;cursor:grab;touch-action:none;pointer-events:auto;';
  return true;
}

function releaseCanvasFromStage(): void {
  if (canvas.ownerDocument !== document && stageCanvasHome) {
    canvas.style.cssText = '';
    stageCanvasHome.insertBefore(canvas, stageCanvasHome.firstChild);
  }
  stageCanvasHome = null;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [head, b64] = dataUrl.split(',');
  const mime = /data:([^;]+);/.exec(head)?.[1] || 'image/jpeg';
  const bin = atob(b64 || '');
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((res) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.readAsDataURL(b);
  });
}

async function capture3dPng(): Promise<string> {
  try {
    const blob = await viewer.captureBlob();
    if (!blob) return '';
    return await blobToDataUrl(blob);
  } catch {
    return '';
  }
}

async function sendStageState(): Promise<void> {
  const win = stageFrameWin();
  if (!win) return;
  let img: string | null = null;
  try {
    const u = await currentImageDataUrls();
    img = u?.image ?? null;
  } catch {}
  win.postMessage({ source: 'splatcard-host', type: 'splat-state', image: img, title: lastName, time: timeOfDay, ambient: ambientMode }, '*');
}

async function stageGenerateFromImage(dataUrl: string, title: string, prompt?: string): Promise<void> {
  try {
    if (prompt) lastPrompt = prompt;
    await processBlob(dataUrlToBlob(dataUrl), `${title || 'stage'}.jpg`);
    const png = await capture3dPng();
    stageFrameWin()?.postMessage({ source: 'splatcard-host', type: 'splat-3d', png, title: lastName }, '*');
  } catch (err) {
    showNotice(`舞台生成失败：${(err as Error).message}`);
  }
}

// ---------- 资产库 ----------
type LibKind = 'assets' | 'badges' | 'posts';
interface LibItem { kind: LibKind; img: string; title: string; sub: string; link?: string; id?: string; owner?: string }
let libFilter: 'all' | LibKind = 'all';
let libItems: LibItem[] = [];

function renderLibrary(): void {
  const grid = document.getElementById('lib-grid');
  if (!grid) return;
  const items = libFilter === 'all' ? libItems : libItems.filter((x) => x.kind === libFilter);
  if (!items.length) {
    grid.innerHTML = `<div class="lib-empty">${libFilter === 'badges' ? '还没有本机徽章：在创作页点「收成徽章」或在手势模式下双手合拢' : '暂无内容：生成卡片后点「收成徽章 / 发布分享页 / 发布到社区」会出现这里'}</div>`;
    return;
  }
  grid.innerHTML = '';
  for (const it of items) {
    const el = document.createElement(it.link ? 'a' : 'div');
    el.className = 'lib-card';
    if (it.link) el.setAttribute('href', it.link);
    else if (it.kind === 'badges') {
      el.classList.add('lib-clickable');
      el.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        openBadges();
      });
    }
    const img = document.createElement('img');
    img.src = it.img;
    img.alt = it.title;
    img.loading = 'lazy';
    img.onerror = () => { img.style.display = 'none'; };
    const cap = document.createElement('div');
    cap.className = 'lib-cap';
    const b = document.createElement('b');
    b.textContent = it.title;
    const sp = document.createElement('span');
    sp.textContent = it.sub;
    cap.append(b, sp);
    const me = laapSession?.user?.id || '';
    if (it.kind === 'assets' && it.id && (!it.owner || it.owner === me)) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'job-cancel lib-del';
      del.textContent = '删除';
      del.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        void deleteAsset(it.id!, me).then(() => { showNotice('已删除该分享页资产'); void loadLibrary(); }).catch((err) => showNotice((err as Error).message));
      });
      cap.appendChild(del);
      el.classList.remove('lib-card');
      el.classList.add('lib-card');
      el.style.cursor = 'default';
    }
    el.append(img, cap);
    grid.appendChild(el);
  }
}

async function loadLibrary(): Promise<void> {
  const grid = document.getElementById('lib-grid');
  if (grid) grid.innerHTML = '<div class="lib-empty">加载中…</div>';
  const items: LibItem[] = [];
  try {
    const r = await fetch(`${assetsBase()}/assets?limit=40`, { signal: AbortSignal.timeout(3000) });
    if (r.ok) {
      const j = (await r.json()) as { assets?: { id: string; title?: string; image_url: string; poster_url?: string; views?: number; owner?: string }[] };
      for (const a of j.assets || []) {
        items.push({ kind: 'assets', img: assetFileUrl(a.poster_url || a.image_url), title: a.title || '分享卡片', sub: `分享页 · 浏览 ${a.views ?? 0}`, link: `#/w/${a.id}`, id: a.id, owner: a.owner || '' });
      }
    }
  } catch { /* 资产服务未连接 */ }
  for (const b of loadBadges()) {
    items.push({ kind: 'badges', img: b.thumb || b.dataUrl, title: b.title || '徽章', sub: '本机徽章' });
  }
  try {
    const base = communityBase();
    const token = laapSession?.accessToken;
    const posts = await listPosts(base, 'new', token);
    for (const p of posts) {
      if (!p.mine) continue;
      items.push({ kind: 'posts', img: assetUrl(p.thumb_url || p.image_url, base), title: p.title || '我的发布', sub: `社区 · ♥ ${p.likes}`, link: '#/community' });
    }
  } catch { /* 社区未连接 */ }
  libItems = items;
  renderLibrary();
}

// ---------- 首页作品流 ----------
async function loadHomeFlow(): Promise<void> {
  const wrap = document.getElementById('home-gallery');
  const flow = document.getElementById('home-flow');
  const note = document.getElementById('home-gallery-note');
  if (!wrap || !flow) return;
  const items: { img: string; title: string; link: string; tag: string }[] = [];
  try {
    const base = communityBase();
    const token = Array.isArray(localStorage.getItem('splatcard.laap.session')) ? null : laapSession?.accessToken;
    const posts = await listPosts(base, 'new', token);
    for (const p of posts.slice(0, 12)) {
      items.push({ img: assetUrl(p.thumb_url || p.image_url, base), title: p.title || '社区作品', link: '#/community', tag: '社区 · ' + (p.author?.name || '匿名') });
    }
  } catch { /* 社区未连接 */ }
  try {
    const r = await fetch(`${assetsBase()}/assets?limit=12`, { signal: AbortSignal.timeout(2500) });
    if (r.ok) {
      const j = (await r.json()) as { assets?: { id: string; title?: string; image_url: string; poster_url?: string }[] };
      for (const a of (j.assets || []).slice(0, 12)) {
        items.push({ img: assetFileUrl(a.poster_url || a.image_url), title: a.title || '分享卡片', link: `#/w/${a.id}`, tag: '分享页' });
      }
    }
  } catch { /* 资产服务未连接 */ }
  if (!items.length) { wrap.hidden = true; return; }
  wrap.hidden = false;
  flow.innerHTML = '';
  for (const it of items) {
    const a = document.createElement('a');
    a.className = 'hg-card';
    a.href = it.link;
    const img = document.createElement('img');
    img.src = it.img;
    img.alt = it.title;
    img.loading = 'lazy';
    img.onerror = () => { img.style.display = 'none'; };
    const cap = document.createElement('div');
    cap.className = 'hg-cap';
    const b = document.createElement('b');
    b.textContent = it.title;
    const sp = document.createElement('span');
    sp.textContent = it.tag;
    cap.append(b, sp);
    a.append(img, cap);
    flow.appendChild(a);
  }
  if (note) note.textContent = `${items.length} 件 · 左右滑动查看`;
}

// ---------- 分享页 /w/:id ----------
let currentWorkId = '';
let lastPosterBlob: Blob | null = null;
let lastShareId = '';

async function generateWorld(): Promise<void> {
  const prompt = `${$<HTMLTextAreaElement>('world-prompt').value || lastPrompt || ''}`.trim();
  const btn = $<HTMLButtonElement>('btn-world-gen');
  if (!prompt) {
    showNotice('先写一句世界/运动描述');
    return;
  }
  if (!seedWorldOk) {
    showNotice('4D 世界需要 SeedWorld 后端：启动 server/sharp_server.py 并配置 SEEDWORLD_API_KEY（或 --mock 试链路）');
    return;
  }
  btn.disabled = true;
  btn.textContent = '生成中…';
  try {
    showOverlay('SeedWorld 正在构建 4D 世界…', '火山方舟 Seed-World-1.0 会话');
    const img = (await currentImageDataUrls().catch(() => null))?.image;
    const res = await runSeedworld(prompt, img, baseUrl, (p) => {
      if (p.status === 'running' || p.status === 'queued') {
        const pct = Math.max(1, Math.round((p.progress || 0.1) * 100));
        showOverlay('SeedWorld 正在构建 4D 世界…', `${p.stage || '处理中'} · ${pct}%`, pct);
      }
    });
    hideOverlay();
    if (res.mock) {
      showNotice('4D 世界（mock）任务成功：mock 模式不返回视频（--mock 仅验证链路）');
      return;
    }
    const modal = document.getElementById('world-modal');
    const video = document.getElementById('world-video') as HTMLVideoElement | null;
    const note = document.getElementById('world-modal-note');
    if (video) video.src = new URL(String(res.videoUrl).replace(/^\//, ''), baseUrl).href;
    if (note) note.textContent = `SeedWorld · ${res.prompt || prompt}`;
    if (modal) modal.hidden = false;
    void video?.play().catch(() => {});
  } catch (err) {
    hideOverlay();
    showNotice(`4D 世界生成失败：${(err as Error).message}`);
  } finally {
    btn.disabled = !seedWorldOk;
    btn.textContent = '生成 4D 世界';
  }
}

function closeWorldModal(): void {
  const modal = document.getElementById('world-modal');
  const video = document.getElementById('world-video') as HTMLVideoElement | null;
  video?.pause();
  if (modal) modal.hidden = true;
}

async function renderWork(id: string): Promise<void> {
  closeShareModal();
  const titleEl = document.getElementById('work-title');
  const metaEl = document.getElementById('work-meta');
  const poster = document.getElementById('work-poster') as HTMLImageElement | null;
  const status = document.getElementById('work-status');
  const dl = document.getElementById('work-download') as HTMLAnchorElement | null;
  if (!id) {
    if (titleEl) titleEl.textContent = '分享页不存在';
    return;
  }
  if (status) status.textContent = '加载中…';
  try {
    const a = await getAsset(id);
    if (titleEl) titleEl.textContent = a.title || 'SplatCard 3D 卡片';
    const m = a.meta || {};
    const bits: string[] = [];
    if (m.engine) bits.push(String(m.engine));
    if (m.count) bits.push(`${fmtCount(m.count)} 高斯`);
    if (m.timeOfDay) bits.push(TIME_LABELS[m.timeOfDay as TimeOfDay] || String(m.timeOfDay));
    if (m.music?.style) bits.push(`配乐 ${MUSIC_LABELS[m.music.style as MusicStyle] || m.music.style}`);
    if (metaEl) metaEl.textContent = [...bits, `浏览 ${a.views ?? 0}`].join(' · ');
    const src = assetFileUrl(a.poster_url || a.image_url);
    if (poster) poster.src = src;
    if (dl) dl.href = src;
    if (status) status.textContent = a.prompt ? `提示词：${a.prompt}` : '';
    void renderWorkSimilar(a.title || '', id);
  } catch (err) {
    if (titleEl) titleEl.textContent = '分享页打不开';
    if (status) status.textContent = (err as Error).message;
  }
}

async function renderWorkSimilar(title: string, selfId: string): Promise<void> {
  const box = document.getElementById('work-similar');
  if (!box) return;
  box.innerHTML = '';
  try {
    const r = await fetch('/vector-api/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: title, k: 8 }), signal: AbortSignal.timeout(2500) });
    if (!r.ok) return;
    const j = (await r.json()) as { hits?: { id: string; meta?: { type?: string; id?: string; title?: string } }[] };
    let posts = communityPosts;
    if (!posts.length) {
      try { posts = await listPosts(communityBase(), 'new', laapSession?.accessToken); } catch { posts = []; }
    }
    const byId = new Map(posts.map((p) => [String(p.id), p]));
    const seen = new Set<string>();
    for (const h of j.hits || []) {
      if (h.meta?.type !== 'post') continue;
      const pid = String(h.meta.id || '');
      if (!pid || pid === selfId || seen.has(pid)) continue;
      const p = byId.get(pid);
      if (!p) continue;
      seen.add(pid);
      const a = document.createElement('a');
      a.className = 'lib-card';
      a.href = '#/community';
      const img = document.createElement('img');
      img.src = assetUrl(p.thumb_url || p.image_url, communityBase());
      img.alt = p.title || '';
      img.loading = 'lazy';
      const cap = document.createElement('div');
      cap.className = 'lib-cap';
      const b = document.createElement('b'); b.textContent = p.title || '社区作品';
      const sp = document.createElement('span'); sp.textContent = '相似作品 · 社区';
      cap.append(b, sp); a.append(img, cap);
      if (box.children.length < 4) box.appendChild(a);
    }
  } catch { /* 向量服务不可用则隐藏 */ }
}

async function remixFromShare(): Promise<void> {
  if (!currentWorkId) return;
  try {
    const a = await getAsset(currentWorkId);
    const res = await fetch(assetFileUrl(a.image_url));
    if (!res.ok) throw new Error(`图片下载失败 ${res.status}`);
    const blob = await res.blob();
    lastPrompt = a.prompt || '';
    showView('create');
    location.hash = '#/create';
    await processBlob(blob, `${a.title || 'share'}.jpg`);
  } catch (err) {
    showNotice(`同款失败：${(err as Error).message}`);
  }
}

async function publishShare(): Promise<void> {
  const note = document.getElementById('share-link-note');
  const st = document.getElementById('share-status');
  if (st) st.textContent = '正在发布分享页…';
  try {
    const poster = lastPosterBlob ? await blobToDataUrl(lastPosterBlob) : undefined;
    const u = await currentImageDataUrls();
    if (!u) throw new Error('当前没有可发布的作品图片');
    const rec = await createAsset({
      title: lastName || 'SplatCard',
      prompt: lastPrompt || undefined,
      image: u.image,
      poster,
      meta: {
        engine,
        count: current?.count,
        timeOfDay,
        ambient: ambientMode,
        music: { style: musicStyle },
      },
      owner: laapSession?.user?.id || '',
    });
    lastShareId = rec.id;
    const link = `${location.href.split('#')[0]}#/w/${rec.id}`;
    if (note) {
      note.hidden = false;
      note.textContent = `分享页已发布：${link}`;
    }
    if (st) st.textContent = '分享页已发布：复制链接发给朋友，对方打开就能看海报并做同款';
  } catch (err) {
    if (st) st.textContent = `发布失败：${(err as Error).message}`;
  }
}

// ---------- 分享卡片（生产级 3D 卡片海报） ----------
function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

async function buildSharePoster(): Promise<Blob> {
  const W = 1200, H = 1500;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d')!;
  // 背景：极光渐变
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0b0a1f'); bg.addColorStop(0.45, '#070812'); bg.addColorStop(1, '#05060c');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  const g1 = ctx.createRadialGradient(W * 0.2, H * 0.12, 0, W * 0.2, H * 0.12, W * 0.75);
  g1.addColorStop(0, 'rgba(124,92,255,.4)'); g1.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g1; ctx.fillRect(0, 0, W, H);
  const g2 = ctx.createRadialGradient(W * 0.86, H * 0.28, 0, W * 0.86, H * 0.28, W * 0.6);
  g2.addColorStop(0, 'rgba(79,209,197,.24)'); g2.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g2; ctx.fillRect(0, 0, W, H);

  // 玻璃卡面
  const cardX = 80, cardY = 150, cardW = W - 160, cardH = 1000;
  ctx.save();
  roundRectPath(ctx, cardX, cardY, cardW, cardH, 46);
  const glass = ctx.createLinearGradient(0, cardY, 0, cardY + cardH);
  glass.addColorStop(0, 'rgba(255,255,255,.1)'); glass.addColorStop(1, 'rgba(255,255,255,.025)');
  ctx.fillStyle = glass; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.stroke();
  ctx.restore();

  // 3D 快照（透明底）
  try {
    const shot = await viewer.captureBlob();
    if (shot) {
      const bmp = await createImageBitmap(shot);
      const pad = 70;
      const availW = cardW - pad * 2, availH = cardH - pad * 2 - 80;
      const k = Math.min(availW / bmp.width, availH / bmp.height);
      const dw = bmp.width * k, dh = bmp.height * k;
      const dx = cardX + (cardW - dw) / 2, dy = cardY + (cardH - dh) / 2 - 40;
      // 轨道光圈 + 底部辉光
      ctx.save();
      ctx.strokeStyle = 'rgba(155,140,255,.28)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(cardX + cardW / 2, cardY + cardH / 2 + 10, Math.min(availW, availH) * 0.44, Math.min(availW, availH) * 0.44, 0, 0, Math.PI * 2); ctx.stroke();
      const glow = ctx.createRadialGradient(cardX + cardW / 2, cardY + cardH - 150, 0, cardX + cardW / 2, cardY + cardH - 150, 380);
      glow.addColorStop(0, 'rgba(124,92,255,.35)'); glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow; ctx.fillRect(cardX, cardY + cardH - 420, cardW, 420);
      ctx.drawImage(bmp, dx, dy, dw, dh);
      ctx.restore();
      bmp.close?.();
    }
  } catch { /* 快照失败仍出海报 */ }

  // 文案
  ctx.fillStyle = '#ffffff';
  ctx.font = "700 64px 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif";
  ctx.fillText(lastName.slice(0, 14) || 'SplatCard', cardX + 12, cardY + cardH + 110);
  ctx.font = "400 28px 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif";
  ctx.fillStyle = 'rgba(233,231,255,.7)';
  const styleLabel = MUSIC_LABELS[musicStyle];
  const meta = `${current ? fmtCount(current.count) + ' 高斯' : '3D 高斯卡片'} · ${TIME_LABELS[timeOfDay]} · ${TODAY_LABEL[timeOfDay]} · 配乐 ${styleLabel}`;
  ctx.fillText(meta, cardX + 12, cardY + cardH + 164);
  if (lastPrompt) {
    ctx.font = "400 24px 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif";
    ctx.fillStyle = 'rgba(233,231,255,.48)';
    ctx.fillText(lastPrompt.slice(0, 46), cardX + 12, cardY + cardH + 210);
  }
  // 品牌落款
  ctx.font = "600 26px 'JetBrains Mono', ui-monospace, monospace";
  ctx.fillStyle = 'rgba(233,231,255,.6)';
  ctx.fillText('SplatCard × LAAP 空间智能', cardX + 12, H - 70);
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(233,231,255,.4)';
  ctx.fillText('splat.laap.cn', W - cardX - 12, H - 70);
  ctx.textAlign = 'left';

  return await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('海报生成失败'))), 'image/png'));
}

function openShareModal(): void {
  const modal = document.getElementById('share-modal');
  if (modal) modal.hidden = false;
  const img = document.getElementById('share-preview') as HTMLImageElement | null;
  const status = document.getElementById('share-status');
  if (status) status.textContent = '正在生成分享图…';
  void buildSharePoster()
    .then((blob) => {
      lastPosterBlob = blob;
      lastShareId = '';
      const note = document.getElementById('share-link-note');
      if (note) note.hidden = true;
      const url = URL.createObjectURL(blob);
      if (img) img.src = url;
      if (status) status.textContent = '分享图已就绪（1200 × 1500，含 3D 快照与参数）';
    })
    .catch((err) => {
      if (status) status.textContent = '分享图生成失败：' + (err as Error).message;
    });
}

function closeShareModal(): void {
  const modal = document.getElementById('share-modal');
  if (modal) modal.hidden = true;
}

const SHOWCASE = [
  { file: 'showcase/tree.jpg', title: '圣诞街角' },
  { file: 'showcase/wreath.jpg', title: '圣诞花环' },
  { file: 'showcase/gifts.jpg', title: '树下礼物' },
  { file: 'showcase/poster.jpg', title: '音乐年鉴海报' },
];
let showcaseIdx = 0;
async function showcaseBlob(i: number): Promise<Blob> {
  const it = SHOWCASE[i] || SHOWCASE[0];
  const res = await fetch(new URL(it.file, baseUrl));
  if (!res.ok) throw new Error(`橱窗图加载失败 ${res.status}`);
  return await res.blob();
}
async function loadShowcase(i: number): Promise<void> {
  const it = SHOWCASE[((i % SHOWCASE.length) + SHOWCASE.length) % SHOWCASE.length];
  lastPrompt = '';
  try {
    const blob = await showcaseBlob(i);
    await processBlob(blob, it.title);
  } catch (err) {
    showNotice(`橱窗图不可用：${(err as Error).message}`);
  }
}

let demoStarted = false;
async function startDemoIfNeeded(): Promise<void> {
  if (demoStarted || lastFile) return;
  demoStarted = true;
  try {
    await loadShowcase(0);
  } catch {
    try {
      const blob = await makeDemoImage();
      await processBlob(blob, '暮色山谷');
    } catch (err) {
      showNotice('示例加载失败：' + (err as Error).message);
    }
  }
}

async function boot(): Promise<void> {
  // 先跑路由：即使 3D/WebGL 初始化受阻，首页与导航也能正常显示
  try { router(); } catch { /* ignore */ }
  // 账号 UI 不依赖 WebGL：即使设备不支持 3D 渲染，登录/账号面板也要可用
  wireLaap();
  void restoreLaap();
  showOverlay('初始化 3D 渲染…');
  let lastErr: unknown = null;
  // 某些环境 GPU 进程启动慢，第一次 getContext 可能拿不到上下文，重试几次
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      viewer = new SplatViewer(canvas);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  if (!viewer) {
    overlay.hidden = false;
    overlayTitle.textContent = '无法初始化 3D 渲染';
    overlaySub.textContent = (lastErr as Error)?.message || '';
    overlayBar.hidden = true;
    return;
  }

  viewer.onFrameStats((fps) => {
    $('info-fps').textContent = `${fps.toFixed(0)} fps`;
  });
  updateQualityUI();
  updateEngineUI();
  setAuto(autoOn);
  $('depth-val').textContent = depthScale.toFixed(2);
  void setupVR();
  $('btn-gesture').addEventListener('click', () => void toggleGesture());
  $('pinch-skip').addEventListener('click', () => revealScene(false));
  $('btn-replay-pinch').addEventListener('click', () => enterPhotoState());
  updateFxUI();
  $('btn-fx').addEventListener('click', () => {
    fxOn = !fxOn;
    try { localStorage.setItem('splatcard.fx', fxOn ? '1' : '0'); } catch {}
    updateFxUI();
    if (!fxOn) pinchFx.clear();
  });

  // ---------- 新玩法控件 ----------
  $('seg-time').addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('button')?.dataset.t as TimeOfDay | undefined;
    if (t) setTimeOfDay(t);
  });
  $('seg-ambient').addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('button')?.dataset.a as AmbientMode | undefined;
    if (a) setAmbient(a);
  });
  $('seg-globe').addEventListener('click', (e) => {
    const g = (e.target as HTMLElement).closest('button')?.dataset.g;
    if (g) setGlobeOn(g === 'on');
  });
  $('btn-shake').addEventListener('click', () => {
    globe.shake(1);
    showNotice('摇一摇 · 雪花星尘炸开了');
  });
  $('btn-badge').addEventListener('click', () => void makeBadge());
  $('btn-badges').addEventListener('click', () => openBadges());
  $('badges-close').addEventListener('click', () => { $('badges-modal').hidden = true; });
  $('badges-backdrop').addEventListener('click', () => { $('badges-modal').hidden = true; });
  $('btn-clip').addEventListener('click', () => void exportClip(4));
  void setupAR();

  try {
    const m = localStorage.getItem('splatcard.ambient') as AmbientMode | null;
    if (m && AMBIENT_LABELS[m]) setAmbient(m);
    if (localStorage.getItem('splatcard.globe') === '1') setGlobeOn(true);
    const td = localStorage.getItem('splatcard.time') as TimeOfDay | null;
    if (td === 'dawn' || td === 'noon' || td === 'night') setTimeOfDay(td);
  } catch {}
  badges = loadBadges();
  updateBadgeUI();
  const syncAmbientView = (): void => {
    const a = viewer.getViewAngles();
    ambient.setView(a.yaw, a.pitch, music.level());
    requestAnimationFrame(syncAmbientView);
  };
  requestAnimationFrame(syncAmbientView);

  // ---------- 多页路由 / AI 生图 / 社区 / 设置 ----------
  $('seg-ig-provider').addEventListener('click', (e) => {
    const p = (e.target as HTMLElement).closest('button')?.dataset.p;
    if (p === 'pollinations' || p === 'openai') {
      imageGen = { ...imageGen, provider: p };
      saveImageGen(imageGen);
      syncSettingsUI();
    }
  });
  $('ig-save').addEventListener('click', () => {
    imageGen = {
      ...imageGen,
      endpoint: $<HTMLInputElement>('ig-endpoint').value.trim(),
      model: $<HTMLInputElement>('ig-model').value.trim(),
      apiKey: $<HTMLInputElement>('ig-key').value.trim(),
    };
    saveImageGen(imageGen);
    syncSettingsUI();
    showNotice('已保存 AI 生图设置');
  });
  $('world-check').addEventListener('click', async () => {
    const ok = await detectWorld(baseUrl);
    worldOk = ok;
    const b = document.querySelector<HTMLButtonElement>('#seg-engine button[data-e="world"]');
    if (b) b.disabled = !ok;
    $('world-val').textContent = ok ? '已就绪' : '未检测到';
    $('world-note').textContent = ok
      ? '世界模型后端已就绪（/api/world/health）：引擎里可选「世界模型」。'
      : '未检测到：请启动 python3 server/sharp_server.py --mock（或设 WORLD_CMD 接 HunyuanWorld-Mirror / SHARP）。';
  });
  let commSearchTimer = 0;
  $('comm-search').addEventListener('input', (e) => {
    commQuery = (e.target as HTMLInputElement).value || '';
    window.clearTimeout(commSearchTimer);
    commSearchTimer = window.setTimeout(() => {
      const q = commQuery.trim();
      if (!q) { commHits = null; renderCommunityFeed(); return; }
      void fetch('/vector-api/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: q, k: 30 }), signal: AbortSignal.timeout(2500) })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('no vector'))) as Promise<{ hits?: { id: string; meta?: { type?: string; id?: string }; score?: number }[] }>)
        .then((j) => {
          const ids = new Set<string>();
          for (const h of j.hits || []) {
            if (h.meta?.type === 'post' && h.meta.id) ids.add(String(h.meta.id));
            else if (String(h.id).startsWith('post:')) ids.add(String(h.id).slice(5));
          }
          commHits = ids;
          renderCommunityFeed();
        })
        .catch(() => { commHits = null; renderCommunityFeed(); });
    }, 260);
  });
  $('btn-comm-index').addEventListener('click', () => {
    void (async () => {
      const items = communityPosts.map((p) => ({ id: `post:${p.id}`, text: `${p.title} ${p.description || ''} ${p.prompt || ''}`, meta: { type: 'post', id: p.id, title: p.title } }));
      let ok = 0;
      for (const it of items) {
        try {
          const r = await fetch('/vector-api/upsert', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(it) });
          if (r.ok) ok++;
        } catch { break; }
      }
      showNotice(ok ? `已为 ${ok} 件作品建立向量索引：在搜索框输入关键词试试语义搜索` : '向量服务未连接（启动 server/vector_server.py 或通过 nginx 的 /vector-api 代理）');
    })();
  });
  $('comm-save').addEventListener('click', () => {
    setCommunityBase($<HTMLInputElement>('comm-base').value);
    syncSettingsUI();
    void loadCommunity();
    showNotice('已保存社区后端地址');
  });
  $('seg-comm-sort').addEventListener('click', (e) => {
    const sort = (e.target as HTMLElement).closest('button')?.dataset.s;
    if (sort === 'new' || sort === 'hot') {
      communitySort = sort;
      $('seg-comm-sort').querySelectorAll('button').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.s === sort));
      void loadCommunity();
    }
  });
  $('btn-comm-refresh').addEventListener('click', () => void loadCommunity());
  $('btn-comm-publish').addEventListener('click', () => void publishToCommunity());
  $('comm-detail-close').addEventListener('click', () => {
    $('comm-detail').hidden = true;
    communityDetail = null;
  });
  $('comm-comment-send').addEventListener('click', () => void sendComment());
  $('me-login-btn').addEventListener('click', () => openLaapModal());
  $('seg-aspect').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    $('seg-aspect').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  });
  $('btn-ai-gen').addEventListener('click', () => void aiGenerate());
  syncSettingsUI();
  $('btn-music').addEventListener('click', () => void toggleMusic());
  $('seg-music').addEventListener('click', (e) => {
    const m = (e.target as HTMLElement).closest('button')?.dataset.m as MusicStyle | undefined;
    if (!m || !MUSIC_STYLES.includes(m)) return;
    musicStyle = m;
    if (music.isPlaying) {
      void startMusicPreset(m);
    } else {
      syncMusicUI();
    }
  });
  $('music-vol').addEventListener('input', (e) => {
    music.setVolume(Number((e.target as HTMLInputElement).value) / 100);
  });
  const viz = new SpectrumRing($<HTMLCanvasElement>('viz-canvas'), () => music.freqData(), () => music.isPlaying);
  viz.start();
  const stageSpot = document.getElementById('stage-spot');
  stage?.addEventListener('pointermove', (e) => {
    const r = stage.getBoundingClientRect();
    stage.style.setProperty('--mx', `${((e.clientX - r.left) / r.width) * 100}%`);
    stage.style.setProperty('--my', `${((e.clientY - r.top) / r.height) * 100}%`);
  });
  $('btn-share').addEventListener('click', openShareModal);
  $('share-close').addEventListener('click', closeShareModal);
  $('share-publish').addEventListener('click', () => void publishShare());
  $('work-remix').addEventListener('click', () => void remixFromShare());
  $('work-back').addEventListener('click', () => {
    location.hash = '#/create';
    showView('create');
  });
  $('share-backdrop').addEventListener('click', closeShareModal);
  $('share-download').addEventListener('click', () => {
    const img = document.getElementById('share-preview') as HTMLImageElement | null;
    if (!img?.src) return;
    void fetch(img.src).then((r) => r.blob()).then((b) => downloadBlob(b, `${lastName}-share.png`));
  });
  $('share-copy').addEventListener('click', () => {
    const base = location.href.split('#')[0];
    const text = lastShareId
      ? `${lastName || 'SplatCard'} · 3D 高斯卡片\n${base}#/w/${lastShareId}`
      : `${lastName || 'SplatCard'} · 3D 高斯卡片（SplatCard × LAAP 空间智能）\n${base}#/create`;
    void navigator.clipboard?.writeText(text).then(() => {
      const st = document.getElementById('share-status');
      if (st) st.textContent = '分享文案已复制到剪贴板';
    });
  });
  const strip = document.getElementById('showcase-strip');
  if (strip) {
    strip.innerHTML = '';
    SHOWCASE.forEach((it, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sc-item';
      b.title = '生成「' + it.title + '」的 3D 高斯卡片';
      const img = document.createElement('img');
      img.src = new URL(it.file, baseUrl).href;
      img.alt = it.title;
      img.loading = 'lazy';
      const sp = document.createElement('span');
      sp.textContent = it.title;
      b.append(img, sp);
      b.addEventListener('click', () => void loadShowcase(i));
      strip.appendChild(b);
    });
  }
  const go = (hash: string, v: ViewName): void => {
    if (location.hash === hash) {
      showView(v);
      return;
    }
    pendingView = v;
    location.hash = hash;
  };
  for (const id of ['home-start', 'home-card-create']) $(id).addEventListener('click', () => go('#/create', 'create'));
  for (const id of ['home-stage', 'home-card-stage']) $(id).addEventListener('click', () => go('#/stage', 'stage'));
  for (const id of ['home-community', 'home-card-community']) $(id).addEventListener('click', () => go('#/community', 'community'));
  $('home-shelf').addEventListener('click', () => go('#/shelf', 'shelf'));
  $('lib-tabs').addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('button')?.dataset.t as 'all' | LibKind | undefined;
    if (!t) return;
    libFilter = t;
    for (const b of document.querySelectorAll<HTMLButtonElement>('#lib-tabs button')) b.classList.toggle('on', b.dataset.t === t);
    renderLibrary();
  });
  $('lib-refresh').addEventListener('click', () => void loadLibrary());
  $('btn-stage-exit').addEventListener('click', () => {
    location.hash = '#/create';
    showView('create');
  });
  $('stage-frame').addEventListener('load', () => {
    const f = document.getElementById('stage-frame') as HTMLIFrameElement | null;
    const open = !(document.querySelector('[data-view="stage"]') as HTMLElement | null)?.hidden;
    if (!f || !open || !(f.getAttribute('src') || '').includes('mineradio')) return;
    const loading = document.getElementById('stage-loading');
    if (loading) loading.hidden = true;
    adoptCanvasIntoStage();
    window.setTimeout(() => { void sendStageState(); }, 300);
  });
  window.addEventListener('message', (ev) => {
    const m = ev.data as {
      source?: string; type?: string; image?: string; title?: string; prompt?: string;
      action?: string; value?: unknown;
    } | null;
    if (!m || m.source !== 'splatcard') return;
    if (m.type === 'splat-ready') {
      const loading = document.getElementById('stage-loading');
      if (loading) loading.hidden = true;
      adoptCanvasIntoStage();
      void sendStageState();
    } else if ((m.type === 'splat-image' || m.type === 'splat-generate') && m.image) {
      void stageGenerateFromImage(m.image, m.title || 'splatcard', m.prompt);
    } else if (m.type === 'splat-control') {
      if (m.action === 'time' && (m.value === 'dawn' || m.value === 'noon' || m.value === 'night')) {
        setTimeOfDay(m.value as TimeOfDay);
      } else if (m.action === 'ambient' && typeof m.value === 'string' && AMBIENT_LABELS[m.value as AmbientMode]) {
        setAmbient(m.value as AmbientMode);
      } else if (m.action === 'fx') {
        fxOn = !!m.value;
        updateFxUI();
        if (!fxOn) pinchFx.clear();
      } else if (m.action === '3d') {
        canvas.style.display = m.value ? 'block' : 'none';
      }
    }
  });
  $('btn-shelf-refresh').addEventListener('click', () => void renderShelf());
  $('btn-shelf-play').addEventListener('click', () => {
    const it = shelf?.current;
    if (it) void playShelfItem(it);
  });
  $('btn-shelf-open').addEventListener('click', () => {
    const it = shelf?.current;
    if (!it) return;
    void shelfLoadIntoCreate(it).catch((err) => showNotice(`载入失败：${(err as Error).message}`));
  });
  syncMusicUI();
  void loadHomeFlow();
  window.addEventListener('hashchange', router);
  router();

  const refreshMeshy = (): void => {
    void detectMeshy(baseUrl).then((h) => {
      meshyOk = h.meshy;
      meshyMock = h.mock;
      meshyMode = h.mode;
      const btn = document.querySelector<HTMLButtonElement>('#seg-engine button[data-e="meshy"]');
      if (btn) {
        btn.disabled = !h.meshy;
        btn.title = h.meshy
          ? h.mock ? 'Meshy mock（后端 --mock 模式）' : h.mode === 'direct' ? 'Meshy 直连已配置（API Key）' : 'Meshy 图生 3D 已就绪'
          : '配置 Meshy 后端地址或 API Key 后可用';
      }
      const mv = document.getElementById('meshy-val');
      if (mv) mv.textContent = h.meshy ? (h.mock ? '已就绪（mock）' : h.mode === 'direct' ? '已配置（直连 Key）' : '已就绪') : '未配置';
      const mn = document.getElementById('meshy-note');
      if (mn) mn.textContent = h.meshy ? 'Meshy 已就绪：引擎里可选「Meshy 网格」。' : '未配置：填本机后端地址（python3 server/sharp_server.py，设 MESHY_API_KEY）或直接填 Meshy API Key。';
      const note = document.getElementById('engine-note');
      if (note && h.meshy) note.textContent = '已检测到 Meshy 图生 3D：引擎里可选「Meshy 网格」，样张会变成带纹理的 3D 高斯卡片并可下载 GLB。' + note.textContent;
    });
  };
  refreshMeshy();
  void detectSeedworld(baseUrl).then((h) => {
    seedWorldOk = h.ready;
    seedWorldMock = h.mock;
    const btn = document.getElementById('btn-world-gen') as HTMLButtonElement | null;
    if (btn) btn.disabled = !h.ready;
    const val = document.getElementById('world-gen-val');
    if (val) val.textContent = h.ready ? (h.mock ? '已就绪（mock）' : '已就绪') : '未配置';
  });
  $('btn-world-gen').addEventListener('click', () => void generateWorld());
  $('world-close').addEventListener('click', closeWorldModal);
  $('world-backdrop').addEventListener('click', closeWorldModal);
  void detectSeed3d(baseUrl).then((h) => {
    seed3dOk = h.ready;
    seed3dMock = h.mock;
    const btn = document.querySelector<HTMLButtonElement>('#seg-engine button[data-e="seed3d"]');
    if (btn) {
      btn.disabled = !h.ready;
      btn.title = h.ready ? (h.mock ? 'Seed3D mock 模式' : 'Seed3D 图生 3D 已就绪') : '配置 SEED3D_API_KEY / SEED3D_CMD 并启动后端后可用';
    }
    const sv = document.getElementById('seed3d-val');
    if (sv) sv.textContent = h.ready ? (h.mock ? 'Seed3D：已就绪（mock）' : 'Seed3D：已就绪') : 'Seed3D：未检测（后端设 SEED3D_API_KEY / SEED3D_CMD）';
  });
  $('jobs-refresh').addEventListener('click', () => void loadJobs());
  $('jobs-list').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('.job-cancel') as HTMLElement | null;
    if (!b?.dataset.id) return;
    void fetch(new URL(`api/jobs/${b.dataset.id}/cancel`, baseUrl), { method: 'POST' }).then(() => loadJobs());
  });
  $('meshy-save').addEventListener('click', () => {
    saveMeshyConfig({
      base: $<HTMLInputElement>('meshy-base').value,
      key: $<HTMLInputElement>('meshy-key').value,
    });
    refreshMeshy();
    setTimeout(() => showNotice('Meshy 设置已保存'), 300);
  });
  void detectSharp(baseUrl).then((ok) => {
    sharpOk = ok;
    if (ok) {
      const btn = document.querySelector<HTMLButtonElement>('#seg-engine button[data-e="sharp"]');
      if (btn) {
        btn.disabled = false;
        btn.title = '已检测到 SHARP 后端';
      }
      $('engine-note').textContent = '已检测到 SHARP 后端：可选择它直接生成百万级高斯。浏览器深度仍可在本地使用。';
    }
  });
  void detectWorld(baseUrl).then((ok) => {
    worldOk = ok;
    const btn = document.querySelector<HTMLButtonElement>('#seg-engine button[data-e="world"]');
    const wv = document.getElementById('world-val');
    const wn = document.getElementById('world-note');
    if (ok) {
      if (btn) {
        btn.disabled = false;
        btn.title = '已检测到世界模型后端';
      }
      if (wv) wv.textContent = '已就绪';
      if (wn) wn.textContent = '世界模型后端已就绪（/api/world/health）：引擎里可选「世界模型」。';
      $('engine-note').textContent = '已检测到世界模型后端：引擎里可选「世界模型」。浏览器深度仍可在本地使用。';
    } else {
      if (wv) wv.textContent = '未检测到';
      if (wn) wn.textContent = '未检测到：请启动 python3 server/sharp_server.py --mock（或设 WORLD_CMD 接 HunyuanWorld-Mirror / SHARP）。';
    }
  });

  // 首屏示例：首页（Landing）不急着下载 27MB 深度模型，等进入创作页再跑
  if (location.hash === '#/create') {
    try {
      const blob = await makeDemoImage();
      await processBlob(blob, '暮色山谷');
      demoStarted = true;
    } catch (err) {
      hideOverlay();
      showNotice(`示例加载失败：${(err as Error).message}`);
    }
  }
}

void boot();
