import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LaapAuthError,
  clearSession,
  laapLogin,
  laapLogout,
  laapMe,
  laapRefresh,
  loadSession,
  restoreSession,
  saveSession,
} from '../src/laap-auth';

function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('LAAP identity client', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('logs in, loads /me and persists the session', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/login')) {
        expect(init?.method).toBe('POST');
        expect(JSON.parse(String(init?.body))).toEqual({ username_or_email: 'aris', password: 'secret12' });
        return json(200, { access_token: 'at-1', refresh_token: 'rt-1', token_type: 'bearer' });
      }
      if (url.endsWith('/me')) {
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer at-1');
        return json(200, { id: 'u1', username: 'aris', email: 'a@laap.cn', laaper_id: 'LAAP-0012-2026', body_count: 2, online_count: 1 });
      }
      throw new Error('unexpected ' + url);
    });
    vi.stubGlobal('fetch', fetchMock);

    const session = await laapLogin('aris', 'secret12', 'https://www.laap.cn/api/v1/auth');
    expect(session.accessToken).toBe('at-1');
    expect(session.refreshToken).toBe('rt-1');
    expect(session.user?.laaper_id).toBe('LAAP-0012-2026');
    expect(loadSession()?.accessToken).toBe('at-1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('surfaces the server error detail', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { detail: 'Invalid credentials' })));
    await expect(laapLogin('aris', 'wrong', 'https://x/auth')).rejects.toMatchObject({
      name: 'LaapAuthError',
      status: 401,
      message: 'Invalid credentials',
    });
  });

  it('restores a session and refreshes an expired access token', async () => {
    saveSession({ accessToken: 'old', refreshToken: 'rt-1', user: { username: 'aris' } });
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/me')) {
        const auth = (init?.headers as Record<string, string>).Authorization;
        if (auth === 'Bearer old') return json(401, { detail: 'Unauthorized' });
        return json(200, { id: 'u1', username: 'aris', laaper_id: 'LAAP-0012-2026' });
      }
      if (url.endsWith('/refresh')) {
        expect(JSON.parse(String(init?.body))).toEqual({ refresh_token: 'rt-1' });
        return json(200, { access_token: 'new', refresh_token: 'rt-1', token_type: 'bearer' });
      }
      throw new Error('unexpected ' + url);
    });
    vi.stubGlobal('fetch', fetchMock);

    const session = await restoreSession('https://x/auth');
    expect(session?.accessToken).toBe('new');
    expect(session?.user?.username).toBe('aris');
    expect(loadSession()?.accessToken).toBe('new');
  });

  it('clears the session when refresh fails', async () => {
    saveSession({ accessToken: 'old', refreshToken: 'rt-bad', user: null });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/refresh') ? json(401, { detail: 'Invalid refresh token' }) : json(401, { detail: 'Unauthorized' }),
      ),
    );
    const session = await restoreSession('https://x/auth');
    expect(session).toBeNull();
    expect(loadSession()).toBeNull();
  });

  it('keeps the local session when the network is down', async () => {
    saveSession({ accessToken: 'at', refreshToken: null, user: { username: 'aris' } });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const session = await restoreSession('https://x/auth');
    expect(session?.accessToken).toBe('at');
    expect(loadSession()?.user?.username).toBe('aris');
  });

  it('logout clears locally and posts the refresh token', async () => {
    saveSession({ accessToken: 'at', refreshToken: 'rt', user: null });
    const fetchMock = vi.fn(async () => json(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await laapLogout({ accessToken: 'at', refreshToken: 'rt', user: null }, 'https://x/auth');
    expect(loadSession()).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith('https://x/auth/logout', expect.objectContaining({ method: 'POST' }));
  });

  it('throws LaapAuthError on me() 401 and exposes refresh()', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { detail: 'Unauthorized' })));
    await expect(laapMe('bad', 'https://x/auth')).rejects.toBeInstanceOf(LaapAuthError);
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { access_token: 'new', refresh_token: 'rt' })));
    expect(await laapRefresh('rt', 'https://x/auth')).toEqual({ accessToken: 'new', refreshToken: 'rt' });
  });
});
