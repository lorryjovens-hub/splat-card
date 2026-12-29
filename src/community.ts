/** 社区客户端：作品流、发布、点赞、评论、删除。后端默认 /community-api（server/community_server.py）。 */
export interface CommunityAuthor {
  name: string;
  laaper_id: string;
}
export interface CommunityPost {
  id: string;
  title: string;
  description: string;
  prompt: string;
  image_url: string;
  thumb_url: string;
  author: CommunityAuthor;
  likes: number;
  liked: boolean;
  comments: number;
  mine: boolean;
  created_at: number;
  meta: Record<string, unknown>;
}
export interface CommunityComment {
  id: string;
  text: string;
  author: CommunityAuthor;
  created_at: number;
}
export interface CommunityHealth {
  ok: boolean;
  posts?: number;
  mockAuth?: boolean;
}

const BASE_KEY = 'splatcard.community';
export function communityBase(): string {
  try {
    const v = localStorage.getItem(BASE_KEY);
    if (v) return v.replace(/\/+$/, '');
  } catch {}
  return '/community-api';
}
export function setCommunityBase(v: string): void {
  try {
    if (v.trim()) localStorage.setItem(BASE_KEY, v.trim().replace(/\/+$/, ''));
    else localStorage.removeItem(BASE_KEY);
  } catch {}
}
export function assetUrl(path: string, base = communityBase()): string {
  if (/^(https?:|data:|blob:)/.test(path)) return path;
  return `${base}/${path.replace(/^\//, '')}`;
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, init);
  } catch {
    throw new Error('社区后端连不上（本地开发请先启动 server/community_server.py，或在「设置」里填写社区地址）');
  }
  if (!r.ok) {
    let d = '';
    try {
      const j = (await r.json()) as { detail?: string; error?: string };
      d = j.detail || j.error || '';
    } catch {}
    throw new Error(d || `社区后端 HTTP ${r.status}`);
  }
  return (await r.json()) as T;
}
const auth = (token?: string | null): Record<string, string> =>
  token ? { Authorization: `Bearer ${token}` } : {};

export async function communityHealth(base = communityBase()): Promise<CommunityHealth> {
  return call(`${base}/health`);
}
export async function listPosts(base: string, sort: 'new' | 'hot', token?: string | null): Promise<CommunityPost[]> {
  const j = await call<{ posts: CommunityPost[] }>(`${base}/posts?sort=${sort}`, { headers: auth(token) });
  return j.posts || [];
}
export interface NewPostPayload {
  title: string;
  description?: string;
  prompt?: string;
  image: string;
  thumb?: string;
  meta?: Record<string, unknown>;
}
export async function createPost(base: string, token: string, payload: NewPostPayload): Promise<CommunityPost> {
  return call(`${base}/posts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth(token) },
    body: JSON.stringify(payload),
  });
}
export async function deletePost(base: string, token: string, id: string): Promise<void> {
  await call(`${base}/posts/${id}`, { method: 'DELETE', headers: auth(token) });
}
export async function toggleLike(base: string, token: string, id: string): Promise<{ liked: boolean; likes: number }> {
  return call(`${base}/posts/${id}/like`, { method: 'POST', headers: auth(token) });
}
export async function listComments(base: string, id: string, token?: string | null): Promise<CommunityComment[]> {
  const j = await call<{ comments: CommunityComment[] }>(`${base}/posts/${id}/comments`, { headers: auth(token) });
  return j.comments || [];
}
export async function addComment(base: string, token: string, id: string, text: string): Promise<CommunityComment> {
  return call(`${base}/posts/${id}/comments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth(token) },
    body: JSON.stringify({ text }),
  });
}
