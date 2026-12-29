export interface DepthProgress {
  type: 'model-progress' | 'status';
  status?: string;
  stage?: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}

interface Pending {
  resolve: (depth: Float32Array) => void;
  reject: (err: Error) => void;
  onProgress: (p: DepthProgress) => void;
}

/** 浏览器端深度估计：在 Web Worker 里跑 Depth Anything V2 Small（ONNX q8, wasm）。 */
export class DepthClient {
  private worker: Worker;
  private pending = new Map<number, Pending>();
  private nextId = 1;

  constructor(baseUrl: string) {
    this.worker = new Worker(new URL('./depth.worker.ts', import.meta.url), { type: 'module', name: 'depth' });
    this.worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { type: string; id?: number; depth?: Float32Array; message?: string; stage?: string };
      if (msg.type === 'result' && msg.id != null) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        p?.resolve(msg.depth!);
      } else if (msg.type === 'error' && msg.id != null) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        p?.reject(new Error(msg.message || '深度估计失败'));
      } else if (msg.type === 'status' && msg.id != null) {
        this.pending.get(msg.id)?.onProgress({ type: 'status', stage: msg.stage });
      } else if (msg.type === 'model-progress') {
        for (const p of this.pending.values()) p.onProgress({ ...msg, type: 'model-progress' });
      }
    };
    this.worker.onerror = (e) => {
      const err = new Error(e.message || '深度估计 Worker 出错');
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
    this.worker.postMessage({ type: 'init', baseUrl });
  }

  run(image: string, width: number, height: number, onProgress?: (p: DepthProgress) => void): Promise<Float32Array> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress: onProgress || (() => {}) });
      this.worker.postMessage({ type: 'run', id, image, width, height });
    });
  }
}
