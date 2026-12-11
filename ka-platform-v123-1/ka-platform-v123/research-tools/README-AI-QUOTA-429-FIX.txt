إصلاح خطأ 429 في إعادة الصياغة الذكية (حصة/حدّ المعدل)
البوابة: research-tools — تاريخ الإصدار: 2026-11-27
الحزمة: research-tools-ai-quota-429-fix.zip

١) ما الذي كان يحدث؟
---------------------
الرسالة التي ظهرت لك:
   Provider rate/quota limit reached (429) — wait a minute and retry, or use a key with a
   higher limit. [HTTP 429: You exceeded your current quota, please check your plan and
   billing details...]

هذه ليست عطلاً في الكود، بل رفض حقيقي من مزوّد الذكاء الاصطناعي (Google Gemini): المفتاح المضبوط في
includes/config.php → ai_api → api_key وصل إلى السقف المسموح لمشروعك في Google AI Studio
(حصة يومية لكل موديل، أو حدّ طلبات في الدقيقة، أو رصيد/فوترة). كان الخلل في النسخة السابقة هو
طريقة التعامل مع هذا الرفض: رسالة واحدة عامة لكل أنواع 429، طلب فحص مسبق يهدر 6 طلبات قبل البدء،
إعادة محاولة عمياء على الموديل نفسه حتى 3 مرات لكل مقطع، وعدم الاستفادة من الموديلات الأخرى ولا
من المزوّدات البديلة المعدّة في الإعدادات.

٢) ماذا يفعل المحرك الآن؟
--------------------------
  • يحدّد نوع الرفض بدقة من نصّ ردّ المزود وترميزه: حصة يومية، حدّ دقيقة، رصيد/فوترة، موقع
    جغرافي غير مدعوم، مفتاح غير صالح، موديل غير موجود، أو خطأ خادم مؤقت.
  • الأخطاء التي لا يحلّها الانتظار (رصيد/فوترة، موقع، مفتاح) → طلب واحد فقط ثم توقّف مع شرح السبب
    والحل، بلا إعادة محاولة تضيّع الوقت.
  • أخطاء الدقيقة/اللحظية → انتظار محدود (المدة التي يقترحها المزود، أو 8 ثم 15 ثانية كحدّ أقصى
    لكل مقطع) مع عدّاد تنازلي مباشر في الصفحة، ثم تجربة موديلات Gemini الأخرى (لكل موديل حصة
    مستقلة في المشروع نفسه) دون انتظار أعمى بينها.
  • إن كان لديك مزوّد بديل في ai_api → alternates فيُستخدم تلقائياً بعد تعذّر الأساسي، وتظهر
    في النتيجة بطاقة توضّح المزود المستخدم والسبب. ملاحظة: في إعداداتك الحالية يوجد مفتاح Groq
    مُدخَل في alternates، فهو الذي سيُجرَّب تلقائياً عند تعذّر Gemini؛ وإن كان غير صالح أو غير
    مفعّل فسيُذكر ذلك في البطاقة ولا يتأثر عمل المزود الأساسي.
  • زر «متابعة المقاطع غير المنجزة» يعيد إرسال الفاشل والمتبقي فقط، ولا تُخصم كلمة من حصة
    المستخدم إلا عمّا أُنجز فعلاً.
  • عند استمرار الرفض يتوقف المحرك بشكل نظيف وتظهر بطاقة فيها: الحدّ المنتهي، وقت تجدّد الحصة
    بتوقيتك المحلي، ما أُنجز وما تبقّى، والخطوات المقترحة.
  • أُصلح رابط تبديل اللغة (?lang=ar|en) في صفحات إعادة الصياغة والتحليل وإنشاء الحساب (كانت
    الرابط موجوداً بلا أثر).
  • بطاقة «الحقائق» في النتيجة (المزود، الموديل، الحصة…) بعمودين لا تخرج عن عرض الصفحة (كانت
    تُدفع جانبياً على الجوال).
  • خطوات المعالجة تظهر جملة واحدة لكل خطوة (كانت تظهر كلمة "Array" مكان إحداها).

