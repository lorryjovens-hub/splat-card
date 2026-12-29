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
import { SplatViewer } from './viewer';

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

type Engine = 'browser' | 'sharp';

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

const params = new URLSearchParams(window.location.search);
let viewer!: SplatViewer;

const qParam = params.get('quality');
let qualityKey: string = qParam && QUALITIES[qParam] ? qParam : IS_MOBILE ? 'fast' : 'standard';
let engine: Engine = params.get('engine') === 'sharp' ? 'sharp' : 'browser';
let sharpOk = false;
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
  for (const b of document.querySelectorAll<HTMLButtonElement>('#seg-engine button')) {
    b.classList.toggle('on', b.dataset.e === engine);
  }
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

$('btn-sample').addEventListener('click', async () => {
  const blob = await makeDemoImage();
  void processBlob(blob, '暮色山谷');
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
  void pinchFx.play({ stage: stageEl, img, rect, origin }).then(() => {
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
          onReset: () => {
            if (pinchStage === 'scene') viewer.resetView();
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

async function boot(): Promise<void> {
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

  // 首屏自动跑示例
  try {
    const blob = await makeDemoImage();
    await processBlob(blob, '暮色山谷');
  } catch (err) {
    hideOverlay();
    showNotice(`示例加载失败：${(err as Error).message}`);
  }
}

void boot();
