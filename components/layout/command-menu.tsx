"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Briefcase, CornerDownLeft, Plus, Search, User, type LucideIcon } from "lucide-react";
import { navItemsFor } from "./nav-items";
import { NAV_ICONS } from "./sidebar";
import { cn } from "@/lib/utils";
import type { Permission, Role } from "@/lib/models/enums";

interface Hit {
  href: string;
  label: string;
  detail?: string;
  icon: LucideIcon;
  group: "Go to" | "Candidates" | "Jobs";
}

const noSubscribe = () => () => {};

/** Search and jump anywhere: pages straight away, candidates and jobs from two letters on. Ctrl+K (⌘K on a Mac) opens it. */
export function CommandMenu({ role, permissions }: { role: Role; permissions: Permission[] }) {
  const [open, setOpen] = useState(false);
  const isMac = useSyncExternalStore(
    noSubscribe,
    () => /Mac|iPhone|iPad/.test(navigator.userAgent),
    () => false
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      e.preventDefault();
      setOpen((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Trigger className="group flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-500 shadow-sm transition-colors hover:border-slate-300 hover:text-slate-700 sm:max-w-80">
        <Search className="size-4 shrink-0 text-slate-400" />
        <span className="truncate">
          Search<span className="hidden sm:inline"> candidates, jobs, pages</span>
        </span>
        <kbd className="ml-auto hidden shrink-0 rounded border border-slate-200 bg-slate-50 px-1.5 font-sans text-[11px] leading-5 text-slate-500 sm:block">{isMac ? "⌘ K" : "Ctrl K"}</kbd>
      </DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-[2px] data-[state=closed]:animate-fade-out data-[state=open]:animate-fade" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-x-4 top-[12vh] z-50 mx-auto flex max-h-[70vh] max-w-xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl focus:outline-none data-[state=closed]:animate-pop-out data-[state=open]:animate-pop"
        >
          <DialogPrimitive.Title className="sr-only">Search</DialogPrimitive.Title>
          <Palette role={role} permissions={permissions} onDone={() => setOpen(false)} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function Palette({ role, permissions, onDone }: { role: Role; permissions: Permission[]; onDone: () => void }) {
  const router = useRouter();
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [found, setFound] = useState<{ q: string; hits: Hit[] }>({ q: "", hits: [] });
  const q = query.trim();

  useEffect(() => {
    if (q.length < 2) return;
    const abort = new AbortController();
    const get = (url: string): Promise<{ candidates?: Array<{ _id: string; name: string; location?: string }>; jobs?: Array<{ _id: string; title: string; company: string }> }> =>
      fetch(url, { signal: abort.signal }).then((r) => (r.ok ? r.json() : {}));
    const timer = setTimeout(async () => {
      const term = encodeURIComponent(q);
      try {
        const [c, j] = await Promise.all([get(`/api/candidates?limit=5&q=${term}`), get(`/api/jobs?limit=5&q=${term}`)]);
        setFound({
          q,
          hits: [
            ...(c.candidates ?? []).map((x) => ({ href: `/candidates/${x._id}`, label: x.name, detail: x.location, icon: User, group: "Candidates" as const })),
            ...(j.jobs ?? []).map((x) => ({ href: `/jobs/${x._id}`, label: x.title, detail: x.company, icon: Briefcase, group: "Jobs" as const })),
          ],
        });
      } catch {
        // Aborted by the next keystroke, or offline: the pages below still work.
      }
    }, 180);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [q]);

  const pages: Hit[] = [
    ...navItemsFor(role, permissions).map((n) => ({ href: n.href, label: n.label, icon: NAV_ICONS[n.icon], group: "Go to" as const })),
    { href: "/candidates/new", label: "Add a candidate", icon: Plus, group: "Go to" as const },
  ].filter((p) => p.label.toLowerCase().includes(q.toLowerCase()));
  const searching = q.length >= 2 && found.q !== q;
  const hits = q.length >= 2 ? [...pages, ...found.hits] : pages;
  const at = Math.min(index, Math.max(0, hits.length - 1));

  function go(hit: Hit | undefined) {
    if (!hit) return;
    onDone();
    router.push(hit.href);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      go(hits[at]);
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && hits.length) {
      e.preventDefault();
      const next = (at + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length;
      setIndex(next);
      listRef.current?.querySelectorAll('[role="option"]')[next]?.scrollIntoView({ block: "nearest" });
    }
  }

  return (
    <>
      <div className="flex items-center gap-3 border-b border-slate-200 px-4">
        <Search className="size-4 shrink-0 text-slate-400" />
        <input
          data-bare
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={hits.length ? `${listId}-${at}` : undefined}
          aria-label="Search candidates, jobs and pages"
          placeholder="Search candidates, jobs, pages"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
          className="h-13 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-slate-400 sm:text-sm"
        />
      </div>
      <div ref={listRef} id={listId} role="listbox" aria-label="Results" className="overflow-y-auto p-2">
        {hits.map((hit, i) => {
          const Icon = hit.icon;
          return (
            <div key={hit.href} role="presentation">
              {hit.group !== hits[i - 1]?.group && <div className="px-2.5 pb-1 pt-2 text-xs text-slate-400">{hit.group}</div>}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === at}
                onMouseMove={() => i !== at && setIndex(i)}
                onClick={() => go(hit)}
                className={cn("flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-sm", i === at ? "bg-brand-50 text-brand-800" : "text-slate-700")}
              >
                <Icon className={cn("size-4 shrink-0", i === at ? "text-brand-600" : "text-slate-400")} />
                <span className="truncate font-medium">{hit.label}</span>
                {hit.detail && <span className="truncate text-slate-500">{hit.detail}</span>}
                {i === at && <CornerDownLeft className="ml-auto size-3.5 shrink-0 text-brand-500" />}
              </div>
            </div>
          );
        })}
        {hits.length === 0 && <p className="px-3 py-8 text-center text-sm text-slate-500">{searching ? "Searching…" : `Nothing matches “${q}”.`}</p>}
      </div>
    </>
  );
}
