import { cn } from "@/lib/utils";

/** An open ring closed by a dot: a candidate meeting the right job. The score rings in the app repeat the shape. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 28" className={cn("size-7", className)} aria-hidden>
      <path d="M22.9 13.6A9.2 9.2 0 1 1 14.6 5.2" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
      <circle cx="21.8" cy="6.6" r="3.2" className="fill-spark-400" />
    </svg>
  );
}

export function Logo({ className, inverted }: { className?: string; inverted?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark className={inverted ? "text-white" : "text-brand-600"} />
      <span className={cn("font-display text-lg font-semibold tracking-tight", inverted ? "text-white" : "text-slate-900")}>RecruitAI</span>
    </span>
  );
}
