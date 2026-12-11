#!/usr/bin/env node
/** تشغيل خادم حقيقي + بذر بيانات لبلاغ v99 (المالك: المدرسون لا يظهرون + الأرشيف) */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';

const SERVER = '/home/z/my-project/platform/server';
const require2 = createRequire(`${SERVER}/package.json`);
const { PrismaClient } = require2('@prisma/client');
const bcrypt = require2('bcryptjs');

const DB = `${SERVER}/prisma/v99-live.db`;
for (const f of [DB, `${DB}-journal`]) if (existsSync(f)) rmSync(f);
process.env.DATABASE_URL = `file:${DB}`;
const prisma = new PrismaClient({ datasources: { db: { url: `file:${DB}` } } });

const push = spawn('npx', ['prisma', 'db', 'push'], { cwd: SERVER, env: { ...process.env, DATABASE_URL: `file:${DB}` }, stdio: 'pipe' });
let out = '';
push.stdout.on('data', (d) => (out += d)); push.stderr.on('data', (d) => (out += d));
push.on('exit', async (c) => {
  if (c !== 0) { console.error('db push failed', out.slice(-400)); process.exit(1); }
  const hash = bcrypt.hashSync('Test-1234', 8);
  const owner = await prisma.user.create({ data: { username: 'owner99', email: 'o99@t.local', passwordHash: hash, role: 'OWNER', nameAr: 'المالك' } });
  const admin = await prisma.user.create({ data: { username: 'admin99', email: 'a99@t.local', passwordHash: hash, role: 'ADMIN', nameAr: 'الأدمن وليم', nameEn: 'Admin Waleed', ownerId: owner.id } });
  const t1 = await prisma.user.create({ data: { username: 'teacher99', email: 't99@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'مدرس نشط', nameEn: 'Active Teacher', subjectAr: 'رياضيات', subjectEn: 'Math', createdByAdminId: admin.id } });
  await prisma.user.create({ data: { username: 'teacher99b', email: 't99b@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'مدرس ثانٍ', nameEn: 'Second Teacher', subjectAr: 'فيزياء', subjectEn: 'Physics', createdByAdminId: null } });
  const s1 = await prisma.user.create({ data: { username: 'student99', email: 's99@t.local', passwordHash: hash, role: 'STUDENT', nameAr: 'طالب نشط', createdByAdminId: admin.id } });
  const course = await prisma.course.create({ data: { titleAr: 'مقرر الرياضيات', titleEn: 'Math Course', descAr: 'وصف', teacherId: t1.id, isFree: true, level: 'BEGINNER', durationAr: 'شهر', durationEn: 'month' } });
  await prisma.enrollment.create({ data: { studentId: s1.id, courseId: course.id } });
  await prisma.lesson.create({ data: { courseId: course.id, titleAr: 'درس ١', titleEn: 'Lesson 1', order: 1 } });
  // مدرس محذوف مسبقاً في السلة (بلاغ «لا يظهر المدرسين» في الأرشيف)
  await prisma.user.create({ data: { username: 'teacher_trashed', email: 'tt99@t.local', passwordHash: hash, role: 'TEACHER', nameAr: 'مدرس في السلة', createdByAdminId: admin.id, deletedAt: new Date() } });
  await prisma.user.create({ data: { username: 'student_trashed', email: 'st99@t.local', passwordHash: hash, role: 'STUDENT', nameAr: 'طالب في السلة', createdByAdminId: admin.id, deletedAt: new Date() } });
  // مقرر مؤرشف مسبقاً (v99 — أرشيف المقررات)
  await prisma.course.create({ data: { titleAr: 'مقرر مؤرشف قديم', titleEn: 'Archived Course', descAr: 'وصف', teacherId: t1.id, isFree: true, level: 'BEGINNER', deletedAt: new Date() } });
  console.log('SEEDED');
  const srv = spawn('node', ['src/index.js'], { cwd: SERVER, env: { ...process.env, DATABASE_URL: `file:${DB}`, PORT: '4000' }, stdio: 'inherit' });
  globalThis.__srv = srv;
  process.on('SIGINT', () => { srv.kill(); process.exit(0); });
});
