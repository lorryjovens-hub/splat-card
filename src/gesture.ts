/**
 * 隔空手势：Google MediaPipe Hand Landmarker（21 个手部关键点）。
 * - 运行时从 public/models/mediapipe 本地加载（bundle + wasm + hand_landmarker.task），不依赖 CDN
 * - 手势分类是纯函数 classifyHandPose，方便单测
 */

export interface Landmark {
  x: number;
  y: number;
  z?: number;
}
export type HandGesture = 'pinch' | 'open' | 'fist' | 'point' | 'none';

export interface HandPose {
  gesture: HandGesture;
  /** 拇指尖-食指尖距离 / 手掌尺度；越小越像捏合 */
  pinchRatio: number;
  /** 伸出的手指数（0-4） */
  extended: number;
  /** 掌心位置（图像坐标 0..1） */
  palm: { x: number; y: number };
  /** 捏合点（拇指尖与食指尖中点，图像坐标 0..1） */
  pinchPoint: { x: number; y: number };
  handScale: number;
}

const FINGER_TIPS = [8, 12, 16, 20];
const FINGER_PIPS = [6, 10, 14, 18];

function dist(a: Landmark, b: Landmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function classifyHandPose(lm: Landmark[]): HandPose {
  const wrist = lm[0];
  const handScale = Math.max(1e-4, dist(wrist, lm[9]));
  const pinchRatio = dist(lm[4], lm[8]) / handScale;
  let extended = 0;
  for (let i = 0; i < FINGER_TIPS.length; i++) {
    if (dist(lm[FINGER_TIPS[i]], wrist) > dist(lm[FINGER_PIPS[i]], wrist) * 1.12) extended++;
  }
  let gesture: HandGesture = 'none';
  if (pinchRatio < 0.42) gesture = 'pinch';
  else if (extended >= 4) gesture = 'open';
  else if (extended === 0) gesture = 'fist';
  else if (extended === 1 && dist(lm[8], wrist) > dist(lm[6], wrist) * 1.12) gesture = 'point';
  const palm = {
    x: (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5,
    y: (lm[0].y + lm[5].y + lm[9].y + lm[13].y + lm[17].y) / 5,
  };
  const pinchPoint = { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 };
  return { gesture, pinchRatio, extended, palm, pinchPoint, handScale };
}

/** MediaPipe 手部骨架连线（21 点） */
export const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export interface GestureEvents {
  /** 捏合开始（x/y 为捏合点，归一化屏幕坐标并已镜像） */
  onPinchStart?: (x: number, y: number) => void;
  /** 捏合结束 */
  onPinchEnd?: () => void;
  /** 单手捏合移动：归一化屏幕位移（已做自拍镜像），向右/向下为正 */
  onMove?: (dx: number, dy: number) => void;
  /** 双手捏合开合：factor > 1 表示两手分开（拉近放大） */
  onZoom?: (factor: number) => void;
  /** 张开五指保持约 0.6 秒 */
  onToggleAuto?: () => void;
  /** 张开手掌左右快划（切时间） */
  onSwipe?: (dir: 'left' | 'right') => void;
  /** 双手张开向中间合拢（收成徽章） */
  onGather?: () => void;
  /** 握拳保持约 0.6 秒 */
  onReset?: () => void;
  onStatus?: (info: { hands: number; gesture: string; fps: number }) => void;
}

const HOLD_MS = 600;

interface HandTrack {
  pinching: boolean;
  lastX: number;
  lastY: number;
  openSince: number | null;
  fistSince: number | null;
  fired: boolean;
  lastSeen: number;
}

interface LandmarkerResult {
  landmarks?: Landmark[][];
  handedness?: Array<Array<{ categoryName?: string }>>;
}

// 运行时共享：bundle 与 landmarker 只加载一次
let sharedVision: { FilesetResolver: unknown; HandLandmarker: { createFromOptions: (fs: unknown, opts: unknown) => Promise<unknown> } } | null = null;
let sharedLandmarker: unknown = null;

async function getLandmarker(baseUrl: string): Promise<unknown> {
  if (sharedLandmarker) return sharedLandmarker;
  if (!sharedVision) {
    const bundle = await import(/* @vite-ignore */ `${baseUrl}models/mediapipe/vision_bundle.mjs`);
    sharedVision = bundle as typeof sharedVision;
  }
  const vision = sharedVision!;
  const fileset = await (vision.FilesetResolver as { forVisionTasks: (p: string) => Promise<unknown> }).forVisionTasks(
    `${baseUrl}models/mediapipe/wasm/`,
  );
  // 用 CPU 委托：GPU 委托在部分环境（软件渲染/纹理上限小的设备）会直接 abort wasm，
  // 而且 abort 后同一页面无法回退；CPU 委托在手机上也能实时追踪手部。
  sharedLandmarker = await vision.HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: `${baseUrl}models/mediapipe/hand_landmarker.task`, delegate: 'CPU' },
    runningMode: 'VIDEO',
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  return sharedLandmarker;
}

export class HandController {
  private stream: MediaStream | null = null;
  private raf = 0;
  private running = false;
  private tracks = new Map<string, HandTrack>();
  private lastVideoTime = -1;
  private lastFrameTs = 0;
  private frames = 0;
  private fpsT = 0;
  private fps = 0;
  private _prevTwoDist = 0;
  private swipeHist: Array<{ t: number; x: number }> = [];
  private lastSwipeAt = 0;
  private gatherSince: number | null = null;
  private gatherFired = false;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private landmarker: any = null;

  constructor(
    private opts: {
      baseUrl: string;
      video: HTMLVideoElement;
      canvas: HTMLCanvasElement;
      events: GestureEvents;
    },
  ) {}

  get active(): boolean {
    return this.running;
  }

  async start(): Promise<void> {
    if (this.running) return;
    const { video } = this.opts;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前浏览器不支持摄像头访问（需要 HTTPS 或 localhost）');
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    video.srcObject = this.stream;
    video.muted = true;
    video.playsInline = true;
    await video.play().catch(() => {});
    this.opts.events.onStatus?.({ hands: 0, gesture: '正在加载手势模型…', fps: 0 });
    try {
      this.landmarker = await getLandmarker(this.opts.baseUrl);
    } catch (err) {
      this.stop();
      throw err;
    }
    this.running = true;
    this.lastVideoTime = -1;
    this.tracks.clear();
    this.raf = requestAnimationFrame(this.loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.opts.video.pause();
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    this.opts.video.srcObject = null;
    this.tracks.clear();
    this.swipeHist = [];
    this.gatherSince = null;
    this.gatherFired = false;
    const c = this.opts.canvas;
    const ctx = c.getContext('2d');
    ctx?.clearRect(0, 0, c.width, c.height);
  }

  private loop = (): void => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.loop);
    const { video, canvas, events } = this.opts;
    if (video.readyState < 2 || video.videoWidth === 0) return;
    if (video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = video.currentTime;

    const now = performance.now();
    if (!this.landmarker) return;
    try {
      const res = (this.landmarker as { detectForVideo: (v: HTMLVideoElement, t: number) => LandmarkerResult }).detectForVideo(
        video,
        Math.max(now, this.lastFrameTs + 1),
      );
      this.lastFrameTs = Math.max(now, this.lastFrameTs + 1);
      this.frames++;
      if (this.fpsT === 0) this.fpsT = now;
      if (now - this.fpsT >= 500) {
        this.fps = (this.frames * 1000) / (now - this.fpsT);
        this.frames = 0;
        this.fpsT = now;
      }
      this.handleResult(res, now);
      this.draw(video, canvas, res);
    } catch (err) {
      this.stop();
      events.onStatus?.({ hands: 0, gesture: `手势模型加载失败：${(err as Error).message}`, fps: 0 });
    }
  };

  private handleResult(res: LandmarkerResult, now: number): void {
    const { events } = this.opts;
    const hands = res.landmarks || [];
    const names = (res.handedness || []).map((h) => h?.[0]?.categoryName || '');
    const seen = new Set<string>();
    const pinches: Array<{ key: string; x: number; y: number }> = [];
    const poses: HandPose[] = [];
    const openPalms: Array<{ x: number; y: number }> = [];

    hands.forEach((lm, i) => {
      if (!lm || lm.length < 21) return;
      const pose = classifyHandPose(lm);
      poses.push(pose);
      if (pose.gesture === 'open') openPalms.push({ x: 1 - pose.palm.x, y: pose.palm.y });
      // 镜像 x，让屏幕方向与自拍预览一致
      const mx = 1 - pose.pinchPoint.x;
      const my = pose.pinchPoint.y;
      const key = names[i] || `hand-${i}`;
      seen.add(key);
      let tr = this.tracks.get(key);
      if (!tr) {
        tr = { pinching: false, lastX: mx, lastY: my, openSince: null, fistSince: null, fired: false, lastSeen: now };
        this.tracks.set(key, tr);
      }
      tr.lastSeen = now;
      if (pose.gesture === 'pinch') {
        if (!tr.pinching) {
          tr.pinching = true;
          tr.lastX = mx;
          tr.lastY = my;
          events.onPinchStart?.(mx, my);
        }
        pinches.push({ key, x: mx, y: my });
      } else {
        if (tr.pinching) events.onPinchEnd?.();
        tr.pinching = false;
      }
      // 保持类手势（张开/握拳）
      if (pose.gesture === 'open' && tr.openSince === null) tr.openSince = now;
      if (pose.gesture !== 'open') {
        tr.openSince = null;
        if (pose.gesture !== 'fist') tr.fired = false;
      }
      if (pose.gesture === 'fist' && tr.fistSince === null) tr.fistSince = now;
      if (pose.gesture !== 'fist') {
        tr.fistSince = null;
        if (pose.gesture !== 'open') tr.fired = false;
      }
      if (!tr.fired && pose.gesture === 'open' && tr.openSince !== null && now - tr.openSince >= HOLD_MS) {
        tr.fired = true;
        events.onToggleAuto?.();
      }
      if (!tr.fired && pose.gesture === 'fist' && tr.fistSince !== null && now - tr.fistSince >= HOLD_MS) {
        tr.fired = true;
        events.onReset?.();
      }
    });

    // 清理消失的手
    for (const [key, tr] of this.tracks) {
      if (!seen.has(key)) {
        if (tr.pinching) events.onPinchEnd?.();
        tr.pinching = false;
        this.tracks.delete(key);
      }
    }

    // 双手捏合 → 缩放；单手捏合 → 拖拽旋转（每次只发一个位移）
    if (pinches.length >= 2) {
      const [a, b] = pinches;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (this._prevTwoDist > 0.01 && d > 0.01) events.onZoom?.(d / this._prevTwoDist);
      this._prevTwoDist = d;
    } else {
      this._prevTwoDist = 0;
      if (pinches.length === 1) {
        const p = pinches[0];
        const tr = this.tracks.get(p.key)!;
        const dx = p.x - tr.lastX;
        const dy = p.y - tr.lastY;
        tr.lastX = p.x;
        tr.lastY = p.y;
        if (Math.abs(dx) + Math.abs(dy) > 1e-4) events.onMove?.(dx, dy);
      }
    }

    // 张开手掌左右快划 → 切时间
    if (openPalms.length === 1) {
      const palm = openPalms[0];
      this.swipeHist.push({ t: now, x: palm.x });
      while (this.swipeHist.length && now - this.swipeHist[0].t > 160) this.swipeHist.shift();
      if (this.swipeHist.length >= 2 && now - this.lastSwipeAt > 900) {
        const first = this.swipeHist[0];
        const last = this.swipeHist[this.swipeHist.length - 1];
        const dt = (last.t - first.t) / 1000;
        if (dt > 0.03) {
          const speed = (last.x - first.x) / dt;
          if (Math.abs(speed) > 1.6) {
            events.onSwipe?.(speed > 0 ? 'right' : 'left');
            this.lastSwipeAt = now;
            this.swipeHist = [];
          }
        }
      }
    } else {
      this.swipeHist = [];
    }

    // 双手张开合拢 → 收成徽章
    if (openPalms.length >= 2) {
      const d = Math.hypot(openPalms[0].x - openPalms[1].x, openPalms[0].y - openPalms[1].y);
      if (d < 0.22) {
        if (this.gatherSince === null) this.gatherSince = now;
        if (!this.gatherFired && now - this.gatherSince >= 260) {
          this.gatherFired = true;
          events.onGather?.();
        }
      } else if (d > 0.34) {
        this.gatherSince = null;
        this.gatherFired = false;
      }
    } else {
      this.gatherSince = null;
      if (openPalms.length < 1) this.gatherFired = false;
    }

    const summary =
      pinches.length >= 2 ? 'two-pinch' : poses.map((p) => p.gesture).join('+') || 'none';
    const labels: Record<string, string> = {
      pinch: '捏合 · 拖动旋转',
      open: '张开手掌 · 保持切换自动旋转',
      fist: '握拳 · 保持重置视角',
      point: '指向',
      none: '追踪中',
    };
    const gestureText =
      pinches.length >= 2
        ? '双手捏合 · 开合缩放'
        : poses.map((p) => labels[p.gesture] || p.gesture).join(' / ') || '举起手试试';
    events.onStatus?.({ hands: hands.length, gesture: gestureText, fps: this.fps });
  }

  private draw(video: HTMLVideoElement, canvas: HTMLCanvasElement, res: LandmarkerResult): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.save();
    // 镜像自拍画面
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, w, h);
    ctx.restore();
    const lm = res.landmarks || [];
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(185,165,255,0.85)';
    for (const hand of lm) {
      if (!hand) continue;
      for (const [a, b] of HAND_CONNECTIONS) {
        if (!hand[a] || !hand[b]) continue;
        ctx.beginPath();
        ctx.moveTo((1 - hand[a].x) * w, hand[a].y * h);
        ctx.lineTo((1 - hand[b].x) * w, hand[b].y * h);
        ctx.stroke();
      }
      for (const p of hand) {
        ctx.fillStyle = '#8fe3c0';
        ctx.beginPath();
        ctx.arc((1 - p.x) * w, p.y * h, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}
