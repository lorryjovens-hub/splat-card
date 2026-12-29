#!/usr/bin/env node
// 下载 MediaPipe Hand Landmarker 的浏览器运行时（bundle + wasm）与模型到 public/models/mediapipe。
// 来源：jsDelivr（@mediapipe/tasks-vision@1.5.0）+ Google 存储（hand_landmarker.task）。
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', 'public', 'models', 'mediapipe');
const PKG = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const FILES = [
  ['vision_bundle.mjs', `${PKG}/vision_bundle.mjs`],
  ['wasm/vision_wasm_internal.js', `${PKG}/wasm/vision_wasm_internal.js`],
  ['wasm/vision_wasm_internal.wasm', `${PKG}/wasm/vision_wasm_internal.wasm`],
  ['hand_landmarker.task', MODEL],
];

for (const [rel, url] of FILES) {
  const dest = join(ROOT, rel);
  try {
    const s = await stat(dest);
    if (s.size > 1000) { console.log('skip', rel, (s.size / 1e6).toFixed(1) + 'MB'); continue; }
  } catch {}
  console.log('fetch', url);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${rel}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, buf);
  console.log('  saved', (buf.length / 1e6).toFixed(1) + 'MB');
}
