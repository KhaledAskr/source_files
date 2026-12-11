import React from 'react';

/**
 * b6 — ErrorBoundary عام: أي انهيار في العرض (render crash) كان يجعل
 * الشاشة بيضاء/مجمّدة بلا أي وسيلة رجوع (شكوى «ثبات الشاشة وعدم القدرة
 * على الرجوع»). الآن يُعرض شاشة استرجاع بأزرار: إعادة تحميل / العودة
 * للرئيسية (مسح حالة الواجهة) — بدل انهيار صامت للتطبيق كله.
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // سجل للكونسول فقط — لا إرسال خارجي
    console.error('UI crash caught by ErrorBoundary:', error, info?.componentStack || '');
  }

  handleReset = () => {
    // محاولة استرجاع دون إعادة تحميل كاملة: مسح الحالة وإعادة العرض
    this.setState({ error: null });
  };

  handleHardReload = () => {
    try {
      // مسح مفاتيح حالة الواجهة المؤقتة ثم إعادة تحميل نظيفة
      window.sessionStorage.clear();
    } catch { /* ignore */ }
    window.location.href = '/';
  };

  render() {
    const { lang } = this.props || {};
    const ar = lang !== 'en';
    if (this.state.error) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-surface p-6" dir={ar ? 'rtl' : 'ltr'}>
          <div className="card-flat p-10 max-w-lg text-center">
            <div className="w-20 h-20 mx-auto mb-5 rounded-3xl bg-rose-50 flex items-center justify-center">
              <i className="fas fa-bug text-rose2 text-3xl" />
            </div>
            <h1 className="text-xl font-extrabold text-dark mb-2">
              {ar ? 'حدث خطأ غير متوقع في الواجهة' : 'Unexpected UI error'}
            </h1>
            <p className="text-muted text-sm mb-6 leading-relaxed">
              {ar
                ? 'لم تُفقد أي بيانات — يمكنك المتابعة فوراً. إن تكرر الخطأ في نفس الشاشة أبلغ فريق الدعم بلقطة لهذه الرسالة.'
                : 'No data was lost — you can continue right away. If it repeats on the same screen, share this message with support.'}
            </p>
            <pre className="text-[11px] text-muted bg-surface2 rounded-xl p-3 mb-6 overflow-auto text-start max-h-24" dir="ltr">
              {(() => {
                // v88 — الرسالة نص دائماً حتى لو كان الخطأ المُلتقط كائناً عادياً
                const e = this.state.error;
                if (!e) return 'Unknown error';
                if (typeof e === 'string') return e;
                if (e instanceof Error && e.message) return e.message;
                if (typeof e === 'object') {
                  if (typeof e.message === 'string' && e.message) return e.message;
                  if (typeof e.code === 'string' && e.code) return e.code;
                  try { return JSON.stringify(e).slice(0, 300); } catch { /* غير قابل للتحويل */ }
                }
                return String(e);
              })()}
            </pre>
            <div className="flex gap-3">
              <button onClick={this.handleReset} className="btn btn-pri flex-1">
                <i className="fas fa-rotate-right" />{ar ? 'متابعة' : 'Continue'}
              </button>
              <button onClick={this.handleHardReload} className="btn btn-ghost flex-1">
                <i className="fas fa-house" />{ar ? 'الصفحة الرئيسية' : 'Home'}
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
