import { useState, useRef, useCallback } from 'react';
import { useLang } from '../contexts/LangContext';
import { useData } from '../contexts/DataContext';
import { useToast } from '../contexts/ToastContext';

/**
 * v29 — صندوق إجابة السؤال المقالي: كتابة نصية + إرفاق ملف
 *
 * «إمكانية للطالب لرفع ملف يكون فيه إجابة والملف المرفوع بصيغة docx/pdf
 * أو أي صيغة مقبولة في الكويز، أو مكان للكتابة يكتب فيه الطالب إجابة
 * الأسئلة المقالية» — الاثنان متاحان معاً ويمكن الجمع بينهما.
 *
 * useAnswerFiles(attempt) — مدير حالة ملفات الإجابة لمحاولة واحدة:
 *   hydrate(answers)  تعبئة الخريطة من إجابات المحاولة (حالة الاستئناف)
 *   pick(qid, file)   اختيار ملف → تحقق الصيغة/الحجم → رفع فوري إلى الخادم
 *                     (Cloudinary أو التخزين المحلي) → يحفظ { fileUrl, fileName }
 *   remove(qid)       إزالة الملف من الخريطة (null تُرسل مع التسليم لحذفه)
 *   awaitAll()        انتظار كل الرفع الجاري (يُستدعى قبل التسليم) — يعيد
 *                     الخريطة النهائية لتمريرها إلى submitTest كـ answerFiles
 *
 * التسليم هو مصدر الحقيقة: الخادم يخزّن fileUrl/fileName على صفوف Answer
 * للسؤال المقالي فقط، وملف بلا نص يبقى بلا تصحيح آلي (يدوي للمعلم).
 */

// الصيغ المقبولة — مطابقة لفلتر الخادم ANSWER_EXTENSIONS (upload.js)
export const ANSWER_ACCEPT = '.pdf,.doc,.docx,.odt,.rtf,.txt,.ppt,.pptx,.xls,.xlsx,.csv,.jpg,.jpeg,.png,.gif,.webp,.bmp,.zip,.rar,.7z';
// حد الحجم — مطابق لـ answerMaxMb في الخادم (10MB افتراضياً)
export const ANSWER_MAX_MB = 10;

export function fileIconFor(name) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  if (ext === 'pdf') return 'fa-file-pdf text-rose2';
  if (['doc', 'docx', 'odt', 'rtf'].includes(ext)) return 'fa-file-word text-pri';
  if (['ppt', 'pptx'].includes(ext)) return 'fa-file-powerpoint text-acc';
  if (['xls', 'xlsx', 'csv'].includes(ext)) return 'fa-file-excel text-em2';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(ext)) return 'fa-file-image text-vio';
  if (['zip', 'rar', '7z'].includes(ext)) return 'fa-file-zipper text-acc-dark';
  if (ext === 'txt') return 'fa-file-lines text-muted';
  return 'fa-file text-muted';
}

