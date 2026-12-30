/** 真·3D 网格查看器：用 three.js r128 + GLTFLoader 直接渲染 GLB（贴图/光照/旋转/缩放），不经高斯采样。 */
type T = any;
const w = window as unknown as { THREE?: T };
let loading: Promise<void> | null = null;

function loadScript(src: string): Promise<void> {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => res();
    s.onerror = () => rej(new Error('脚本加载失败：' + src));
    document.head.appendChild(s);
  });
}

async function ensureThree(baseUrl: string): Promise<T> {
  if (!loading) {
    loading = (async () => {
      if (!w.THREE) await loadScript(new URL('vendor/three.min.js', baseUrl).href);
      if (w.THREE && !w.THREE.GLTFLoader) await loadScript(new URL('vendor/GLTFLoader.js', baseUrl).href);
    })();
  }
  await loading;
  if (!w.THREE) throw new Error('three.js 未加载');
  if (!w.THREE.GLTFLoader) throw new Error('GLTFLoader 未加载（models 解析不可用）');
  return w.THREE;
}

export class MeshViewer {
  private renderer: T = null;
  private scene: T = null;
  private camera: T = null;
  private root: T = null;
  private raf = 0;
  private yaw = 0.6;
  private pitch = 0.25;
  private dist = 2.4;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private bound = false;

  constructor(private canvas: HTMLCanvasElement) {}

  private bind(): void {
    if (this.bound) return;
    this.bound = true;
    this.canvas.addEventListener('pointerdown', (e) => { this.dragging = true; this.lastX = e.clientX; this.lastY = e.clientY; this.canvas.setPointerCapture(e.pointerId); });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.yaw -= (e.clientX - this.lastX) * 0.008;
      this.pitch = Math.max(-1.2, Math.min(1.2, this.pitch + (e.clientY - this.lastY) * 0.006));
      this.lastX = e.clientX; this.lastY = e.clientY;
    });
    const up = () => { this.dragging = false; };
    this.canvas.addEventListener('pointerup', up);
    this.canvas.addEventListener('pointercancel', up);
    this.canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.dist = Math.max(0.8, Math.min(8, this.dist * (e.deltaY > 0 ? 1.1 : 0.9))); }, { passive: false });
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop);
    if (!this.renderer) return;
    const c = this.canvas;
    const W = Math.max(1, c.clientWidth), H = Math.max(1, c.clientHeight);
    if (c.width !== Math.round(W * Math.min(devicePixelRatio || 1, 2)) || c.height !== Math.round(H * Math.min(devicePixelRatio || 1, 2))) {
      this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
      this.renderer.setSize(W, H, false);
      this.camera.aspect = W / H; this.camera.updateProjectionMatrix();
    }
    if (!this.dragging) this.yaw += 0.004;
    const cp = Math.cos(this.pitch);
    this.camera.position.set(Math.sin(this.yaw) * cp * this.dist, Math.sin(this.pitch) * this.dist, Math.cos(this.yaw) * cp * this.dist);
    this.camera.lookAt(0, 0, 0);
    this.renderer.render(this.scene, this.camera);
  };

  async open(glb: Uint8Array, baseUrl: string): Promise<void> {
    const THREE = await ensureThree(baseUrl);
    if (!this.renderer) {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
      this.renderer.outputEncoding = THREE.sRGBEncoding;
      this.scene = new THREE.Scene();
      this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
      this.scene.add(new THREE.AmbientLight(0xffffff, 0.85));
      const d = new THREE.DirectionalLight(0xffffff, 1.25); d.position.set(2, 3, 2); this.scene.add(d);
      const d2 = new THREE.DirectionalLight(0x88aaff, 0.5); d2.position.set(-2, -1, -2); this.scene.add(d2);
      this.bind();
      this.loop();
    }
    const loader = new THREE.GLTFLoader();
    const buf = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
    const gltf = await new Promise<T>((res, rej) => loader.parse(buf, '', res, rej));
    if (this.root) this.scene.remove(this.root);
    this.root = gltf.scene;
    const box = new THREE.Box3().setFromObject(this.root);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const center = box.getCenter(new THREE.Vector3());
    this.root.position.sub(center);
    this.root.scale.setScalar(1.6 / maxDim);
    this.scene.add(this.root);
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    try { this.renderer?.dispose(); } catch { /* ignore */ }
    this.renderer = null;
  }
}
