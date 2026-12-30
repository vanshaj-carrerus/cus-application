"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, LogOut, Settings } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { roleLabel } from "@/lib/auth/roles";
import type { Role } from "@/lib/models/enums";

/** `start` holds what is on the left: menu button and search for staff, the logo for candidates. */
export function Topbar({ name, role, start }: { name: string; role: Role; start: React.ReactNode }) {
  const router = useRouter();

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/85 px-4 backdrop-blur-md md:px-6">
      <div className="flex min-w-0 flex-1 items-center gap-2">{start}</div>
      <DropdownMenu>
        <DropdownMenuTrigger className="group flex items-center gap-2 rounded-lg p-1 pr-1.5 text-left transition-colors hover:bg-slate-100 data-[state=open]:bg-slate-100">
          <Avatar name={name} className="size-8" />
          <span className="hidden max-w-44 sm:block">
            <span className="block truncate text-sm font-medium leading-tight">{name}</span>
            <span className="block truncate text-xs leading-tight text-slate-500">{roleLabel(role)}</span>
          </span>
          <span className="sr-only sm:hidden">Account menu</span>
          <ChevronDown className="size-3.5 text-slate-400 transition-transform group-data-[state=open]:rotate-180" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <div className="px-2 py-1.5 sm:hidden">
            <div className="truncate font-medium text-slate-900">{name}</div>
            <div className="text-xs text-slate-500">{roleLabel(role)}</div>
          </div>
          <DropdownMenuSeparator className="sm:hidden" />
          <DropdownMenuItem asChild>
            <Link href={role === "CANDIDATE" ? "/portal/profile" : "/settings"}>
              <Settings /> {role === "CANDIDATE" ? "My profile" : "Settings"}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void handleLogout()}>
            <LogOut /> Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
