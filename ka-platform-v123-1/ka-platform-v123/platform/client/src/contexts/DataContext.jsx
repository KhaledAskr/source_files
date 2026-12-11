import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import api from '../lib/api';
import { useAuth } from './AuthContext';

const DataCtx = createContext();

// b10 — استخراج رسالة الخادم من استجابة blob: axios مع responseType 'blob'
// يلفّ JSON الخطأ داخل Blob فيفقد err.response.data.error — نقرأه ونفكّه
// b12 — نفضّل message (رسالة بشرية) على error (رمز) — كتل blocked تعيد كليهما
async function materialFileErrorMessage(err) {
  const d = err?.response?.data;
  if (d && typeof d?.text === 'function') {
    try {
      const j = JSON.parse(await d.text());
      if (j?.message) return j.message;
      if (j?.error) return j.error;
    } catch { /* ليس JSON */ }
  }
  if (typeof d === 'string') {
    try { const j = JSON.parse(d); if (j?.message) return j.message; if (j?.error) return j.error; } catch { return d; }
  }
  return err?.message || 'File request failed';
}

export function DataProvider({ children }) {
  const { user, role } = useAuth();
  const [settings, setSettings] = useState({ platformName: { ar: 'منصة أكاديمية المعرفة', en: 'Knowledge Academy' }, servicesUrl: '' });
  const [coursesCache, setCoursesCache] = useState([]);

  // v45 — دمج النداءات المتزامنة (in-flight coalescing): لو عدة مكونات طلبت
  // نفس القراءة في نفس اللحظة (فتح الداشبورد يشعل كلها معاً) يمضي طلب شبكي
  // واحد فقط والبقية تنتظر نفس الوعد — علاج مباشر لنمط العواصف الموثق
  // (+950 طلباً) دون أي تخزين مؤقت يسبب تقادماً: النداءات المتتالية بعد
  // اكتمال الأول تظل تذهب للخادم طازجةً كالسابق.
  const inflightRef = useRef(new Map());
  const coalescedGet = useCallback((key, run) => {
    const existing = inflightRef.current.get(key);
    if (existing) return existing;
    const p = (async () => {
      try {
        return await run();
      } finally {
        inflightRef.current.delete(key);
      }
    })();
    inflightRef.current.set(key, p);
    return p;
  }, []);

  // Load public settings on mount + v73: عند تغيّر الجلسة (دخول/خروج) —
  // «كل أدمن منصة مستقلة»: طالب/معلم/أدمن يدفع توكنه فيرى الخادم مستأجره
  // فيعيد اسم منصته هو وبثّه وعملته ورابط خدماته، وعند الخروج تعود العامة
  useEffect(() => {
    api.get('/settings').then(r => setSettings(r.data.settings)).catch(() => {});
  }, [user?.id]);

  // ---- Settings ----
  const updatePlatformName = useCallback(async (ar, en) => {
    const resp = await api.patch('/settings', { platformNameAr: ar, platformNameEn: en });
    setSettings(resp.data.settings);
  }, []);

  const changePassword = useCallback(async (currentPassword, newPassword) => {
    await api.patch('/auth/password', { currentPassword, newPassword });
  }, []);

  // v53 — تغيير اسم المستخدم لصاحب الحساب بنفسه (بتأكيد كلمة المرور الحالية)
  const changeUsername = useCallback(async (currentPassword, username) => {
    const resp = await api.patch('/auth/username', { currentPassword, username });
    return resp.data; // { ok, user: { id, username, email, role } }
  }, []);

  // v54 — تحديث البيانات الشخصية لصاحب الحساب نفسه (الطالب: الاسم والبريد)
  // عبر PATCH /auth/me — كل الأدوار مسموحة، والخادم يفحص فريدية البريد
  const updateMyProfile = useCallback(async (upd) => {
    const payload = {};
    if (upd.nameAr !== undefined) payload.nameAr = upd.nameAr;
    if (upd.nameEn !== undefined) payload.nameEn = upd.nameEn;
    if (upd.email !== undefined) payload.email = upd.email;
    if (upd.phone !== undefined) payload.phone = upd.phone; // v122.5
    if (upd.nationalId !== undefined) payload.nationalId = upd.nationalId; // v122.5
    const resp = await api.patch('/auth/me', payload);
    return resp.data.user;
  }, []);

  // ---- Users (admin) ----
  const getTeachers = useCallback(async () => {
    const resp = await api.get('/users', { params: { role: 'TEACHER' } });
    return resp.data.users;
  }, []);

  const getStudents = useCallback(async () => {
    const resp = await api.get('/users', { params: { role: 'STUDENT' } });
    return resp.data.users;
  }, []);

  const getAllUsers = useCallback(async () => {
    const resp = await api.get('/users');
    return resp.data.users;
  }, []);

  // Generic user creation — admin can create TEACHER or STUDENT
  const addUser = useCallback(async (u) => {
    const resp = await api.post('/users', {
      username: u.username,
      email: u.email || `${u.username}@knowledge-academy.edu`,
      password: u.password,
      role: (u.role || 'TEACHER').toUpperCase(),
      nameAr: u.name?.ar,
      nameEn: u.name?.en,
      subjectAr: u.subject?.ar,
      subjectEn: u.subject?.en,
      bioAr: u.bio?.ar,
      bioEn: u.bio?.en,
      color: u.color,
      // v93 — صلاحيات المدرس التدريسية (تشكبوكس) — تُقصّ على الخادم بحدود المانح
      permissions: Array.isArray(u.permissions) ? u.permissions : undefined,
    });
    return resp.data.user;
  }, []);

  // Keep addTeacher as alias for backward compatibility
  const addTeacher = useCallback(async (t) => {
    return addUser({ ...t, role: 'TEACHER' });
  }, [addUser]);

  const addStudent = useCallback(async (s) => {
    return addUser({ ...s, role: 'STUDENT' });
  }, [addUser]);

  // Generic update — works for both teachers and students
  const updateUser = useCallback(async (id, upd) => {
    const payload = {
      nameAr: upd.name?.ar,
      nameEn: upd.name?.en,
      subjectAr: upd.subject?.ar,
      subjectEn: upd.subject?.en,
      bioAr: upd.bio?.ar,
      bioEn: upd.bio?.en,
      email: upd.email,
      color: upd.color,
    };
    if (upd.username) payload.username = upd.username; // v54 — كان يُهمل فلا يتغير اسم المستخدم من شاشات التعديل
    if (upd.password) payload.password = upd.password;
    // v93 — صلاحيات المدرس: تُرسل فقط عند توفرها صراحة (حتى المصفوفة الفارغة
    // = قصد واضح بسحب كل الصلاحيات)، فلا تمس حسابات الطلاب أبداً
    if (Array.isArray(upd.permissions)) payload.permissions = upd.permissions;
    const resp = await api.patch(`/users/${id}`, payload);
    return resp.data.user;
  }, []);

  const updateTeacher = useCallback(async (id, upd) => updateUser(id, upd), [updateUser]);
  const updateStudent = useCallback(async (id, upd) => updateUser(id, upd), [updateUser]);

  const deleteUser = useCallback(async (id) => {
    await api.delete(`/users/${id}`);
  }, []);

  const deleteTeacher = useCallback(async (id) => deleteUser(id), [deleteUser]);
  const deleteStudent = useCallback(async (id) => deleteUser(id), [deleteUser]);

  // v84 — إزالة جماعية لحسابات الطلاب (طلب المالك): { ids: [..] } للمحددين
  // بالتشيك بوكس أو { all: true } لكل الطلبة — الخادم يفرض بوابة OWNER/ADMIN
  // ونطاق الدور، ويعيد { deleted, skipped } والخارج عن النطاق في skipped.
  const bulkDeleteStudents = useCallback(async (payload) => {
    const resp = await api.post('/users/bulk-delete', payload);
    return resp.data;
  }, []);

  // v85 — إزالة جماعية لحسابات طلاب المعلم في نطاقه التدريسي (بلاغ المالك:
  // «لا يوجد زر حذف جماعي في شاشة الطلاب أو شاشة المقررات» — صاحب المنصة
  // يعمل بحساب معلم وv84 قصرت البوابة على المالك/الأدمن). نفس الاستجابة
  // { deleted, skipped } والخارج عن نطاق المعلم في skipped.
  const bulkDeleteMyStudents = useCallback(async (payload) => {
    const resp = await api.post('/users/my-students/bulk-delete', payload);
    return resp.data;
  }, []);

  // v100 — إزالة جماعية لحسابات المدرسين من شاشة المالك/الأدمن (بلاغ المالك:
  // «لا يوجد حذف جماعي للمدرسين من شاشة المالك والأدمن»). نفس عقد v84:
  // { ids } أو { all: true } والخارج عن النطاق في skipped، والحذف ناعم
  // فينتقل المدرسون إلى تبويب «الأرشيف» (v99) قابلين للاستعادة 30 يوماً.
  const bulkDeleteTeachers = useCallback(async (payload) => {
    const resp = await api.post('/users/teachers/bulk-delete', payload);
    return resp.data;
  }, []);

  // v86 — استيراد الحسابات من إكسل: FormData يحمل الملف — dryRun=true للفحص
  // بلا كتابة (تقرير تحقق)، والتنفيذ يعيد results بكلمات المرور المولّدة.
  // v87 — استيراد الحسابات من إكسل: مع courseId+sync لمزامنة قائمة مقرر
  // (تسجيل من في الملف وإزالة من ليس فيه مع حفظ الأنشطة)
  const importUsers = useCallback(async (formData, { dryRun = false, role = '', courseId = '', sync = false } = {}) => {
    const qs = [`dryRun=${dryRun ? 1 : 0}`];
    if (role) qs.push(`role=${role}`);
    if (courseId) qs.push(`courseId=${encodeURIComponent(courseId)}`);
    if (sync) qs.push('sync=1');
    const resp = await api.post(`/users/import?${qs.join('&')}`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return resp.data;
  }, []);

  // v86 — سلة المحذوفات: قائمة + استعادة + تنقية نهائية (لقطات Drive محفوظة)
  const getTrash = useCallback(async () => {
    const resp = await api.get('/users/trash');
    return resp.data;
  }, []);

  const restoreFromTrash = useCallback(async (payload) => {
    const resp = await api.post('/users/trash/restore', payload);
    return resp.data;
  }, []);

  const purgeTrash = useCallback(async (payload) => {
    const resp = await api.post('/users/trash/purge', payload);
    return resp.data;
  }, []);

  // v99 — أرشيف المقررات (طلب المالك): قائمة + استعادة مخصصة بالتشكبوكس + تنقية
  const getCourseTrash = useCallback(async () => {
    const resp = await api.get('/courses/trash');
    return resp.data;
  }, []);

  const restoreCourseTrash = useCallback(async (payload) => {
    const resp = await api.post('/courses/trash/restore', payload);
    return resp.data;
  }, []);

  const purgeCourseTrash = useCallback(async (payload) => {
    const resp = await api.post('/courses/trash/purge', payload);
    return resp.data;
  }, []);

  // Admin reset password for any user (no current password needed)
  const resetUserPassword = useCallback(async (id, newPassword) => {
    await api.patch(`/users/${id}/reset-password`, { newPassword });
  }, []);

  // v79 — كلمات مرور جماعية للطلبة المحددين بالتشيك بوكس:
  // تقسيم الدفعات (25 معرفاً لكل طلب — حد الخادم 100) طلبات متتالية مع تتبع تقدم،
  // وتجميع النتائج: fixed = كلمة موحدة (هاش واحد خادمياً)، random = كلمة آمنة لكل طالب
  // تُعاد بالاستجابة تُعرض مرة واحدة في جدول قابل للنسخ.
  const BULK_PASSWORD_CHUNK = 25;
  const bulkResetPasswords = useCallback(async (ids, mode, password, onProgress, validityDays) => {
    const list = [...new Set((Array.isArray(ids) ? ids : []).filter(Boolean))];
    if (list.length === 0) return { changed: 0, results: [], failed: [] };
    // v82 — قصّ أطراف الكلمة قبل الإرسال: كلمة كُتبت في نافذة الرست بمسافة طرفية
    // بالخطأ كانت تُخزَّن هكذا وتفشل مطابقة الدخول الحرفية لدى الطالب
    // (الخادم يطبّع أيضاً — normalizeSetPassword — طبقتان لنفس الحماية)
    const pw = String(password ?? '').trim();
    const allResults = [];
    const allFailed = [];
    let changed = 0;
    for (let i = 0; i < list.length; i += BULK_PASSWORD_CHUNK) {
      const chunk = list.slice(i, i + BULK_PASSWORD_CHUNK);
      // v80 — validityDays اختياري: عند تمريره تصبح الكلمة «افتراضية مؤقتة»
      // (إجبار التغيير عند الدخول + سقف صلاحية يفرضه الخادم)
      const resp = await api.post('/users/bulk-password', { ids: chunk, mode, password: pw, validityDays: validityDays || undefined });
      changed += resp.data?.changed || 0;
      if (Array.isArray(resp.data?.results)) allResults.push(...resp.data.results);
      if (Array.isArray(resp.data?.failed)) allFailed.push(...resp.data.failed);
      if (typeof onProgress === 'function') onProgress(Math.min(list.length, i + chunk.length), list.length);
    }
    return { changed, results: allResults, failed: allFailed };
  }, []);

  // v80 — الرست الجماعي بنطاق يحدده الخادم: «كل الطلبة» (all) أو «طلاب مقرر
  // محدد» (course + courseId) — طلب واحد بلا تقسيم دفعات، والمرشّح يبنى
  // على الخادم بقواعد الدور (نطاق الأدمن/المعلم/المالك) مع سقوف أمان.
  const bulkResetPasswordsScoped = useCallback(async (scope, mode, password, validityDays) => {
    const body = { scope: scope?.type === 'course' ? 'course' : 'all', mode, password };
    body.password = String(body.password ?? '').trim(); // v82 — قصّ أطراف الكلمة الموحدة (الخادم يطبّع أيضاً)
    if (scope?.type === 'course' && scope.courseId) body.courseId = scope.courseId;
    if (validityDays) body.validityDays = validityDays;
    const resp = await api.post('/users/bulk-password', body);
    return resp.data || { changed: 0, results: [], failed: [] };
  }, []);

  // ---- Admins (OWNER only) ----
  const getAdmins = useCallback(async () => {
    const resp = await api.get('/users/admins');
    return resp.data.admins;
  }, []);

  const createAdmin = useCallback(async (data) => {
    const resp = await api.post('/users', {
      username: data.username,
      email: data.email,
      password: data.password,
      role: 'ADMIN',
      nameAr: data.nameAr,
      nameEn: data.nameEn,
      color: data.color,
      permissions: data.permissions || [],
    });
    return resp.data.user;
  }, []);

  const updateAdmin = useCallback(async (id, data) => {
    const payload = {
      nameAr: data.nameAr,
      nameEn: data.nameEn,
      color: data.color,
      permissions: data.permissions,
    };
    if (data.password) payload.password = data.password;
    const resp = await api.patch(`/users/${id}`, payload);
    return resp.data.user;
  }, []);

  const deleteAdmin = useCallback(async (id) => {
    await api.delete(`/users/${id}`);
  }, []);

  // ---- Courses ----
  // v45 — getAllCourses وgetCourseById عبر الدمج: أشد قراءتين تكراراً أثناء
  // التصفح (كل شاشة تعيد طلبهما عند التركيب — وأحياناً عدة مكونات معاً)
  const getAllCourses = useCallback(async (filters = {}) => coalescedGet(
    `courses:${JSON.stringify(filters)}`,
    async () => {
      const resp = await api.get('/courses', { params: filters });
      setCoursesCache(resp.data.courses);
      return resp.data.courses;
    },
  ), [coalescedGet]);

  // v25 — مقررات الطاقم لشاشة «إدارة الطلاب»: تشمل المسودات + عدد المسجلين
  const getStaffCourses = useCallback(async () => {
    const resp = await api.get('/courses', { params: { scope: 'staff' } });
    return resp.data.courses;
  }, []);

  // v83 — مقررات الإدارة لشاشة «إدارة المقررات» (الأدمن/المالك):
  // الشكل الكامل formatCourse + المسودات غير المنشورة + نطاقات الأدوار
  const getManageCourses = useCallback(async () => {
    const resp = await api.get('/courses', { params: { scope: 'manage' } });
    setCoursesCache(resp.data.courses);
    return resp.data.courses;
  }, []);

  const getCourseById = useCallback(async (id) => coalescedGet(
    `course:${id}`,
    async () => {
      const resp = await api.get(`/courses/${id}`);
      return resp.data.course;
    },
  ), [coalescedGet]);

  const addCourse = useCallback(async (c) => {
    // v122.8 — حفظ وهمي عند الإنشاء (بلاغ المالك): السعر الرقمي والعملة كانا
    // لا يُرسلان أبداً هنا، فيُولد المقرر المدفوع بسعر 0 فيرى الطالب «0 EGP»
    // ولا تظهر له وسيلة دفع. الآن إن وُجد priceAmount تُرسل price/currency
    // ويُفرض isFree=false (السعر هو مصدر الحقيقة — نفس تطبيع v122.2 بالخادم).
    const numeric = c.priceAmount !== undefined && c.priceAmount !== '' && Number(c.priceAmount) > 0;
    const resp = await api.post('/courses', {
      titleAr: c.title?.ar,
      titleEn: c.title?.en,
      descAr: c.description?.ar,
      descEn: c.description?.en,
      level: (c.level || 'beginner').toUpperCase(),
      durationAr: c.duration?.ar,
      durationEn: c.duration?.en,
      priceAr: c.price?.ar || 'مجاني',
      priceEn: c.price?.en || 'Free',
      isFree: numeric ? false : (!c.price || c.price?.ar === 'مجاني' || c.price?.en === 'Free'),
      image: c.image,
      teacherId: c.teacherId,
      // تدريس تعاوني: معلمون مشاركون
      teacherIds: Array.isArray(c.teacherIds) ? c.teacherIds : undefined,
      ...(numeric ? { price: Number(c.priceAmount), currency: c.currency || 'EGP' } : {}),
    });
    return resp.data.course;
  }, []);

  const updateCourse = useCallback(async (id, upd) => {
    // v122.8 — حفظ وهمي في تعديل المقرر (بلاغ المالك): teacherId والسعر الرقمي
    // والعملة كانا لا يُرسلان أبداً من هنا — فتغيير المعلم أو سعر المقرر يبدو
    // ناجحاً (توست «تم الحفظ») ولا يُخزَّن شيء فعلياً. الآن تُرسل الحقول
    // الثلاثة صراحةً عند توفرها، والخادم يقبلها منذ v122.8 أيضاً.
    const numeric = upd.priceAmount !== undefined && upd.priceAmount !== '' && Number(upd.priceAmount) > 0;
    const payload = {
      titleAr: upd.title?.ar,
      titleEn: upd.title?.en,
      descAr: upd.description?.ar,
      descEn: upd.description?.en,
      level: (upd.level || 'beginner').toUpperCase(),
      durationAr: upd.duration?.ar,
      durationEn: upd.duration?.en,
      priceAr: upd.price?.ar,
      priceEn: upd.price?.en,
      isFree: upd.isFree,
      // v83 — نشر/إلغاء نشر من شاشة إدارة المقررات (الأدمن/المالك)
      isPublished: typeof upd.isPublished === 'boolean' ? upd.isPublished : undefined,
      image: upd.image,
      // v122.8 — تغيير المعلم الأساسي (كان لا يُرسل → حفظ وهمي)
      teacherId: upd.teacherId,
      // تدريس تعاوني: استبدال قائمة المشاركين عند إرسالها
      teacherIds: Array.isArray(upd.teacherIds) ? upd.teacherIds : undefined,
      // v122.8 — السعر الرقمي والعملة (كانا لا يُرسلان → «0 EGP» لدى الطالب)
      ...(numeric ? { price: Number(upd.priceAmount), currency: upd.currency || 'EGP' } : {}),
    };
    const resp = await api.patch(`/courses/${id}`, payload);
    return resp.data.course;
  }, []);

  const deleteCourse = useCallback(async (id) => {
    await api.delete(`/courses/${id}`);
  }, []);

  // v100 — إزالة جماعية للمقررات من شاشة المالك/الأدمن (بلاغ المالك):
  // { ids } للمحددين بالتشكبوكس أو { all: true } — والخارج عن النطاق
  // في skipped. الحذف ناعم (v99) فينتقل المقرر بكل علاقاته إلى تبويب
  // «الأرشيف» قابل للاستعادة بالتشكبوكس خلال 30 يوماً.
  const bulkDeleteCourses = useCallback(async (payload) => {
    const resp = await api.post('/courses/bulk-delete', payload);
    return resp.data;
  }, []);

  // ---- Lessons + Materials (محتوى المقرر — v4.5/v4.6) ----
  // ترجع الدروس مع دمج المواد المرتبطة بكل درس (شكل يفهمه CourseContentManager/CourseViewer)
  // v4.6: المادة قد تغطي عدة دروس (lessonIds) — تظهر تحت كل درس تغطيه
  const getCourseLessons = useCallback(async (courseId) => {
    const [lessonsRes, matsRes] = await Promise.all([
      api.get(`/courses/${courseId}/lessons`),
      // DEPLOY FIX: فشل تحميل المواد (مثلاً جدول ناقص في قاعدة البيانات)
      // لا يجب أن يمنع عرض الدروس — يعود بقائمة فارغة مع تحذير في الكونسول
      api.get(`/courses/${courseId}/materials`).catch((e) => {
        console.warn('Course materials load failed (non-fatal):', e?.response?.status || e?.message);
        return { data: { materials: [] } };
      }),
    ]);
    const mats = matsRes.data.materials || [];
    const covers = (m, lessonId) =>
      (Array.isArray(m.lessonIds) && m.lessonIds.includes(lessonId)) || m.lessonId === lessonId;
    return (lessonsRes.data.lessons || []).map(l => ({
      ...l,
      materials: mats.filter(m => covers(m, l.id)),
      materialsCount: mats.filter(m => covers(m, l.id)).length,
    }));
  }, []);

  // المواد غير المرتبطة بأي درس (أرشيف من نسخ سابقة أو درس محذوف)
  const getCourseMaterials = useCallback(async (courseId) => {
    const resp = await api.get(`/courses/${courseId}/materials`);
    return (resp.data.materials || []).filter(m => !m.lessonId && !(Array.isArray(m.lessonIds) && m.lessonIds.length));
  }, []);

  // v30 — إضافة مادة رابطية خارجية (Google Drive / YouTube / أي رابط تخزين):
  // لا ملف يُرفع إلى الخادم إطلاقاً — الرابط نفسه هو مكان المحتوى
  const addLinkMaterial = useCallback(async (courseId, data) => {
    const resp = await api.post(`/courses/${courseId}/materials`, {
      url: data.url,
      titleAr: data.titleAr || '',
      titleEn: data.titleEn || '',
      descAr: data.descAr || '',
      descEn: data.descEn || '',
      lessonIds: Array.isArray(data.lessonIds) ? data.lessonIds : [],
    });
    return resp.data.material;
  }, []);

  const addLesson = useCallback(async (courseId, data) => {
    const resp = await api.post(`/courses/${courseId}/lessons`, data);
    return resp.data.lesson;
  }, []);

  const updateLesson = useCallback(async (courseId, lessonId, data) => {
    const resp = await api.patch(`/courses/${courseId}/lessons/${lessonId}`, data);
    return resp.data.lesson;
  }, []);

  const deleteLesson = useCallback(async (courseId, lessonId) => {
    await api.delete(`/courses/${courseId}/lessons/${lessonId}`);
  }, []);

  // الحد الأقصى للرفع المضمّن في قاعدة البيانات (بدون Cloudinary)
  // 2.5MB ملف ≈ 3.4MB base64 < حد جسم Vercel 4.5MB — بهامش آمن
  const INLINE_LIMIT_BYTES = 2.5 * 1024 * 1024;

  /** قراءة ملف كـ base64 خام عبر FileReader (يقرأ مرة واحدة في الذاكرة) */
  const fileToBase64 = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('read-failed'));
    reader.readAsDataURL(file);
  });

  // رفع مادة (v4.6):
  //   lessonIds إلزامي — مصفوفة معرفات الدروس التي تغطيها المادة (درس واحد على الأقل)
  //   سلسلة الرفع: سحابي مباشر (Cloudinary) ← مضمّن ≤ 2.5MB (قاعدة البيانات) ← multipart
  const uploadMaterial = useCallback(async (courseId, lessonIds, file, meta = {}) => {
    const ids = Array.isArray(lessonIds) ? lessonIds : (lessonIds ? [lessonIds] : []);
    const firstLessonId = ids[0] || null;

    // 1) هل الرفع المباشر متاح؟ (يتجاوز حد 4.5MB على Vercel — يتطلب Cloudinary)
    let direct = null;
    try {
      const sigRes = await api.get('/uploads/signature', { params: { courseId, fileName: file.name } });
      if (sigRes.data?.enabled) direct = sigRes.data;
    } catch { /* خادم قديم أو فشل التوقيع — نكمل بالسلسلة */ }

    if (direct) {
      // 1-أ) المتصفح يرفع الملف مباشرة إلى Cloudinary
      const form = new FormData();
      form.append('file', file);
      form.append('api_key', direct.apiKey);
      form.append('timestamp', String(direct.timestamp));
      form.append('signature', direct.signature);
      form.append('folder', direct.folder);
      const up = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `https://api.cloudinary.com/v1_1/${direct.cloudName}/auto/upload`);
        xhr.onload = () => {
          try {
            const d = JSON.parse(xhr.responseText);
            if (xhr.status >= 200 && xhr.status < 300 && d.secure_url) resolve(d);
            else reject(new Error(d?.error?.message || `Cloudinary error (${xhr.status})`));
          } catch { reject(new Error(`Cloudinary error (${xhr.status})`)); }
        };
        xhr.onerror = () => reject(new Error('network'));
        xhr.send(form);
      });
      // 1-ب) تسجيل المادة (JSON — بلا ملف في الجسم)
      const resp = await api.post(`/courses/${courseId}/materials`, {
        url: up.secure_url,
        fileName: file.name,
        mimeType: file.type || null,
        size: up.bytes ?? file.size ?? null,
        titleAr: meta.titleAr || file.name,
        titleEn: meta.titleEn || '',
        descAr: meta.descAr || '',
        descEn: meta.descEn || '',
        lessonIds: ids,
        lessonId: firstLessonId,
        // b14 — ترجمة عربية اختيارية (WebVTT نص جاهز من readSubtitleFile)
        ...(meta.subtitleVtt ? { subtitleVtt: meta.subtitleVtt } : {}),
      });
      return resp.data.material;
    }

    // 2) رفع مضمّن (v4.6): ملف صغير ≤ 2.5MB يُخزن في قاعدة البيانات —
    // يعمل على Vercel بدون Cloudinary (القرص هناك للقراءة فقط)
    if (file.size <= INLINE_LIMIT_BYTES) {
      const dataBase64 = await fileToBase64(file);
      const resp = await api.post(`/courses/${courseId}/materials`, {
        dataBase64,
        fileName: file.name,
        mimeType: file.type || null,
        titleAr: meta.titleAr || file.name,
        titleEn: meta.titleEn || '',
        descAr: meta.descAr || '',
        descEn: meta.descEn || '',
        lessonIds: ids,
        lessonId: firstLessonId,
        ...(meta.subtitleVtt ? { subtitleVtt: meta.subtitleVtt } : {}), // b14
      });
      return resp.data.material;
    }

    // 3) الرفع عبر الخادم (multipart) — للملفات الكبيرة مع تخزين محلي/سحابي
    const fd = new FormData();
    fd.append('file', file);
    fd.append('titleAr', meta.titleAr || file.name);
    fd.append('titleEn', meta.titleEn || '');
    fd.append('descAr', meta.descAr || '');
    fd.append('descEn', meta.descEn || '');
    fd.append('lessonIds', JSON.stringify(ids));
    if (firstLessonId) fd.append('lessonId', firstLessonId);
    if (meta.subtitleVtt) fd.append('subtitleVtt', meta.subtitleVtt); // b14
    // مهم: تجاوز Content-Type الافتراضي (application/json) — وإلا يحوّل axios
    // الـ FormData إلى JSON ويضيع الملف (فخ تكرر في هذا المشروع)
    const resp = await api.post(`/courses/${courseId}/materials`, fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return resp.data.material;
  }, []);

  const deleteMaterial = useCallback(async (courseId, materialId) => {
    await api.delete(`/courses/${courseId}/materials/${materialId}`);
  }, []);

  // فتح/غلق التحميل لمادة واحدة
  const setMaterialDownload = useCallback(async (courseId, materialId, canDownload) => {
    const resp = await api.patch(`/courses/${courseId}/materials/${materialId}`, { canDownload });
    return resp.data.material;
  }, []);

  // b16 — استثناءات غلق التحميل: حفظ قائمة الطلاب المسموح لهم بالتحميل
  // رغم الغلق (تشيكبوكس في شاشة المعلم). ids = مصفوفة معرفات مستخدمين
  // (مصفوفة فارغة = مسح الاستثناءات — الغلق يشمل الجميع)
  const setMaterialDownloadAllowList = useCallback(async (courseId, materialId, ids) => {
    const resp = await api.patch(`/courses/${courseId}/materials/${materialId}`, {
      downloadAllowList: Array.isArray(ids) ? ids : [],
    });
    return resp.data.material;
  }, []);

  // b17 — تحكم التحميل الثلاثي في نداء PATCH واحد (المعلم يرى ثلاثة أزرار ظاهرة دائماً):
  //   'all'      → canDownload:true — فتح للجميع (القائمة تبقى محفوظة خاملة لاستعادتها)
  //   'closed'   → canDownload:false + downloadAllowList:[] — مغلق عن الجميع ومسح القائمة
  //   'selected' → canDownload:false + downloadAllowList:ids — مغلق إلا عن المحددين بتشيكبوكس
  const setMaterialDownloadMode = useCallback(async (courseId, materialId, mode, ids = []) => {
    const body = mode === 'all'
      ? { canDownload: true }
      : mode === 'closed'
        ? { canDownload: false, downloadAllowList: [] }
        : { canDownload: false, downloadAllowList: Array.isArray(ids) ? ids : [] };
    const resp = await api.patch(`/courses/${courseId}/materials/${materialId}`, body);
    return resp.data.material;
  }, []);

  // b14 — إرفاق/استبدال/إزالة ترجمة مادة قائمة (vttOrNull = نص WebVTT أو null للإزالة)
  const setMaterialSubtitle = useCallback(async (courseId, materialId, vttOrNull) => {
    const resp = await api.put(`/courses/${courseId}/materials/${materialId}/subtitle`, {
      subtitleVtt: vttOrNull ?? null,
      ...(vttOrNull ? {} : { remove: true }),
    });
    return resp.data.material;
  }, []);

  // v4.6 — تعديل الدروس التي تغطيها المادة (درس واحد على الأقل)
  const updateMaterialLinks = useCallback(async (courseId, materialId, lessonIds) => {
    const resp = await api.patch(`/courses/${courseId}/materials/${materialId}`, {
      lessonIds: Array.isArray(lessonIds) ? lessonIds : [],
    });
    return resp.data.material;
  }, []);

  // فتح/غلق التحميل لكل مواد المقرر دفعة واحدة
  const setCourseDownloadPolicy = useCallback(async (courseId, canDownload) => {
    const resp = await api.post(`/courses/${courseId}/materials/download-policy`, { canDownload });
    return resp.data;
  }, []);

  // v94 — تشكبوكس «قفل محتوى Drive بنسخ محمية» على مستوى المقرر:
  // المواد الرابطية تُسلَّم للطالب نسخة محمية عبر الخادم بلا رابط خام
  const setCourseProtectContent = useCallback(async (courseId, protectContent) => {
    const resp = await api.post(`/courses/${courseId}/materials/download-policy`, { protectContent });
    return resp.data;
  }, []);

