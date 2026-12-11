import { useState, useEffect } from 'react';
import { useLang } from '../contexts/LangContext';
import { useData } from '../contexts/DataContext';
import api from '../lib/api';

/**
 * ServicesLanding - صفحة هبوط الخدمات البحثية (مستقلة — الفصل v27)
 *
 * نفس لغة تصميم صفحة هبوط المنصة (الهيرو الداكن + التبويبات + البطاقات
 * البيضاء + CTA + التذييل) لكن محتواها الخدمات البحثية حصراً:
 *   1. كاشف الانتحال العلمي (يقارن نصك بأكثر من 250 مليون ورقة علمية)
 *   2. كاشف المحتوى المولّد بالذكاء الاصطناعي (تحليل محلي فوري)
 *   3. إعادة الصياغة الذكية
 * مع تبويبات: الخدمات / كيف يعمل / الخطط / الأسئلة الشائعة
 *
 * رابط بوابة الخدمات يُقرأ من إعدادات المنصة (servicesUrl — يضبطه المالك
 * من لوحة الإعدادات)، وإن لم يُضبط يُستخدم المسار النسبي الافتراضي
 * /research-tools/landing.php (نشر الحاوية الواحدة يقدّم البوابة من نفس النطاق).
 *
 * v27 — الفصل عن المنصة: المنصة التعليمية لها صفحتها المستقلة
 * (PlatformLanding) — والمبدّل أعلى الصفحة ينقل بين الموقعين.
 */