٣) ماذا تفعل لتزول الرسالة نهائياً؟
------------------------------------
الإصلاح يجعل البوابة تتعامل بذكاء مع الحدّ، لكنه لا يزيد حصة مفتاحك. اختر ما يناسبك:
  1) انتظر تجدّد الحصة: وقت التجدّد يظهر في بطاقة النتيجة (الحصة اليومية في AI Studio تتجدد
     منتصف الليل بتوقيت المحيط الهادي).
  2) ارفع مستوى المشروع (Tier) في Google AI Studio بتفعيل الفوترة: الحدود اليومية والدقيقة أعلى.
  3) أضف مزوّداً بديلاً بمفتاح من مزوّد آخر (Groq، OpenAI…) فيستخدمه المحرك تلقائياً عند تعذّر
     الأساسي — القالب في القسم ٤.
  4) قلّل عدد الطلبات: نصوص أقصر، أو ارفع قيمة ai_api → chunk_words (مقاطع أقل وأكبر).

٤) خيارات الضبط (كلها اختيارية — الإعدادات الحالية تعمل كما هي)
----------------------------------------------------------------
تُضاف داخل المصفوفة ai_api في includes/config.php فقط عند الحاجة:
  rate_retries         عدد مرات إعادة المحاولة بعد حدّ المعدل لمقطع واحد (الافتراضي 4).
  rate_wait_max        أطول انتظار واحد يقبل به المحرك بالثواني (الافتراضي 60).
  rate_wait_total      أقصى مجموع انتظارات حدّ المعدل في الطلب الواحد بالثواني (الافتراضي 240).
  server_retries       إعادة المحاولة عند أخطاء الخادم المؤقتة 5xx.
  rpm_limit            حدّ طلبات في الدقيقة تعرفه مسبقاً فينظّم المحرك سرعته منذ البداية.
  request_interval     فاصل ثابت بين الطلبات بالثواني.
  auto_fallback        false يوقف التحول التلقائي للمزوّدات البديلة.
  model_fallback_tries عدد موديلات Gemini الأخرى التي تُجرَّب قبل التحويل لبديل.
  fallback_models      قائمة موديلات محددة تُجرَّب بترتيبها بدل الاكتشاف التلقائي.
  chunk_words          عدد كلمات المقطع الواحد.
  time_limit           الحدّ الزمني لطلب إعادة الصياغة كاملاً بالثواني (الافتراضي 600).

مثال على مزوّد بديل (أسماء المفاتيح هنا رمزية — ضع مفاتيحك أنت):
  'ai_api' => [
      // ... إعداداتك الحالية كما هي ...
      'alternates' => [
          'groq' => [
              'api_key' => 'YOUR-GROQ-KEY',
              'model'   => 'llama-3.3-70b-versatile',
              // 'base_url' => 'https://api.groq.com/openai/v1/chat/completions',   // افتراضي
          ],
          'openai' => [
              'api_key' => 'YOUR-OPENAI-KEY',
              'model'   => 'gpt-4o-mini',
              // 'base_url' => 'https://api.openai.com/v1/chat/completions',        // افتراضي
          ],
      ],
  ],
البدلاء يعملون بأي خدمة متوافقة مع صيغة OpenAI (chat/completions) عبر base_url.

٥) التثبيت
----------
  1) أوقف السيرفر (stop.bat أو أغلق نافذة CMD).
  2) احتفظ بمجلد data/ القائم (الحسابات والاستخدام) — لا يُستبدل من هذه الحزمة.
  3) فك الحزمة فوق مجلد المشروع (مثل G:\research-tools) ووافق على الاستبدال.
  4) شغّل run.bat من جديد وافتح البوابة.
الملفات التي تغيّرت: paraphrase.php، includes/ai-client.php (ملف جديد)، includes/plans.php،
analyze.php، register.php، diagnostics.php، والملفان README-ALL-UPDATES.txt وهذا الملف.
ملفا includes/config.php وassets/css/style.css لم يُمسّا.
صفحة فحص الاتصال diagnostics.php يراها المالك فقط (باقي الحسابات يحصلون على صفحة 404)؛ وهي تختبر
مزوّد الذكاء الاصطناعي عبر المحرك نفسه، فتُظهر نوع الرفض الحقيقي إن كان المفتاح موقوفاً.

