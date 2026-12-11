export default function StatCard({ icon, color, bgColor, label, value, delay=0, accent }) {
  return (
    <div className="stat-box anim-fade" style={{animationDelay:delay+'ms'}}>
      {accent && <div className="absolute top-0 left-0 right-0 h-1 rounded-t-[20px]" style={{background:`linear-gradient(90deg, ${color}, ${accent})`}} />}
      <div className="flex items-center justify-between">
        <div>
          <p className="text-muted text-sm font-semibold mb-2">{label}</p>
          <p className="text-4xl font-black text-dark leading-none">{value}</p>
        </div>
        <div className="stat-icon-box" style={{background:bgColor, color}}><i className={icon} /></div>
      </div>
    </div>
  );
}