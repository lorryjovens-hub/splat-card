import type { Gaussians } from './gaussian';
import { parsePly } from './ply';

/** 探测可选的 SHARP 后端（server/sharp_server.py）。静态托管下会 404，自动忽略。 */
export async function detectSharp(baseUrl: string): Promise<boolean> {
  try {
    const res = await fetch(new URL('api/health', baseUrl), { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return false;
    const json = (await res.json()) as { ok?: boolean; sharp?: boolean };
    return json.ok === true && json.sharp === true;
  } catch {
    return false;
  }
}

/** 把图片发给 SHARP 后端，拿回百万级高斯。 */
export async function runSharp(image: Blob, filename: string, baseUrl: string): Promise<Gaussians> {
  const res = await fetch(new URL('api/sharp', baseUrl), {
    method: 'POST',
    body: image,
    headers: { 'Content-Type': image.type || 'image/jpeg' },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`SHARP 后端返回 ${res.status}：${text.slice(0, 300)}`);
  }
  const buf = await res.arrayBuffer();
  return parsePly(buf);
}