٦) كيف اختُبر هذا الإصلاح؟
---------------------------
على نسخة معزولة من البوابة مع مزوّد وهمي محلي يحاكي كل ردود الرفض (حصة يومية، حدّ دقيقة،
فوترة، موقع، 429 بلا تفاصيل، 5xx، مفاتيح غير صالحة، مزوّد بديل)، مع التحقق في كل سيناريو من
عدد الطلبات وزمن التوقف ونص البطاقة بالعربية والإنجليزية وعدم وجود أخطاء PHP. النتائج التي
تحقّق منها فعلاً:
  - حصة يومية منتهية، ملف 3 مقاطع: 4 طلبات فقط (الأساسي + 3 موديلات أخرى) في أقل من ثانية،
    بلا أي انتظار، مع بطاقة السبب وزر المتابعة.
  - رصيد/فوترة أو موقع جغرافي: طلب واحد فقط.
  - 429 بلا تفاصيل: انتظار 8 ثم 15 ثانية لكل مقطع (46 ثانية لملف من مقطعين) مع عدّاد مباشر،
    ثم توقّف مفسَّر بدل التكرار اللانهائي.
  - حدّ دقيقة مستمر: انتظارات قصيرة محدودة ثم توقّف نظيف، والمتابعة ترسل المقطعين الفاشلين فقط.
  - تعذّر الأساسي مع وجود بديل: تتحول المعالجة إلى البديل وتظهر بطاقة بذلك.
  - ضيق الوقت: 18 مقطعاً منجزاً ومقطعان لم يُرسلا في 54 ثانية، ثم زر المتابعة يُكمل الباقي.
عدد الفحوص في آخر تشغيل على الكود النهائي (كلها بلا فشل): 78 بلا بدلاء، 131 مع بدلاء وهميين،
12 في ضيق الوقت، 65 في صفحة التشخيص، 68 في تبديل اللغة وانحدار فتح الصفحات الرئيسية بثلاثة
حسابات (زائر، مستخدم، مالك) بلا أخطاء PHP ولا طلبات إلى مزوّد أثناء التصفح.
قِيست صفحات النتائج في متصفح حقيقي على عرض 1280 (سطح المكتب) و375 (جوال): لا فيض أفقي على
سطح المكتب. على الجوال يخرج شريط التنقل العلوي عن عرض الشاشة بنحو 50 بكسل، وهذا قائم في
النسخة الأصلية بنفسه ولم يُغيَّر (في style.css المشترك)، وكذلك جدول صفحة التشخيص يُمرَّر جانبياً.
التوافق مع PHP 8.1 فأعلى: فحص ساكن للملفات المعدّلة (لا دوال أو أصناف أو صياغات من إصدار
أحدث) — لم يتوفر مترجم PHP 8.1 في بيئة الاختبار، فالتشغيل الفعلي جرى على PHP 8.4.

English summary
---------------
Fix for the 429 "Provider rate/quota limit reached" message in Smart Paraphrase. The message is a
real refusal from the AI provider (daily/per-minute quota, billing or location), not a code bug; the
old engine handled every 429 the same way, wasted requests on a pre-flight probe, hammered the same
model and ignored alternates. Now: the refusal kind is detected (daily quota / per-minute / billing /
location / key / model), non-recoverable kinds stop after one request with an explanation and a resume
button, per-minute limits wait a bounded time (8 s then 15 s, live countdown) then try other Gemini
models and finally the alternates configured in ai_api -> alternates, and only unfinished chunks are
resent. Your config already holds a Groq key under alternates: it will be tried automatically when
Gemini refuses (set 'auto_fallback' => false inside ai_api to disable). Also fixed: the language
switch link (?lang=) in paraphrase / analyze / register, the result facts card layout, and the "Array"
text in the processing steps; the owner-only diagnostics page now uses the same engine. The fix does
not raise your key quota: wait for the daily reset (midnight Pacific time), raise the project tier in
Google AI Studio, or add an alternate provider key. All settings are optional; includes/config.php and
assets/css/style.css are untouched. Changed files: paraphrase.php, includes/ai-client.php (new),
includes/plans.php, analyze.php, register.php, diagnostics.php plus the two README files. Install:
stop the server, keep data/, unzip over the project folder, run run.bat. Tested on an isolated copy
against a local mock provider: 78 checks (no alternates), 131 (with mock alternates), 12 (time limit),
65 (diagnostics page), 68 (language switch + page regression) — all passing; PHP 8.1 compatibility
was checked statically only (the test machine ran PHP 8.4). Known, pre-existing and unchanged: on a
375 px phone the top navigation bar is about 50 px wider than the screen.

================================================================================
