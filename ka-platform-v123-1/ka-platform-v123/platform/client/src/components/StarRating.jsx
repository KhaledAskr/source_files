export default function StarRating({ rating, size='text-sm' }) {
  const stars = [];
  for (let i = 1; i <= 5; i++) {
    if (i <= Math.floor(rating)) stars.push(<i key={i} className={`${size} fas fa-star text-acc`} />);
    else if (i - 0.5 <= rating) stars.push(<i key={i} className={`${size} fas fa-star-half-alt text-acc`} />);
    else stars.push(<i key={i} className={`${size} far fa-star text-gray-200`} />);
  }
  return <span className="flex items-center gap-0.5">{stars}<span className="ms-2 text-muted text-sm font-semibold">{rating?.toFixed(1)}</span></span>;
}