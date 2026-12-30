/** 资产/分享页客户端：发布分享卡片到资产服务（默认 /assets-api），拿回 /w/:id 分享 hash。 */
export interface AssetMeta {
  engine?: string;
  count?: number;
  timeOfDay?: string;
  ambient?: string;
  music?: { style?: string };
}

export interface AssetRecord {
  id: string;
  title: string;
  prompt?: string;
  meta?: AssetMeta;
  owner?: string;
  image_url: string;
  poster_url?: string;
  created_at?: number;
  views?: number;
  share_hash?: string;
}

export function assetsBase(): string {
  try {
    const v = (localStorage.getItem('splatcard.assets') || '').trim();
    return (v || '/assets-api').replace(/\/+$/, '');
  } catch {
    return '/assets-api';
  }
}

export function assetFileUrl(u: string): string {
  if (!u) return '';
  if (/^(https?:|data:|blob:)/.test(u)) return u;
  return `${assetsBase()}/${u.replace(/^\/+/, '')}`;
}

export interface NewAssetPayload {
  title: string;
  prompt?: string;
  image: string;
  poster?: string;
  meta?: AssetMeta;
  owner?: string;
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error('资产服务连不上：请启动 python3 server/asset_server.py（默认 8789）');
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    let msg = t.slice(0, 200);
    try {
      const j = JSON.parse(t) as { error?: string };
      if (j.error) msg = j.error;
    } catch {
      /* keep raw */
    }
    throw new Error(`资产服务 ${res.status}：${msg}`);
  }
  return (await res.json()) as T;
}

export async function createAsset(payload: NewAssetPayload): Promise<AssetRecord> {
  const j = await call<{ ok?: boolean; asset?: AssetRecord; error?: string }>(`${assetsBase()}/assets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!j.ok || !j.asset) throw new Error(j.error || '发布失败');
  return j.asset;
}

export async function getAsset(id: string): Promise<AssetRecord> {
  const j = await call<{ ok?: boolean; asset?: AssetRecord; error?: string }>(`${assetsBase()}/assets/${encodeURIComponent(id)}`);
  if (!j.ok || !j.asset) throw new Error(j.error || '分享页不存在');
  return j.asset;
}


export async function deleteAsset(id: string, owner: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${assetsBase()}/assets/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { 'X-Owner-Id': owner } });
  } catch {
    throw new Error('资产服务连不上');
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    let msg = t.slice(0, 160);
    try { const j = JSON.parse(t) as { error?: string }; if (j.error) msg = j.error; } catch { /* raw */ }
    throw new Error(`删除失败 ${res.status}：${msg}`);
  }
}
