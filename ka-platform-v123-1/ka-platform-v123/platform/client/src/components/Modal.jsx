import { createPortal } from 'react-dom';

export default function Modal({ isOpen, onClose, title, children, size }) {
  if (!isOpen) return null;
  // size: undefined (default xl) | 'lg' | 'xl' | '2xl' | '3xl' | 'full'
  const maxW =
    size === 'sm'   ? 'max-w-md' :
    size === 'lg'   ? 'max-w-lg' :
    size === 'xl'   ? 'max-w-xl' :
    size === '2xl'  ? 'max-w-2xl' :
    size === '3xl'  ? 'max-w-3xl' :
    size === '4xl'  ? 'max-w-4xl' :
    size === '5xl'  ? 'max-w-5xl' :
    size === '6xl'  ? 'max-w-6xl' :
    size === 'full' ? 'max-w-[95vw]' :
                      'max-w-xl';

  // Modal is centered vertically by items-center.
  // Content max height is 90vh; if it grows taller, only the BODY scrolls
  // (header + footer stay sticky). This keeps long forms centered & visible.
  // v43 — createPortal إلى body: حتى لو كان أحد الأسلاف محوَّلاً (transform/backdrop-filter)
  // لا يُحبس الـ fixed داخل عمود المحتوى — كانت نافذة بنك المقرر تُقص من الأعلى في شاشة الاختبارات
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-dark/60 backdrop-blur-sm" onClick={onClose} />
      <div
        className={`relative bg-white rounded-3xl shadow-2xl w-full ${maxW} max-h-[90vh] flex flex-col anim-fade`}
      >
        {/* Sticky header */}
        <div className="flex items-center justify-between px-7 py-5 border-b border-surface2 rounded-t-3xl shrink-0 bg-white">
          <h3 className="text-xl font-extrabold text-dark">{title}</h3>
          <button onClick={onClose} className="w-11 h-11 flex items-center justify-center rounded-xl hover:bg-surface2 text-muted hover:text-dark transition-all text-lg"><i className="fas fa-times" /></button>
        </div>
        {/* Scrollable body */}
        <div className="p-7 overflow-y-auto flex-1">{children}</div>
      </div>
    </div>,
    document.body
  );
}
