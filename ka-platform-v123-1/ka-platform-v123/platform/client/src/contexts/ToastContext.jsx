import { createContext, useContext, useState, useCallback, useMemo } from 'react';
import ToastContainer from '../components/ToastContainer';
const ToastCtx = createContext();

// v88 — الرسالة نص دائماً: أي شكل آخر (كائن {code,message} من جسم منصة
// الاستضافة، مصفوفة، رقم…) يُحوَّل لنص مقروء قبل التخزين — كان الكائن يُعرض
// كطفل React مباشرة فينهار التطبيق كله (Minified React error #31 — بلاغ المالك).
function toastText(msg) {
  if (typeof msg === 'string') return msg;
  if (msg === null || msg === undefined || msg === false) return '';
  if (typeof msg === 'number' || typeof msg === 'boolean') return String(msg);
  if (typeof msg === 'object') {
    const m = typeof msg.message === 'string' && msg.message ? msg.message
      : (msg.error && typeof msg.error === 'object' && typeof msg.error.message === 'string') ? msg.error.message
      : (typeof msg.error === 'string') ? msg.error
      : '';
    if (m) return m;
    try { return JSON.stringify(msg).slice(0, 200); } catch { /* دائري أو غير قابل للتحويل */ }
  }
  return String(msg);
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  // ✅ useCallback: دالة ثابتة الهوية — كانت التغييرات في هويتها تعيد تشغيل
  // أي useEffect تابع لها فتخلق حلقة طلبات/توستات لا نهائية
  const show = useCallback((msg, type='success') => {
    const id = Date.now() + Math.random();
    setToasts(p => [...p, { id, msg: toastText(msg), type }]);
    // v4.6.1 — رسائل الخطأ تبقى 8 ثوانٍ (كانت 3.5 تختفي قبل قراءتها —
    // شكوى «رسالة خطأ تختفي بسرعة»)؛ نجاح/معلومات تبقى سريعة كما هي
    const ms = type === 'error' ? 8000 : 3500;
    setTimeout(() => setToasts(p => p.filter(t => t.id !== id)), ms);
  }, []);
  // ✅ useMemo: قيمة ثابتة للـ context
  const value = useMemo(() => ({ show }), [show]);
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <ToastContainer toasts={toasts} />
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);
