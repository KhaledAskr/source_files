import { useLang } from '../contexts/LangContext';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
export default function Sidebar({ items, activeTab, onTabChange, isOpen, onToggle }) {
  const { lang, t, isRtl } = useLang();
  const { user, role, logout } = useAuth();
  const { settings } = useData();
  const userDisplayName = user ? { ar: user.nameAr, en: user.nameEn || user.nameAr } : null;
  const side = isRtl ? 'right' : 'left';
  const x = isOpen ? 'translate-x-0' : isRtl ? 'translate-x-full' : '-translate-x-full';
  return (
    <>
      {isOpen && <div className="fixed inset-0 bg-dark/50 backdrop-blur-sm z-40 lg:hidden" onClick={onToggle} />}
      <aside className={`fixed top-0 ${side}-0 h-full w-72 z-50 transform transition-transform duration-300 ease-out ${x} lg:translate-x-0 flex flex-col`} style={{background:'linear-gradient(180deg, #00034E 0%, #00036B 40%, #1B39C9 100%)'}}>
        <div className="px-7 py-7 border-b border-white/10">
          <h2 className="text-white font-black text-xl tracking-tight">{settings.platformName[lang]}</h2>
          <p className="text-white/50 text-sm mt-1 font-medium">{role==='admin'?t('admin'):role==='teacher'?t('teacher'):t('student')}</p>
        </div>
        <nav className="flex-1 overflow-y-auto px-4 py-5 space-y-1">
          {items.map(item => (
            <button key={item.id} onClick={() => {onTabChange(item.id); if(isOpen) onToggle();}} className={`sidebar-item ${activeTab===item.id?'active':''}`}>
              <i className={`${item.icon} w-6 text-center text-[17px] ${activeTab===item.id?'text-acc':'text-white/50'}`} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="px-5 py-5 border-t border-white/10">
          <div className="flex items-center gap-4 mb-4">
            <div className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center text-white font-black text-lg backdrop-blur-sm">{userDisplayName?.[lang]?.charAt(0)||'U'}</div>
            <div className="flex-1 min-w-0">
              <p className="text-white font-bold text-[15px] truncate">{userDisplayName?.[lang]}</p>
              <p className="text-white/40 text-sm truncate">{user?.email||user?.username}</p>
            </div>
          </div>
          <button onClick={logout} className="w-full flex items-center justify-center gap-3 px-4 py-3 rounded-2xl bg-white/8 text-white/60 text-sm font-bold hover:bg-white/15 hover:text-white transition-all">
            <i className="fas fa-sign-out-alt" /><span>{t('logout')}</span>
          </button>
        </div>
      </aside>
    </>
  );
}