"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { activeHref } from "./nav-items";

const ITEMS = [
  { href: "/portal", label: "Overview" },
  { href: "/portal/apply-queue", label: "Apply queue" },
  { href: "/portal/agent", label: "Auto-apply agent" },
  { href: "/portal/applications", label: "My applications" },
  { href: "/portal/portals", label: "My portals" },
  { href: "/portal/profile", label: "My profile" },
];

export function PortalNav() {
  const active = activeHref(ITEMS, usePathname());
  return (
    <nav aria-label="Main" className="relative overflow-x-auto border-b border-slate-200 px-2 [scrollbar-width:none] md:px-4">
      <ul className="flex gap-1 text-sm font-medium">
        {ITEMS.map((item) => {
          const current = item.href === active;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "relative block whitespace-nowrap px-3 py-3 transition-colors after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-brand-600 after:transition-transform after:duration-300 after:ease-out focus-visible:-outline-offset-2",
                  current ? "text-slate-900 after:scale-x-100" : "text-slate-500 after:scale-x-0 hover:text-slate-900"
                )}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