// تحميل مصادق للمادة (يحترم canDownload) — blob عبر الخادم لا الرابط المباشر
  // b11 — withCredentials:false: التحقق بالـ Bearer وحده — إبقاء الكوكيز يجعل
  // متابعة أي تحويل عابر للنطاق «مصادقة» والمتصفح يرفض ACAO:* حكماً (Network Error)
  const downloadMaterialFile = useCallback(async (courseId, material) => {
    let resp;
    try {
      resp = await api.get(`/courses/${courseId}/materials/${material.id}/download`, { responseType: 'blob', withCredentials: false });
    } catch (err) {
      // b10 — أظهر رسالة الخادم الحقيقية (مثلاً: الملف مفقود — أعد رفعه) بدل خطأ عام
      throw new Error(await materialFileErrorMessage(err));
    }
    const url = window.URL.createObjectURL(new Blob([resp.data]));
    const a = document.createElement('a');
    a.href = url;
    a.download = material.fileName || material.originalName || 'material';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  }, []);

  // جلب الملف كـ blob للمعاينة الداخلية (صورة/PDF/فيديو) بصلاحيات المستخدم
  const previewMaterialFile = useCallback(async (courseId, material) => {
    let resp;
    try {
      resp = await api.get(`/courses/${courseId}/materials/${material.id}/file`, { responseType: 'blob', withCredentials: false });
    } catch (err) {
      // b10 — أظهر رسالة الخادم الحقيقية بدل خطأ عام
      throw new Error(await materialFileErrorMessage(err));
    }
    return window.URL.createObjectURL(new Blob([resp.data], { type: material.mimeType || 'application/octet-stream' }));
  }, []);

  // b14 — نص الترجمة العربية لمشغّل الفيديو: عنصر <track> لا يستطيع إرفاق
  // ترويسة Authorization — لذا نجلب الـ VTT بنداء مصادق (نفس نمط b11 للمضمّن)
  // ونصنعه blob URL محلياً بنفس الأصل. تعذر الجلب → null (بلا ترجمة، بلا انهيار)
  const previewMaterialSubtitle = useCallback(async (courseId, material) => {
    try {
      const resp = await api.get(`/courses/${courseId}/materials/${material.id}/subtitle`, {
        responseType: 'text',
        withCredentials: false,
      });
      const text = typeof resp.data === 'string' ? resp.data : String(resp.data || '');
      if (!/^WEBVTT/.test(text.trim())) return null;
      return window.URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
    } catch {
      return null;
    }
  }, []);

  // b11 — رابط التسليم المباشر للملفات السحابية: الخادم يعيد رابطاً موقّعاً
  // يحمل التصريح بنفسه — يوضع في iframe/img/video أو window.open مباشرة
  // (بلا XHR عابر للنطاق وبلا CORS أصلاً). للملفات المضمّنة يعيد mode:'blob'.
  const getMaterialFileUrl = useCallback(async (courseId, material, forDownload = false) => {
    const resp = await api.get(`/courses/${courseId}/materials/${material.id}/file-url`, {
      params: forDownload ? { mode: 'download' } : {},
    });
    return resp.data;
  }, []);

  // v47 — تسليم مادة رابطية (Drive/مستندات Google) كبايتات PDF عبر بروكسي
  // الخادم ليعرضها العارض الداخلي PdfPager بترقيم صفحات داخل المنصة.
  // يرمي خطأ عند 415 (المحتوى ليس PDF) أو فشل المصدر — فيعود العارض
  // تلقائياً لتضمين v30 (واجهة Google) بلا أي انهيار.
  const previewMaterialExternal = useCallback(async (courseId, material) => {
    const resp = await api.get(`/courses/${courseId}/materials/${material.id}/external-file`, {
      responseType: 'blob',
      withCredentials: false,
    });
    const blob = resp.data instanceof Blob
      ? resp.data
      : new Blob([resp.data], { type: 'application/pdf' });
    return window.URL.createObjectURL(blob);
  }, []);

  // v94 — النسخة المحمية: بايتات المادة الرابطية عبر /protected-file
  // (نسخة محمية من الخادم — الرابط الخام لا يصل للمتصفح إطلاقاً).
  // يعيد { url, contentType } — النوع من ترويسة الخادم يحدد العارض المناسب.
  const previewProtectedFile = useCallback(async (courseId, material) => {
    let resp;
    try {
      resp = await api.get(`/courses/${courseId}/materials/${material.id}/protected-file`, {
        responseType: 'blob',
        withCredentials: false,
      });
    } catch (err) {
      throw new Error(await materialFileErrorMessage(err));
    }
    const ctype = String(resp.headers?.['content-type'] || material.mimeType || 'application/octet-stream').split(';')[0].trim();
    const blob = resp.data instanceof Blob ? resp.data : new Blob([resp.data], { type: ctype });
    return { url: window.URL.createObjectURL(blob), contentType: ctype };
  }, []);

  // ---- Enrollments ----
  const getMyEnrollments = useCallback(async () => {
    const resp = await api.get('/enrollments/me');
    return resp.data.enrollments;
  }, []);

  const enroll = useCallback(async (courseId) => {
    await api.post('/enrollments', { courseId });
  }, []);

  const unenroll = useCallback(async (courseId) => {
    await api.delete(`/enrollments/${courseId}`);
  }, []);

  const markLessonComplete = useCallback(async (lessonId, completed = true) => {
    const resp = await api.post(`/enrollments/lessons/${lessonId}/progress`, { completed });
    return resp.data;
  }, []);

  // b18 — إتمام مادة (عنصر مشغّل المقرر) — الشلال الخادمي يكمل الدرس تلقائياً
  // باكتمال كل عناصره ويعيد حساب تقدم التسجيل. ترجع lessonCompletedIds للمزامنة
  const markMaterialComplete = useCallback(async (materialId, completed = true) => {
    const resp = await api.post(`/enrollments/materials/${materialId}/progress`, { completed });
    return resp.data;
  }, []);

  // b7 — طلاب المقرر (لوحة المعلم: عرض/إضافة/إزالة)
  const getCourseStudents = useCallback(async (courseId) => {
    const resp = await api.get(`/courses/${courseId}/students`);
    return resp.data.students;
  }, []);

  // v62 — دليل الطلاب المستقل: بحث عام بلا المرور عبر المقررات (أدمن/مالك/معلم)
  const getStudentsDirectory = useCallback(async (search) => {
    const resp = await api.get('/users/students', { params: search ? { search } : {} });
    return resp.data.students;
  }, []);

  // v62 — ملف الطالب الشامل: مقرراته + نوعها + تواريخ الانضمام/الانتهاء وصلاحية الكود
  const getStudentProfile = useCallback(async (studentId) => {
    const resp = await api.get(`/users/${studentId}/profile`);
    return resp.data;
  }, []);

  const enrollStudentToCourse = useCallback(async (courseId, query) => {
    const resp = await api.post(`/courses/${courseId}/students`, { query });
    return resp.data;
  }, []);

  const removeStudentFromCourse = useCallback(async (courseId, studentId) => {
    await api.delete(`/courses/${courseId}/students/${studentId}`);
  }, []);

  // v23 — كشف درجات المقرر (سجل نتائج الطلاب)
  const getCourseGrades = useCallback(async (courseId) => {
    const resp = await api.get(`/courses/${courseId}/grades`);
    return resp.data;
  }, []);

  const getMyCourseGrades = useCallback(async (courseId) => {
    const resp = await api.get(`/courses/${courseId}/grades/me`);
    return resp.data;
  }, []);

  // v56 — includeInTotal: checkbox «يُحتسب في المجموع النهائي» (اختياري — الافتراضي true)
  const addGradeColumn = useCallback(async (courseId, name, maxScore, includeInTotal = true) => {
    const resp = await api.post(`/courses/${courseId}/grades/columns`, { name, maxScore, includeInTotal });
    return resp.data.column;
  }, []);

  const updateGradeColumn = useCallback(async (courseId, colId, patch) => {
    const resp = await api.patch(`/courses/${courseId}/grades/columns/${colId}`, patch);
    return resp.data.column;
  }, []);

  const deleteGradeColumn = useCallback(async (courseId, colId) => {
    await api.delete(`/courses/${courseId}/grades/columns/${colId}`);
  }, []);

  const saveGradeEntries = useCallback(async (courseId, updates) => {
    const resp = await api.put(`/courses/${courseId}/grades/entries`, { updates });
    return resp.data;
  }, []);

  // تصدير كشف الدرجات أكسل — blob مع ترويسة Bearer وتسمية عربية للملف
  const exportCourseGrades = useCallback(async (courseId, fileName = 'كشف-درجات-المقرر.xlsx') => {
    const token = localStorage.getItem('ka_access_token');
    const resp = await fetch(`${api.defaults.baseURL}/courses/${courseId}/grades/export.xlsx`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: 'include',
    });
    if (!resp.ok) {
      let msg = `HTTP ${resp.status}`;
      try { msg = (await resp.json())?.error || msg; } catch { /* ignore */ }
      throw new Error(msg);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }, []);

  // ---- v61 — تصدير التقارير (أكسل) ----
  // تنزيل من قالب مشترك: fetch مع توكن الدخول ثم حفظ الملف في المتصفح
  const downloadAuthFile = useCallback(async (path, fileName) => {
    const token = localStorage.getItem('ka_access_token');
    const resp = await fetch(`${api.defaults.baseURL}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: 'include',
    });
    if (!resp.ok) {
      let msg = `HTTP ${resp.status}`;
      try { msg = (await resp.json())?.error || msg; } catch { /* ignore */ }
      throw new Error(msg);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }, []);

  // تقرير بيانات الطلاب المسجلة على المنصة (أكسل) — للأدمن/المالك
  const exportUsersXlsx = useCallback(async (params = {}) => {
    const qs = new URLSearchParams();
    if (params.role) qs.set('role', params.role);
    if (params.search) qs.set('search', params.search);
    const query = qs.toString();
    await downloadAuthFile(`/users/export.xlsx${query ? `?${query}` : ''}`, 'تقرير-بيانات-الطلاب.xlsx');
  }, [downloadAuthFile]);

  // تقرير بيانات طلاب المقرر (أكسل) — لطاقم المقرر
  const exportCourseStudentsXlsx = useCallback(async (courseId) => {
    await downloadAuthFile(`/courses/${courseId}/students/export.xlsx`, 'بيانات-طلاب-المقرر.xlsx');
  }, [downloadAuthFile]);

  // ---- v61 — أكواد الوصول الفردية للمقررات المدفوعة ----
  // الطالب يستبدل كوده الفردي → تفعيل + تسجيل في المقرر تلقائياً
  const redeemAccessCode = useCallback(async (code, courseId) => {
    const resp = await api.post('/access-codes/redeem', { code, courseId });
    return resp.data;
  }, []);

  // حالة وصول الطالب لمقرر مدفوع: { paid, enrolled, hasAccess, viaCode, expiresAt, daysLeft }
  const getMyAccessStatus = useCallback(async (courseId) => {
    const resp = await api.get(`/access-codes/status/${courseId}`);
    return resp.data;
  }, []);

  // أكوادي (الطالب) — تظهر في شاشة النتائج/الملف الشخصي
  const getMyAccessCodes = useCallback(async () => {
    const resp = await api.get('/access-codes/mine');
    return resp.data.codes;
  }, []);

  // للأدمن/المالك: قائمة كل الأكواد
  const getAccessCodes = useCallback(async (params = {}) => {
    const resp = await api.get('/access-codes', { params });
    return resp.data.codes;
  }, []);

  // توليد: { studentIds:[...], courseId, durationDays, note? } كود لكل طالب (v64)
  //  أو { studentId, courseId, durationDays, note?, count? } عدة أكواد لطالب واحد (v61)
  const createAccessCodes = useCallback(async (payload) => {
    const resp = await api.post('/access-codes', payload);
    return resp.data.codes;
  }, []);

  // إيقاف/تشغيل كود (إيقاف كود سارٍ يمنع الدخول فوراً)
  const setAccessCodeRevoked = useCallback(async (id, revoked) => {
    const resp = await api.patch(`/access-codes/${id}`, { revoked });
    return resp.data.code;
  }, []);

  const deleteAccessCode = useCallback(async (id) => {
    await api.delete(`/access-codes/${id}`);
    return true;
  }, []);

  // v57 — رفع درجات من ملف أكسل/وورد — FormData مع Content-Type multipart
  // (مهم: تجاوز Content-Type الافتراضي وإلا حوّل axios الـ FormData إلى JSON)
  const importCourseGrades = useCallback(async (courseId, file) => {
    const fd = new FormData();
    fd.append('file', file);
    const resp = await api.post(`/courses/${courseId}/grades/import`, fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return resp.data;
  }, []);

  // ---- Reviews ----
  const getCourseReviews = useCallback(async (courseId) => {
    const resp = await api.get(`/courses/${courseId}/reviews`);
    return resp.data.reviews;
  }, []);

  const addReview = useCallback(async (courseId, rating, commentAr, commentEn) => {
    await api.post(`/courses/${courseId}/reviews`, { rating, commentAr, commentEn });
  }, []);

  // ---- Stats ----
  const getStats = useCallback(async (type) => {
    const resp = await api.get(`/stats/${type}`);
    return resp.data;
  }, []);

  // ---- Live Sessions ----
  const getLiveSessions = useCallback(async (filters = {}) => {
    const resp = await api.get('/live', { params: filters });
    return resp.data.sessions;
  }, []);

  const getLiveSession = useCallback(async (id) => {
    const resp = await api.get(`/live/${id}`);
    return resp.data.session;
  }, []);

  const createLiveSession = useCallback(async (data) => {
    const resp = await api.post('/live', data);
    return resp.data.session;
  }, []);

  const updateLiveSession = useCallback(async (id, data) => {
    const resp = await api.patch(`/live/${id}`, data);
    return resp.data.session;
  }, []);

  const deleteLiveSession = useCallback(async (id) => {
    await api.delete(`/live/${id}`);
  }, []);

  const getLiveToken = useCallback(async (id) => {
    const resp = await api.get(`/live/${id}/token`);
    return resp.data;
  }, []);

  const getLiveMessages = useCallback(async (id) => {
    const resp = await api.get(`/live/${id}/messages`);
    return resp.data.messages;
  }, []);

  const sendLiveMessage = useCallback(async (id, message) => {
    const resp = await api.post(`/live/${id}/messages`, { message });
    return resp.data.message;
  }, []);

  const leaveLiveSession = useCallback(async (id) => {
    await api.post(`/live/${id}/leave`);
  }, []);

  // ---- Payment Gateways (admin/owner — own gateways) ----
  const getPaymentGateways = useCallback(async () => {
    const resp = await api.get('/admin/payment-gateways');
    return resp.data.gateways;
  }, []);

  const updatePaymentGateway = useCallback(async (name, data) => {
    const resp = await api.patch(`/admin/payment-gateways/${name}`, data);
    return resp.data.gateway;
  }, []);

  // Stripe Connect onboarding (admin only — connect admin's own Stripe account)
  const createStripeConnectLink = useCallback(async (returnUrl) => {
    const resp = await api.post('/admin/payment-gateways/stripe/connect-link', { returnUrl });
    return resp.data; // { url, accountId }
  }, []);

  const getStripeConnectStatus = useCallback(async () => {
    const resp = await api.get('/admin/payment-gateways/stripe/connect-status');
    return resp.data; // { connected, detailsSubmitted, chargesEnabled, ... }
  }, []);

  // ---- Payments (public) ----
  const getEnabledGateways = useCallback(async (courseId) => {
    const params = courseId ? { courseId } : {};
    const resp = await api.get('/payments/public/gateways', { params });
    return resp.data.gateways;
  }, []);

  const initiateCheckout = useCallback(async (courseId, gateway) => {
    const resp = await api.post('/payments/checkout', { courseId, gateway });
    return resp.data;
  }, []);

  const confirmPayment = useCallback(async (paymentId) => {
    // 🔐 C1: أضف session_id (إن وُجد في الرابط) ليتحقق الخادم من الدفع
    // لدى Stripe قبل إكماله — بدل الثقة العمياء بالتحويل.
    const sid = new URLSearchParams(window.location.search).get('session_id') || '';
    const resp = await api.get(`/payments/success?paymentId=${paymentId}${sid ? `&session_id=${encodeURIComponent(sid)}` : ''}`);
    return resp.data;
  }, []);

  const getMyPayments = useCallback(async () => {
    const resp = await api.get('/payments/me');
    return resp.data.payments;
  }, []);

  const getAllPayments = useCallback(async () => {
    const resp = await api.get('/payments/admin/all');
    return resp.data.payments;
  }, []);

  // Admin's own revenue summary (their net share + commission paid to owner)
  const getAdminRevenue = useCallback(async () => {
    const resp = await api.get('/payments/admin/revenue');
    return resp.data.revenue;
  }, []);

  // ---- OWNER: commission settings, settlements, revenue ----
  const getCommissionSettings = useCallback(async () => {
    const resp = await api.get('/payments/owner/commission');
    return resp.data.commission;
  }, []);

  const updateCommissionSettings = useCallback(async (data) => {
    const resp = await api.patch('/payments/owner/commission', data);
    return resp.data.commission;
  }, []);

  const getOwnerSettlements = useCallback(async () => {
    const resp = await api.get('/payments/owner/settlements');
    return resp.data.settlements;
  }, []);

  const markAdminSettled = useCallback(async (adminId, paymentIds) => {
    const resp = await api.post(`/payments/owner/settlements/${adminId}/mark-settled`, {
      paymentIds,
    });
    return resp.data; // { ok, updated }
  }, []);

  const getOwnerRevenue = useCallback(async () => {
    const resp = await api.get('/payments/owner/revenue');
    return resp.data.revenue;
  }, []);

  // ---- v122 — جسر الرسائل (SMS Bridge) ----
  const getSmsDevices = useCallback(async () => {
    const resp = await api.get('/sms-bridge/devices');
    return resp.data;
  }, []);

  const pairSmsDevice = useCallback(async (label) => {
    const resp = await api.post('/sms-bridge/pair', { label });
    return resp.data; // { pairingId, code, qrText, expiresAt }
  }, []);

  const revokeSmsDevice = useCallback(async (deviceId) => {
    const resp = await api.post(`/sms-bridge/devices/${deviceId}/revoke`);
    return resp.data;
  }, []);

  const getSmsMessages = useCallback(async ({ status, q, limit, offset } = {}) => {
    const params = {};
    if (status) params.status = status;
    if (q) params.q = q;
    if (limit) params.limit = limit;
    if (offset) params.offset = offset;
    const resp = await api.get('/sms-bridge/messages', { params });
    return resp.data; // { messages, total }
  }, []);

  const getUnmatchedSms = useCallback(async () => {
    const resp = await api.get('/sms-bridge/unmatched');
    return resp.data.messages;
  }, []);

  const getWalletPendingPayments = useCallback(async () => {
    const resp = await api.get('/sms-bridge/pending-payments');
    return resp.data.payments;
  }, []);

  const linkSmsToPayment = useCallback(async (messageId, paymentId) => {
    const resp = await api.post(`/sms-bridge/messages/${messageId}/link`, { paymentId });
    return resp.data;
  }, []);

  const pasteSmsManual = useCallback(async (sender, body) => {
    const resp = await api.post('/sms-bridge/manual', { sender, body });
    return resp.data; // { parsed, matched, ... }
  }, []);

  const getSmsParsers = useCallback(async () => {
    const resp = await api.get('/sms-bridge/parsers');
    return resp.data; // { effective, defaults, custom, senderFilter }
  }, []);

  const saveSmsParsers = useCallback(async (data) => {
    const resp = await api.put('/sms-bridge/parsers', data);
    return resp.data;
  }, []);

  const testSmsParser = useCallback(async (payload) => {
    const resp = await api.post('/sms-bridge/test-parser', payload);
    return resp.data.result;
  }, []);

  // ---- Admin Settings (full) ----
  const getAdminSettings = useCallback(async () => {
    const resp = await api.get('/settings/admin');
    return resp.data.settings;
  }, []);

  const updateAdminSettings = useCallback(async (data) => {
    const resp = await api.patch('/settings', data);
    // v27 — مزامنة السياق العام (الاسم + رابط بوابة الخدمات) بعد أي حفظ إعدادات
    setSettings(prev => ({ ...prev, ...resp.data.settings, platformName: resp.data.settings?.platformName || prev.platformName }));
    return resp.data.settings;
  }, []);

  // ---- v70 — بريد المنصة (SMTP): يخدم «نسيت كلمة المرور» وغيره ----
  const getSmtpSettings = useCallback(async () => {
    const resp = await api.get('/settings/smtp');
    return resp.data.smtp; // { configured, source, host, port, secure, user, from, hasPassword, envConfigured }
  }, []);

  const saveSmtpSettings = useCallback(async (data) => {
    const resp = await api.put('/settings/smtp', data);
    return resp.data.smtp;
  }, []);

  const clearSmtpSettings = useCallback(async () => {
    const resp = await api.delete('/settings/smtp');
    return resp.data.smtp;
  }, []);

  const testSmtpSettings = useCallback(async (to) => {
    const resp = await api.post('/settings/smtp/test', { to });
    return resp.data; // { ok, mode }
  }, []);

  // ---- Tests / Exams / Grading ----
  // Teacher / admin: list tests for a course
  const getCourseTests = useCallback(async (courseId) => {
    const resp = await api.get(`/courses/${courseId}/tests`);
    return resp.data.tests;
  }, []);

  // Get one test (with questions). includeCorrect depends on role.
  const getTest = useCallback(async (id) => {
    const resp = await api.get(`/tests/${id}`);
    return resp.data.test;
  }, []);

  // Create a new test
  const createTest = useCallback(async (courseId, data) => {
    const resp = await api.post(`/courses/${courseId}/tests`, data);
    return resp.data.test;
  }, []);

  // Update a test
  const updateTest = useCallback(async (id, data) => {
    const resp = await api.patch(`/tests/${id}`, data);
    return resp.data.test;
  }, []);

  // Delete a test
  const deleteTest = useCallback(async (id) => {
    await api.delete(`/tests/${id}`);
  }, []);

  // Student: list tests for enrolled courses
  const getStudentTests = useCallback(async () => {
    const resp = await api.get('/student/tests');
    return resp.data.tests;
  }, []);

  // Student: list own attempts
  const getStudentAttempts = useCallback(async () => {
    const resp = await api.get('/student/attempts');
    return resp.data.attempts;
  }, []);

  // Student: start a new attempt (or resume in-progress)
  const startTest = useCallback(async (id) => {
    const resp = await api.post(`/tests/${id}/start`);
    return resp.data; // { attempt, test }
  }, []);

  // Student: submit attempt (v29 — answerFiles: خريطة questionId → { fileUrl, fileName } | null للأسئلة المقالية)
  const submitTest = useCallback(async (id, responses, antiCheat = {}, answerFiles = null) => {
    const resp = await api.post(`/tests/${id}/submit`, { responses, antiCheat, answerFiles });
    return resp.data; // { attempt, certificate?, message }
  }, []);

  // v74 — مزامنة تقدّم المحاولة الجارية (حفظ تلقائي + نبض حضور) لمرونة الانقطاع:
  // يكتب الإجابات على المحاولة فوراً ويرجع remainingSec من الخادم (بعد تعويض
  // زمن القطع) — العميل يعيد ضبط مؤقته منه فيكمل الطالب باقي وقته عادلاً.
  const saveTestProgress = useCallback(async (id, responses) => {
    const resp = await api.post(`/tests/${id}/save`, { responses: responses || {} });
    return resp.data; // { saved, remainingSec, compensatedSec }
  }, []);

  // v29 — Student: upload an answer file for an essay question during an in-progress attempt
  // Returns { fileUrl, fileName, size } — the server upserts it on the Answer row
  // (so it survives resume) and the submit payload finalizes it (null = removed).
  const uploadAnswerFile = useCallback(async (attemptId, questionId, file, onUploadProgress) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('questionId', questionId);
    const resp = await api.post(`/attempts/${attemptId}/answer-file`, fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
      ...(onUploadProgress ? { onUploadProgress } : {}),
    });
    return resp.data; // { fileUrl, fileName, size }
  }, []);

  // Get one attempt (with answers)
  const getAttempt = useCallback(async (id) => {
    const resp = await api.get(`/attempts/${id}`);
    return resp.data.attempt;
  }, []);

  // Teacher / admin: list attempts for a test
  const getTestAttempts = useCallback(async (testId) => {
    const resp = await api.get(`/tests/${testId}/attempts`);
    return resp.data.attempts;
  }, []);

  // ==========================================================================
  // v53 — إدارة محاولات الطلاب من شاشة النتائج (للطاقم)
  // ==========================================================================
  // قائمة المنح الإضافية للاختبار + الحد العام (تفشل بهدوء لو لم تُنشأ قاعدة المنح بعد)
  const getTestAttemptGrants = useCallback(async (testId) => {
    const resp = await api.get(`/tests/${testId}/attempt-grants`);
    return resp.data; // { attemptsLimit, grants }
  }, []);

  // منح محاولات إضافية لطالب أو أكثر في طلب واحد — التوحيد: يرجع { grants, count } دائماً
  const grantTestAttempts = useCallback(async (testId, payload) => {
    const resp = await api.post(`/tests/${testId}/attempt-grants`, payload);
    const d = resp.data || {};
    const grants = d.grants || (d.grant ? [d.grant] : []);
    return { grants, count: d.count ?? grants.length };
  }, []);

  // إلغاء منحة محاولات إضافية (يعيد السقف إلى ما قبله فوراً)
  const revokeTestAttemptGrant = useCallback(async (testId, grantId) => {
    await api.delete(`/tests/${testId}/attempt-grants/${grantId}`);
  }, []);

  // حذف محاولات طالب أو أكثر في اختبار والبدء من جديد (ذرّية — تشمل شهادات الاختبار لهم)
  const deleteTestAttempts = useCallback(async (testId, studentIds) => {
    const resp = await api.delete(`/tests/${testId}/attempts`, { data: { studentIds } });
    return resp.data; // { ok, deletedAttempts, deletedCertificates }
  }, []);

  // إعادة فتح الاختبار: closed ← published + إزالة موعد انتهٍ فائت
  const reopenTest = useCallback(async (testId) => {
    const resp = await api.post(`/tests/${testId}/reopen`);
    return resp.data; // { ok, clearedSchedule, test }
  }, []);

  // Teacher / admin: grade an attempt (subjective answers + feedback)
  const gradeAttempt = useCallback(async (testId, attemptId, payload) => {
    const resp = await api.patch(`/tests/${testId}/attempts/${attemptId}/grade`, payload);
    return resp.data.attempt;
  }, []);

  // Admin / owner / teacher: list all test attempts in scope (with filters)
  const getAllTestResults = useCallback(async (filters = {}) => {
    const resp = await api.get('/admin/test-results', { params: filters });
    return resp.data.attempts;
  }, []);

  // Teacher / admin: export test results as CSV (returns blob URL)
  const exportTestResults = useCallback(async (testId, lang = 'ar') => {
    const resp = await api.get(`/tests/${testId}/export`, {
      params: { lang },
      responseType: 'blob',
    });
    // Trigger download in the browser
    const url = window.URL.createObjectURL(new Blob([resp.data]));
    const a = document.createElement('a');
    a.href = url;
    a.download = `test-${testId}-results.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  }, []);

  // v67 — تصدير نتائج جميع الاختبارات في ملف xlsx واحد مرتب حسب الاختبار وتاريخه
  // (نفس نطاق /admin/test-results — وتُمرَّر فلاتر الشاشة الحالية اختيارياً)
  const exportAllTestResults = useCallback(async (filters = {}) => {
    const params = {};
    if (filters.teacherId) params.teacherId = filters.teacherId;
    if (filters.courseId) params.courseId = filters.courseId;
    if (filters.status) params.status = filters.status;
    const resp = await api.get('/tests/export-all.xlsx', { params, responseType: 'blob' });
    const url = window.URL.createObjectURL(new Blob([resp.data]));
    const a = document.createElement('a');
    a.href = url;
    a.download = `all-test-results-${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  }, []);

  // ---- Question Bank (teacher) ----
  const getQuestionBank = useCallback(async (filters = {}) => {
    const resp = await api.get('/question-bank', { params: filters });
    return resp.data.questions;
  }, []);

  const addQuestionBank = useCallback(async (q) => {
    const resp = await api.post('/question-bank', q);
    return resp.data.question;
  }, []);

  const updateQuestionBank = useCallback(async (id, data) => {
    const resp = await api.patch(`/question-bank/${id}`, data);
    return resp.data.question;
  }, []);

  const deleteQuestionBank = useCallback(async (id) => {
    await api.delete(`/question-bank/${id}`);
  }, []);

  const bulkAddQuestionBank = useCallback(async (questions) => {
    const resp = await api.post('/question-bank/bulk', { questions });
    return resp.data.created;
  }, []);

  // Import selected questions from bank into a test (copies, not linked)
  const importFromBank = useCallback(async (courseId, testId, questionIds) => {
    const resp = await api.post(`/courses/${courseId}/tests/${testId}/import-from-bank`, { questionIds });
    return resp.data.imported;
  }, []);

  // ---- Excel Import ----
  // Upload an .xlsx/.xls/.csv file with questions. Returns parsed questions.
  // If saveToBank=true, also persists them to the teacher's question bank.
  const importQuestionsFromExcel = useCallback(async (file, { saveToBank = false } = {}) => {
    const fd = new FormData();
    fd.append('file', file);
    const resp = await api.post(
      `/tests/import-excel${saveToBank ? '?save_to_bank=1' : ''}`,
      fd,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
    return resp.data; // { questions, bankSaved }
  }, []);

  // Download the Excel template (sample) — returns a Blob that the browser saves.
  const downloadImportTemplate = useCallback(async () => {
    const resp = await api.get('/tests/import-template', { responseType: 'blob' });
    const url = window.URL.createObjectURL(new Blob([resp.data]));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'questions-template.xlsx';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  }, []);

  // b21 — رفع ملف اختبار (نموذج) ينشئ الاختبار كاملاً بخطوة واحدة
  // settings: { titleAr, lessonId, durationMin, passingScore, attemptsLimit,
  //             questionCount, shuffleQuestions, shuffleAnswers, showAnswers,
  //             status, saveToBank } — يعيد { test, imported, bankSaved, published }
  const importQuizFromFile = useCallback(async (courseId, file, settings = {}) => {
    const fd = new FormData();
    fd.append('file', file);
    Object.entries(settings || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') fd.append(k, String(v));
    });
    const resp = await api.post(`/courses/${courseId}/tests/import-quiz`, fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return resp.data;
  }, []);

  // ---- v32 — بنك أسئلة المقرر ----
  // ملخص البنك: { total, chapters: [{chapter, count}], questions? عند full=1 }
  const getCourseBank = useCallback(async (courseId, { full = false, chapter } = {}) => {
    const params = {};
    if (full) params.full = '1';
    if (chapter !== undefined) params.chapter = chapter;
    const resp = await api.get(`/courses/${courseId}/question-bank`, { params });
    return resp.data;
  }, []);

  // v37 — أُلغي رفع نسخة مخزنة من بنك المقرر إلى قاعدة البيانات: البنك ملف خارجي
  // (رابط Drive أو رفع سحابي) عبر linkCourseBankSource/uploadCourseBankSource

  // إنشاء اختبار بسحب الأسئلة من بنك المقرر حسب الشابتير
  // payload: { chapters, pickCount, difficultyPercent, ...إعدادات الاختبار }
  // يعيد: { test, imported, bankTotal, published }
  const createTestFromBank = useCallback(async (courseId, payload = {}) => {
    const resp = await api.post(`/courses/${courseId}/tests/from-bank`, payload);
    return resp.data;
  }, []);

  // v33 — «الاختيار الآلي» في منشئ الاختبار: سحب تجريبي (dry-run) من بنك المقرر
  // chapters: مصفوفة أسماء الشابتير (فارغة = كل البنك) — count: 0 = كل التحديد
  // يعيد: { pool, available, origin, picked: [...] }
  const pickCourseBank = useCallback(async (courseId, { chapters = [], count = 0, difficultyPercent = '' } = {}) => {
    const params = {};
    if (chapters.length) params.chapters = chapters.join(',');
    if (count > 0) params.count = String(count);
    if (difficultyPercent !== '' && difficultyPercent != null) params.difficultyPercent = String(difficultyPercent);
    const resp = await api.get(`/courses/${courseId}/question-bank/pick`, { params });
    return resp.data;
  }, []);

  // ---- v35 — مصدر بنك الأسئلة الخارجي (Drive / رابط مباشر / ملف سحابي) ----
  // حالة المصدر: { linked, source: { kind, fileName, questionCount, status, updatedAt, ... } }
  const getCourseBankSource = useCallback(async (courseId) => {
    const resp = await api.get(`/courses/${courseId}/question-bank/source`);
    return resp.data;
  }, []);

  // v92 — «شاشة بنك الأسئلة حسب المقرر»: قائمة البنوك بروابطها — للطاقم
  // (إدارة كاملة) وللطالب المسجل (روابط وعدادات فقط بلا نصوص أسئلة)
  // يعيد: { canManage, banks: [{key,name,fileName,kind,originalUrl,status,updatedAt,total,chapters}], total, chapters }
  const getCourseBanks = useCallback(async (courseId) => {
    const resp = await api.get(`/courses/${courseId}/question-bank/banks`);
    return resp.data;
  }, []);

  // ربط ملف بنك من Drive/رابط مباشر — يجلب ويحلّل ويخزّن بيانات وصفية فقط
  // v92 — bank (مفتاح بنك قائم) لاستبداله؛ غائب → بنك جديد
  // يعيد: { origin:'external', total, chapters, source, bank }
  const linkCourseBankSource = useCallback(async (courseId, url, name, bank) => {
    const resp = await api.post(`/courses/${courseId}/question-bank/source`, { url, name: name || undefined, bank: bank || undefined });
    return resp.data;
  }, []);

  // رفع ملف البنك ليُخزّن على التخزين السحابي (بدل قاعدة البيانات)
  // v92 — name/bank اختياريان كحقول إضافية في النموذج
  const uploadCourseBankSource = useCallback(async (courseId, file, name, bank) => {
    const fd = new FormData();
    fd.append('file', file);
    if (name) fd.append('name', name);
    if (bank) fd.append('bank', bank);
    const resp = await api.post(`/courses/${courseId}/question-bank/source/file`, fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return resp.data;
  }, []);

  // إعادة جلب ملف البنك الخارجي بعد تعديله على Drive
  // v92 — bank محدد → ذلك البنك؛ غائب → كل بنوك المقرر
  const refreshCourseBankSource = useCallback(async (courseId, bank) => {
    const resp = await api.post(`/courses/${courseId}/question-bank/source/refresh`, { bank: bank || undefined });
    return resp.data;
  }, []);

  // v92 — حذف بنك من المنصة (فصل الربط — الملف الأصلي يبقى على Drive)
  // bank محدد → ذلك البنك؛ غائب → كل بنوك المقرر
  const deleteCourseBankSource = useCallback(async (courseId, bank) => {
    const resp = await api.delete(`/courses/${courseId}/question-bank/source`, { data: { bank: bank || undefined } });
    return resp.data;
  }, []);

  // v92 — حذف سؤال من بنك المقرر من داخل المنصة (حجب بالمعرّف المستقر —
  // الملف الأصلي لا يُلمس) — يختفي من الشاشة والسحب فوراً
  const deleteCourseBankQuestion = useCallback(async (courseId, questionId, bank) => {
    const resp = await api.delete(`/courses/${courseId}/question-bank/questions/${encodeURIComponent(questionId)}`, {
      data: { bank: bank || 'main' },
    });
    return resp.data;
  }, []);

  // v92 — استعادة سؤال محذوف (يزول الحجب فيعود للبنك)
  const restoreCourseBankQuestion = useCallback(async (courseId, questionId, bank) => {
    const resp = await api.post(`/courses/${courseId}/question-bank/questions/${encodeURIComponent(questionId)}/restore`, { bank: bank || 'main' });
    return resp.data;
  }, []);

  // v92 — قائمة الأسئلة المحذوفة لكل بنوك المقرر (مع نصها إن ما زالت بالملف)
  const getCourseBankDeleted = useCallback(async (courseId) => {
    const resp = await api.get(`/courses/${courseId}/question-bank/deleted`);
    return resp.data;
  }, []);

  // v93 — صلاحيات الطالب لكل بنك (تشكبوكسات المعلم/الأدمن/المالك):
  // patch: { studentVisible?, allowCopy?, allowDownload?, visibleHours? }
  // studentVisible=true ← visibleHours مطلوبة (الأيام × 24 على العميل) —
  // ويُعاد حساب نافذة الظهور من «الآن». studentVisible=false ← إخفاء فوري.
  // يعيد: { bank: {..., studentVisible, allowCopy, allowDownload, visibleUntil} }
  const updateCourseBankAccess = useCallback(async (courseId, bankKey, patch = {}) => {
    const resp = await api.patch(`/courses/${courseId}/question-bank/banks/${encodeURIComponent(bankKey)}/access`, patch);
    return resp.data;
  }, []);

  // معاينة صفحية خفيفة لأسئلة البنك (20/صفحة) — من كاش الملفات الخارجية
  // يعيد: { origin, total, filtered, page, pageSize, questions: [{id, chapter, type, text, points, difficulty, bank, bankName}] }
  const getCourseBankQuestions = useCallback(async (courseId, { page = 1, pageSize = 20, chapter, q, bank } = {}) => {
    const params = { page: String(page), pageSize: String(pageSize) };
    if (chapter) params.chapter = chapter;
    if (q) params.q = q;
    if (bank) params.bank = bank;
    const resp = await api.get(`/courses/${courseId}/question-bank/questions`, { params });
    return resp.data;
  }, []);

  // ---- v35 — ملف نتائج الاختبار على التخزين السحابي ----
  // توليد/تحديث ملف Excel بالنتائج ورفعه على Cloudinary — يعيد { url, at, attempts, enabled }
  const publishTestResults = useCallback(async (testId) => {
    const resp = await api.post(`/tests/${testId}/results/publish`);
    return resp.data;
  }, []);

  // ---- v46 — أرشفة الاختبارات على Google Drive ----
  // حالة الأرشفة لنطاق المستخدم: { enabled, attemptsTotal, attemptsSnapshotted, answersArchived, answerRows, answerTableBytes }
  const getArchiveStatus = useCallback(async () => {
    const resp = await api.get('/archive/status');
    return resp.data;
  }, []);
  // لقطة كل محاولات اختبار على Drive + ملخصه — يعيد { ok, snapshotted, failed, summary, ... }
  const snapshotTestArchive = useCallback(async (testId) => {
    const resp = await api.post(`/archive/tests/${testId}/snapshot`);
    return resp.data;
  }, []);
  // تفريغ صفوف الإجابات من القاعدة للمحاولات المؤرشفة فقط — يعيد { cleaned, deletedAnswerRows, ... }
  const cleanTestArchive = useCallback(async (testId) => {
    const resp = await api.post(`/archive/tests/${testId}/clean`, { confirm: true });
    return resp.data;
  }, []);
  // إعادة إجابات محاولة من لقطة Drive إلى القاعدة — يعيد { ok, restored }
  const restoreAttemptArchive = useCallback(async (attemptId) => {
    const resp = await api.post(`/archive/attempts/${attemptId}/restore`);
    return resp.data;
  }, []);

  // ---- b19 — اختبارات الدروس (عناصر مشغّل المقرر) ----
  // حالة الطالب على اختبارات الدروس في مقرر: محاولات مستخدمة/أفضل نتيجة/اجتياز
  const getStudentQuizProgress = useCallback(async (courseId) => {
    const resp = await api.get('/student/quiz-progress', { params: { courseId } });
    return resp.data.quizzes;
  }, []);

  // ---- Certificates ----
  // Student: list own certificates
  const getMyCertificates = useCallback(async () => {
    const resp = await api.get('/student/certificates');
    return resp.data.certificates;
  }, []);

  // Teacher/admin/owner: list certificates for tests in scope
  const getTeacherCertificates = useCallback(async () => {
    const resp = await api.get('/teacher/certificates');
    return resp.data.certificates;
  }, []);

  // Download a certificate PDF (uses axios with auth header, triggers a browser download)
  const downloadCertificate = useCallback(async (id, lang = 'ar') => {
    const resp = await api.get(`/certificates/${id}/download`, {
      params: { lang },
      responseType: 'blob',
    });
    const url = window.URL.createObjectURL(new Blob([resp.data]));
    const a = document.createElement('a');
    a.href = url;
    a.download = `certificate-${id}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  }, []);

  const value = {
    settings,
    coursesCache,
    updatePlatformName,
    changePassword,
    // v53 — تغيير اسم المستخدم لصاحب الحساب
    changeUsername,
    // v54 — تحديث البيانات الشخصية لصاحب الحساب نفسه
    updateMyProfile,
    // Users
    getTeachers,
    getStudents,
    getAllUsers,
    addUser,
    addTeacher,
    addStudent,
    updateUser,
    updateTeacher,
    updateStudent,
    deleteUser,
    deleteTeacher,
    deleteStudent,
    resetUserPassword,
    bulkResetPasswords,
    bulkResetPasswordsScoped, // v80 — الرست الجماعي بنطاق (كل الطلبة / طلاب مقرر)
    bulkDeleteStudents, // v84 — الإزالة الجماعية لحسابات الطلاب (المحددون / كل الطلبة)
    bulkDeleteMyStudents, // v85 — الإزالة الجماعية لنطاق المعلم (طلاب مقرراته حصراً)
    bulkDeleteTeachers, // v100 — الإزالة الجماعية للمدرسين من شاشة المالك/الأدمن
    importUsers, // v86 — استيراد الحسابات من إكسل (فحص + تنفيذ)
    getTrash, // v86 — قائمة سلة المحذوفات
    restoreFromTrash, // v86 — استعادة محذوف/مجموعة بكل بياناته
    purgeTrash, // v86 — تنقية نهائية (لقطة Drive قبل الحذف)
    getCourseTrash, // v99 — أرشيف المقررات (طلب المالك)
    restoreCourseTrash, // v99 — استعادة مقررات مؤرشفة بالتشكبوكس
    purgeCourseTrash, // v99 — تنقية نهائية لمقررات (لقطة Drive أولاً)
    // Courses
    getAllCourses,
    getStaffCourses,
    getManageCourses, // v83
    getCourseById,
    addCourse,
    updateCourse,
    deleteCourse,
    bulkDeleteCourses, // v100 — الإزالة الجماعية للمقررات من شاشة المالك/الأدمن
    // Lessons + Materials (محتوى المقرر)
    getCourseLessons,
    getCourseMaterials,
    addLesson,
    updateLesson,
    deleteLesson,
    uploadMaterial,
    addLinkMaterial,
    deleteMaterial,
    setMaterialDownload,
    setMaterialDownloadAllowList,
    setMaterialDownloadMode,
    setMaterialSubtitle,
    previewMaterialSubtitle,
    setCourseDownloadPolicy,
    setCourseProtectContent,
    previewProtectedFile,
    updateMaterialLinks,
    downloadMaterialFile,
    previewMaterialFile,
    getMaterialFileUrl,
    previewMaterialExternal,
    // Enrollments
    // v23 — كشف درجات المقرر (طاقم المقرر + نتائجي للطالب)
    getCourseGrades,
    getMyCourseGrades,
    addGradeColumn,
    updateGradeColumn,
    deleteGradeColumn,
    saveGradeEntries,
    exportCourseGrades,
    importCourseGrades,
    // v61 — تصدير التقارير (أكسل): بيانات الطلاب المسجلة + طلاب المقرر
    exportUsersXlsx,
    exportCourseStudentsXlsx,
    // v61 — أكواد الوصول الفردية للمقررات المدفوعة
    redeemAccessCode,
    getMyAccessStatus,
    getMyAccessCodes,
    getAccessCodes,
    createAccessCodes,
    setAccessCodeRevoked,
    deleteAccessCode,
    getMyEnrollments,
    getCourseStudents,
    enrollStudentToCourse,
    removeStudentFromCourse,
    getStudentsDirectory,
    getStudentProfile,
    enroll,
    unenroll,
    markLessonComplete,
    markMaterialComplete, // b18
    // Reviews
    getCourseReviews,
    addReview,
    // Stats
    getStats,
    // Live Sessions
    getLiveSessions,
    getLiveSession,
    createLiveSession,
    updateLiveSession,
    deleteLiveSession,
    getLiveToken,
    getLiveMessages,
    sendLiveMessage,
    leaveLiveSession,
    // Payments
    getPaymentGateways,
    updatePaymentGateway,
    createStripeConnectLink,
    getStripeConnectStatus,
    getEnabledGateways,
    initiateCheckout,
    confirmPayment,
    getMyPayments,
    getAllPayments,
    getAdminRevenue,
    // Owner-only: commission, settlements, revenue
    getCommissionSettings,
    updateCommissionSettings,
    getOwnerSettlements,
    markAdminSettled,
    getOwnerRevenue,
    // v122 — جسر الرسائل
    getSmsDevices,
    pairSmsDevice,
    revokeSmsDevice,
    getSmsMessages,
    getUnmatchedSms,
    getWalletPendingPayments,
    linkSmsToPayment,
    pasteSmsManual,
    getSmsParsers,
    saveSmsParsers,
    testSmsParser,
    // Admin Settings
    getAdminSettings,
    updateAdminSettings,
    // v70 — بريد المنصة (SMTP)
    getSmtpSettings,
    saveSmtpSettings,
    clearSmtpSettings,
    testSmtpSettings,
    // Admins (OWNER only)
    getAdmins,
    createAdmin,
    updateAdmin,
    deleteAdmin,
    // Tests / Exams / Grading
    getCourseTests,
    getTest,
    createTest,
    updateTest,
    deleteTest,
    getStudentTests,
    getStudentAttempts,
    startTest,
    submitTest,
    saveTestProgress,
    uploadAnswerFile,
    getAttempt,
    getTestAttempts,
    // v53 — إدارة محاولات الطلاب (للطاقم)
    getTestAttemptGrants,
    grantTestAttempts,
    revokeTestAttemptGrant,
    deleteTestAttempts,
    reopenTest,
    gradeAttempt,
    getAllTestResults,
    exportTestResults,
    exportAllTestResults,
    // Question Bank
    getQuestionBank,
    addQuestionBank,
    updateQuestionBank,
    deleteQuestionBank,
    bulkAddQuestionBank,
    importFromBank,
    // Excel Import
    importQuestionsFromExcel,
    downloadImportTemplate,
    importQuizFromFile,
    // v32 — بنك أسئلة المقرر
    getCourseBank,
    createTestFromBank,
    pickCourseBank,
    // v35 — مصدر البنك الخارجي + النتائج السحابية
    getCourseBankSource,
    linkCourseBankSource,
    uploadCourseBankSource,
    refreshCourseBankSource,
    deleteCourseBankSource,
    getCourseBankQuestions,
    // v92 — شاشة بنك الأسئلة (قائمة بنوك + حذف/استعادة أسئلة)
    getCourseBanks,
    deleteCourseBankQuestion,
    restoreCourseBankQuestion,
    getCourseBankDeleted,
    updateCourseBankAccess,
    publishTestResults,
    // v46 — أرشفة الاختبارات على Google Drive
    getArchiveStatus,
    snapshotTestArchive,
    cleanTestArchive,
    restoreAttemptArchive,
    // b19 — Lesson quizzes
    getStudentQuizProgress,
    // Certificates
    getMyCertificates,
    getTeacherCertificates,
    downloadCertificate,
  };

  return <DataCtx.Provider value={value}>{children}</DataCtx.Provider>;
}

export const useData = () => useContext(DataCtx);
