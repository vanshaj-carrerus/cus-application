import * as React from "react";
import Link from "next/link";
import { ArrowLeft, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** The page column. Sections arrive one after another. */
export function Page({ width = "wide", className, ...props }: React.HTMLAttributes<HTMLDivElement> & { width?: "wide" | "medium" | "narrow" }) {
  return <div className={cn("stagger mx-auto flex w-full flex-col gap-5", { wide: "max-w-6xl", medium: "max-w-4xl", narrow: "max-w-2xl" }[width], className)} {...props} />;
}

/** Title, one line of context, and the page's actions on the right (below on a phone). */
export function PageHeader({ title, description, back, actions }: { title: React.ReactNode; description?: React.ReactNode; back?: { href: string; label: string }; actions?: React.ReactNode }) {
  return (
    <header className="flex flex-col gap-2">
      {back && (
        <Link href={back.href} className="group inline-flex w-fit items-center gap-1.5 text-sm text-slate-500 transition-colors hover:text-slate-900">
          <ArrowLeft className="size-3.5 transition-transform group-hover:-translate-x-0.5" />
          {back.label}
        </Link>
      )}
      <div className="flex flex-col justify-between gap-x-6 gap-y-3 md:flex-row md:items-start">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-slate-900 sm:text-[1.75rem] sm:leading-9">{title}</h1>
          {description && <p className="mt-1 max-w-2xl text-pretty text-sm text-slate-500">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}

/** What a list says when it has nothing to show, and what to do about it. */
export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-slate-300 bg-white/60 px-6 py-14 text-center">
      <Icon className="mb-3 size-6 text-brand-500" strokeWidth={1.75} aria-hidden />
      <p className="font-medium text-slate-900">{title}</p>
      {children && <p className="mt-1 max-w-md text-pretty text-sm text-slate-500">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Numbers side by side in one card, split by hairlines. Cells with an href are links. */
export function StatStrip({ items, className }: { items: Array<{ label: string; value: React.ReactNode; href?: string }>; className?: string }) {
  return (
    <div className={cn("grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200 shadow-sm sm:grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))]", className)}>
      {items.map((s) => {
        const body = (
          <>
            <span className="font-display text-2xl font-semibold leading-none tracking-tight text-slate-900">{s.value}</span>
            <span className="text-xs text-slate-500">{s.label}</span>
          </>
        );
        const cell = "flex flex-col gap-2 bg-white px-5 py-4 last:odd:col-span-2 sm:last:odd:col-span-1";
        return s.href ? (
          <Link key={s.label} href={s.href} className={cn(cell, "transition-colors hover:bg-brand-50 focus-visible:-outline-offset-2")}>
            {body}
          </Link>
        ) : (
          <div key={s.label} className={cell}>
            {body}
          </div>
        );
      })}
    </div>
  );
}

/** One card holding a list of rows split by hairlines. */
export function RowList({ className, ...props }: React.HTMLAttributes<HTMLUListElement>) {
  return <ul className={cn("stagger divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm", className)} {...props} />;
}

/** A row whose <RowLink> covers all of it; put other controls in it with `relative z-10` so they stay clickable. */
export function Row({ className, ...props }: React.LiHTMLAttributes<HTMLLIElement>) {
  return <li className={cn("group relative flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-slate-50 sm:px-5", className)} {...props} />;
}

export function RowLink({ className, ...props }: React.ComponentProps<typeof Link>) {
  return (
    <Link
      className={cn(
        "font-medium text-slate-900 transition-colors after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-brand-500 group-hover:text-brand-700",
        className
      )}
      {...props}
    />
  );
}