export default function ServicesLanding({ onLogin, onRegister, onOpenPlatform }) {
  const { lang } = useLang();
  const { settings } = useData();
  const [activeTab, setActiveTab] = useState('services'); // services | how | plans | faq
  // رابط البوابة: من الإعدادات المحمّلة مع الجلسة، مع تحديث فوري من الخادم
  const [portalUrl, setPortalUrl] = useState(settings?.servicesUrl || '');

  useEffect(() => {
    api.get('/settings').then(r => {
      const url = r.data?.settings?.servicesUrl || '';
      setPortalUrl(url);
    }).catch(() => {});
  }, []);

  const isAr = lang === 'ar';
  const portal = portalUrl || '/research-tools/landing.php';

  const openPortal = (e) => {
    // الرابط النسبي يعمل في نشر الحاوية الواحدة؛ الرابط المطلق يفتح في تبويب جديد
    if (!/^https?:\/\//i.test(portal)) return; // يُترك كرابط داخلي عادي
    e.preventDefault();
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-pri-dark via-pri-dark to-pri" dir={isAr ? 'rtl' : 'ltr'}>
      {/* ===== Top Bar ===== */}
      <div className="bg-white/10 backdrop-blur-md border-b border-white/10 sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 lg:px-8 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-white/15 flex items-center justify-center">
              <i className="fas fa-flask text-white text-xl" />
            </div>
            <div>
              <h2 className="text-white font-black text-lg leading-tight">
                {isAr ? 'بوابة الخدمات البحثية' : 'Research Services Portal'}
              </h2>
              <p className="text-white/50 text-xs">{isAr ? 'فحص وتحليل وتطوير البحث العلمي' : 'Check, analyze and improve your research'}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {/* v27 — مبدّل الموقعين: الخدمات البحثية / المنصة التعليمية */}
            <div className="hidden sm:flex items-center rounded-xl bg-white/10 p-1 me-2">
              <button
                onClick={onOpenPlatform}
                className="px-3.5 py-1.5 rounded-lg text-white/70 hover:text-white text-xs font-black transition-colors"
              >
                <i className="fas fa-graduation-cap me-1.5" />{isAr ? 'المنصة التعليمية' : 'Platform'}
              </button>
              <button className="px-3.5 py-1.5 rounded-lg bg-white text-pri-dark text-xs font-black shadow">
                <i className="fas fa-flask me-1.5" />{isAr ? 'الخدمات البحثية' : 'Services'}
              </button>
            </div>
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
          {isAr ? '🧪 خدمات بحثية متكاملة' : '🧪 Integrated Research Services'}
        </div>
        <h1 className="text-4xl lg:text-6xl font-black text-white mb-6 leading-tight">
          {isAr ? (
            <>افحص بحثك علمياً <br /><span className="text-pri-300">وارتقِ بثقة أكاديمية</span></>
          ) : (
            <>Check Your Research <br /><span className="text-pri-300">With Academic Confidence</span></>
          )}
        </h1>
        <p className="text-white/70 text-lg lg:text-xl max-w-2xl mx-auto mb-10 leading-relaxed">
          {isAr
            ? 'منصة خدمات بحثية متكاملة: كاشف انتحال علمي يقارن نصك بأكثر من 250 مليون ورقة علمية، كاشف محتوى الذكاء الاصطناعي، وإعادة صياغة ذكية — كل ذلك بواجهة عربية كاملة.'
            : 'A complete research services portal: a plagiarism checker comparing your text against 250M+ scholarly papers, an AI-content detector, and smart paraphrasing — all with full Arabic support.'}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-4">
          <a
            href={portal}
            target={/^https?:\/\//i.test(portal) ? '_blank' : undefined}
            rel="noopener noreferrer"
            onClick={openPortal}
            className="px-8 py-3.5 rounded-2xl bg-pri text-white font-bold text-lg hover:bg-pri-light transition-all shadow-xl shadow-pri/40 hover:scale-105"
          >
            <i className="fas fa-right-to-bracket me-2" />
            {isAr ? 'دخول بوابة الخدمات' : 'Open Services Portal'}
          </a>
          {onOpenPlatform && (
            <button
              onClick={onOpenPlatform}
              className="px-8 py-3.5 rounded-2xl bg-white/10 text-white font-bold text-lg hover:bg-white/20 transition-all border border-white/20"
            >
              <i className="fas fa-graduation-cap me-2" />
              {isAr ? 'استكشف المنصة التعليمية' : 'Explore the Platform'}
            </button>
          )}
        </div>

        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-8 mt-16 max-w-3xl mx-auto">
          <div className="text-center">
            <div className="text-3xl lg:text-4xl font-black text-pri-300">5+</div>
            <div className="text-white/50 text-sm mt-1">{isAr ? 'مصادر فحص' : 'Data Sources'}</div>
          </div>
          <div className="text-center">
            <div className="text-3xl lg:text-4xl font-black text-pri-300">+250M</div>
            <div className="text-white/50 text-sm mt-1">{isAr ? 'ورقة علمية' : 'Scholarly Papers'}</div>
          </div>
          <div className="text-center">
            <div className="text-3xl lg:text-4xl font-black text-pri-300">5</div>
            <div className="text-white/50 text-sm mt-1">{isAr ? 'خوارزميات تحليل' : 'Analysis Algorithms'}</div>
          </div>
          <div className="text-center">
            <div className="text-3xl lg:text-4xl font-black text-pri-300">AR·EN</div>
            <div className="text-white/50 text-sm mt-1">{isAr ? 'ثنائي اللغة' : 'Bilingual'}</div>
          </div>
        </div>
      </div>

      {/* ===== Tabs ===== */}
      <div className="max-w-7xl mx-auto px-4 lg:px-8 pb-20">
        <div className="flex flex-wrap gap-2 mb-8 justify-center">
          {[
            { id: 'services', icon: 'fa-screwdriver-wrench', label: isAr ? 'الخدمات' : 'Services' },
            { id: 'how', icon: 'fa-circle-question', label: isAr ? 'كيف يعمل؟' : 'How It Works' },
            { id: 'plans', icon: 'fa-tags', label: isAr ? 'الخطط' : 'Plans' },
            { id: 'faq', icon: 'fa-comments', label: isAr ? 'الأسئلة الشائعة' : 'FAQ' },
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

        {/* ===== Services Tab ===== */}
        {activeTab === 'services' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {[
              {
                icon: 'fa-magnifying-glass-chart', color: '#1B39C9',
                titleAr: 'كاشف الانتحال العلمي', titleEn: 'Plagiarism Checker',
                descAr: 'يقارن نص بحثك بقاعدة ضخمة تتجاوز 250 مليون ورقة علمية ومصدر أكاديمي ويحدد نسبة التشابه بدقة',
                descEn: 'Compares your manuscript against 250M+ scholarly papers and sources and pinpoints similarity with precision',
                featsAr: ['مقارنة بأكثر من 250 مليون ورقة', 'تقرير تفصيلي بالمصادر المطابقة', 'دعم كامل للغة العربية والإنجليزية'],
                featsEn: ['Against 250M+ papers', 'Detailed matched-sources report', 'Full Arabic & English support'],
              },
              {
                icon: 'fa-microchip', color: '#D9C108',
                titleAr: 'كاشف المحتوى المولّد بالذكاء الاصطناعي', titleEn: 'AI-Content Detector',
                descAr: 'يكشف النصوص المولّدة بأدوات الذكاء الاصطناعي بتحليل خصائص الأسلوب والصياغة محلياً ودون إرسال لنماذج خارجية',
                descEn: 'Detects AI-generated text by analyzing style features locally — nothing is sent to external models',
                featsAr: ['تحليل محلي فوري وآمن', 'نسبة تقديرية واضحة لكل نص', 'يعمل مع العربية والإنجليزية'],
                featsEn: ['Instant secure local analysis', 'Clear estimated score per text', 'Works for Arabic & English'],
              },
              {
                icon: 'fa-wand-magic-sparkles', color: '#00A291',
                titleAr: 'إعادة الصياغة الذكية', titleEn: 'Smart Paraphrasing',
                descAr: 'يعيد صياغة فقراتك البحثية بأسلوب أكاديمي سليم مع الحفاظ على المعنى الأصلي وتقليل نسبة التشابه',
                descEn: 'Rewrites your research paragraphs in sound academic style while preserving meaning and reducing similarity',
                featsAr: ['صياغة أكاديمية بأسلوب سليم', 'الحفاظ على المعنى الأصلي', 'خيارات متعددة لدرجة إعادة الصياغة'],
                featsEn: ['Sound academic rewrites', 'Original meaning preserved', 'Multiple paraphrase levels'],
              },
            ].map((s, i) => (
              <div key={i} className="bg-white rounded-2xl p-6 shadow-lg hover:shadow-xl transition-all flex flex-col">
                <div className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4" style={{ background: s.color + '15' }}>
                  <i className={`fas ${s.icon} text-2xl`} style={{ color: s.color }} />
                </div>
                <h3 className="font-bold text-slate-800 text-lg mb-2">{isAr ? s.titleAr : s.titleEn}</h3>
                <p className="text-slate-500 text-sm leading-relaxed mb-4">{isAr ? s.descAr : s.descEn}</p>
                <ul className="space-y-2 mb-5">
                  {(isAr ? s.featsAr : s.featsEn).map((f, j) => (
                    <li key={j} className="flex items-start gap-2 text-slate-600 text-sm">
                      <i className="fas fa-circle-check text-em2 mt-0.5" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
                <a
                  href={portal}
                  target={/^https?:\/\//i.test(portal) ? '_blank' : undefined}
                  rel="noopener noreferrer"
                  onClick={openPortal}
                  className="mt-auto block text-center px-4 py-2.5 rounded-xl bg-pri-50 text-pri font-bold text-sm hover:bg-pri hover:text-white transition-all"
                >
                  <i className="fas fa-arrow-up-right-from-square me-2" />
                  {isAr ? 'جرّب الخدمة الآن' : 'Try It Now'}
                </a>
              </div>
            ))}
          </div>
        )}

        {/* ===== How It Works Tab ===== */}
        {activeTab === 'how' && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            {[
              { n: '1', icon: 'fa-paste', titleAr: 'الصق نصك', titleEn: 'Paste Your Text', descAr: 'الصق فقرات البحث أو ارفع الملف مباشرة في بوابة الخدمات', descEn: 'Paste your research paragraphs or upload the file in the portal' },
              { n: '2', icon: 'fa-sliders', titleAr: 'اختر الخدمة', titleEn: 'Pick a Service', descAr: 'فحص انتحال، كشف محتوى AI، أو إعادة صياغة — أو كلها معاً', descEn: 'Plagiarism check, AI detection, or paraphrasing — or all at once' },
              { n: '3', icon: 'fa-chart-column', titleAr: 'شاهد التحليل', titleEn: 'See the Analysis', descAr: 'نسب واضحة وتقارير تفصيلية تُظهر مواضع التشابه والمصادر', descEn: 'Clear scores and detailed reports showing matches and sources' },
              { n: '4', icon: 'fa-file-arrow-down', titleAr: 'حمّل التقرير', titleEn: 'Download Report', descAr: 'احفظ التقرير النهائي وأرفقه ببحثك قبل التسليم أو النشر', descEn: 'Save the final report and attach it before submission or publishing' },
            ].map((s, i) => (
              <div key={i} className="bg-white rounded-2xl p-6 shadow-lg hover:shadow-xl transition-all text-center">
                <div className="w-14 h-14 mx-auto rounded-2xl flex items-center justify-center mb-4 bg-pri-50 text-pri relative">
                  <i className={`fas ${s.icon} text-2xl`} />
                  <span className="absolute -top-2 -end-2 w-6 h-6 rounded-full bg-pri text-white text-xs font-black flex items-center justify-center">{s.n}</span>
                </div>
                <h3 className="font-bold text-slate-800 mb-2">{isAr ? s.titleAr : s.titleEn}</h3>
                <p className="text-slate-500 text-sm leading-relaxed">{isAr ? s.descAr : s.descEn}</p>
              </div>
            ))}
          </div>
        )}

        {/* ===== Plans Tab ===== */}
        {activeTab === 'plans' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto">
            {[
              {
                icon: 'fa-user-secret', nameAr: 'الضيف', nameEn: 'Guest', priceAr: 'مجاناً', priceEn: 'Free', hot: false,
                featsAr: ['تجربة سريعة للفحص', 'حدود يومية على الاستخدام', 'بدون تسجيل حساب'],
                featsEn: ['Quick check trial', 'Daily usage limits', 'No account needed'],
              },
              {
                icon: 'fa-user', nameAr: 'حساب مجاني', nameEn: 'Free Account', priceAr: 'مجاناً', priceEn: 'Free', hot: false,
                featsAr: ['حصص فحص أكبر يومياً', 'سجل عملياتك محفوظ', 'إعادة الصياغة بحصص محدودة'],
                featsEn: ['Larger daily quotas', 'Saved history', 'Limited paraphrase quota'],
              },
              {
                icon: 'fa-crown', nameAr: 'الحساب المدفوع', nameEn: 'Premium', priceAr: '99 ج.م / شهرياً', priceEn: '99 EGP / month', hot: true,
                featsAr: ['استخدام غير محدود للخدمات الثلاث', 'تقارير موسعة قابلة للتحميل', 'أولوية في المعالجة والدعم'],
                featsEn: ['Unlimited use of all 3 services', 'Extended downloadable reports', 'Priority processing & support'],
              },
            ].map((p, i) => (
              <div key={i} className={`bg-white rounded-2xl p-6 shadow-lg hover:shadow-xl transition-all relative ${p.hot ? 'ring-4 ring-pri/40' : ''}`}>
                {p.hot && (
                  <span className="absolute -top-3 start-1/2 -translate-x-1/2 rtl:translate-x-1/2 px-4 py-1 rounded-full bg-pri text-white text-xs font-black shadow-lg">
                    {isAr ? 'الأكثر تقدماً' : 'Most Advanced'}
                  </span>
                )}
                <div className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4 bg-pri-50 text-pri">
                  <i className={`fas ${p.icon} text-2xl`} />
                </div>
                <h3 className="font-bold text-slate-800 text-lg">{isAr ? p.nameAr : p.nameEn}</h3>
                <p className="text-pri font-black text-2xl mt-2 mb-4">{isAr ? p.priceAr : p.priceEn}</p>
                <ul className="space-y-2 mb-6">
                  {(isAr ? p.featsAr : p.featsEn).map((f, j) => (
                    <li key={j} className="flex items-start gap-2 text-slate-600 text-sm">
                      <i className="fas fa-check text-em2 mt-0.5" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
                <a
                  href={portal}
                  target={/^https?:\/\//i.test(portal) ? '_blank' : undefined}
                  rel="noopener noreferrer"
                  onClick={openPortal}
                  className={`block text-center px-4 py-2.5 rounded-xl font-bold text-sm transition-all ${p.hot ? 'bg-pri text-white hover:bg-pri-light shadow-lg shadow-pri/30' : 'bg-pri-50 text-pri hover:bg-pri hover:text-white'}`}
                >
                  {isAr ? 'ابدأ الآن' : 'Get Started'}
                </a>
              </div>
            ))}
          </div>
        )}

        {/* ===== FAQ Tab ===== */}
        {activeTab === 'faq' && (
          <div className="space-y-4 max-w-3xl mx-auto">
            {[
              { qAr: 'هل نصوصي آمنة ولا تُشارك مع أطراف خارجية؟', qEn: 'Is my text safe and never shared externally?',
                aAr: 'نعم — كاشف الذكاء الاصطناعي يعمل بتحليل محلي بالكامل دون إرسال نصك لأي نموذج خارجي، وفحص الانتحال يُرسل أجزاء محدودة فقط لمطابقتها مع قواعد البيانات العلمية ثم يُحذف.', aEn: 'Yes — the AI detector works fully locally without sending your text to external models, and the plagiarism check only sends limited excerpts for matching against scholarly databases then discards them.' },
              { qAr: 'ما مدى دقة كاشف الانتحال مع اللغة العربية؟', qEn: 'How accurate is the plagiarism checker for Arabic?',
                aAr: 'النظام يدعم العربية والإنجليزية بالكامل مع خوارزميات مطابقة متعددة تراعي الصياغة العربية وإعادة الترتيب، وتغطي أكثر من 250 مليون مصدر علمي.', aEn: 'The system fully supports Arabic and English with multiple matching algorithms aware of Arabic phrasing and reordering, covering 250M+ scholarly sources.' },
              { qAr: 'هل أحتاج حساباً على المنصة التعليمية لاستخدام الخدمات؟', qEn: 'Do I need a platform account to use the services?',
                aAr: 'لا — البوابتان منفصلتان. يمكنك تجربة الخدمات كضيف أو إنشاء حساب مجاني في بوابة الخدمات، وحساب المنصة التعليمية يبقى خاصاً بالكورسات والاختبارات.', aEn: 'No — the two portals are separate. You can try the services as a guest or create a free portal account; the educational platform account stays dedicated to courses and tests.' },
              { qAr: 'كيف أرقّى إلى الحساب المدفوع؟', qEn: 'How do I upgrade to the premium plan?',
                aAr: 'من داخل بوابة الخدمات ← صفحة الترقية: تحويل الاشتراك عبر Vodafone Cash أو InstaPay ثم إرسال الإيصال — يتم التفعيل خلال 24 ساعة.', aEn: 'Inside the services portal → Upgrade page: transfer the subscription via Vodafone Cash or InstaPay and send the receipt — activation within 24 hours.' },
            ].map((f, i) => (
              <div key={i} className="bg-white rounded-2xl p-5 shadow-lg hover:shadow-xl transition-all">
                <h3 className="font-bold text-slate-800 mb-2 flex items-start gap-3">
                  <span className="w-8 h-8 rounded-xl bg-pri-50 text-pri flex items-center justify-center shrink-0">
                    <i className="fas fa-question text-sm" />
                  </span>
                  {isAr ? f.qAr : f.qEn}
                </h3>
                <p className="text-slate-500 text-sm leading-relaxed ps-11">{isAr ? f.aAr : f.aEn}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ===== CTA Section ===== */}
      <div className="max-w-4xl mx-auto px-4 lg:px-8 pb-20">
        <div className="bg-gradient-to-r from-pri to-pri-light rounded-3xl p-8 lg:p-12 text-center shadow-2xl">
          <h2 className="text-white text-2xl lg:text-3xl font-black mb-4">
            {isAr ? 'جاهز تفحص بحثك؟' : 'Ready to Check Your Research?'}
          </h2>
          <p className="text-white/80 text-lg mb-8">
            {isAr ? 'افحص الانتحال والذكاء الاصطناعي وأعد صياغة بحثك في دقائق' : 'Check plagiarism and AI content, and paraphrase your research in minutes'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-4">
            <a
              href={portal}
              target={/^https?:\/\//i.test(portal) ? '_blank' : undefined}
              rel="noopener noreferrer"
              onClick={openPortal}
              className="px-8 py-3.5 rounded-2xl bg-white text-pri-light font-bold text-lg hover:bg-pri-50 transition-all shadow-xl"
            >
              <i className="fas fa-right-to-bracket me-2" />
              {isAr ? 'دخول بوابة الخدمات' : 'Open Services Portal'}
            </a>
            {onOpenPlatform && (
              <button
                onClick={onOpenPlatform}
                className="px-8 py-3.5 rounded-2xl bg-white/15 text-white font-bold text-lg hover:bg-white/25 transition-all border border-white/30"
              >
                <i className="fas fa-graduation-cap me-2" />
                {isAr ? 'المنصة التعليمية' : 'The Platform'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ===== Footer ===== */}
      <div className="border-t border-white/10 py-8">
        <div className="max-w-7xl mx-auto px-4 lg:px-8 text-center">
          <div className="flex items-center justify-center gap-4 mb-4 text-sm">
            {onOpenPlatform && (
              <button onClick={onOpenPlatform} className="text-white/50 hover:text-white font-bold transition-colors">
                <i className="fas fa-graduation-cap me-1.5 text-pri-300" />{isAr ? 'المنصة التعليمية' : 'Platform'}
              </button>
            )}
            <span className="text-white/20">|</span>
            <span className="text-white/70 font-bold">
              <i className="fas fa-flask me-1.5 text-pri-300" />{isAr ? 'الخدمات البحثية' : 'Research Services'}
            </span>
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
