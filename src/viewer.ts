import type { Gaussians } from './gaussian';
import { clamp, cross3, normalize3 } from './math';
import { DepthSorter } from './sort';

const VERT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uData;
uniform int uTexW;
uniform vec3 uCamPos;
uniform vec3 uCamX;
uniform vec3 uCamY;
uniform vec3 uCamZ;
uniform float uFocalX;
uniform float uFocalY;
uniform vec2 uCenter;
uniform vec2 uViewport;

in vec2 aCorner;
in uint aIndex;

out vec2 vLocal;
out vec3 vColor;
out float vAlpha;

void main() {
  int idx = int(aIndex);
  int col = idx % uTexW;
  int row = idx / uTexW;
  vec4 d0 = texelFetch(uData, ivec2(col, row * 4 + 0), 0);
  vec4 d1 = texelFetch(uData, ivec2(col, row * 4 + 1), 0);
  vec4 d2 = texelFetch(uData, ivec2(col, row * 4 + 2), 0);
  vec4 d3 = texelFetch(uData, ivec2(col, row * 4 + 3), 0);

  vec3 p = d0.xyz - uCamPos;
  vec3 pc = vec3(dot(uCamX, p), dot(uCamY, p), dot(uCamZ, p));
  if (pc.z < 0.05) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float iz = 1.0 / pc.z;
  // 屏幕空间雅可比（像素单位，y 向下）
  vec3 j0 = vec3(uFocalX * iz, 0.0, -uFocalX * pc.x * iz * iz);
  vec3 j1 = vec3(0.0, -uFocalY * iz, uFocalY * pc.y * iz * iz);
  float xx = d1.x, xy = d1.y, xz = d1.z, yy = d1.w, yz = d2.x, zz = d2.y;
  vec3 s0 = vec3(xx * j0.x + xy * j0.y + xz * j0.z, xy * j0.x + yy * j0.y + yz * j0.z, xz * j0.x + yz * j0.y + zz * j0.z);
  vec3 s1 = vec3(xx * j1.x + xy * j1.y + xz * j1.z, xy * j1.x + yy * j1.y + yz * j1.z, xz * j1.x + yz * j1.y + zz * j1.z);
  float a = dot(j0, s0) + 0.3;
  float b = dot(j0, s1);
  float c = dot(j1, s1) + 0.3;
  float mid = 0.5 * (a + c);
  float dd = 0.5 * (a - c);
  float rr = sqrt(dd * dd + b * b);
  float l1 = max(mid + rr, 0.0);
  float l2 = max(mid - rr, 0.0);
  float theta = 0.5 * atan(2.0 * b, dd);
  vec2 e1 = vec2(cos(theta), sin(theta)) * sqrt(l1);
  vec2 e2 = vec2(-sin(theta), cos(theta)) * sqrt(l2);

  float lim = 0.4 * max(uViewport.x, uViewport.y);
  float r1 = length(e1);
  float r2 = length(e2);
  float k1 = r1 > lim ? lim / r1 : 1.0;
  float k2 = r2 > lim ? lim / r2 : 1.0;
  vec2 off = 3.0 * (e1 * aCorner.x * k1 + e2 * aCorner.y * k2);
  vLocal = aCorner * vec2(k1, k2) * 3.0;
  vColor = d3.rgb;
  vAlpha = d0.w;

  vec2 centerPx = uCenter + vec2(uFocalX * pc.x * iz, -uFocalY * pc.y * iz);
  vec2 posPx = centerPx + off;
  vec2 ndc = vec2(posPx.x / uViewport.x * 2.0 - 1.0, 1.0 - posPx.y / uViewport.y * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vLocal;
in vec3 vColor;
in float vAlpha;
uniform vec3 uTint;
uniform float uSat;
out vec4 outColor;
void main() {
  float r2 = dot(vLocal, vLocal);
  if (r2 > 9.0) discard;
  float a = vAlpha * exp(-0.5 * r2);
  if (a < 0.003) discard;
  vec3 c = vColor * uTint;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, uSat);
  outColor = vec4(c, a);
}`;

export type TimeOfDay = 'dawn' | 'noon' | 'night';
export const TIME_OF_DAY_LABELS: Record<TimeOfDay, string> = { dawn: '晨', noon: '午', night: '夜' };
const GRADES: Record<TimeOfDay, { tint: [number, number, number]; sat: number }> = {
  dawn: { tint: [1.1, 0.97, 0.88], sat: 1.08 },
  noon: { tint: [1, 1, 1], sat: 1 },
  night: { tint: [0.68, 0.78, 1.16], sat: 0.82 },
};

const FOV = (32 * Math.PI) / 180;
const MAX_TEX_WIDTH = 4096;
/** VR 中卡片放在用户前方 1.6 米、与视线同高。 */
const XR_SCENE_OFFSET: [number, number, number] = [0, 0, -1.6];

export interface EyeCamera {
  /** 传给着色器的“相机位置”（已扣掉场景偏移）。 */
  origin: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  forward: [number, number, number];
  focalX: number;
  focalY: number;
  centerX: number;
  centerY: number;
}

/** 从 WebXR 的 view 变换矩阵 + 投影矩阵得到本渲染器用的相机参数。 */
export function xrCameraFromView(
  m: ArrayLike<number>,
  p: ArrayLike<number>,
  W: number,
  H: number,
  sceneOffset: [number, number, number] = XR_SCENE_OFFSET,
): EyeCamera {
  const eye: [number, number, number] = [m[12], m[13], m[14]];
  return {
    origin: [eye[0] - sceneOffset[0], eye[1] - sceneOffset[1], eye[2] - sceneOffset[2]],
    right: normalize3([m[0], m[1], m[2]]),
    up: normalize3([m[4], m[5], m[6]]),
    forward: normalize3([-m[8], -m[9], -m[10]]),
    focalX: p[0] * (W * 0.5),
    focalY: p[5] * (H * 0.5),
    centerX: W * 0.5 - p[8] * (W * 0.5),
    centerY: H * 0.5 + p[9] * (H * 0.5),
  };
}

export class SplatViewer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private quadVbo: WebGLBuffer;
  private indexVbo: WebGLBuffer;
  private dataTex: WebGLTexture;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private indexAttr: number;
  private cornerAttr: number;

  private gaussians: Gaussians | null = null;
  private sorter: DepthSorter | null = null;
  private indexData: Uint32Array = new Uint32Array(0);
  private texWidth = 1;

  // camera
  private yaw = 0;
  private pitch = 0;
  private dist = 1.8;
  private target: [number, number, number] = [0, 0, 0];
  private fitDist = 1.8;

  autoRotate = true;

  private dirty = true;
  private raf = 0;
  private lastTime = 0;
  private lastF: [number, number, number] = [0, 0, 0];
  private fpsFrames = 0;
  private fpsAccum = 0;
  private sortCounter = 0;
  private fps = 0;
  private onStats: ((fps: number) => void) | null = null;

  private pointers = new Map<number, { x: number; y: number }>();
  private pinchStart = 0;
  private pinchDist = 0;

  // WebXR
  private xrSession: XRSession | null = null;
  private xrRefSpace: XRReferenceSpace | null = null;
  private xrLayer: XRWebGLLayer | null = null;
  private xrChangeCb: ((active: boolean) => void) | null = null;
  private arStatusCb: ((text: string) => void) | null = null;
  private xrMode: 'vr' | 'ar' = 'vr';
  private xrHitSource: XRHitTestSource | null = null;
  private xrAnchor: [number, number, number] | null = null;
  private unfoldStart = -1;
  private unfoldDur = 900;
  private timeOfDay: TimeOfDay = 'noon';
  private lastCam: EyeCamera | null = null;
  private lastYaw = 0;
  private lastPitch = 0;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2，无法渲染 3D 高斯');
    this.gl = gl;

    this.program = this.createProgram(VERT, FRAG);
    const gl2 = gl;
    this.cornerAttr = gl2.getAttribLocation(this.program, 'aCorner');
    this.indexAttr = gl2.getAttribLocation(this.program, 'aIndex');
    for (const name of ['uData', 'uTexW', 'uCamPos', 'uCamX', 'uCamY', 'uCamZ', 'uFocalX', 'uFocalY', 'uCenter', 'uViewport', 'uTint', 'uSat']) {
      this.loc[name] = gl2.getUniformLocation(this.program, name);
    }

    this.vao = gl2.createVertexArray()!;
    gl2.bindVertexArray(this.vao);

    this.quadVbo = gl2.createBuffer()!;
    gl2.bindBuffer(gl2.ARRAY_BUFFER, this.quadVbo);
    gl2.bufferData(gl2.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl2.STATIC_DRAW);
    gl2.enableVertexAttribArray(this.cornerAttr);
    gl2.vertexAttribPointer(this.cornerAttr, 2, gl2.FLOAT, false, 0, 0);

    this.indexVbo = gl2.createBuffer()!;
    gl2.bindBuffer(gl2.ARRAY_BUFFER, this.indexVbo);
    gl2.bufferData(gl2.ARRAY_BUFFER, 4, gl2.DYNAMIC_DRAW);
    gl2.enableVertexAttribArray(this.indexAttr);
    gl2.vertexAttribIPointer(this.indexAttr, 1, gl2.UNSIGNED_INT, 0, 0);
    gl2.vertexAttribDivisor(this.indexAttr, 1);

    gl2.bindVertexArray(null);

    this.dataTex = gl2.createTexture()!;
    gl2.bindTexture(gl2.TEXTURE_2D, this.dataTex);
    gl2.texParameteri(gl2.TEXTURE_2D, gl2.TEXTURE_MIN_FILTER, gl2.NEAREST);
    gl2.texParameteri(gl2.TEXTURE_2D, gl2.TEXTURE_MAG_FILTER, gl2.NEAREST);
    gl2.texParameteri(gl2.TEXTURE_2D, gl2.TEXTURE_WRAP_S, gl2.CLAMP_TO_EDGE);
    gl2.texParameteri(gl2.TEXTURE_2D, gl2.TEXTURE_WRAP_T, gl2.CLAMP_TO_EDGE);

    canvas.addEventListener('webglcontextlost', (e) => {
      console.error('[splat-card] webgl context lost', (e as WebGLContextEvent).statusMessage || '', Date.now());
    });
    this.bindEvents();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.raf = requestAnimationFrame(this.loop);
  }

  onFrameStats(cb: (fps: number) => void): void {
    this.onStats = cb;
  }

  onXRChange(cb: (active: boolean) => void): void {
    this.xrChangeCb = cb;
  }

  get xrActive(): boolean {
    return this.xrSession !== null;
  }

  /** 浏览器/头显是否支持 immersive-vr（Quest Browser、PICO Browser、Wolvic 都支持）。 */
  static async isVRSupported(): Promise<boolean> {
    const xr = (navigator as unknown as { xr?: XRSystem }).xr;
    if (!xr || typeof xr.isSessionSupported !== 'function') return false;
    try {
      return await xr.isSessionSupported('immersive-vr');
    } catch {
      return false;
    }
  }

  static async isARSupported(): Promise<boolean> {
    const xr = (navigator as unknown as { xr?: XRSystem }).xr;
    if (!xr || typeof xr.isSessionSupported !== 'function') return false;
    try {
      return await xr.isSessionSupported('immersive-ar');
    } catch {
      return false;
    }
  }

  onARStatus(cb: (text: string) => void): void {
    this.arStatusCb = cb;
  }

  /** 把卡片放到真实平面上（Android Chrome ARCore / 支持的头显透视）。 */
  async enterAR(): Promise<void> {
    const xr = (navigator as unknown as { xr?: XRSystem }).xr;
    if (!xr) throw new Error('当前浏览器不支持 WebXR AR（需要 Android Chrome + ARCore）');
    if (this.xrSession) return;
    const session = await xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['local-floor'],
    });
    try {
      await this.gl.makeXRCompatible();
      const layer = new XRWebGLLayer(session, this.gl, {
        antialias: false,
        alpha: true,
        depth: false,
        stencil: false,
        ignoreDepthValues: true,
      });
      session.updateRenderState({ baseLayer: layer });
      const refSpace = (await session.requestReferenceSpace('local')) as XRReferenceSpace;
      const viewerSpace = await session.requestReferenceSpace('viewer');
      const hit = session.requestHitTestSource
        ? ((await session.requestHitTestSource({ space: viewerSpace })) ?? null)
        : null;
      this.xrMode = 'ar';
      this.xrHitSource = hit;
      this.xrAnchor = null;
      this.xrSession = session;
      this.xrLayer = layer;
      this.xrRefSpace = refSpace;
      session.addEventListener('end', this.onXRSessionEnd);
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.xrChangeCb?.(true);
      this.arStatusCb?.('移动手机寻找平面…');
      session.requestAnimationFrame(this.xrFrame);
    } catch (err) {
      try {
        await session.end();
      } catch {
        // ignore
      }
      throw err;
    }
  }

  async enterVR(): Promise<void> {
    const xr = (navigator as unknown as { xr?: XRSystem }).xr;
    if (!xr) throw new Error('当前浏览器不支持 WebXR，请用头显自带浏览器（PICO Browser / Meta Quest Browser）打开');
    if (this.xrSession) return;
    const session = await xr.requestSession('immersive-vr', {
      optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
    });
    try {
      await this.gl.makeXRCompatible();
      const layer = new XRWebGLLayer(session, this.gl, {
        antialias: false,
        alpha: false,
        depth: false,
        stencil: false,
        ignoreDepthValues: true,
      });
      session.updateRenderState({ baseLayer: layer });
      const refSpace = (await session.requestReferenceSpace('local')) as XRReferenceSpace;
      this.xrMode = 'vr';
      this.xrHitSource = null;
      this.xrAnchor = null;
      this.xrSession = session;
      this.xrLayer = layer;
      this.xrRefSpace = refSpace;
      session.addEventListener('end', this.onXRSessionEnd);
      // 暂停 2D 的 rAF 循环，改由 XR 会话驱动
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.xrChangeCb?.(true);
      session.requestAnimationFrame(this.xrFrame);
    } catch (err) {
      try {
        await session.end();
      } catch {
        // ignore
      }
      throw err;
    }
  }

  async exitVR(): Promise<void> {
    if (this.xrSession) {
      try {
        await this.xrSession.end();
      } catch {
        // 某些运行时在头显里 end() 会抛，忽略
      }
    }
  }

  private onXRSessionEnd = (): void => {
    this.xrSession = null;
    this.xrRefSpace = null;
    this.xrLayer = null;
    this.xrMode = 'vr';
    this.xrHitSource = null;
    this.xrAnchor = null;
    this.xrChangeCb?.(false);
    this.lastTime = 0;
    if (!this.raf) this.raf = requestAnimationFrame(this.loop);
  };

  private xrFrame = (time: DOMHighResTimeStamp, frame: XRFrame): void => {
    const session = this.xrSession;
    const layer = this.xrLayer;
    const refSpace = this.xrRefSpace;
    if (!session || !layer || !refSpace) return;
    session.requestAnimationFrame(this.xrFrame);

    // 手柄摇杆：左右/上下转动观察角度（xr-standard: axes[2], axes[3]）
    for (const src of session.inputSources) {
      const gp = src.gamepad;
      if (gp && gp.axes.length >= 4) {
        const x = gp.axes[2] ?? 0;
        const y = gp.axes[3] ?? 0;
        if (Math.abs(x) > 0.15) this.yaw -= x * 0.035;
        if (Math.abs(y) > 0.15) this.pitch = clamp(this.pitch + y * 0.035, -1.2, 1.2);
      }
    }

    const pose = frame.getViewerPose(refSpace);
    if (!pose) return;
    const gl = this.gl;
    const g = this.gaussians;
    const isAR = this.xrMode === 'ar';
    // AR：找到平面后把场景锚定在命中点
    if (isAR && !this.xrAnchor && this.xrHitSource) {
      const hits = frame.getHitTestResults(this.xrHitSource);
      if (hits.length) {
        const hp = hits[0].getPose(refSpace);
        if (hp) {
          const pos = hp.transform.position;
          this.xrAnchor = [pos.x, pos.y, pos.z];
          this.arStatusCb?.('已放到平面 · 转动手机看它');
        }
      }
    }
    if (!g || !g.count) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, layer.framebufferWidth, layer.framebufferHeight);
    if (isAR) gl.clearColor(0, 0, 0, 0);
    else gl.clearColor(0.039, 0.043, 0.055, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.dataTex);
    gl.uniform1i(this.loc.uData, 0);
    gl.uniform1i(this.loc.uTexW, this.texWidth);
    gl.bindVertexArray(this.vao);

    const t = (typeof time === 'number' ? time : performance.now()) / 1000;
    for (const view of pose.views) {
      const vp = layer.getViewport(view);
      if (!vp) continue;
      // XR 视角用 view 变换矩阵 + 投影矩阵驱动，兼容非对称视锥
      const W = vp.width;
      const H = vp.height;
      const offset = isAR ? this.xrAnchor : XR_SCENE_OFFSET;
      if (isAR && !offset) continue;
      const cam = xrCameraFromView(view.transform.matrix, view.projectionMatrix, W, H, offset as [number, number, number]);
      gl.viewport(vp.x, vp.y, W, H);
      this.drawSplats(cam, W, H, t, true);
    }
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  private createProgram(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error('着色器编译失败：' + gl.getShaderInfoLog(sh));
      }
      return sh;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('着色器链接失败：' + gl.getProgramInfoLog(prog));
    }
    return prog;
  }

  private bindEvents(): void {
    const c = this.canvas;
    c.style.touchAction = 'none';
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinchStart = Math.hypot(a.x - b.x, a.y - b.y);
        this.pinchDist = this.dist;
      }
    });
    c.addEventListener('pointermove', (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) return;
      const cur = { x: e.clientX, y: e.clientY };
      this.pointers.set(e.pointerId, cur);
      if (this.pointers.size === 1) {
        const dx = cur.x - prev.x;
        const dy = cur.y - prev.y;
        this.yaw -= dx * 0.006;
        this.pitch = clamp(this.pitch + dy * 0.006, -1.2, 1.2);
        this.dirty = true;
      } else if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.pinchStart > 0) {
          this.dist = clamp(this.pinchDist * (this.pinchStart / Math.max(d, 1)), this.fitDist * 0.35, this.fitDist * 4);
          this.dirty = true;
        }
      }
    });
    const release = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      this.pinchStart = 0;
    };
    c.addEventListener('pointerup', release);
    c.addEventListener('pointercancel', release);
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.dist = clamp(this.dist * Math.exp(e.deltaY * 0.0012), this.fitDist * 0.35, this.fitDist * 4);
        this.dirty = true;
      },
      { passive: false },
    );
    c.addEventListener('dblclick', () => this.resetView());
    c.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, navigator.maxTouchPoints > 0 ? 1.5 : 2);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.dirty = true;
    }
  }

  setGaussians(g: Gaussians): void {
    this.gaussians = g;
    const gl = this.gl;
    const n = g.count;
    this.indexData = new Uint32Array(n);
    this.sorter = n ? new DepthSorter(n) : null;

    if (!n) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.indexVbo);
      gl.bufferData(gl.ARRAY_BUFFER, 4, gl.DYNAMIC_DRAW);
      this.dirty = true;
      return;
    }
    // 纹理：[中心 xyz + opacity, 协方差 1, 协方差 2, 颜色 rgb]
    this.texWidth = Math.min(n, MAX_TEX_WIDTH);
    const rows = Math.ceil(n / this.texWidth);
    const data = new Float32Array(this.texWidth * rows * 4 * 4);
    for (let i = 0; i < n; i++) {
      const col = i % this.texWidth;
      const row = Math.floor(i / this.texWidth);
      const o0 = (row * 4 + 0) * this.texWidth * 4 + col * 4;
      const o1 = (row * 4 + 1) * this.texWidth * 4 + col * 4;
      const o2 = (row * 4 + 2) * this.texWidth * 4 + col * 4;
      const o3 = (row * 4 + 3) * this.texWidth * 4 + col * 4;
      data[o0] = g.centers[i * 3];
      data[o0 + 1] = g.centers[i * 3 + 1];
      data[o0 + 2] = g.centers[i * 3 + 2];
      data[o0 + 3] = g.opacity[i];
      data[o1] = g.cov[i * 6];
      data[o1 + 1] = g.cov[i * 6 + 1];
      data[o1 + 2] = g.cov[i * 6 + 2];
      data[o1 + 3] = g.cov[i * 6 + 3];
      data[o2] = g.cov[i * 6 + 4];
      data[o2 + 1] = g.cov[i * 6 + 5];
      data[o3] = g.colors[i * 3];
      data[o3 + 1] = g.colors[i * 3 + 1];
      data[o3 + 2] = g.colors[i * 3 + 2];
      data[o3 + 3] = 1;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.dataTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.texWidth, rows * 4, 0, gl.RGBA, gl.FLOAT, data);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.indexVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.indexData.byteLength, gl.DYNAMIC_DRAW);

    this.fit();
    this.dirty = true;
  }

  private fit(): void {
    const g = this.gaussians;
    if (!g || !g.count) return;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < g.count; i++) {
      const x = g.centers[i * 3], y = g.centers[i * 3 + 1], z = g.centers[i * 3 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    this.target = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
    const radius = 0.5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 0.5;
    this.fitDist = (radius / Math.sin(FOV / 2)) * 0.9;
    this.resetView();
  }

  resetView(): void {
    this.yaw = 0;
    this.pitch = 0;
    this.dist = this.fitDist;
    this.dirty = true;
  }

  setAutoRotate(on: boolean): void {
    this.autoRotate = on;
    this.dirty = true;
  }

  /** 外部驱动（隔空手势）：屏幕像素等效位移，向右/向下为正 */
  orbitBy(dx: number, dy: number): void {
    this.yaw -= dx * 0.006;
    this.pitch = clamp(this.pitch + dy * 0.006, -1.2, 1.2);
    this.dirty = true;
  }

  /** PinchDrop 式"展开"动画：从远处拉近到正常距离 */
  playUnfold(dur = 900): void {
    this.unfoldStart = performance.now();
    this.unfoldDur = Math.max(100, dur);
    this.dirty = true;
  }

  /** 外部驱动（隔空手势）：factor > 1 拉近（相机距离变小） */
  zoomBy(factor: number): void {
    if (!(factor > 0)) return;
    this.dist = clamp(this.dist / factor, this.fitDist * 0.35, this.fitDist * 4);
    this.dirty = true;
  }

  private loop = (now: number): void => {
    this.raf = requestAnimationFrame(this.loop);
    const dt = this.lastTime ? now - this.lastTime : 16;
    this.lastTime = now;
    this.fpsFrames++;
    this.fpsAccum += dt;
    if (this.fpsAccum >= 500) {
      this.fps = (this.fpsFrames * 1000) / this.fpsAccum;
      this.fpsFrames = 0;
      this.fpsAccum = 0;
      this.onStats?.(this.fps);
    }
    if (this.xrSession) return;
    if (!this.gaussians || !this.gaussians.count) return;
    if (!this.autoRotate && !this.dirty && this.unfoldStart < 0) return;
    this.renderNow(now / 1000);
  };

  /** 2D 视角的相机（轨道相机）。 */
  private orbitCamera(t: number): EyeCamera {
    const yaw = this.yaw + (this.autoRotate ? 0.2 * Math.sin(t * 0.5) : 0);
    const pitch = clamp(this.pitch + (this.autoRotate ? 0.05 * Math.sin(t * 0.37 + 1) : 0), -1.45, 1.45);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const [tx, ty, tz] = this.target;
    let distEff = this.dist;
    if (this.unfoldStart >= 0) {
      const p = clamp((performance.now() - this.unfoldStart) / this.unfoldDur, 0, 1);
      const ease = 1 - Math.pow(1 - p, 3);
      distEff = this.dist * (1 + 1.8 * (1 - ease));
      if (p >= 1) this.unfoldStart = -1;
    }
    const eye: [number, number, number] = [
      tx - Math.sin(yaw) * cp * distEff,
      ty + sp * distEff,
      tz - Math.cos(yaw) * cp * distEff,
    ];
    const f = normalize3([tx - eye[0], ty - eye[1], tz - eye[2]]);
    const xc = normalize3(cross3([0, 1, 0], f));
    const yc = cross3(f, xc);
    const h = this.canvas.height;
    const focal = (0.5 * h) / Math.tan(FOV / 2);
    const cam: EyeCamera = {
      origin: eye,
      right: xc,
      up: yc,
      forward: f,
      focalX: focal,
      focalY: focal,
      centerX: this.canvas.width * 0.5,
      centerY: h * 0.5,
    };
    this.lastCam = cam;
    this.lastYaw = yaw;
    this.lastPitch = pitch;
    return cam;
  }

  /** 供环境粒子做视差用的当前取景角度（弧度）。 */
  getViewAngles(): { yaw: number; pitch: number } {
    return { yaw: this.lastYaw, pitch: this.lastPitch };
  }

  /** 一图三时：晨 / 午 / 夜。 */
  setTimeOfDay(mode: TimeOfDay): void {
    this.timeOfDay = mode;
    this.dirty = true;
  }

  getTimeOfDay(): TimeOfDay {
    return this.timeOfDay;
  }

  /**
   * 从真实的高斯点云里采样屏幕坐标 + 颜色（供"真·点云捏取"粒子用）。
   * 返回舞台 CSS 像素坐标（0..clientWidth/Height）。
   */
  sampleGaussians(n: number): Array<{ x: number; y: number; r: number; g: number; b: number }> {
    const g = this.gaussians;
    if (!g || !g.count) return [];
    const cam = this.lastCam ?? this.orbitCamera(performance.now() / 1000);
    const cw = this.canvas.clientWidth || 1;
    const ch = this.canvas.clientHeight || 1;
    const sx = cw / Math.max(1, this.canvas.width);
    const sy = ch / Math.max(1, this.canvas.height);
    const out: Array<{ x: number; y: number; r: number; g: number; b: number }> = [];
    const tries = n * 3;
    for (let k = 0; k < tries && out.length < n; k++) {
      const i = Math.floor(Math.random() * g.count);
      const cx = g.centers[i * 3];
      const cy = g.centers[i * 3 + 1];
      const cz = g.centers[i * 3 + 2];
      const px = cx - cam.origin[0];
      const py = cy - cam.origin[1];
      const pz = cz - cam.origin[2];
      const xc = px * cam.right[0] + py * cam.right[1] + pz * cam.right[2];
      const yc = px * cam.up[0] + py * cam.up[1] + pz * cam.up[2];
      const zc = px * cam.forward[0] + py * cam.forward[1] + pz * cam.forward[2];
      if (zc <= 0.05) continue;
      const sxPx = cam.centerX + (cam.focalX * xc) / zc;
      const syPx = cam.centerY - (cam.focalY * yc) / zc;
      const x = sxPx * sx;
      const y = syPx * sy;
      if (x < 0 || y < 0 || x > cw || y > ch) continue;
      const j = i * 3;
      out.push({ x, y, r: g.colors[j] * 255, g: g.colors[j + 1] * 255, b: g.colors[j + 2] * 255 });
    }
    return out;
  }

  /** 用 EyeCamera 绘制所有高斯；W×H 是该视口的像素尺寸。 */
  private drawSplats(cam: EyeCamera, W: number, H: number, t: number, forceSort: boolean): void {
    const g = this.gaussians;
    const gl = this.gl;
    if (!g || !g.count) return;

    // 相机方向变化才重排；高斯很多时降低排序频率
    const f = cam.forward;
    const moved = Math.abs(f[0] - this.lastF[0]) + Math.abs(f[1] - this.lastF[1]) + Math.abs(f[2] - this.lastF[2]) > 1e-5;
    const sortEvery = g.count > 400000 ? 4 : g.count > 150000 ? 2 : 1;
    this.sortCounter++;
    if (forceSort || this.dirty || (moved && this.sortCounter >= sortEvery)) {
      this.sorter!.sort(g.centers, cam.origin, cam.forward);
      this.indexData.set(this.sorter!.order);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.indexVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.indexData);
      this.lastF = cam.forward;
      this.sortCounter = 0;
      if (!forceSort) this.dirty = false;
    }

    gl.uniform1i(this.loc.uData, 0);
    gl.uniform1i(this.loc.uTexW, this.texWidth);
    gl.uniform3f(this.loc.uCamPos, cam.origin[0], cam.origin[1], cam.origin[2]);
    gl.uniform3f(this.loc.uCamX, cam.right[0], cam.right[1], cam.right[2]);
    gl.uniform3f(this.loc.uCamY, cam.up[0], cam.up[1], cam.up[2]);
    gl.uniform3f(this.loc.uCamZ, cam.forward[0], cam.forward[1], cam.forward[2]);
    gl.uniform1f(this.loc.uFocalX, cam.focalX);
    gl.uniform1f(this.loc.uFocalY, cam.focalY);
    gl.uniform2f(this.loc.uCenter, cam.centerX, cam.centerY);
    gl.uniform2f(this.loc.uViewport, W, H);
    const grade = GRADES[this.timeOfDay];
    gl.uniform3f(this.loc.uTint, grade.tint[0], grade.tint[1], grade.tint[2]);
    gl.uniform1f(this.loc.uSat, grade.sat);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, g.count);
    void t;
  }

  /** 立即渲染一帧 2D 画面（导出截图用）。XR 会话期间由 xrFrame 驱动。 */
  renderNow(t: number): void {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (w < 2 || h < 2) return;
    const g = this.gaussians;
    if (!g || !g.count) {
      gl.clearColor(0.04, 0.045, 0.06, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.039, 0.043, 0.055, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.dataTex);
    gl.bindVertexArray(this.vao);
    this.drawSplats(this.orbitCamera(t), w, h, t, false);
    gl.bindVertexArray(null);
  }

  /** 读取渲染结果与 GL 状态，供 e2e 排障。 */
  probe(): { error: number; center: number[]; corner: number[] } {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    gl.finish();
    const err = gl.getError();
    const read = (x: number, y: number) => {
      const px = new Uint8Array(4);
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return Array.from(px);
    };
    return { error: err, center: read((w / 2) | 0, (h / 2) | 0), corner: read(4, 4) };
  }

  /** 截取当前画面为 PNG。 */
  captureBlob(): Promise<Blob | null> {
    this.dirty = true;
    this.renderNow(performance.now() / 1000);
    return new Promise((resolve) => this.canvas.toBlob((b) => resolve(b), 'image/png'));
  }
}