export function useAnswerFiles(attempt) {
  const { uploadAnswerFile } = useData();
  const { show } = useToast();
  const { t } = useLang();

  // files: qid → { fileUrl, fileName } | null (null = أُزيل صراحةً)
  const [files, setFiles] = useState({});
  // uploading: qid → true أثناء الرفع
  const [uploading, setUploading] = useState({});
  const filesRef = useRef(files);
  filesRef.current = files;
  const pendingRef = useRef({}); // qid → Promise (رفع جارٍ لم يكتمل)

  // تعبئة من إجابات المحاولة (استئناف محاولة جارية)
  const hydrate = useCallback((answers) => {
    const map = {};
    for (const ans of (answers || [])) {
      if (ans?.fileUrl) map[ans.questionId] = { fileUrl: ans.fileUrl, fileName: ans.fileName || '' };
    }
    setFiles(map);
  }, []);

  const pick = useCallback((qid, fileObj) => {
    if (!attempt?.id || !fileObj) return;
    const parts = String(fileObj.name || '').split('.');
    const ext = parts.length > 1 ? `.${parts.pop().toLowerCase()}` : '';
    if (!ANSWER_ACCEPT.split(',').includes(ext)) {
      show(t('quizFileTypeNotAllowed'), 'error');
      return;
    }
    if (fileObj.size > ANSWER_MAX_MB * 1024 * 1024) {
      show(t('quizFileTooBig').replace('{mb}', String(ANSWER_MAX_MB)), 'error');
      return;
    }
    setUploading(prev => ({ ...prev, [qid]: true }));
    const p = uploadAnswerFile(attempt.id, qid, fileObj)
      .then((res) => {
        // احترام الإزالة التي قد تحدث أثناء الرفع — لا نُعيد الملف بعد حذفه
        setFiles(prev => (prev[qid] === null ? prev : { ...prev, [qid]: { fileUrl: res.fileUrl, fileName: res.fileName || fileObj.name } }));
      })
      .catch((err) => {
        show(err.response?.data?.error || t('quizFileUploadFailed'), 'error');
      })
      .finally(() => {
        setUploading(prev => { const n = { ...prev }; delete n[qid]; return n; });
        delete pendingRef.current[qid];
      });
    pendingRef.current[qid] = p;
  }, [attempt?.id, uploadAnswerFile, show, t]);

  const remove = useCallback((qid) => {
    setFiles(prev => ({ ...prev, [qid]: null }));
  }, []);

  // انتظار الرفع الجاري قبل التسليم ثم إرجاع الخريطة النهائية
  const awaitAll = useCallback(async () => {
    const pending = Object.values(pendingRef.current);
    if (pending.length) await Promise.allSettled(pending);
    return { ...filesRef.current };
  }, []);

  const payload = useCallback(() => ({ ...filesRef.current }), []);
  const hasPending = useCallback(() => Object.keys(pendingRef.current).length > 0, []);
  // هل السؤال المقالي مُجاب؟ نص مكتوب أو ملف مرفق (لنقاط التقدم وتأكيد التسليم)
  const isAnsweredWithFile = useCallback((qid, textValue) => {
    const f = filesRef.current[qid];
    const hasFile = !!(f && f.fileUrl);
    const hasText = !(textValue === undefined || textValue === null || textValue === '' ||
      (Array.isArray(textValue) && textValue.every(v => v === null || v === undefined || v === '')));
    return hasText || hasFile;
  }, []);

  return { files, uploading, hydrate, pick, remove, awaitAll, payload, hasPending, isAnsweredWithFile };
}

/**
 * صندوق الإجابة المقالية: مربع الكتابة + منطقة إرفاق الملف.
 * props:
 *   text / onText       نص الإجابة المكتوبة
 *   file                { fileUrl, fileName } | null | undefined
 *   uploadingFile       true أثناء رفع ملف هذا السؤال
 *   onPick(File)        اختار الطالب ملفاً
 *   onRemove()          إزالة الملف المرفق
 *   placeholder         نص مربع الكتابة (quizEssayPlaceholder)
 *   disabled            تعطيل كامل (للعرض فقط)
 */
export default function EssayAnswerBox({ text, onText, file, uploadingFile, onPick, onRemove, placeholder, disabled }) {
  const { t } = useLang();
  const inputRef = useRef(null);

  return (
    <div className="space-y-3">
      <textarea
        className="field-input !py-3 text-[15px] min-h-[180px] leading-relaxed"
        value={typeof text === 'string' ? text : (text ?? '')}
        onChange={e => onText?.(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
      />
      <div className={`rounded-2xl border border-dashed p-3 ${file ? 'border-pri/40 bg-pri-50/30' : 'border-surface2 bg-surface/40'}`}>
        <p className="text-xs text-muted">
          <i className="fas fa-circle-info me-1.5 text-pri" />{t('quizAttachHint')}
        </p>
        <div className="mt-2.5 flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={disabled || !!uploadingFile}
            className="btn btn-ghost btn-sm"
          >
            {uploadingFile ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-paperclip" />}
            {uploadingFile ? t('quizUploading') : t('quizAttachFile')}
          </button>
          <input
            ref={inputRef}
            type="file"
            accept={ANSWER_ACCEPT}
            className="hidden"
            onChange={e => {
              const f = e.target.files?.[0];
              if (f) onPick?.(f);
              e.target.value = '';
            }}
          />
          {file?.fileUrl ? (
            <span className="inline-flex items-center gap-2 rounded-xl border border-surface2 bg-white px-2.5 py-1.5 max-w-full">
              <i className={`fas ${fileIconFor(file.fileName)} text-base`} />
              <a
                href={file.fileUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs font-bold text-pri hover:underline truncate max-w-[220px]"
                title={file.fileName}
              >
                {file.fileName || t('quizAnswerFile')}
              </a>
              {!disabled && (
                <button
                  type="button"
                  onClick={onRemove}
                  className="w-5 h-5 rounded-full bg-rose2-50 text-rose2 flex items-center justify-center text-[10px] hover:bg-rose2 hover:text-white transition-colors shrink-0"
                  title={t('quizRemoveFile')}
                >
                  <i className="fas fa-xmark" />
                </button>
              )}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
