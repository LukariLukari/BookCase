'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';
import { useRouter, usePathname } from 'next/navigation';
import { stopDevicePush } from '@/lib/webPushClient';
import { isSessionExpired, isSessionRejected, sessionExpiry } from '@/lib/session';

interface User {
  id: string;
  username: string;
  role: string;
  email?: string | null;
  displayName?: string;
  avatarDataUrl?: string | null;
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  login: (token: string, userData: User) => void;
  logout: () => void;
  isLoading: boolean;
  updateProfile: (profile: Pick<User, 'id' | 'email' | 'displayName' | 'avatarDataUrl'>) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

function clearStoredSession() {
  try {
    localStorage.removeItem('token');
    localStorage.removeItem('access_token');
    localStorage.removeItem('user');
  } catch {
    // Storage may be unavailable in restricted browser environments.
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const activeToken = useRef<string | null>(null);
  const router = useRouter();
  const pathname = usePathname();
  const requiresLogin = pathname === '/' || pathname === '/business' ||
    pathname.startsWith('/business/') || pathname === '/admin' || pathname.startsWith('/admin/');

  // Restore browser-only storage after hydration; the server has no session storage.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    try {
      const storedToken = localStorage.getItem('access_token') || localStorage.getItem('token');
      const storedUser = localStorage.getItem('user');
      const parsedUser = storedUser ? JSON.parse(storedUser) : null;

      if (storedToken && parsedUser && typeof parsedUser.id === 'string' &&
          typeof parsedUser.username === 'string' && typeof parsedUser.role === 'string') {
        activeToken.current = storedToken;
        setToken(storedToken);
        setUser(parsedUser);
        // Keep the app hidden until the server has checked an expired session.
        setIsLoading(isSessionExpired(storedToken));
        return;
      }
      clearStoredSession();
    } catch {
      clearStoredSession();
    }
    setIsLoading(false);
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const updateProfile = useCallback((profile: Pick<User, 'id' | 'email' | 'displayName' | 'avatarDataUrl'>) => {
    setUser(previous => previous?.id === profile.id ? {
      ...previous, email: profile.email, displayName: profile.displayName, avatarDataUrl: profile.avatarDataUrl,
    } : previous);
  }, []);

  const endSession = useCallback((endedToken: string) => {
    // A late response from an old session must not sign out a newer one.
    if (activeToken.current !== endedToken) return;
    activeToken.current = null;
    setToken(null);
    setUser(null);
    setIsLoading(false);
    clearStoredSession();
    router.replace('/login');
  }, [router]);

  // Any API can be the first to report that the session has ended.
  useEffect(() => {
    if (!token) return;
    const originalFetch = window.fetch;
    const sessionFetch: typeof window.fetch = async (input, init) => {
      const response = await originalFetch.call(window, input, init);
      if (response.status === 401) {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        if (isSessionRejected(response.status, headers.get('Authorization'), token)) endSession(token);
      }
      return response;
    };
    window.fetch = sessionFetch;
    const interceptor = axios.interceptors.response.use(undefined, error => {
      if (axios.isAxiosError(error) && isSessionRejected(error.response?.status, error.config?.headers?.get('Authorization'), token)) endSession(token);
      return Promise.reject(error);
    });
    return () => {
      if (window.fetch === sessionFetch) window.fetch = originalFetch;
      axios.interceptors.response.eject(interceptor);
    };
  }, [token, endSession]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    let checking = false;
    // Set when the server accepts a token this device's clock considers expired.
    let clockIsWrong = false;
    const loadProfile = async () => {
      if (checking) return;
      checking = true;
      const expired = isSessionExpired(token);
      if (expired) setIsLoading(true);
      const timeout = expired ? window.setTimeout(() => endSession(token), 10_000) : undefined;
      try {
        const response = await fetch('/api/account/profile', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: controller.signal });
        if (response.ok) {
          updateProfile(await response.json());
          clockIsWrong = expired;
        } else if (expired) endSession(token);
      } catch {
        // An unexpired session remains usable if profile loading fails.
        if (expired && !controller.signal.aborted) endSession(token);
      } finally {
        window.clearTimeout(timeout);
        checking = false;
        if (!controller.signal.aborted) setIsLoading(false);
      }
    };
    const checkExpiry = () => {
      if (!clockIsWrong && document.visibilityState === 'visible' && isSessionExpired(token)) void loadProfile();
    };
    void loadProfile();
    // Timers pause while a phone sleeps, so also check when the app is reopened.
    const remaining = (sessionExpiry(token) ?? 0) - Date.now();
    const timer = remaining > 0 ? window.setTimeout(checkExpiry, Math.min(remaining + 1000, 2_147_483_647)) : undefined;
    document.addEventListener('visibilitychange', checkExpiry);
    window.addEventListener('pageshow', checkExpiry);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', checkExpiry);
      window.removeEventListener('pageshow', checkExpiry);
    };
  }, [token, updateProfile, endSession]);

  useEffect(() => {
    if (!user || !token) return;
    try { localStorage.setItem('user', JSON.stringify(user)); }
    catch { /* An avatar exceeding browser storage must not clear the login token. */ }
  }, [user, token]);

  useEffect(() => {
    if (!isLoading && requiresLogin && (!user || !token)) {
      router.replace('/login');
    }
  }, [isLoading, requiresLogin, user, token, router, pathname]);

  const login = (newToken: string, userData: User) => {
    activeToken.current = newToken;
    setToken(newToken);
    setUser(userData);
    try {
      localStorage.setItem('token', newToken);
      localStorage.setItem('access_token', newToken);
      localStorage.setItem('user', JSON.stringify(userData));
    } catch {
      clearStoredSession();
    }
    router.replace(userData.role === 'admin' ? '/admin' : '/business/daily');
  };

  const logout = async () => {
    // Pages also call this after a 401, when the session has already ended.
    if (!token || activeToken.current !== token) return;
    try { await stopDevicePush(token); }
    catch { /* Local unsubscribe is attempted even if the server is offline. */ }
    endSession(token);
  };

  return (
    <AuthContext.Provider value={{ user, token, login, logout, isLoading, updateProfile }}>
      {requiresLogin && (isLoading || !user || !token) ? (
        <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[#fef9f4] px-4 text-[#585556]">
          <p role="status">{isLoading ? 'Đang kiểm tra phiên đăng nhập...' : 'Đang chuyển đến trang đăng nhập...'}</p>
          <a href="/login" className="font-bold underline">Đến trang đăng nhập</a>
        </main>
      ) : children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
