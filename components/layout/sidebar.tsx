"use client";

import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  LayoutDashboard,
  Briefcase,
  Users,
  FileText,
  FileStack,
  BarChart3,
  Bot,
  ListChecks,
  Menu,
  UserCog,
  ShieldCheck,
  Settings,
  Plug,
  X,
  type LucideIcon,
} from "lucide-react";
import { NAV_GROUPS, activeHref, navItemsFor, type NavItem } from "./nav-items";
import { Logo } from "./logo";
import { cn } from "@/lib/utils";
import type { Permission, Role } from "@/lib/models/enums";

export const NAV_ICONS: Record<string, LucideIcon> = {
  LayoutDashboard,
  Briefcase,
  Users,
  FileText,
  FileStack,
  BarChart3,
  Bot,
  ListChecks,
  UserCog,
  ShieldCheck,
  Settings,
  Plug,
};

export function Sidebar({ role, permissions }: { role: Role; permissions: Permission[] }) {
  return (
    <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-slate-200 md:flex">
      <Link href="/dashboard" className="mx-3 mt-4 flex h-9 w-fit items-center px-2" aria-label="RecruitAI, Command Center">
        <Logo />
      </Link>
      <NavList items={navItemsFor(role, permissions)} />
    </aside>
  );
}

/** The same navigation on a phone: a menu button that slides it in from the left. */
export function MobileNav({ role, permissions }: { role: Role; permissions: Permission[] }) {
  const [open, setOpen] = useState(false);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Trigger className="-ml-2 rounded-md p-2 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 md:hidden" aria-label="Open menu">
        <Menu className="size-5" />
      </DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-[2px] data-[state=closed]:animate-fade-out data-[state=open]:animate-fade md:hidden" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col bg-slate-50 shadow-xl focus:outline-none data-[state=closed]:animate-slide-out data-[state=open]:animate-slide-in md:hidden"
        >
          <div className="flex h-14 items-center justify-between pl-5 pr-3">
            <DialogPrimitive.Title asChild>
              <span>
                <Logo />
              </span>
            </DialogPrimitive.Title>
            <DialogPrimitive.Close className="rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900" aria-label="Close menu">
              <X className="size-5" />
            </DialogPrimitive.Close>
          </div>
          <NavList items={navItemsFor(role, permissions)} onNavigate={() => setOpen(false)} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function NavList({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const active = activeHref(items, usePathname());
  const navRef = useRef<HTMLElement>(null);
  const markerRef = useRef<HTMLSpanElement>(null);

  // One white marker slides to the current page instead of each item switching its own background.
  useLayoutEffect(() => {
    const marker = markerRef.current;
    const link = navRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!marker) return;
    marker.style.opacity = link ? "1" : "0";
    if (link) marker.style.transform = `translateY(${link.offsetTop}px)`;
  }, [active, items.length]);

  return (
    <nav ref={navRef} aria-label="Main" className="relative flex-1 overflow-y-auto px-3 pb-4 pt-3">
      <span ref={markerRef} aria-hidden className="absolute inset-x-3 top-0 h-9 rounded-lg border border-slate-200 bg-white opacity-0 shadow-sm transition-transform duration-300 ease-out" />
      {NAV_GROUPS.map((group) => {
        const inGroup = items.filter((i) => i.group === group);
        if (inGroup.length === 0) return null;
        return (
          <div key={group} className="mb-4 last:mb-0">
            <div className="px-3 pb-1.5 text-xs text-slate-400">{group}</div>
            <ul className="flex flex-col gap-0.5">
              {inGroup.map((item) => {
                const Icon = NAV_ICONS[item.icon];
                const current = item.href === active;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={current ? "page" : undefined}
                      className={cn(
                        "group/nav flex h-9 items-center gap-2.5 rounded-lg px-3 text-sm font-medium transition-colors",
                        // Positioned only for stacking; offsetTop must stay relative to the nav.
                        "[&>*]:relative",
                        current ? "text-slate-900" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                      )}
                    >
                      <Icon className={cn("size-4 transition-colors", current ? "text-brand-600" : "text-slate-400 group-hover/nav:text-slate-600")} />
                      <span>{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
