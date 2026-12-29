/** 「世界模型 / 强 3D 后端」：把图交给后端生成 3DGS .ply（apple/ml-sharp、HunyuanWorld-Mirror、World Labs 等）。 */
import { parsePly } from './ply';
import type { Gaussians } from './gaussian';

export async function detectWorld(baseUrl: string): Promise<boolean> {
  try {
    const r = await fetch(`${baseUrl}api/world/health`);
    if (!r.ok) return false;
    const j = (await r.json()) as { ok?: boolean; world?: boolean };
    return !!(j.ok && j.world);
  } catch {
    return false;
  }
}

export async function runWorld(image: Blob, baseUrl: string): Promise<Gaussians> {
  const r = await fetch(`${baseUrl}api/world`, {
    method: 'POST',
    headers: { 'Content-Type': image.type || 'image/jpeg' },
    body: image,
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`世界模型后端 ${r.status}: ${t.slice(0, 140)}`);
  }
  return parsePly(await r.arrayBuffer());
}
