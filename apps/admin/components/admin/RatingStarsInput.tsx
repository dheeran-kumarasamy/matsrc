"use client";

type RatingStarsInputProps = {
  id: string;
  label: string;
  description?: string;
  value: number;
  onChange: (next: number) => void;
  disabled?: boolean;
};

export function RatingStarsInput({
  id,
  label,
  description,
  value,
  onChange,
  disabled = false,
}: RatingStarsInputProps) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-semibold text-slate-800">
          {label}
        </label>
        <span className="text-xs font-bold text-amber-600">{value}/5</span>
      </div>
      {description ? <p className="text-[11px] text-slate-500">{description}</p> : null}
      <div id={id} className="flex items-center gap-1" role="radiogroup" aria-label={label}>
        {[1, 2, 3, 4, 5].map((star) => {
          const active = star <= value;
          return (
            <button
              key={star}
              type="button"
              disabled={disabled}
              role="radio"
              aria-checked={value === star}
              aria-label={`${star} star${star === 1 ? "" : "s"}`}
              onClick={() => onChange(star)}
              className={`rounded-md border px-2 py-1 text-xs font-bold transition ${
                active
                  ? "border-amber-300 bg-amber-50 text-amber-600"
                  : "border-slate-200 bg-white text-slate-400 hover:border-slate-300 hover:text-slate-600"
              } disabled:opacity-50`}
            >
              ★ {star}
            </button>
          );
        })}
      </div>
    </div>
  );
}
