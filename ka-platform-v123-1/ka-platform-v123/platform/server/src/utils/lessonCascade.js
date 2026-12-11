import prisma from './prisma.js';

/**
 * b19 — أداة الشلال الخادمي المشتركة لإتمام الدروس
 *
 * تُوحّد منطق الإتمام بين مسارَي التقدم (المواد b18 + اختبارات الدروس b19):
 * كل درس يكتمل تلقائياً فقط عندما تكتمل "كل عناصره":
 *   1) محتوى الدرس (نص/فيديو) — إن وُجد — عبر LessonProgress
 *   2) كل المواد التي تغطيه عبر MaterialProgress
 *   3) كل اختباراته المنشورة (Test.lessonId) عبر QuizProgress — ب19
 *
 * وبعد أي إتمام يُعاد حساب تقدم التسجيل بنفس حساب مسار الدروس الأصلي
 * حتى تبقى كل اللوحات (طالب/معلم/أدمن) متسقة.
 */

/** قراءة معرفات الدروس التي تغطيها مادة (lessonIds JSON أو lessonId مفرد) */
export function lessonIdsOf(m) {
  try {
    const arr = m.lessonIds ? JSON.parse(m.lessonIds) : (m.lessonId ? [m.lessonId] : []);
    return Array.isArray(arr) ? arr.map(String).filter(Boolean) : (m.lessonId ? [m.lessonId] : []);
  } catch {
    return m.lessonId ? [m.lessonId] : [];
  }
}

/**
 * إعادة فحص وإتمام قائمة دروس محددة لتسجيل طالب، ثم تحديث نسبة تقدم التسجيل.
 * @param {Object} p
 * @param {string} p.enrollmentId   معرف تسجيل الطالب
 * @param {string} p.courseId       معرف المقرر (لتقييد الاستعلامات)
 * @param {string[]} [p.coveredLessonIds=[]] الدروس المرشحة للفحص (تُكتمل فقط هي)
 * @returns {Promise<{lessonCompletedIds:string[], progress:number}>}
 */
export async function recomputeLessonsCompletion({ enrollmentId, courseId, coveredLessonIds = [] }) {
  const lessonCompletedIds = [];
  if (!coveredLessonIds.length) {
    // لا دروس مرشحة — اكتفِ بإعادة حساب النسبة (اتساق مع المسارات القديمة)
    const progress = await refreshEnrollmentProgress(enrollmentId, courseId);
    return { lessonCompletedIds, progress };
  }

  const lessons = await prisma.lesson.findMany({
    where: { id: { in: coveredLessonIds }, courseId },
    select: { id: true, contentAr: true, contentEn: true, videoUrl: true },
  });
  if (!lessons.length) {
    const progress = await refreshEnrollmentProgress(enrollmentId, courseId);
    return { lessonCompletedIds, progress };
  }

  // كل مواد المقرر (قوائم صغيرة) لحساب عناصر كل درس — lessonIds نص JSON
  // فلا يوفر Prisma فلترة contains على sqlite/libsql
  const courseMats = await prisma.courseMaterial.findMany({
    where: { courseId },
    select: { id: true, lessonIds: true, lessonId: true },
  });
  // كل اختبارات الدروس المنشورة في المقرر (b19) — المرفوضة: المسودات والمغلق
  const courseQuizzes = await prisma.test.findMany({
    where: { courseId, lessonId: { in: lessons.map(l => l.id) }, status: 'published' },
    select: { id: true, lessonId: true },
  });

  for (const lesson of lessons) {
    const mats = courseMats.filter(m => lessonIdsOf(m).includes(lesson.id));
    const quizzes = courseQuizzes.filter(q => q.lessonId === lesson.id);
    // عنصر محتوى الدرس موجود إذا كان له نص/فيديو، أو لا عناصر أخرى أصلاً
    // (يضمن أن لكل درس عنصراً واحداً على الأقل قابل للإتمام)
    const hasContentItem = !!(lesson.contentAr || lesson.contentEn || lesson.videoUrl) || (mats.length === 0 && quizzes.length === 0);

    let lessonDone = true;

    if (hasContentItem) {
      const lp = await prisma.lessonProgress.findUnique({
        where: { enrollmentId_lessonId: { enrollmentId, lessonId: lesson.id } },
      });
      if (!lp?.completed) lessonDone = false;
    }

    if (lessonDone && mats.length) {
      const ids = mats.map(m => m.id);
      const doneCount = await prisma.materialProgress.count({
        where: { enrollmentId, materialId: { in: ids }, completed: true },
      });
      if (doneCount < ids.length) lessonDone = false;
    }

    // b19 — درس لا يكتمل إلا باجتياز كل اختباراته المنشورة
    if (lessonDone && quizzes.length) {
      const qIds = quizzes.map(q => q.id);
      const doneQuizzes = await prisma.quizProgress.count({
        where: { enrollmentId, testId: { in: qIds }, completed: true },
      });
      if (doneQuizzes < qIds.length) lessonDone = false;
    }

    if (lessonDone) {
      await prisma.lessonProgress.upsert({
        where: { enrollmentId_lessonId: { enrollmentId, lessonId: lesson.id } },
        update: { completed: true, completedAt: new Date() },
        create: { enrollmentId, lessonId: lesson.id, completed: true, completedAt: new Date() },
      });
      lessonCompletedIds.push(lesson.id);
    }
  }

  const progress = await refreshEnrollmentProgress(enrollmentId, courseId);
  return { lessonCompletedIds, progress };
}

/** إعادة حساب تقدم التسجيل (نفس حساب مسار الدروس الأصلي) */
export async function refreshEnrollmentProgress(enrollmentId, courseId) {
  const totalLessons = await prisma.lesson.count({ where: { courseId } });
  const completedCount = await prisma.lessonProgress.count({
    where: { enrollmentId, completed: true },
  });
  const newProgress = totalLessons > 0 ? (completedCount / totalLessons) * 100 : 0;
  await prisma.enrollment.update({
    where: { id: enrollmentId },
    data: {
      progress: newProgress,
      completedAt: newProgress >= 100 ? new Date() : null,
    },
  });
  return newProgress;
}

/**
 * b19 — تسجيل اجتياز اختبار درس لطالب ثم تشغيل الشلال على درسه.
 * يُستدعى بعد تسليم محاولة اجتازت (تصحيح تلقائي) أو بعد تصحيح المعلم
 * لمحاولة أصبحت مجتازة.
 * @returns {Promise<{completed:boolean, lessonCompletedIds:string[], progress:number}>}
 */
export async function completeQuizForStudent({ test, studentId }) {
  if (!test?.lessonId) return { completed: false, lessonCompletedIds: [], progress: null };
  const enrollment = await prisma.enrollment.findUnique({
    where: { studentId_courseId: { studentId, courseId: test.courseId } },
    select: { id: true },
  });
  if (!enrollment) return { completed: false, lessonCompletedIds: [], progress: null };

  await prisma.quizProgress.upsert({
    where: { enrollmentId_testId: { enrollmentId: enrollment.id, testId: test.id } },
    update: { completed: true, completedAt: new Date() },
    create: { enrollmentId: enrollment.id, testId: test.id, completed: true, completedAt: new Date() },
  });

  const { lessonCompletedIds, progress } = await recomputeLessonsCompletion({
    enrollmentId: enrollment.id,
    courseId: test.courseId,
    coveredLessonIds: [test.lessonId],
  });
  return { completed: true, lessonCompletedIds, progress };
}
