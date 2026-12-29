#!/usr/bin/env node
// 下载浏览器端深度模型（Depth Anything V2 Small, q8 ONNX）到 public/models。
// 默认走 hf-mirror（国内可达），可用 HF_ENDPOINT 覆盖。
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const MODEL_ID = 'onnx-community/depth-anything-v2-small';
const ENDPOINTS = (process.env.HF_ENDPOINT
  ? [process.env.HF_ENDPOINT]
  : ['https://hf-mirror.com', 'https://huggingface.co']
).map((e) => e.replace(/\/$/, ''));
const ROOT = join(import.meta.dirname, '..', 'public', 'models', MODEL_ID);
const FILES = [
  'config.json',
  'preprocessor_config.json',
  'onnx/model_quantized.onnx',
];

for (const file of FILES) {
  const dest = join(ROOT, file);
  try {
    const s = await stat(dest);
    if (s.size > 1000) { console.log('skip', file, (s.size / 1e6).toFixed(1) + 'MB'); continue; }
  } catch {}
  let lastErr = null;
  for (const endpoint of ENDPOINTS) {
    const url = `${endpoint}/${MODEL_ID}/resolve/main/${file}`;
    console.log('fetch', url);
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, buf);
      console.log('  saved', (buf.length / 1e6).toFixed(1) + 'MB');
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      console.log('  failed:', err.message);
    }
  }
  if (lastErr) throw lastErr;
}
