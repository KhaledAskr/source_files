import { useLang } from '../contexts/LangContext';
import StarRating from './StarRating';
/**
 * CourseCard — كارت المقرر (صفحة التصفح والقوائم).
 * v122.3 — walletNotice اختياري: { number, provider, platform } يعرض شريط
 * «الدفع على محفظة المنصة» برقم المحفظة على الكارت نفسه. لا يُمرَّر الاسم
 * الشخصي لصاحب المحفظة من الخادم أصلاً — اسم المنصة هو المُعلن.
 */
export default function CourseCard({ course, onAction, actionLabel, actionColor='btn-pri', showTeacher=false, walletNotice=null }) {
  const { lang, t } = useLang();
  const lvlMap = { beginner:{bg:'bg-em2-50',text:'text-em2',label:t('beginner')}, intermediate:{bg:'bg-acc-50',text:'text-acc',label:t('intermediate')}, advanced:{bg:'bg-rose2-50',text:'text-rose2',label:t('advanced')} };
  const lvl = lvlMap[course.level] || lvlMap.intermediate;
  return (
    <div className="card overflow-hidden anim-fade">
      <div className="relative h-48 overflow-hidden">
        <img src={course.image} alt="" className="w-full h-full object-cover transition-transform duration-500 hover:scale-105" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/30 to-transparent" />
        <span className={`absolute top-4 ${lang==='ar'?'right-4':'left-4'} px-4 py-1.5 rounded-xl text-xs font-extrabold ${lvl.bg} ${lvl.text}`}>{lvl.label}</span>
      </div>
      <div className="p-6">
        <h4 className="text-lg font-extrabold text-dark mb-2 line-clamp-1 leading-tight">{course.title[lang]}</h4>
        {showTeacher && course.teacherName && (
          <div className="flex items-center gap-2 mb-3">
            <div className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[10px] font-bold" style={{background:course.teacherColor}}>{course.teacherName[lang].charAt(0)}</div>
            <span className="text-muted text-sm font-medium">{course.teacherName[lang]}</span>
          </div>
        )}
        <p className="text-muted text-sm mb-4 line-clamp-2 leading-relaxed">{course.description[lang]}</p>
        <div className="flex items-center justify-between text-sm text-muted mb-4 pb-4 border-b border-surface2">
          <span className="flex items-center gap-2"><i className="fas fa-users text-pri" /> <span className="font-bold text-dark">{course.students}</span> {t('enrolled')}</span>
          <span className="flex items-center gap-2"><i className="fas fa-play-circle text-acc" /> <span className="font-bold text-dark">{course.lessons}</span> {t('lessons')}</span>
        </div>

        {/* v122.3 — إشعار رقم المحفظة على كارت المقرر (للمقررات المدفوعة فقط) */}
        {walletNotice?.number && (
          <div className="mb-4 border border-em2/40 bg-em2-50 rounded-xl px-4 py-3">
            <p className="text-[11px] font-extrabold text-em2-dark flex items-center gap-1.5 mb-1">
              <i className="fas fa-mobile-screen-button" />
              {t('walletCardNoticeTitle')}{walletNotice.platform ? ` — ${walletNotice.platform}` : ''}
            </p>
            <p dir="ltr" className="text-xl font-black text-em2 tracking-wider select-all leading-none">{walletNotice.number}</p>
            {walletNotice.provider && (
              <p className="text-[11px] text-muted mt-1.5"><i className="fas fa-building-columns me-1" />{walletNotice.provider}</p>
            )}
          </div>
        )}

        <div className="flex items-center justify-between">
          <StarRating rating={course.rating} />
          <span className="text-pri font-extrabold text-lg">{course.price[lang]}</span>
        </div>
        {onAction && <button onClick={onAction} className={`btn ${actionColor} w-full mt-5`}>{actionLabel}</button>}
      </div>
    </div>
  );
}
