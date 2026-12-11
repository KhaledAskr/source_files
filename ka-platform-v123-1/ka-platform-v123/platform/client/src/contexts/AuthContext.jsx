import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import api from '../lib/api';

const AuthCtx = createContext();

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [role, setRole] = useState(null);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  // v80 — كلمة المرور الافتراضية التي دخل بها الطالب للتو (في الذاكرة فقط):
  // تُملأ بها بوابة التغيير الإجباري تلقائياً بدل مطالبته بكتابتها ثانية،
  // وتُمسح فور نجاح التغيير أو عند أي خروج/انتهاء جلسة.
  const [pendingPassword, setPendingPassword] = useState(null);

  // On mount: check setup status + try to restore session (or SSO from portal)
  useEffect(() => {
    let cancelled = false;

    async function init() {
      // 0) SSO from the services portal: /?sso=<signed token>
      //    The owner clicked «المنصة التعليمية» on the landing/dashboard —
      //    sign him in with the unified owner account, no password prompt.
      //    NOTE: keep the token in the URL until AFTER a successful POST —
      //    React StrictMode (dev) runs this effect twice, and the first run
      //    is cancelled mid-flight; re-running must still see the token.
      let ssoToken = null;
      try {
        ssoToken = new URLSearchParams(window.location.search).get('sso');
      } catch { /* ignore */ }
      if (ssoToken) {
        let ssoOk = false;
        try {
          const resp = await api.post('/auth/sso', { token: ssoToken });
          if (!cancelled) {
            localStorage.setItem('ka_access_token', resp.data.accessToken);
            setUser(resp.data.user);
            setRole(resp.data.user.role?.toLowerCase());
            setNeedsSetup(false);
            ssoOk = true;
          }
        } catch {
          // Invalid/expired token — fall through to the normal flow
        }
        if (!cancelled) {
          try {
            const params = new URLSearchParams(window.location.search);
            params.delete('sso');
            const qs = params.toString();
            window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''));
          } catch { /* ignore */ }
          if (ssoOk) return;
        }
      }

      // 1) First, check if the platform needs setup (no OWNER exists)
      try {
        const setupResp = await api.get('/setup/status');
        if (cancelled) return;
        if (setupResp.data.needsSetup) {
          // No owner yet — show setup wizard instead of trying to log in
          setNeedsSetup(true);
          setLoading(false);
          return;
        }
        // Owner exists — proceed to restore session
        setNeedsSetup(false);
      } catch {
        // Setup endpoint failure — proceed with normal flow (don't block UI)
        if (!cancelled) setNeedsSetup(false);
      }

      // 2) Try to restore the session
      const token = localStorage.getItem('ka_access_token');
      if (token) {
        try {
          let resp;
          try {
            resp = await api.get('/auth/me');
          } catch (e1) {
            // v4.6.1 — 401/403 = جلسة غير صالحة فعلاً؛ أما عطل القاعدة
            // (503/500) أو انقطاع الشبكة فهو عابر: انتظر قليلاً وأعد
            // المحاولة مرة واحدة قبل الحكم — ولا تمسح التوكن إلا على 401/403
            const st = e1?.response?.status;
            if (st === 401 || st === 403) throw e1;
            await new Promise((r) => setTimeout(r, 1500));
            resp = await api.get('/auth/me');
          }
          if (cancelled) return;
          setUser(resp.data.user);
          setRole(resp.data.user.role?.toLowerCase());
          return;
        } catch (err) {
          // /me failed — interceptor already tried refresh once.
          const st = err?.response?.status;
          if (st === 401 || st === 403) {
            localStorage.removeItem('ka_access_token');
          }
          // غير ذلك: احتفظ بالتوكن — العطل مؤقت والجلسة تُستعاد عند
          // أول تحميل ناجح قادم بدل إجبار المالك على إعادة الدخول
        }
      }
      if (cancelled) return;
      setUser(null);
      setRole(null);
    }

    init()
      .catch(() => {
        if (!cancelled) {
          setUser(null);
          setRole(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Listen for auth:expired events from the response interceptor
  useEffect(() => {
    const onExpired = () => {
      localStorage.removeItem('ka_access_token');
      setUser(null);
      setRole(null);
      setPendingPassword(null); // v80
    };
    window.addEventListener('auth:expired', onExpired);
    return () => window.removeEventListener('auth:expired', onExpired);
  }, []);

  const login = useCallback(async (username, password) => {
    const resp = await api.post('/auth/login', { username, password });
    const { user: u, accessToken } = resp.data;
    localStorage.setItem('ka_access_token', accessToken);
    setUser(u);
    setRole(u.role?.toLowerCase());
    // v80 — إن كانت الكلمة المستخدمة «افتراضية مؤقتة» نحفظها في الذاكرة
    // لبوابة التغيير الإجباري (تُمسح فور نجاح التغيير)
    if (u?.mustChangePassword) setPendingPassword(password);
    else setPendingPassword(null);
    // After login, owner definitely exists — clear setup flag
    setNeedsSetup(false);
    return true;
  }, []);

  const register = useCallback(async (payload) => {
    const resp = await api.post('/auth/register', payload);
    const { user: u, accessToken } = resp.data;
    localStorage.setItem('ka_access_token', accessToken);
    setUser(u);
    setRole(u.role?.toLowerCase());
    setPendingPassword(null); // v80 — حساب جديد بلا كلمة افتراضية
    return true;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch {}
    localStorage.removeItem('ka_access_token');
    setUser(null);
    setRole(null);
    setPendingPassword(null); // v80
  }, []);

  const updateUser = useCallback((updated) => {
    setUser((prev) => ({ ...prev, ...updated }));
  }, []);

  // Called by SetupPage after the owner account is successfully created.
  // The page already saved the token and reloaded, but we expose this for safety.
  const completeSetup = useCallback(() => {
    setNeedsSetup(false);
  }, []);

  // v80 — مسح الكلمة الافتراضية المخزنة بعد نجاح التغيير الإجباري
  const clearPendingPassword = useCallback(() => {
    setPendingPassword(null);
  }, []);

  return (
    <AuthCtx.Provider
      value={{
        user, role, loading, needsSetup,
        login, register, logout, updateUser, setRole, completeSetup,
        pendingPassword, clearPendingPassword, // v80 — بوابة التغيير الإجباري
      }}
    >
      {children}
    </AuthCtx.Provider>
  );
}

export const useAuth = () => useContext(AuthCtx);
