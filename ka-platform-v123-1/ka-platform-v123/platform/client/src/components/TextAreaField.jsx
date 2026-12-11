export default function TextAreaField({ label, value, onChange }) {
  return (
    <div className="field-group">
      <label className="field-label">{label}</label>
      <textarea value={value||''} onChange={e => onChange(e.target.value)} rows="3" className="field-input resize-none" />
    </div>
  );
}