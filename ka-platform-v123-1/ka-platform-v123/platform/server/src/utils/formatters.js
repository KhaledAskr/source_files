/**
 * Strip sensitive fields from a user object before sending to client.
 * Keeps ownerId / createdByAdminId / permissions so the frontend can render scope.
 */
export function sanitizeUser(user) {
  if (!user) return null;
  const { passwordHash, ...rest } = user;
  return rest;
}

/**
 * Build a public-facing course object (with teacher info inlined).
 */
export function formatCourse(course, lang = 'ar') {
  if (!course) return null;
  return {
    id: course.id,
    title: { ar: course.titleAr, en: course.titleEn || course.titleAr },
    description: { ar: course.descAr, en: course.descEn || course.descAr },
    shortDesc: { ar: course.shortDescAr, en: course.shortDescEn || course.shortDescAr },
    image: course.image,
    level: course.level?.toLowerCase(),
    duration: { ar: course.durationAr, en: course.durationEn },
    price: { ar: course.priceAr, en: course.priceEn },
    // Numeric price for paid courses (in major currency unit, e.g. 99.99)
    priceNumeric: typeof course.price === 'number' ? course.price : 0,
    currency: course.currency || 'EGP',
    isFree: course.isFree,
    isPublished: course.isPublished,
    // v94 — قفل محتوى Drive بنسخ محمية (تشكبوكس من مدير محتوى المقرر)
    protectContent: !!course.protectContent,
    rating: course.rating,
    lessons: course.lessons?.length || 0,
    students: course.enrollments?.length || 0,
    teacherId: course.teacherId,
    teacherName: course.teacher ? {
      ar: course.teacher.nameAr,
      en: course.teacher.nameEn || course.teacher.nameAr,
    } : null,
    teacherSubject: course.teacher ? {
      ar: course.teacher.subjectAr,
      en: course.teacher.subjectEn || course.teacher.subjectAr,
    } : null,
    teacherColor: course.teacher?.color,
    // فريق التدريس كاملاً (الأساسي أولاً ثم المشاركون) — تعدد المعلمين
    teachers: course.teachers?.length
      ? [
          ...(course.teacher ? [{ id: course.teacher.id, nameAr: course.teacher.nameAr, nameEn: course.teacher.nameEn, subjectAr: course.teacher.subjectAr, subjectEn: course.teacher.subjectEn, color: course.teacher.color }] : []),
          ...course.teachers
            .filter(ct => ct.teacher && ct.teacherId !== course.teacherId)
            .map(ct => ({ id: ct.teacher.id, nameAr: ct.teacher.nameAr, nameEn: ct.teacher.nameEn, subjectAr: ct.teacher.subjectAr, subjectEn: ct.teacher.subjectEn, color: ct.teacher.color })),
        ].map(u => ({
          id: u.id,
          name: { ar: u.nameAr, en: u.nameEn || u.nameAr },
          subject: { ar: u.subjectAr, en: u.subjectEn || u.subjectAr },
          color: u.color,
        }))
      : course.teacher
        ? [{ id: course.teacher.id, name: { ar: course.teacher.nameAr, en: course.teacher.nameEn || course.teacher.nameAr }, subject: { ar: course.teacher.subjectAr, en: course.teacher.subjectEn || course.teacher.subjectAr }, color: course.teacher.color }]
        : [],
    createdAt: course.createdAt,
  };
}
