import { useLang } from '../contexts/LangContext';
import { useAuth } from '../contexts/AuthContext';
export default function Header({ title, onMenuToggle }) {
  const { lang, t, toggleLang } = useLang();
  const { logout } = useAuth();
  const isRtl = lang === 'ar';
  return (
    <header className="sticky top-0 z-30 bg-white/90 backdrop-blur-xl border-b border-surface2 main-content transition-all">
      <div className="flex items-center justify-between px-6 lg:px-10 py-4">
        <div className="flex items-center gap-4">
          <button onClick={onMenuToggle} className="lg:hidden w-11 h-11 flex items-center justify-center rounded-xl hover:bg-surface2 text-muted text-lg"><i className="fas fa-bars" /></button>
          <h1 className="text-2xl font-black text-dark">{title}</h1>
        </div>
        <div className="flex items-center gap-3">
          <div className={`hidden md:flex items-center bg-surface rounded-2xl px-5 py-3 ${isRtl?'ml-4':'mr-4'} border border-transparent focus-within:border-pri/30 transition-all`}>
            <i className="fas fa-search text-muted" />
            <input type="text" placeholder={t('search')} className="bg-transparent border-none outline-none text-[15px] text-dark ms-3 w-48 placeholder:text-muted/60" />
          </div>
          <button className="relative w-11 h-11 flex items-center justify-center rounded-2xl hover:bg-surface2 text-muted text-lg transition-colors">
            <i className="fas fa-bell" />
            <span className="absolute top-2.5 right-2.5 w-2.5 h-2.5 bg-rose2 rounded-full ring-2 ring-white" />
          </button>
          <button onClick={toggleLang} className="w-11 h-11 flex items-center justify-center rounded-2xl bg-pri-50 text-pri font-black text-sm hover:bg-pri-100 transition-colors">
            {lang === 'ar' ? 'EN' : 'ع'}
          </button>
          {/* Prominent Logout button — visible in the header on every dashboard */}
          <button
            onClick={logout}
            title={t('logout')}
            className="flex items-center gap-2 h-11 px-4 rounded-2xl bg-rose2/10 text-rose2 hover:bg-rose2 hover:text-white font-bold text-sm transition-all"
          >
            <i className="fas fa-sign-out-alt text-base" />
            <span className="hidden sm:inline">{t('logout')}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
