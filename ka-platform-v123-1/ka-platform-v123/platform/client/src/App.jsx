import { useState, useCallback } from 'react';
import { LangProvider, useLang } from './contexts/LangContext';
import ErrorBoundary from './components/ErrorBoundary';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { DataProvider } from './contexts/DataContext';
import { ToastProvider } from './contexts/ToastContext';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import SetupPage from './pages/SetupPage';
import AdminDashboard from './pages/AdminDashboard';
import TeacherDashboard from './pages/TeacherDashboard';
import StudentDashboard from './pages/StudentDashboard';
import PlatformLanding from './pages/PlatformLanding';
import ServicesLanding from './pages/ServicesLanding';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import ForceChangePassword from './components/ForceChangePassword'; // v80 — بوابة التغيير الإجباري
import DbBusyBanner from './components/DbBusyBanner'; // v63 — لافتة انشغال القاعدة

function AppContent() {
  const { role, loading, needsSetup, user } = useAuth();
  // 'landing' | 'services' | 'login' | 'register' | 'forgot' | 'reset'
  // Initial view supports the emailed reset link: /?view=reset&token=...
  // v27 — ?view=services يفتح صفحة هبوط الخدمات البحثية المستقلة مباشرة
  const initialView = () => {
    try {
      const v = new URLSearchParams(window.location.search).get('view');
      if (v === 'reset') return 'reset';
      if (v === 'services') return 'services';
      return 'landing';
    } catch {
      return 'landing';
    }
  };
  const [authView, setAuthView] = useState(initialView);
  const [isGuest, setIsGuest] = useState(false);

  // v27 — مزامنة العرض مع شريط العنوان (تحديث الرابط بدون إعادة تحميل)
  const switchView = useCallback((view) => {
    setAuthView(view);
    try {
      const url = new URL(window.location.href);
      if (view === 'landing') url.searchParams.delete('view');
      else url.searchParams.set('view', view);
      window.history.replaceState(null, '', url);
    } catch { /* ignore */ }
  }, []);

  // Show splash while restoring session
  if (loading) {
    return (
      <div className="login-bg min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="w-20 h-20 mx-auto mb-5 rounded-3xl bg-white/15 flex items-center justify-center backdrop-blur-sm border border-white/20 anim-fade">
            <i className="fas fa-graduation-cap text-white text-4xl" />
          </div>
          <div className="text-white/80 text-lg font-bold">
            <i className="fas fa-spinner fa-spin me-2" /> Loading...
          </div>
        </div>
      </div>
    );
  }

  // First-run: no OWNER exists yet — show the Setup Wizard
  if (needsSetup) {
    return <SetupPage />;
  }

  // v80 — بوابة التغيير الإجباري: مستخدم بكلمة مرور افتراضية مؤقتة
  // (رست جماعي بفترة صلاحية) لا يرى أي شاشة قبل تغييرها — غير قابلة للتجاوز
  if (user?.mustChangePassword) {
    return <ForceChangePassword />;
  }

  // If logged in, show the right dashboard
  if (role === 'owner' || role === 'admin') return <AdminDashboard />;
  if (role === 'teacher') return <TeacherDashboard />;
  if (role === 'student') return <StudentDashboard />;

  // Guest mode - show student dashboard with limited access
  if (isGuest) {
    return <StudentDashboard isGuest={true} onExitGuest={() => setIsGuest(false)} />;
  }

  // Not logged in — show landing page, services landing, login, register, or password recovery
  if (authView === 'login') {
    return <LoginPage onBackToLanding={() => switchView('landing')} onGoToRegister={() => setAuthView('register')} onGoToForgot={() => setAuthView('forgot')} />;
  }
  if (authView === 'register') {
    return <RegisterPage onBackToLogin={() => setAuthView('login')} />;
  }
  if (authView === 'forgot') {
    return <ForgotPasswordPage onBackToLogin={() => setAuthView('login')} />;
  }
  if (authView === 'reset') {
    return <ResetPasswordPage onBackToLogin={() => setAuthView('login')} />;
  }

  // v27 — صفحة هبوط الخدمات البحثية (مستقلة عن المنصة التعليمية)
  if (authView === 'services') {
    return (
      <ServicesLanding
        onLogin={() => setAuthView('login')}
        onRegister={() => setAuthView('register')}
        onOpenPlatform={() => switchView('landing')}
      />
    );
  }

  // Default: show platform landing page
  return (
    <PlatformLanding
      onLogin={() => setAuthView('login')}
      onRegister={() => setAuthView('register')}
      onGuestAccess={() => setIsGuest(true)}
      onOpenServices={() => switchView('services')}
    />
  );
}

// b6 — جسر صغير يمرر اللغة للـ ErrorBoundary (صنف لا يستخدم hooks مباشرة)
function BoundaryWithLang({ children }) {
  const { lang } = useLang();
  return <ErrorBoundary lang={lang}>{children}</ErrorBoundary>;
}

export default function App() {
  return (
    <LangProvider>
      <BoundaryWithLang>
        <DbBusyBanner /> {/* v63 — خارج كل شيء: تُظهر فوق أي شاشة حتى تسجيل الدخول */}
        <AuthProvider>
          <DataProvider>
            <ToastProvider>
              <AppContent />
            </ToastProvider>
          </DataProvider>
        </AuthProvider>
      </BoundaryWithLang>
    </LangProvider>
  );
}
