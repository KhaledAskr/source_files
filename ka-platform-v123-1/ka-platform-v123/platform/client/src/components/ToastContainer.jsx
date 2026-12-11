export default function ToastContainer({ toasts }) {
  return (
    <div className="fixed bottom-8 left-1/2 -translate-x-1/2 z-[200] flex flex-col gap-3 items-center">
      {toasts.map(t => (
        <div key={t.id} className={`anim-toast flex items-center gap-3 px-7 py-4 rounded-2xl shadow-2xl text-white text-[15px] font-bold ${t.type==='success'?'bg-em2':t.type==='error'?'bg-rose2':'bg-pri'}`}>
          <i className={`fas ${t.type==='success'?'fa-check-circle':t.type==='error'?'fa-exclamation-triangle':'fa-info-circle'} text-lg`} />
          <span>{t.msg}</span>
        </div>
      ))}
    </div>
  );
}