🔑 تحديث مفاتيح AI — إعادة كتابة config.php من ملف .env المرفق
================================================================

ما المشكلة التي عولجت؟
----------------------
كانت شاشة إعادة الصياغة تعرض:
  «Service not configured yet — the platform owner needs to add an AI API key
   in the settings (config.php → ai_api)»
والسبب: خانة api_key في ai_api كانت فارغة. الآن المفتاح مضبوط ومختبر.

نتائج فحص مفاتيح ملف .env فعلياً (2026-11، طلبات حقيقية للخوادم):
----------------------------------------------------------------
| المفتاح                 | النتيجة                                        |
|-------------------------|------------------------------------------------|
| GEMINI_API_KEY          | ✅ صالح — تجاوز المصادقة، ومُدرجة مصر رسمياً في |
|                         |    قائمة المناطق المدعومة لـ Gemini API        |
| GROQ_API_KEY            | ❌ يرفضه Groq (403 Forbidden — نفس رد أي       |
|                         |    مفتاح خاطئ تماماً = مفتاح ملغى/غير مقبول)    |
| OPENAI_API_KEY          | فارغ في الملف                                  |
| GOOGLE_API_KEY (CSE)    | ❌ «API key not valid» من Google نفسها          |
| GOOGLE_CSE_ID           | مُخزَّن محجوزاً (يحتاج مفتاحاً جديداً صالحاً)    |
| SAPLING_API_KEY         | ⚠️ نقطة Sapling API لم تعد موجودة أصلاً (404)   |

الموديلات المتقادمة (مهم):
- gemini-1.5-flash و gemini-2.0-flash و gemini-2.5-flash: أوقفتها Google
  للمفاتيح الجديدة — Google نفسها توصي بـ gemini-3.8-flash (المعتمد هنا).
- llama-3.1-70b-versatile المذكور في .env: أوقفه Groq سابقاً؛ البديل
  llama-3.3-70b-versatile هو المضبوط في خانة groq البديلة.

ما الذي تغيّر في config.php؟
-----------------------------
1) ai_api: المزود النشط = gemini بمفتاحه الصالح + model=gemini-3.8-flash،
   مع قسم alternates يضم groq (مفتاحك القديم محفوظ — يحتاج تجديداً)
   وopenai (فارغ)، + max_text_words=25000 (من MAX_TEXT_WORDS في .env)
   لشاشات الملفات الكاملة القادمة (20 ألف كلمة+).
2) MAX_UPLOAD_SIZE: من 20MB إلى 50MB (MAX_UPLOAD_SIZE_MB=50 من .env).
3) api_keys: أُضيفت google_custom و google_cse_id و sapling كخانات محجوزة
   (لا يستهلكها فحص الانتحال — جاهزة لموصلات مستقبلية).
4) طبقة متغيرات بيئة جديدة: GROQ_API_KEY / GEMINI_API_KEY / OPENAI_API_KEY
   / GOOGLE_API_KEY / GOOGLE_CSE_ID / SAPLING_API_KEY تعبّئ الفراغ فقط،
   وترقّي المزود صاحب المفتاح تلقائياً لو أفرغتَ خانة المفتاح النشط.

ما الذي تغيّر في ملفين مساندين؟
-------------------------------
- paraphrase.php: الموديل الافتراضي لـ gemini حدّث من gemini-2.0-flash
  (الموقوف) إلى gemini-3.8-flash — احتياط لو فُرغت خانة model.
- includes/config-free.php: نفس التحديث للاتساق (نسخة الاستضافة المجانية).

التركيب
-------
انسخ الملفات من هذا المجلد إلى جذر المشروع مع الحفاظ على المسارات:
  config.php      →  G:\research-tools\includes\config.php
  paraphrase.php  →  G:\research-tools\paraphrase.php
  (config-free.php اختياري → G:\research-tools\includes\config-free.php)
ثم أعد تشغيل الخادم (run.bat). الرسالة القديمة لن تظهر بعد الآن لأن
شرط «ai_key !== ''» في paraphrase.php صار محققاً.

كيف أبدّل المزود مستقبلاً؟
---------------------------
1) جدّد مفتاح Groq من https://console.groq.com (مجاني، دقائق) —
   أو استخدم OpenAI من platform.openai.com.
2) انسخ مفتاحه واسم موديله من ai_api.alternates إلى الثلاث خانات العليا:
   'provider' => 'groq', 'api_key' => '...', 'model' => '...'
   (أو بلا تحرير: أفرغ api_key العليا واضبط متغير البيئة GROQ_API_KEY —
   الترقية تلقائية).

ضمانات
------
- ai_api خارج قائمة KaSettings::EDITABLE: لا يمكن لأي إعداد محفوظ من
  لوحة المالك أن يطغى على المفتاح — config.php هو النهائي دائماً.
- لم يُفعّل DEBUG_MODE رغم وروده true في .env: أوقفناه سابقاً لإصلاح
  ثغرة إفصاح أخطاء PHP وأسماء الملفات للزوار — إبقاؤه معطلاً هو الصحيح
  للإنتاج (ولتفعيله مؤقتاً للتطوير: عرّف DEV_MODE قبل تضمين config.php).
- إعدادات قاعدة البيانات في .env (sqlite/mysql) لا تنطبق على هذا المشروع
  (يخزن في JSON داخل مجلد data) — تجاهلتها عمداً.
- DEFAULT_LANG=ar كان مضبوطاً أصلاً — لم يلزم تغيير.
