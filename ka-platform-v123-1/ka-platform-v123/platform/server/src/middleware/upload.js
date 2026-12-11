import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { v2 as cloudinary } from 'cloudinary';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadRoot = path.resolve(__dirname, '../../', config.upload.dir);

// Ensure local dir exists (fallback)
// v4.6 — non-fatal: on read-only hosts (Vercel) creating the dir throws EROFS —
// that must not crash the whole API at cold start; Cloudinary mode needs no dir.
if (!fs.existsSync(uploadRoot)) {
  try {
    fs.mkdirSync(uploadRoot, { recursive: true });
  } catch (e) {
    console.error('⚠ Upload dir not creatable (read-only FS?) — local storage disabled:', e?.message || e);
  }
}

// Configure Cloudinary if credentials are present
export const isCloudStorage = !!(
  process.env.CLOUDINARY_CLOUD_NAME &&
  process.env.CLOUDINARY_API_KEY &&
  process.env.CLOUDINARY_API_SECRET
);
const useCloudinary = isCloudStorage;

if (useCloudinary) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
  console.log('☁️  Cloudinary storage enabled');
} else {
  console.log('💾 Local file storage enabled (set CLOUDINARY_* env vars for cloud storage)');
}

function fileFilter(_req, file, cb) {
  const allowed = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf', '.doc', '.docx', '.mp4', '.webm', '.txt', '.xlsx', '.xls', '.csv'];
  const ext = path.extname(file.originalname).toLowerCase();
  if (allowed.includes(ext)) cb(null, true);
  else cb(new Error(`File type ${ext} not allowed`));
}

// فلتر مواد المقرر — صيغ موسعة تغطي PDF والصور والعروض والفيديو المسجل والصوت والأرشيف
const MATERIAL_EXTENSIONS = [
  '.pdf',
  '.doc', '.docx', '.odt', '.rtf', '.txt',
  '.ppt', '.pptx',
  '.xls', '.xlsx', '.csv',
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg',
  '.mp4', '.webm', '.mov', '.avi', '.mkv',
  '.mp3', '.wav', '.ogg', '.m4a',
  '.zip', '.rar', '.7z',
];

function materialFileFilter(_req, file, cb) {
  const ext = path.extname(file.originalname).toLowerCase();
  if (MATERIAL_EXTENSIONS.includes(ext)) cb(null, true);
  else cb(new Error(`File type ${ext} not allowed — allowed: pdf, doc(x), ppt(x), xls(x), images, video, audio, zip`));
}

// v29 — ملفات إجابة الطالب للأسئلة المقالية: مستندات وصور وأرشيفات
// (بلا فيديو/صوت — إجابات الاختبارات مستندات عادةً وحدّ الحجم أصغر)
const ANSWER_EXTENSIONS = [
  '.pdf',
  '.doc', '.docx', '.odt', '.rtf', '.txt',
  '.ppt', '.pptx',
  '.xls', '.xlsx', '.csv',
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp',
  '.zip', '.rar', '.7z',
];

function answerFileFilter(_req, file, cb) {
  const ext = path.extname(file.originalname).toLowerCase();
  if (ANSWER_EXTENSIONS.includes(ext)) cb(null, true);
  else cb(new Error(`File type ${ext} not allowed — allowed: pdf, doc(x), ppt(x), xls(x), images, txt, zip`));
}

// حد رفع ملف إجابة الطالب (قابل للضبط بـ ANSWER_MAX_MB) — 10MB افتراضياً
export const answerMaxMb = parseInt(process.env.ANSWER_MAX_MB || '10', 10);
export const answerExtensions = ANSWER_EXTENSIONS;

export const materialMaxMb = config.upload.materialMaxMb;
export const materialExtensions = MATERIAL_EXTENSIONS;

export function getUploadRoot() {
  return uploadRoot;
}

// Local storage (fallback)
const localStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadRoot),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const base = path.basename(file.originalname, ext)
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40);
    const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    cb(null, `${base}_${unique}${ext}`);
  },
});

/**
 * Cloudinary storage engine for multer — implemented directly on top of
 * cloudinary v2's upload_stream API.
 *
 * Why not `multer-storage-cloudinary`? That package declares a PEER dependency
 * on cloudinary ^1.x, which conflicts with cloudinary ^2.x used here and makes
 * `npm install` fail with ERESOLVE on every fresh setup — the server never
 * installs and login appears "broken". This engine keeps the exact same
 * multer contract (req.file.path = secure_url) with zero extra dependencies.
 */
class CloudinaryStorageEngine {
  constructor({ folder = 'knowledge-academy' } = {}) {
    this.folder = folder;
  }
  // ⚠️ multer 2.x يتوقع _handleFile و _removeFile (بـ F/R كبيرتين) —
  // التسمية القديمة _handle_file كانت تسبب TypeError لكل ملف multipart
  _handleFile(req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    const base = path.basename(file.originalname, ext)
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40);
    const publicId = `${base}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const uploadStream = cloudinary.uploader.upload_stream(
      { folder: this.folder, resource_type: 'auto', public_id: publicId },
      (err, result) => {
        if (err || !result) {
          return cb(new Error('Cloudinary upload failed: ' + (err?.message || 'unknown error')));
        }
        // Same shape multer-storage-cloudinary produced:
        // req.file.path is the hosted URL, filename is the public_id.
        cb(null, {
          destination: uploadRoot,
          filename: result.public_id,
          path: result.secure_url,
          size: result.bytes,
        });
      }
    );
    file.stream.pipe(uploadStream);
  }
  _removeFile(req, file, cb) {
    // Uploaded cloud assets are not removed from disk — nothing to do.
    if (typeof cb === 'function') cb(null);
  }
}

// Cloudinary storage
const cloudinaryStorage = new CloudinaryStorageEngine({ folder: 'knowledge-academy' });

// Memory storage for Excel parsing
export const uploadMemory = multer({
  storage: multer.memoryStorage(),
  fileFilter,
  limits: { fileSize: config.upload.maxMb * 1024 * 1024 },
});

// Main upload middleware (Cloudinary or Local)
export const upload = multer({
  storage: useCloudinary ? cloudinaryStorage : localStorage,
  fileFilter,
  limits: { fileSize: config.upload.maxMb * 1024 * 1024 },
});

// مواد المقرر: نفس محرك التخزين (سحابي/محلي) بحد أكبر وفلتر موسّع
export const uploadMaterial = multer({
  storage: useCloudinary ? cloudinaryStorage : localStorage,
  fileFilter: materialFileFilter,
  limits: { fileSize: config.upload.materialMaxMb * 1024 * 1024 },
});

// v29 — ملفات إجابة الطالب: نفس محرك التخزين بمجلد مخصص على السحابة
// وفلتر مستندات/صور/أرشيفات وحدّ أصغر قابل للضبط
const cloudinaryAnswerStorage = new CloudinaryStorageEngine({ folder: 'knowledge-academy/answers' });
export const uploadAnswer = multer({
  storage: useCloudinary ? cloudinaryAnswerStorage : localStorage,
  fileFilter: answerFileFilter,
  limits: { fileSize: answerMaxMb * 1024 * 1024 },
});
