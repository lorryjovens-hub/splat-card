/// <reference lib="webworker" />
import { AutoModelForDepthEstimation, AutoProcessor, RawImage, env } from '@huggingface/transformers';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const MODEL_ID = 'onnx-community/depth-anything-v2-small';

let baseUrl = '';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Runner = { proc: any; model: any };
let runner: Runner | null = null;
let runnerPromise: Promise<Runner> | null = null;

/**
 * 不用 pipeline()：本地模型（allowRemoteModels=false）下它列不出目录里的
 * preprocessor_config.json，processor 会缺失。直接分别加载组件更稳。
 */
async function getRunner(): Promise<Runner> {
  if (runner) return runner;
  if (!runnerPromise) {
    runnerPromise = (async () => {
      env.allowLocalModels = true;
      env.allowRemoteModels = false;
      env.localModelPath = new URL('models/', baseUrl).href;
      const ortEnv = env.backends.onnx as unknown as { wasm: Record<string, unknown> };
      // Vite 会把这两个资源打成带 hash 的同源文件，页面运行时不依赖 CDN
      ortEnv.wasm.wasmPaths = {
        mjs: new URL(ortMjsUrl, baseUrl).href,
        wasm: new URL(ortWasmUrl, baseUrl).href,
      };
      ortEnv.wasm.numThreads = ctx.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
      ortEnv.wasm.proxy = false;
      const progress_callback = (info: Record<string, unknown>) =>
        ctx.postMessage({ type: 'model-progress', ...info });
      const [proc, model] = await Promise.all([
        AutoProcessor.from_pretrained(MODEL_ID, { progress_callback }),
        AutoModelForDepthEstimation.from_pretrained(MODEL_ID, {
          dtype: 'q8',
          device: 'wasm',
          progress_callback,
        }),
      ]);
      return { proc, model } as Runner;
    })();
  }
  try {
    runner = await runnerPromise;
    return runner;
  } catch (err) {
    runnerPromise = null;
    throw err;
  }
}

function bilinear(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  if (sw === dw && sh === dh) {
    out.set(src);
    return out;
  }
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(Math.max(((y + 0.5) * sh) / dh - 0.5, 0), sh - 1);
    const y0 = Math.floor(fy);
    const y1 = Math.min(y0 + 1, sh - 1);
    const wy = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.min(Math.max(((x + 0.5) * sw) / dw - 0.5, 0), sw - 1);
      const x0 = Math.floor(fx);
      const x1 = Math.min(x0 + 1, sw - 1);
      const wx = fx - x0;
      const a = src[y0 * sw + x0] * (1 - wx) + src[y0 * sw + x1] * wx;
      const b = src[y1 * sw + x0] * (1 - wx) + src[y1 * sw + x1] * wx;
      out[y * dw + x] = a * (1 - wy) + b * wy;
    }
  }
  return out;
}

ctx.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as {
    type: string;
    baseUrl?: string;
    id?: number;
    image?: string;
    width?: number;
    height?: number;
  };
  if (msg.type === 'init') {
    baseUrl = msg.baseUrl || '/';
    return;
  }
  if (msg.type !== 'run') return;
  const id = msg.id!;
  try {
    ctx.postMessage({ type: 'status', id, stage: 'infer' });
    const { proc, model } = await getRunner();
    const image = await RawImage.fromURL(msg.image!);
    const inputs = await proc(image);
    const output = await model(inputs);
    const pd = output?.predicted_depth as { dims?: number[]; data?: Float32Array } | undefined;
    if (!pd || !pd.dims || !pd.data) throw new Error('深度模型没有返回 predicted_depth');
    const dims = pd.dims;
    const sh = dims[dims.length - 2];
    const sw = dims[dims.length - 1];
    const data = pd.data;
    // 可能带 batch/通道维度：取最后 sw*sh 个元素
    const offset = data.length - sw * sh;
    const src = offset > 0 ? data.subarray(offset) : data;
    const resized = bilinear(src, sw, sh, msg.width!, msg.height!);
    ctx.postMessage({ type: 'result', id, depth: resized }, [resized.buffer]);
  } catch (err) {
    ctx.postMessage({ type: 'error', id, message: err instanceof Error ? err.message : String(err) });
  }
};
