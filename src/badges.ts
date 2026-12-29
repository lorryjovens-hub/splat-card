/**
 * 「记忆徽章」收藏册：本地 localStorage 保存生成的卡片（原图缩略 + 参数），
 * 点击徽章即可重播。当前仅本机存储；LAAP 账号云同步等后端就绪后再接。
 */
export interface Badge {
  id: string;
  title: string;
  /** 小缩略图 dataURL（列表用） */
  thumb: string;
  /** 原图（最长边 768）的 JPEG dataURL，用于重播 */
  dataUrl: string;
  depthScale: number;
  quality: string;
  createdAt: number;
}

const KEY = 'splatcard.badges';
const MAX = 12;

export function loadBadges(): Badge[] {
  try {
    const raw = localStorage.getItem(KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? (arr as Badge[]) : [];
  } catch {
    return [];
  }
}

export function saveBadge(b: Omit<Badge, 'id' | 'createdAt'>): Badge {
  const list = loadBadges();
  const badge: Badge = {
    ...b,
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    createdAt: Date.now(),
  };
  const next = [badge, ...list].slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // 存储超限：淘汰最旧的一半再试一次
    const trimmed = next.slice(0, Math.max(1, Math.floor(next.length / 2)));
    localStorage.setItem(KEY, JSON.stringify(trimmed));
  }
  return badge;
}

export function deleteBadge(id: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(loadBadges().filter((b) => b.id !== id)));
  } catch {
    // ignore
  }
}
