import { cn } from "@/lib/utils";

/** A 0-100 score as a ring that draws itself: brand from 85, softer below, grey under 60. The number is always readable, so colour is never the only cue. */
export function ScoreRing({ score, size = 44, label = "match", className }: { score: number; size?: number; label?: string; className?: string }) {
  const value = Math.max(0, Math.min(100, Math.round(score)));
  const color = value >= 85 ? "text-brand-600" : value >= 60 ? "text-brand-400" : "text-slate-400";
  return (
    <div role="img" aria-label={`${value} out of 100, ${label}`} title={`${value}/100 ${label}`} className={cn("relative grid shrink-0 place-items-center", className)} style={{ width: size, height: size }}>
      <svg viewBox="0 0 36 36" className={cn("absolute inset-0 -rotate-90", color)} aria-hidden>
        <circle cx="18" cy="18" r="15.5" fill="none" strokeWidth="3" className="stroke-slate-100" />
        {value > 0 && (
          <circle
            cx="18"
            cy="18"
            r="15.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray="100 100"
            strokeDashoffset={100 - value}
            style={{ animation: "ring 900ms var(--ease-out) 150ms backwards" }}
          />
        )}
      </svg>
      <span className="font-semibold tabular-nums text-slate-900" style={{ fontSize: size * 0.29 }}>
        {value}
      </span>
    </div>
  );
}
