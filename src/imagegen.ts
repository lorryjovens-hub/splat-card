/**
 * AI 生图：Pollinations 免费通道（免密钥，CORS 允许）或用户自配的 OpenAI 兼容 /images/generations 接口。
 * 密钥只保存在本机 localStorage。
 */
export type ImageProvider = 'pollinations' | 'openai';
export interface ImageGenSettings {
  provider: ImageProvider;
  endpoint: string;
  model: string;
  apiKey: string;
}
const KEY = 'splatcard.imagegen';
export const IMAGE_SIZES: Record<string, [number, number]> = {
  '4:3': [640, 480],
  '1:1': [512, 512],
  '3:4': [480, 640],
};
export const IMAGE_PROVIDER_LABELS: Record<ImageProvider, string> = {
  pollinations: 'Pollinations 免费',
  openai: 'OpenAI 兼容接口',
};
export function loadImageGen(): ImageGenSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const j = JSON.parse(raw) as Partial<ImageGenSettings>;
      return {
        provider: j.provider === 'openai' ? 'openai' : 'pollinations',
        endpoint: typeof j.endpoint === 'string' ? j.endpoint : '',
        model: typeof j.model === 'string' ? j.model : '',
        apiKey: typeof j.apiKey === 'string' ? j.apiKey : '',
      };
    }
  } catch {}
  return { provider: 'pollinations', endpoint: '', model: '', apiKey: '' };
}
export function saveImageGen(s: ImageGenSettings): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {}
}

export async function generateImage(
  prompt: string,
  aspect: string,
  settings: ImageGenSettings,
): Promise<{ blob: Blob; provider: ImageProvider }> {
  const p = prompt.trim();
  if (!p) throw new Error('先写一句画面描述');
  const [w, h] = IMAGE_SIZES[aspect] ?? IMAGE_SIZES['4:3'];
  if (settings.provider === 'openai') {
    if (!settings.endpoint || !settings.apiKey) throw new Error('请先在「设置」里填写生图接口地址和 API Key');
    const url = settings.endpoint.replace(/\/+$/, '') + '/images/generations';
    const scale = 1024 / Math.max(w, h);
    const size = `${Math.round((w * scale) / 64) * 64}x${Math.round((h * scale) / 64) * 64}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.apiKey}` },
      body: JSON.stringify({ model: settings.model || 'image', prompt: p, n: 1, size, response_format: 'b64_json' }),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`生图失败：HTTP ${res.status} ${t.slice(0, 140)}`);
    }
    const j = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
    const item = j.data?.[0];
    if (item?.b64_json) {
      const bin = atob(item.b64_json);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return { blob: new Blob([arr], { type: 'image/png' }), provider: 'openai' };
    }
    if (item?.url) {
      const r2 = await fetch(item.url);
      if (!r2.ok) throw new Error('生图失败：图片下载失败');
      return { blob: await r2.blob(), provider: 'openai' };
    }
    throw new Error('生图失败：接口没有返回图片');
  }
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(p)}?width=${w}&height=${h}&seed=${Math.floor(Math.random() * 1e9)}&nologo=true`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`免费生图失败：HTTP ${res.status}（可能触发每 45 秒 1 张的限流，稍后再试或在「设置」里配自己的接口）`);
  }
  return { blob: await res.blob(), provider: 'pollinations' };
}
