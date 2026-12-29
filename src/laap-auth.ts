/**
 * LAAP 统一身份客户端。
 * 主源：laap.cn（Convex）—— POST /api/v1/auth/login → access_token / refresh_token，
 * GET /api/v1/auth/me（Bearer）→ 账号 + laaper_id + 身体清单。
 * 契约见 laap--official 仓库 convex/UNIFIED_IDENTITY_PROTOCOL.md。
 */

export const DEFAULT_IDENTITY_BASE = 'https://www.laap.cn/api/v1/auth';
const STORAGE_KEY = 'splatcard.laap.session';

export interface LaapUser {
  id?: string;
  username?: string;
  email?: string;
  phone?: string | null;
  laaper_id?: string | null;
  laaper_seq?: number | null;
  tier?: string | null;
  body_count?: number;
  online_count?: number;
  is_admin?: boolean;
  created_at?: string;
  [key: string]: unknown;
}

export interface LaapSession {
  accessToken: string;
  refreshToken: string | null;
  user: LaapUser | null;
}

export class LaapAuthError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = 'LaapAuthError';
  }
}

/** 身份服务地址：默认 laap.cn，可用 ?laapAuth= 覆盖（本地联调/测试）。 */
export function identityBase(): string {
  try {
    const override = new URLSearchParams(window.location.search).get('laapAuth');
    if (override) return override.replace(/\/+$/, '');
  } catch {
    // 非浏览器环境
  }
  return DEFAULT_IDENTITY_BASE;
}

export function loadSession(): LaapSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LaapSession>;
    if (!parsed || typeof parsed.accessToken !== 'string' || !parsed.accessToken) return null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : null,
      user: parsed.user && typeof parsed.user === 'object' ? (parsed.user as LaapUser) : null,
    };
  } catch {
    return null;
  }
}

export function saveSession(session: LaapSession): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // 隐私模式等场景写不进去也不影响本次会话
  }
}

export function clearSession(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

function errorText(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const d = data as { detail?: unknown; error?: unknown; message?: unknown };
    const detail = d.detail ?? d.error ?? d.message;
    if (typeof detail === 'string' && detail) return detail;
    if (Array.isArray(detail)) {
      return detail
        .map((x) => (x && typeof x === 'object' && 'msg' in x ? String((x as { msg: unknown }).msg) : JSON.stringify(x)))
        .join('；');
    }
  }
  return fallback;
}

async function request(
  url: string,
  init?: RequestInit,
): Promise<{ res: Response; data: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new LaapAuthError('无法连接 LAAP 身份服务，请检查网络', 0);
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { res, data };
}

export async function laapMe(token: string, base = identityBase()): Promise<LaapUser> {
  const { res, data } = await request(`${base}/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new LaapAuthError(errorText(data, `登录状态校验失败（HTTP ${res.status}）`), res.status);
  return data as LaapUser;
}

export async function laapRefresh(
  refreshToken: string,
  base = identityBase(),
): Promise<{ accessToken: string; refreshToken: string | null }> {
  const { res, data } = await request(`${base}/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  if (!res.ok || typeof data.access_token !== 'string') {
    throw new LaapAuthError(errorText(data, `会话续期失败（HTTP ${res.status}）`), res.status);
  }
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : refreshToken,
  };
}

/** 用户名或邮箱 + 密码登录，成功后落地到本地会话。 */
export async function laapLogin(identifier: string, password: string, base = identityBase()): Promise<LaapSession> {
  const id = identifier.trim();
  if (!id || !password) throw new LaapAuthError('请输入用户名（或邮箱）和密码', 0);
  const { res, data } = await request(`${base}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username_or_email: id, password }),
  });
  if (!res.ok || typeof data.access_token !== 'string') {
    throw new LaapAuthError(errorText(data, `登录失败（HTTP ${res.status}）`), res.status);
  }
  const session: LaapSession = {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : null,
    user: null,
  };
  try {
    session.user = await laapMe(session.accessToken, base);
  } catch {
    // token 已经拿到；用户资料可以稍后再取
  }
  saveSession(session);
  return session;
}

/** 启动时恢复会话：过期则用 refresh_token 续期；网络错误时保留本地会话。 */
export async function restoreSession(base = identityBase()): Promise<LaapSession | null> {
  const session = loadSession();
  if (!session) return null;
  try {
    session.user = await laapMe(session.accessToken, base);
    saveSession(session);
    return session;
  } catch (err) {
    if (err instanceof LaapAuthError && err.status === 401) {
      if (session.refreshToken) {
        try {
          const next = await laapRefresh(session.refreshToken, base);
          session.accessToken = next.accessToken;
          session.refreshToken = next.refreshToken;
          session.user = await laapMe(session.accessToken, base);
          saveSession(session);
          return session;
        } catch {
          // 续期失败，走清理
        }
      }
      clearSession();
      return null;
    }
    // 离线或服务异常：先保留本地会话
    return session;
  }
}

export async function laapLogout(session: LaapSession | null, base = identityBase()): Promise<void> {
  clearSession();
  if (session?.refreshToken) {
    try {
      await fetch(`${base}/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: session.refreshToken }),
      });
    } catch {
      // 本地已退出，服务端登出失败不阻塞
    }
  }
}
