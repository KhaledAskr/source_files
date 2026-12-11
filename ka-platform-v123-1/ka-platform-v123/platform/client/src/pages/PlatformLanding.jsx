import { useState, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useLang } from '../contexts/LangContext';
import { useData } from '../contexts/DataContext';
import api from '../lib/api';

/**
 * PlatformLanding - صفحة هبوط المنصة التعليمية (مستقلة — الفصل v27)
 * 
 * تعرض:
 * 1. Hero section مع دعوة للتسجيل أو الدخول كضيف
 * 2. الكورسات المجانية (بطاقات كبيرة)
 * 3. مميزات المعلمين
 * 4. مميزات الطلاب
 * 5. أنشطة المنصة
 *
 * v27 — الفصل عن الخدمات: الخدمات البحثية لها صفحة هبوط مستقلة
 * (ServicesLanding) — والمبدّل أعلى الصفحة ينقل بين الموقعين.
 */
export default function PlatformLanding({ onLogin, onRegister, onGuestAccess, onOpenServices }) {
  const { lang, t, isRtl } = useLang();
  const { settings } = useData();
  const [courses, setCourses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('courses'); // courses | teachers | students | activities

  // جلب الكورسات المجانية
  useEffect(() => {
    api.get('/courses?lang=' + lang)
      .then(res => {
        const allCourses = res.data?.courses || res.data || [];
        // عرض الكورسات المجانية فقط للضيوف
        const freeCourses = allCourses.filter(c => c.isFree || (c.priceNumeric === 0));
        setCourses(freeCourses.length > 0 ? freeCourses : allCourses.slice(0, 6));
        setLoading(false);
      })
      .catch(() => {
        setLoading(false);
      });
  }, [lang]);

  const isAr = lang === 'ar';

  return (
    <div className="min-h-screen bg-gradient-to-br from-pri-dark via-pri-dark to-pri">
      {/* ===== Top Bar ===== */}
      <div className="bg-white/10 backdrop-blur-md border-b border-white/10 sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 lg:px-8 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-white/15 flex items-center justify-center">
              <i className="fas fa-graduation-cap text-white text-xl" />
            </div>
            <div>
              <h2 className="text-white font-black text-lg leading-tight">
                {settings?.platformName?.[lang] || (isAr ? 'أكاديمية المعرفة' : 'Knowledge Academy')}
              </h2>
              <p className="text-white/50 text-xs">{isAr ? 'منصة تعليمية متكاملة' : 'Educational Platform'}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {/* v27 — مبدّل الموقعين: المنصة التعليمية / الخدمات البحثية */}
            <div className="hidden sm:flex items-center rounded-xl bg-white/10 p-1 me-2">
              <button className="px-3.5 py-1.5 rounded-lg bg-white text-pri-dark text-xs font-black shadow">
                <i className="fas fa-graduation-cap me-1.5" />{isAr ? 'المنصة التعليمية' : 'Platform'}
              </button>
              <button
                onClick={onOpenServices}
                className="px-3.5 py-1.5 rounded-lg text-white/70 hover:text-white text-xs font-black transition-colors"
              >
                <i className="fas fa-flask me-1.5" />{isAr ? 'الخدمات البحثية' : 'Services'}
              </button>
            </div>
            <button
              onClick={onGuestAccess}
              className="hidden md:block px-4 py-2 rounded-xl bg-white/10 text-white/80 hover:bg-white/20 text-sm font-bold transition-all"
            >
              <i className="fas fa-eye me-1" />
              {isAr ? 'دخول كضيف' : 'Guest Access'}
            </button>
            <button
              onClick={onLogin}
              className="px-4 py-2 rounded-xl bg-white/15 text-white hover:bg-white/25 text-sm font-bold transition-all"
            >
              {isAr ? 'تسجيل الدخول' : 'Login'}
            </button>
            <button
              onClick={onRegister}
              className="px-5 py-2 rounded-xl bg-pri text-white hover:bg-pri-light text-sm font-bold transition-all shadow-lg shadow-pri/30"
            >
              {isAr ? 'إنشاء حساب' : 'Sign Up'}
            </button>
          </div>
        </div>
      </div>

      {/* ===== Hero Section ===== */}
      <div className="max-w-7xl mx-auto px-4 lg:px-8 py-16 lg:py-24 text-center">
        <div className="inline-block px-4 py-1.5 rounded-full bg-white/10 text-white/70 text-sm font-medium mb-6">
          {isAr ? '🎓 المنصة التعليمية المتكاملة' : '🎓 Integrated Educational Platform'}
        </div>
        <h1 className="text-4xl lg:text-6xl font-black text-white mb-6 leading-tight">
          {isAr ? (
            <>تعلم، علم، وابدع <br /><span className="text-pri-300">في مكان واحد</span></>
          ) : (
            <>Learn, Teach, Create <br /><span className="text-pri-300">All in One Place</span></>
          )}
        </h1>
        <p className="text-white/70 text-lg lg:text-xl max-w-2xl mx-auto mb-10 leading-relaxed">
          {isAr
            ? 'انضم إلى منصتنا التعليمية المتكاملة: كورسات ودروس تفاعلية، اختبارات وامتحانات إلكترونية، شهادات إتمام موثقة، وبث مباشر للحصص — بلوحات مخصصة للطالب والمعلم والإدارة.'
            : 'Join our comprehensive learning platform: interactive courses and lessons, online tests and exams, verifiable certificates, and live classes — with dedicated dashboards for students, teachers and admins.'}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-4">
          <button
            onClick={onRegister}
            className="px-8 py-3.5 rounded-2xl bg-pri text-white font-bold text-lg hover:bg-pri-light transition-all shadow-xl shadow-pri/40 hover:scale-105"
          >
            <i className="fas fa-rocket me-2" />
            {isAr ? 'ابدأ مجاناً الآن' : 'Get Started Free'}
          </button>
          <button
            onClick={onGuestAccess}
            className="px-8 py-3.5 rounded-2xl bg-white/10 text-white font-bold text-lg hover:bg-white/20 transition-all border border-white/20"
          >
            <i className="fas fa-eye me-2" />
            {isAr ? 'تصفح كضيف' : 'Browse as Guest'}
          </button>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-3 gap-8 mt-16 max-w-2xl mx-auto">
          <div className="text-center">
            <div className="text-3xl lg:text-4xl font-black text-pri-300">{courses.length}+</div>
            <div className="text-white/50 text-sm mt-1">{isAr ? 'كورس مجاني' : 'Free Courses'}</div>
          </div>
          <div className="text-center">
            <div className="text-3xl lg:text-4xl font-black text-pri-300">3</div>
            <div className="text-white/50 text-sm mt-1">{isAr ? 'لوحات تحكم' : 'Dashboards'}</div>
          </div>
          <div className="text-center">
            <div className="text-3xl lg:text-4xl font-black text-pri-300">∞</div>
            <div className="text-white/50 text-sm mt-1">{isAr ? 'اختبارات' : 'Tests'}</div>
          </div>
        </div>
      </div>

      {/* ===== Tabs ===== */}
      <div className="max-w-7xl mx-auto px-4 lg:px-8 pb-20">
        <div className="flex flex-wrap gap-2 mb-8 justify-center">
          {[
            { id: 'courses', icon: 'fa-book-open', label: isAr ? 'الكورسات المجانية' : 'Free Courses' },
            { id: 'teachers', icon: 'fa-chalkboard-teacher', label: isAr ? 'مميزات المعلمين' : 'Teacher Features' },
            { id: 'students', icon: 'fa-user-graduate', label: isAr ? 'مميزات الطلاب' : 'Student Features' },
            { id: 'activities', icon: 'fa-tasks', label: isAr ? 'أنشطة المنصة' : 'Platform Activities' },
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-5 py-2.5 rounded-xl font-bold text-sm transition-all ${
                activeTab === tab.id
                  ? 'bg-pri text-white shadow-lg shadow-pri/30'
                  : 'bg-white/10 text-white/60 hover:bg-white/20'
              }`}
            >
              <i className={`fas ${tab.icon} me-2`} />
              {tab.label}
            </button>
          ))}
        </div>

        {/* ===== Courses Tab ===== */}
        {activeTab === 'courses' && (
          <div>
            {loading ? (
              <div className="text-center py-20">
                <i className="fas fa-spinner fa-spin text-white/40 text-3xl" />
                <p className="text-white/40 mt-3">{isAr ? 'جاري تحميل الكورسات...' : 'Loading courses...'}</p>
              </div>
            ) : courses.length === 0 ? (
              <div className="text-center py-20">
                <i className="fas fa-book text-white/20 text-5xl mb-4" />
                <p className="text-white/40">{isAr ? 'لا توجد كورسات منشورة بعد' : 'No published courses yet'}</p>
                <p className="text-white/30 text-sm mt-2">{isAr ? 'سجل دخول كمعلم لإضافة كورس' : 'Login as teacher to add courses'}</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {courses.map(course => (
                  <div
                    key={course.id}
                    className="bg-white rounded-2xl overflow-hidden shadow-xl hover:shadow-2xl transition-all hover:-translate-y-1 cursor-pointer group"
                    onClick={() => {
                      // تنبيه بسيط للضيف - يحتاج تسجيل دخول للتسجيل
                      alert(isAr ? 'سجل دخول للتسجيل في هذا الكورس' : 'Please login to enroll');
                      onLogin();
                    }}
                  >
                    {/* Course Image / Color */}
                    <div
                      className="h-40 flex items-center justify-center text-white text-5xl"
                      style={{ background: `linear-gradient(135deg, ${course.teacher?.color || '#1B39C9'} 0%, #00036B 100%)` }}
                    >
                      <i className="fas fa-book-open opacity-50 group-hover:scale-110 transition-transform" />
                    </div>
                    {/* Course Info */}
                    <div className="p-5">
                      <div className="flex items-center gap-2 mb-2">
                        <span className="px-2 py-0.5 rounded-md bg-pri-50 text-pri text-xs font-bold uppercase">
                          {course.level || (isAr ? 'مبتدئ' : 'Beginner')}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-em2-50 text-em2-dark text-xs font-bold">
                          {isAr ? 'مجاني' : 'Free'}
                        </span>
                      </div>
                      <h3 className="font-bold text-slate-800 text-lg mb-2 line-clamp-1">
                        {isAr ? course.titleAr : (course.titleEn || course.titleAr)}
                      </h3>
                      <p className="text-slate-500 text-sm line-clamp-2 mb-4">
                        {isAr ? course.descAr : (course.descEn || course.descAr)}
                      </p>
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <div
                            className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold"
                            style={{ background: course.teacher?.color || '#1B39C9' }}
                          >
                            {(isAr ? course.teacher?.nameAr : course.teacher?.nameEn)?.charAt(0) || 'T'}
                          </div>
                          <span className="text-slate-400 text-xs">
                            {isAr ? course.teacher?.nameAr : course.teacher?.nameEn || 'Teacher'}
                          </span>
                        </div>
                        <div className="text-pri-light text-sm font-bold group-hover:translate-x-1 transition-transform">
                          {isAr ? 'تصفح ←' : 'View ←'}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ===== Teacher Services Tab ===== */}
        {activeTab === 'teachers' && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[
              { icon: 'fa-book', color: '#1B39C9', titleAr: 'إنشاء الكورسات', titleEn: 'Create Courses', descAr: 'أنشئ كورسات متكاملة مع درروس وفيديوهات وملفات مرفقة', descEn: 'Build complete courses with lessons, videos, and attachments' },
              { icon: 'fa-clipboard-question', color: '#1B39C9', titleAr: 'بنك الأسئلة', titleEn: 'Question Bank', descAr: 'بنك أسئلة مشترك يمكن إعادة استخدامه في عدة اختبارات', descEn: 'Shared question bank reusable across multiple tests' },
              { icon: 'fa-file-excel', color: '#00A291', titleAr: 'استيراد من Excel', titleEn: 'Excel Import', descAr: 'استورد الأسئلة بكميات كبيرة من ملفات Excel', descEn: 'Bulk import questions from Excel files' },
              { icon: 'fa-shield-alt', color: '#dc2626', titleAr: 'منع الغش', titleEn: 'Anti-Cheat', descAr: 'ملء الشاشة، حظر النسخ، كشف تبديل التبويب', descEn: 'Fullscreen, copy-block, tab-switch detection' },
              { icon: 'fa-award', color: '#A18E06', titleAr: 'شهادات PDF', titleEn: 'PDF Certificates', descAr: 'إصدار شهادات PDF تلقائياً للناجحين مع كود تحقق', descEn: 'Auto-generate PDF certificates with verification codes' },
              { icon: 'fa-chart-line', color: '#1B39C9', titleAr: 'تقارير النتائج', titleEn: 'Results Reports', descAr: 'تصدير نتائج الطلاب CSV مع أعمدة مخالفات الغش', descEn: 'Export student results CSV with cheat violations' },
            ].map((s, i) => (
              <div key={i} className="bg-white rounded-2xl p-6 shadow-lg hover:shadow-xl transition-all">
                <div className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4" style={{ background: s.color + '15' }}>
                  <i className={`fas ${s.icon} text-2xl`} style={{ color: s.color }} />
                </div>
                <h3 className="font-bold text-slate-800 text-lg mb-2">{isAr ? s.titleAr : s.titleEn}</h3>
                <p className="text-slate-500 text-sm leading-relaxed">{isAr ? s.descAr : s.descEn}</p>
              </div>
            ))}
          </div>
        )}

        {/* ===== Student Services Tab ===== */}
        {activeTab === 'students' && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[
              { icon: 'fa-compass', color: '#1B39C9', titleAr: 'تصفح الكورسات', titleEn: 'Browse Courses', descAr: 'تصفح الكورسات المجانية والمدفوعة وسجل فيها بنقرة واحدة', descEn: 'Browse free and paid courses, enroll with one click' },
              { icon: 'fa-play-circle', color: '#1B39C9', titleAr: 'مشاهدة الدروس', titleEn: 'Watch Lessons', descAr: 'شاهد الفيديوهات وحمّل الملفات وتتبع تقدمك', descEn: 'Watch videos, download files, track progress' },
              { icon: 'fa-clipboard-check', color: '#00A291', titleAr: 'تقديم الاختبارات', titleEn: 'Take Tests', descAr: 'اختبارات تفاعلية مع تصحيح تلقائي فوري', descEn: 'Interactive tests with instant auto-grading' },
              { icon: 'fa-certificate', color: '#A18E06', titleAr: 'احصل على شهادات', titleEn: 'Get Certificates', descAr: 'شهادات PDF معتمدة بكود تحقق فريد', descEn: 'Certified PDF certificates with unique verification' },
              { icon: 'fa-star', color: '#D9C108', titleAr: 'قيّم الكورسات', titleEn: 'Rate Courses', descAr: 'شارك رأيك وساعد غيرك في اختيار الكورس المناسب', descEn: 'Share your opinion and help others choose' },
              { icon: 'fa-broadcast-tower', color: '#dc2626', titleAr: 'البث المباشر', titleEn: 'Live Sessions', descAr: 'احضر محاضرات مباشرة مع معلمك بشكل تفاعلي', descEn: 'Attend live lectures with your teacher interactively' },
            ].map((s, i) => (
              <div key={i} className="bg-white rounded-2xl p-6 shadow-lg hover:shadow-xl transition-all">
                <div className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4" style={{ background: s.color + '15' }}>
                  <i className={`fas ${s.icon} text-2xl`} style={{ color: s.color }} />
                </div>
                <h3 className="font-bold text-slate-800 text-lg mb-2">{isAr ? s.titleAr : s.titleEn}</h3>
                <p className="text-slate-500 text-sm leading-relaxed">{isAr ? s.descAr : s.descEn}</p>
              </div>
            ))}
          </div>
        )}

        {/* ===== Activities Tab ===== */}
        {activeTab === 'activities' && (
          <div className="space-y-4">
            {[
              { icon: 'fa-rocket', color: '#1B39C9', titleAr: '🚀 اختبارات تفاعلية', titleEn: '🚀 Interactive Tests', descAr: 'اختبارات بأنواع متعددة (اختيار متعدد، صح/خطأ، إجابة قصيرة) مع تصحيح فوري', descEn: 'Multiple question types with instant grading' },
              { icon: 'fa-shield-alt', color: '#dc2626', titleAr: '🛡️ نظام مكافحة الغش', titleEn: '🛡️ Anti-Cheat System', descAr: 'ملء الشاشة الإجباري، حظر النسخ واللصق، كشف تبديل التبويب، تسليم تلقائي', descEn: 'Forced fullscreen, copy-block, tab-switch detection, auto-submit' },
              { icon: 'fa-file-pdf', color: '#A18E06', titleAr: '📄 شهادات معتمدة', titleEn: '📄 Certified Credentials', descAr: 'إصدار فوري لشهادات PDF مع كود تحقق فريد يمكن التحقق منه عبر الرابط', descEn: 'Instant PDF certificates with unique verification codes' },
              { icon: 'fa-video', color: '#1B39C9', titleAr: '🎥 بث مباشر', titleEn: '🎥 Live Streaming', descAr: 'محاضرات مباشرة عبر Agora مع تسجيل الحضور والمشاركة', descEn: 'Live lectures via Agora with attendance tracking' },
              { icon: 'fa-coins', color: '#00A291', titleAr: '💰 نظام دفع متكامل', titleEn: '💰 Payment System', descAr: 'دعم Stripe و Paymob للكورسات المدفوعة مع نظام عمولات', descEn: 'Stripe and Paymob support with commission system' },
              { icon: 'fa-language', color: '#1B39C9', titleAr: '🌐 ثنائي اللغة', titleEn: '🌐 Bilingual', descAr: 'واجهة عربية وإنجليزية مع تبديل فوري ودعم RTL/LTR كامل', descEn: 'Arabic and English with instant RTL/LTR switching' },
            ].map((a, i) => (
              <div key={i} className="bg-white rounded-2xl p-5 shadow-lg flex items-start gap-4 hover:shadow-xl transition-all">
                <div className="w-12 h-12 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: a.color + '15' }}>
                  <i className={`fas ${a.icon} text-xl`} style={{ color: a.color }} />
                </div>
                <div>
                  <h3 className="font-bold text-slate-800 mb-1">{isAr ? a.titleAr : a.titleEn}</h3>
                  <p className="text-slate-500 text-sm">{isAr ? a.descAr : a.descEn}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ===== CTA Section ===== */}
      <div className="max-w-4xl mx-auto px-4 lg:px-8 pb-20">
        <div className="bg-gradient-to-r from-pri to-pri-light rounded-3xl p-8 lg:p-12 text-center shadow-2xl">
          <h2 className="text-white text-2xl lg:text-3xl font-black mb-4">
            {isAr ? 'جاهز للبدء؟' : 'Ready to Get Started?'}
          </h2>
          <p className="text-white/80 text-lg mb-8">
            {isAr ? 'انضم إلى منصتنا اليوم واستفد من كل الخدمات مجاناً' : 'Join our platform today and enjoy all services for free'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-4">
            <button
              onClick={onRegister}
              className="px-8 py-3.5 rounded-2xl bg-white text-pri-light font-bold text-lg hover:bg-pri-50 transition-all shadow-xl"
            >
              <i className="fas fa-user-plus me-2" />
              {isAr ? 'إنشاء حساب جديد' : 'Create Account'}
            </button>
            <button
              onClick={onGuestAccess}
              className="px-8 py-3.5 rounded-2xl bg-white/15 text-white font-bold text-lg hover:bg-white/25 transition-all border border-white/30"
            >
              <i className="fas fa-eye me-2" />
              {isAr ? 'تصفح كضيف' : 'Browse as Guest'}
            </button>
          </div>
        </div>
      </div>

      {/* ===== Footer ===== */}
      <div className="border-t border-white/10 py-8">
        <div className="max-w-7xl mx-auto px-4 lg:px-8 text-center">
          <div className="flex items-center justify-center gap-4 mb-4 text-sm">
            <span className="text-white/70 font-bold">
              <i className="fas fa-graduation-cap me-1.5 text-pri-300" />{isAr ? 'المنصة التعليمية' : 'Platform'}
            </span>
            <span className="text-white/20">|</span>
            {onOpenServices && (
              <button onClick={onOpenServices} className="text-white/50 hover:text-white font-bold transition-colors">
                <i className="fas fa-flask me-1.5 text-pri-300" />{isAr ? 'الخدمات البحثية' : 'Research Services'}
              </button>
            )}
          </div>
          <p className="text-white/40 text-sm">
            © 2026 {settings?.platformName?.[lang] || (isAr ? 'أكاديمية المعرفة' : 'Knowledge Academy')} ·
            {isAr ? ' جميع الحقوق محفوظة' : ' All rights reserved'}
          </p>
        </div>
      </div>
    </div>
  );
}
