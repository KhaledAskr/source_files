import { useState, useEffect, useCallback } from 'react';
import { useLang } from '../../contexts/LangContext';
import { useData } from '../../contexts/DataContext';
import { useToast } from '../../contexts/ToastContext';
import CourseBankScreen from './CourseBankScreen'; // v102 — شاشة بنك المقرر نفسها للأدمن/المالك، مضمّنة في شاشة المعلم

const QUESTION_TYPES = [
  { id: 'single_choice' },
  { id: 'multiple_choice' },
  { id: 'true_false' },
  { id: 'short_answer' },
  { id: 'essay' },
];

function emptyBankQ(type = 'single_choice') {
  return {
    id: `new_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type,
    textAr: '',
    textEn: '',
    hintAr: '',
    hintEn: '',
    points: 1,
    category: '',
    difficulty: '',
    options:
      type === 'single_choice' || type === 'multiple_choice'
        ? [{ ar: '', en: '' }, { ar: '', en: '' }]
        : type === 'true_false'
        ? [{ ar: 'صح', en: 'True' }, { ar: 'خطأ', en: 'False' }]
        : [],
    correctAnswer:
      type === 'single_choice' || type === 'true_false'
        ? 0
        : type === 'multiple_choice'
        ? []
        : type === 'short_answer'
        ? []
        : null,
  };
}

export default function QuestionBankManager() {
  const { lang, t } = useLang();
  const { show } = useToast();
  const {
    getQuestionBank, addQuestionBank, updateQuestionBank, deleteQuestionBank,
    bulkAddQuestionBank, importQuestionsFromExcel, downloadImportTemplate,
  } = useData();

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState({ category: '', type: '' });
  const [editingId, setEditingId] = useState(null); // null = list view, 'new' = adding, item.id = editing
  const [formData, setFormData] = useState(emptyBankQ());
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);

  // v102 — بلاغ المالك: «في شاشة بنوك الأسئلة للمعلم لا يظهر امكانية رفع بنك
  // أسئلة أو لينك علي الدرايف كما في حالة الأدمن والمالك» — العلاج: شاشة واحدة
  // بمبدّل قسمين: «بنك المقرر (Drive)» = نفس شاشة الأدمن/المالك بالضبط (ربط رابط
  // Drive + رفع ملف إلى السحابة + إدارة البنوك والأسئلة)، و«البنك الشخصي»
  // (الأسئلة اليدوية كما كانت). الافتراضي بنك المقرر — وهو ما طلبه المالك.
  const [section, setSection] = useState('course');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getQuestionBank(filter);
      setItems(data);
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setLoading(false);
    }
  }, [getQuestionBank, filter, show, t]);

  useEffect(() => { load(); }, [load]);

  const handleEdit = (item) => {
    setEditingId(item.id);
    setFormData({
      id: item.id,
      type: item.type,
      textAr: item.text.ar,
      textEn: item.text.en || '',
      hintAr: item.hint?.ar || '',
      hintEn: item.hint?.en || '',
      points: item.points,
      category: item.category || '',
      difficulty: item.difficulty || '',
      options: item.options || [],
      correctAnswer: item.correctAnswer,
    });
  };

  const handleAddNew = () => {
    setEditingId('new');
    setFormData(emptyBankQ());
  };

  const handleCancel = () => {
    setEditingId(null);
    setFormData(emptyBankQ());
  };

  const changeType = (newType) => {
    setFormData(prev => {
      if (newType === 'true_false') {
        return { ...prev, type: newType, options: [{ ar: 'صح', en: 'True' }, { ar: 'خطأ', en: 'False' }], correctAnswer: 0 };
      }
      if (newType === 'single_choice') {
        return { ...prev, type: newType, options: prev.options.length ? prev.options : [{ ar: '', en: '' }, { ar: '', en: '' }], correctAnswer: typeof prev.correctAnswer === 'number' ? prev.correctAnswer : 0 };
      }
      if (newType === 'multiple_choice') {
        return { ...prev, type: newType, options: prev.options.length ? prev.options : [{ ar: '', en: '' }, { ar: '', en: '' }], correctAnswer: Array.isArray(prev.correctAnswer) ? prev.correctAnswer : [] };
      }
      if (newType === 'short_answer') {
        return { ...prev, type: newType, options: [], correctAnswer: [] };
      }
      return { ...prev, type: newType, options: [], correctAnswer: null };
    });
  };

  const handleSave = async () => {
    if (!formData.textAr.trim()) {
      show(t('questionTextAr') + ' — ' + t('fieldRequired'), 'error');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        category: formData.category || undefined,
        difficulty: formData.difficulty || undefined,
        type: formData.type,
        textAr: formData.textAr.trim(),
        textEn: formData.textEn.trim() || undefined,
        hintAr: formData.hintAr || undefined,
        hintEn: formData.hintEn || undefined,
        points: Number(formData.points) || 1,
        options: formData.options.length ? formData.options.map(o => ({ ar: o.ar, en: o.en || o.ar })) : undefined,
        correctAnswer: formData.correctAnswer,
      };
      if (editingId === 'new') {
        await addQuestionBank(payload);
        show(t('success'));
      } else {
        await updateQuestionBank(editingId, payload);
        show(t('success'));
      }
      handleCancel();
      load();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm(t('confirmDel'))) return;
    try {
      await deleteQuestionBank(id);
      show(t('success'));
      load();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    }
  };

  const handleExcelUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    try {
      const result = await importQuestionsFromExcel(file, { saveToBank: true });
      show(lang === 'ar'
        ? `تم استيراد ${result.questions.length} سؤال (${result.bankSaved} محفوظ في البنك)`
        : `${result.questions.length} questions parsed (${result.bankSaved} saved to bank)`);
      load();
    } catch (err) {
      show(err.response?.data?.error || t('error'), 'error');
    } finally {
      setImporting(false);
      e.target.value = '';
    }
  };

  // ---------- Edit / Add view ----------
  if (editingId) {
    return (
      <div className="anim-fade max-w-4xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-extrabold text-dark">
            <i className="fas fa-pen text-pri me-2" />
            {editingId === 'new' ? (lang === 'ar' ? 'إضافة سؤال للبنك' : 'Add Question to Bank') : (lang === 'ar' ? 'تعديل سؤال' : 'Edit Question')}
          </h2>
          <button onClick={handleCancel} className="btn btn-ghost btn-sm">
            <i className="fas fa-arrow-right" />{t('back')}
          </button>
        </div>

        <div className="card p-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
            <div className="field-group">
              <label className="field-label">{t('questionType')}</label>
              <select className="field-input" value={formData.type} onChange={e => changeType(e.target.value)}>
                {QUESTION_TYPES.map(qt => (
                  <option key={qt.id} value={qt.id}>{t('questionType' + qt.id.split('_').map(s => s[0].toUpperCase() + s.slice(1)).join(''))}</option>
                ))}
              </select>
            </div>
            <div className="field-group">
              <label className="field-label">{t('questionPoints')}</label>
              <input type="number" min={0} step={0.5} className="field-input" value={formData.points}
                onChange={e => setFormData(prev => ({ ...prev, points: e.target.value }))} />
            </div>
            <div className="field-group">
              <label className="field-label">{lang === 'ar' ? 'الفئة' : 'Category'}</label>
              <input className="field-input" value={formData.category}
                onChange={e => setFormData(prev => ({ ...prev, category: e.target.value }))}
                placeholder={lang === 'ar' ? 'مثال: جغرافيا' : 'e.g. Geography'} />
            </div>
            <div className="field-group">
              <label className="field-label">{lang === 'ar' ? 'المستوى' : 'Difficulty'}</label>
              <select className="field-input" value={formData.difficulty}
                onChange={e => setFormData(prev => ({ ...prev, difficulty: e.target.value }))}>
                <option value="">{lang === 'ar' ? '— غير محدد —' : '— none —'}</option>
                <option value="beginner">{lang === 'ar' ? 'مبتدئ' : 'Beginner'}</option>
                <option value="intermediate">{lang === 'ar' ? 'متوسط' : 'Intermediate'}</option>
                <option value="advanced">{lang === 'ar' ? 'متقدم' : 'Advanced'}</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
            <div className="field-group">
              <label className="field-label">{t('questionTextAr')} *</label>
              <textarea className="field-input" rows={3} value={formData.textAr}
                onChange={e => setFormData(prev => ({ ...prev, textAr: e.target.value }))} />
            </div>
            <div className="field-group">
              <label className="field-label">{t('questionTextEn')}</label>
              <textarea className="field-input" rows={3} value={formData.textEn}
                onChange={e => setFormData(prev => ({ ...prev, textEn: e.target.value }))} dir="ltr" />
            </div>
            <div className="field-group">
              <label className="field-label">{t('hintAr')}</label>
              <input className="field-input" value={formData.hintAr}
                onChange={e => setFormData(prev => ({ ...prev, hintAr: e.target.value }))} />
            </div>
            <div className="field-group">
              <label className="field-label">{t('hintEn')}</label>
              <input className="field-input" value={formData.hintEn}
                onChange={e => setFormData(prev => ({ ...prev, hintEn: e.target.value }))} dir="ltr" />
            </div>
          </div>

          {/* Options for single / multiple / true_false */}
          {(formData.type === 'single_choice' || formData.type === 'multiple_choice' || formData.type === 'true_false') && (
            <div className="bg-surface rounded-2xl p-4 mb-3 border border-surface2">
              <div className="flex items-center justify-between mb-3">
                <label className="field-label !mb-0">{t('questionOptions')}</label>
                {formData.type !== 'true_false' && (
                  <button onClick={() => setFormData(prev => ({ ...prev, options: [...prev.options, { ar: '', en: '' }] }))}
                    className="btn btn-acc btn-sm">
                    <i className="fas fa-plus" />{t('addOption')}
                  </button>
                )}
              </div>
              <div className="space-y-2">
                {formData.options.map((opt, idx) => (
                  <div key={idx} className="flex items-center gap-3 bg-white rounded-xl p-3">
                    {formData.type === 'single_choice' || formData.type === 'true_false' ? (
                      <input
                        type="radio"
                        checked={formData.correctAnswer === idx}
                        onChange={() => setFormData(prev => ({ ...prev, correctAnswer: idx }))}
                        className="w-5 h-5 accent-em2"
                        title={t('correctAnswer')}
                      />
                    ) : (
                      <input
                        type="checkbox"
                        checked={Array.isArray(formData.correctAnswer) && formData.correctAnswer.includes(idx)}
                        onChange={() => setFormData(prev => {
                          const cur = Array.isArray(prev.correctAnswer) ? prev.correctAnswer : [];
                          return { ...prev, correctAnswer: cur.includes(idx) ? cur.filter(i => i !== idx) : [...cur, idx] };
                        })}
                        className="w-5 h-5 accent-em2"
                        title={t('correctAnswers')}
                      />
                    )}
                    <input className="field-input !py-2 flex-1" value={opt.ar}
                      onChange={e => setFormData(prev => ({ ...prev, options: prev.options.map((o, i) => i === idx ? { ...o, ar: e.target.value } : o) }))}
                      placeholder={t('optionTextAr')} />
                    <input className="field-input !py-2 flex-1" value={opt.en}
                      onChange={e => setFormData(prev => ({ ...prev, options: prev.options.map((o, i) => i === idx ? { ...o, en: e.target.value } : o) }))}
                      placeholder={t('optionTextEn')} dir="ltr" />
                    {formData.type !== 'true_false' && formData.options.length > 2 && (
                      <button onClick={() => setFormData(prev => ({ ...prev, options: prev.options.filter((_, i) => i !== idx) }))}
                        className="btn btn-danger btn-sm !p-2"><i className="fas fa-times" /></button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Short answer: acceptable answers */}
          {formData.type === 'short_answer' && (
            <div className="bg-surface rounded-2xl p-4 mb-3 border border-surface2">
              <label className="field-label">{t('acceptableAnswers')}</label>
              <div className="space-y-2">
                {(Array.isArray(formData.correctAnswer) ? formData.correctAnswer : []).map((ans, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      className="field-input !py-2 flex-1"
                      value={ans}
                      onChange={e => setFormData(prev => ({ ...prev, correctAnswer: prev.correctAnswer.map((a, i) => i === idx ? e.target.value : a) }))}
                      placeholder={lang === 'ar' ? 'إجابة مقبولة' : 'Acceptable answer'}
                    />
                    <button onClick={() => setFormData(prev => ({ ...prev, correctAnswer: prev.correctAnswer.filter((_, i) => i !== idx) }))}
                      className="btn btn-danger btn-sm !p-2"><i className="fas fa-times" /></button>
                  </div>
                ))}
                <button onClick={() => setFormData(prev => ({ ...prev, correctAnswer: [...(prev.correctAnswer || []), ''] }))}
                  className="btn btn-acc btn-sm">
                  <i className="fas fa-plus" />{lang === 'ar' ? 'إضافة' : 'Add'}
                </button>
              </div>
            </div>
          )}

          {/* Save buttons */}
          <div className="flex justify-end gap-3 mt-4 pt-3 border-t border-surface2">
            <button onClick={handleCancel} className="btn btn-ghost">{t('cancel')}</button>
            <button onClick={handleSave} disabled={saving} className="btn btn-pri">
              {saving ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-save" />}{t('save')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ---------- List view ----------
  // v102 — زر قسم المبدّل (بنك المقرر على Drive / البنك الشخصي)
  const sectionBtn = (id, icon, label) => (
    <button type="button" onClick={() => setSection(id)}
      className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-extrabold transition-colors ${section === id ? 'bg-pri text-white shadow-sm' : 'bg-transparent text-muted hover:text-dark'}`}>
      <i className={icon} />{label}
    </button>
  );

  return (
    <div className="anim-fade">
      <div className="flex items-center justify-between mb-6 flex-wrap gap-4">
        <h2 className="text-xl font-extrabold text-dark">
          <i className="fas fa-book-bookmark text-pri me-2" />
          {lang === 'ar' ? 'بنوك الأسئلة' : 'Question Banks'}
        </h2>
        {/* v102 — مبدّل القسمين: بنك المقرر على Drive (نفس شاشة الأدمن/المالك:
            رفع بنك أسئلة أو ربط لينك Drive) أو البنك الشخصي */}
        <div className="flex gap-1 bg-surface2 rounded-2xl p-1">
          {sectionBtn('course', 'fab fa-google-drive', lang === 'ar' ? 'بنك المقرر (Drive)' : 'Course bank (Drive)')}
          {sectionBtn('personal', 'fas fa-user-pen', lang === 'ar' ? 'البنك الشخصي' : 'Personal bank')}
        </div>
      </div>

      {section === 'course' ? (
        /* v102 — شاشة بنك المقرر نفسها التي يستخدمها الأدمن/المالك:
           اختيار المقرر + إضافة بنك برابط Drive أو رفع ملف (xlsx/xls/csv) إلى
           السحابة + قائمة البنوك بالروابط والعدادات + تحديث/حذف بنك + حذف/استعادة
           أسئلة + صلاحيات الطالب لكل بنك + تبويب إنشاء اختبار من البنك */
        <CourseBankScreen />
      ) : (
        <div className="space-y-4">
          {/* أزرار البنك الشخصي — قسم «البنك الشخصي» فقط */}
          <div className="flex items-center justify-end flex-wrap gap-2">
            <button onClick={downloadImportTemplate} className="btn btn-ghost btn-sm" title={lang === 'ar' ? 'تحميل قالب Excel' : 'Excel template'}>
              <i className="fas fa-download" />{lang === 'ar' ? 'قالب' : 'Template'}
            </button>
            <label className="btn btn-acc btn-sm cursor-pointer">
              <i className="fas fa-file-excel" />
              {importing ? (lang === 'ar' ? 'جاري...' : 'Importing...') : (lang === 'ar' ? 'Excel' : 'Excel')}
              <input type="file" accept=".xlsx,.xls,.csv" onChange={handleExcelUpload} disabled={importing} className="hidden" />
            </label>
            <button onClick={handleAddNew} className="btn btn-pri btn-sm">
              <i className="fas fa-plus" />{lang === 'ar' ? 'سؤال جديد' : 'New Question'}
            </button>
          </div>

      {/* Filters */}
      <div className="card p-4 mb-5">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="text-xs text-muted">{lang === 'ar' ? 'الفئة' : 'Category'}</label>
            <input
              className="field-input !py-2"
              placeholder={lang === 'ar' ? 'تصفية بالفئة' : 'Filter by category'}
              value={filter.category}
              onChange={e => setFilter(prev => ({ ...prev, category: e.target.value }))}
            />
          </div>
          <div>
            <label className="text-xs text-muted">{lang === 'ar' ? 'النوع' : 'Type'}</label>
            <select
              className="field-input !py-2"
              value={filter.type}
              onChange={e => setFilter(prev => ({ ...prev, type: e.target.value }))}
            >
              <option value="">{lang === 'ar' ? 'كل الأنواع' : 'All types'}</option>
              {QUESTION_TYPES.map(qt => (
                <option key={qt.id} value={qt.id}>{t('questionType' + qt.id.split('_').map(s => s[0].toUpperCase() + s.slice(1)).join(''))}</option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <button onClick={() => setFilter({ category: '', type: '' })} className="btn btn-ghost w-full">
              <i className="fas fa-times" />{lang === 'ar' ? 'مسح' : 'Clear'}
            </button>
          </div>
        </div>
      </div>

      {/* List */}
      {loading ? (
        <div className="text-center py-16"><i className="fas fa-spinner fa-spin text-pri text-3xl" /></div>
      ) : items.length === 0 ? (
        <div className="card-flat p-10 text-center text-muted">
          <i className="fas fa-book-bookmark text-5xl mb-3 text-surface2" />
          <p className="text-lg">{lang === 'ar' ? 'لا توجد أسئلة في البنك بعد' : 'No questions in your bank yet'}</p>
          <p className="text-sm mt-2">{lang === 'ar' ? 'أضف سؤالاً يدوياً أو استورد من Excel.' : 'Add a question manually or import from Excel.'}</p>
          {/* v102 — توضيح محدّث: بنك المقرر (ملف Drive) في قسم «بنك المقرر (Drive)» أعلى هذه الشاشة */}
          <div className="mt-4 mx-auto max-w-lg rounded-2xl bg-pri-50 border border-pri/20 p-3 text-xs text-dark font-bold">
            <i className="fas fa-circle-info text-pri me-1.5" />
            {lang === 'ar'
              ? 'ملاحظة: هذا «البنك الشخصي» (أسئلة يدوية). أما بنك المقرر المرتبط بـ Google Drive — رفع ملف أو ربط لينك وحذف البنوك والأسئلة — فمن قسم «بنك المقرر (Drive)» أعلى هذه الشاشة، وهو نفس شاشة الأدمن والمالك.'
              : 'Note: this is your personal bank (manual questions). The course bank on Google Drive — file upload, Drive link, bank/question management — lives in the "Course bank (Drive)" section above, the same screen admins and the owner use.'}
          </div>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{lang === 'ar' ? 'النوع' : 'Type'}</th>
                  <th>{lang === 'ar' ? 'السؤال' : 'Question'}</th>
                  <th>{lang === 'ar' ? 'الفئة' : 'Category'}</th>
                  <th>{lang === 'ar' ? 'الدرجة' : 'Points'}</th>
                  <th>{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map(it => (
                  <tr key={it.id}>
                    <td>
                      <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-pri-50 text-pri">{it.type}</span>
                    </td>
                    <td>
                      <p className="font-bold text-dark">{it.text.ar}</p>
                      {it.text.en && <p className="text-xs text-muted" dir="ltr">{it.text.en}</p>}
                    </td>
                    <td className="text-sm text-muted">{it.category || '—'}</td>
                    <td className="font-bold">{it.points}</td>
                    <td>
                      <button onClick={() => handleEdit(it)} className="btn btn-pri btn-sm">
                        <i className="fas fa-pen" />
                      </button>
                      <button onClick={() => handleDelete(it.id)} className="btn btn-danger btn-sm ms-1">
                        <i className="fas fa-trash" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
        </div>
      )}
    </div>
  );
}
