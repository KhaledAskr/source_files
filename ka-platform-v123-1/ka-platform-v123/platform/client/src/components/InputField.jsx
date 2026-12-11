export default function InputField({ label, value, onChange, type='text', required=false, placeholder='' }) {
  return (
    <div className="field-group">
      <label className="field-label">{label} {required && <span className="text-rose2">*</span>}</label>
      <input type={type} value={value||''} onChange={e => onChange(e.target.value)} required={required} placeholder={placeholder} className="field-input" />
    </div>
  );
}