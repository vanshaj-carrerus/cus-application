import { cn } from "@/lib/utils";

export function initialsOf(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase())
      .join("") || "?"
  );
}

/** Initials on a quiet tint. The tint follows the name, so the same person always looks the same. */
const TINTS = ["bg-brand-100 text-brand-800", "bg-slate-200 text-slate-700", "bg-[#e3ecdf] text-[#3c5530]", "bg-[#f8e6cf] text-[#74481a]", "bg-[#e6e3ef] text-[#4b4369]"];

export function Avatar({ name, muted, className }: { name: string; muted?: boolean; className?: string }) {
  const tint = TINTS[[...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % TINTS.length];
  return (
    <span aria-hidden className={cn("flex size-9 shrink-0 select-none items-center justify-center rounded-full text-xs font-semibold", muted ? "bg-slate-100 text-slate-400" : tint, className)}>
      {initialsOf(name)}
    </span>
  );
}
