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
uniform float uFocal;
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
  vec3 j0 = vec3(uFocal * iz, 0.0, -uFocal * pc.x * iz * iz);
  vec3 j1 = vec3(0.0, -uFocal * iz, uFocal * pc.y * iz * iz);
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

  vec2 centerPx = vec2(uFocal * pc.x * iz + 0.5 * uViewport.x, -uFocal * pc.y * iz + 0.5 * uViewport.y);
  vec2 posPx = centerPx + off;
  vec2 ndc = vec2(posPx.x / uViewport.x * 2.0 - 1.0, 1.0 - posPx.y / uViewport.y * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vLocal;
in vec3 vColor;
in float vAlpha;
out vec4 outColor;
void main() {
  float r2 = dot(vLocal, vLocal);
  if (r2 > 9.0) discard;
  float a = vAlpha * exp(-0.5 * r2);
  if (a < 0.003) discard;
  outColor = vec4(vColor, a);
}`;

const FOV = (32 * Math.PI) / 180;
const MAX_TEX_WIDTH = 4096;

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
    for (const name of ['uData', 'uTexW', 'uCamPos', 'uCamX', 'uCamY', 'uCamZ', 'uFocal', 'uViewport']) {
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
    if (!this.gaussians || !this.gaussians.count) return;
    if (!this.autoRotate && !this.dirty) return;
    this.renderNow(now / 1000);
  };

  /** 立即渲染一帧（导出截图用）。 */
  renderNow(t: number): void {
    const g = this.gaussians;
    const gl = this.gl;
    if (!g || !g.count) {
      gl.clearColor(0.04, 0.045, 0.06, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (w < 2 || h < 2) return;

    const yaw = this.yaw + (this.autoRotate ? 0.2 * Math.sin(t * 0.5) : 0);
    const pitch = clamp(this.pitch + (this.autoRotate ? 0.05 * Math.sin(t * 0.37 + 1) : 0), -1.45, 1.45);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const [tx, ty, tz] = this.target;
    const eye: [number, number, number] = [
      tx - Math.sin(yaw) * cp * this.dist,
      ty + sp * this.dist,
      tz - Math.cos(yaw) * cp * this.dist,
    ];
    const f = normalize3([tx - eye[0], ty - eye[1], tz - eye[2]]);
    const xc = normalize3(cross3([0, 1, 0], f));
    const yc = cross3(f, xc);

    // 相机方向变化才重排；高斯很多时降低排序频率
    const moved = Math.abs(f[0] - this.lastF[0]) + Math.abs(f[1] - this.lastF[1]) + Math.abs(f[2] - this.lastF[2]) > 1e-5;
    const sortEvery = g.count > 400000 ? 4 : g.count > 150000 ? 2 : 1;
    this.sortCounter++;
    if (this.dirty || (moved && this.sortCounter >= sortEvery)) {
      this.sorter!.sort(g.centers, eye, f);
      this.indexData.set(this.sorter!.order);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.indexVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.indexData);
      this.lastF = f;
      this.sortCounter = 0;
      this.dirty = false;
    }

    gl.viewport(0, 0, w, h);
    gl.clearColor(0.039, 0.043, 0.055, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.dataTex);
    gl.uniform1i(this.loc.uData, 0);
    gl.uniform1i(this.loc.uTexW, this.texWidth);
    gl.uniform3f(this.loc.uCamPos, eye[0], eye[1], eye[2]);
    gl.uniform3f(this.loc.uCamX, xc[0], xc[1], xc[2]);
    gl.uniform3f(this.loc.uCamY, yc[0], yc[1], yc[2]);
    gl.uniform3f(this.loc.uCamZ, f[0], f[1], f[2]);
    gl.uniform1f(this.loc.uFocal, (0.5 * h) / Math.tan(FOV / 2));
    gl.uniform2f(this.loc.uViewport, w, h);

    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, g.count);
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
