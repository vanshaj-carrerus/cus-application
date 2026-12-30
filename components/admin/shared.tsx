"use client";

import { format, formatDistanceToNowStrict } from "date-fns";
import type { Role } from "@/lib/models/enums";
import { roleLabel } from "@/lib/auth/roles";
import { cn } from "@/lib/utils";

export interface Me {
  id: string;
  name: string;
  role: Role;
}

export type Notify = (notice: { tone: "success" | "error"; text: string }) => void;

export interface SharedLink {
  title: string;
  email: string;
  link: string;
  /** Why no email went out, when one was asked for. */
  emailError?: string;
  validFor: string;
}

/** Calls one of the app's JSON APIs and returns the body, or throws with the server's own error message. */
export async function api<T>(url: string, opts: { method?: string; json?: unknown } = {}): Promise<T> {
  const res = await fetch(url, {
    method: opts.method ?? (opts.json === undefined ? "GET" : "POST"),
    headers: opts.json === undefined ? undefined : { "Content-Type": "application/json" },
    body: opts.json === undefined ? undefined : JSON.stringify(opts.json),
    cache: "no-store",
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (res.status === 401) {
    // This session was ended (signed out elsewhere, deactivated): go to the sign-in page rather than show broken screens.
    // A full page load on purpose, so nothing from the ended session stays in memory.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
  }
  if (!res.ok) throw new Error(data.error ?? `Something went wrong (${res.status}).`);
  return data as T;
}

export { useDebounced } from "@/components/ui/use-debounced";

const ROLE_STYLES: Record<Role, string> = {
  SUPER_ADMIN: "bg-brand-700 text-white border-transparent",
  ADMIN: "bg-brand-50 text-brand-700 border-brand-200",
  RECRUITER: "bg-emerald-50 text-emerald-700 border-emerald-200",
  HIRING_MANAGER: "bg-violet-50 text-violet-700 border-violet-200",
  CANDIDATE: "bg-slate-100 text-slate-700 border-slate-200",
};

export function RoleBadge({ role, className }: { role: Role; className?: string }) {
  return (
    <span className={cn("inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium", ROLE_STYLES[role], className)}>
      {roleLabel(role)}
    </span>
  );
}

export { Avatar as Initials } from "@/components/ui/avatar";

/** "3 hours ago", with the exact time on hover. */
export function When({ at, empty = "Never", prefix }: { at: string | null | undefined; empty?: string; prefix?: string }) {
  if (!at) return <span className="text-slate-400">{empty}</span>;
  const date = new Date(at);
  return (
    <time dateTime={at} title={format(date, "PPpp")}>
      {prefix}
      {formatDistanceToNowStrict(date, { addSuffix: true })}
    </time>
  );
}

export const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

export function ErrorLine({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
      {text}
    </p>
  );
}

export function FieldLabel({ htmlFor, children, hint }: { htmlFor: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="mb-1 flex items-baseline justify-between gap-2 text-xs font-medium text-slate-600">
      <span>{children}</span>
      {hint && <span className="font-normal text-slate-400">{hint}</span>}
    </label>
  );
}
