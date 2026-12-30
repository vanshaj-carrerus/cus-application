import type { Permission, Role } from "@/lib/models/enums";

export const NAV_GROUPS = ["Overview", "Talent", "Applying", "Workspace"] as const;

export interface NavItem {
  href: string;
  label: string;
  icon: string; // lucide icon name, resolved in sidebar.tsx
  group: (typeof NAV_GROUPS)[number];
  roles?: Role[]; // omit = all roles
  /** Shown only to roles that hold this permission (admins can change who does in Users & roles). */
  permission?: Permission;
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Command Center", icon: "LayoutDashboard", group: "Overview" },
  { href: "/analytics", label: "Analytics", icon: "BarChart3", group: "Overview" },
  { href: "/candidates", label: "Candidates", icon: "Users", group: "Talent" },
  { href: "/jobs", label: "Jobs", icon: "Briefcase", group: "Talent" },
  { href: "/applications", label: "Applications", icon: "FileText", group: "Talent" },
  { href: "/resumes", label: "Resumes", icon: "FileStack", group: "Talent" },
  { href: "/apply-queue", label: "Apply queue", icon: "ListChecks", group: "Applying" },
  { href: "/agent", label: "Auto-apply agent", icon: "Bot", group: "Applying" },
  { href: "/portals", label: "Portals", icon: "Plug", group: "Applying", roles: ["SUPER_ADMIN", "ADMIN", "RECRUITER"] },
  { href: "/admin/users", label: "Users & roles", icon: "UserCog", group: "Workspace", permission: "users:manage" },
  { href: "/admin", label: "Admin", icon: "ShieldCheck", group: "Workspace", permission: "admin:manage" },
  { href: "/settings", label: "Settings", icon: "Settings", group: "Workspace" },
];

export function navItemsFor(role: Role, permissions: Permission[]) {
  return NAV_ITEMS.filter((item) => (!item.roles || item.roles.includes(role)) && (!item.permission || permissions.includes(item.permission)));
}

/** The most specific match wins, so /admin/users lights up "Users & roles" and not "Admin" as well. */
export function activeHref(items: Array<{ href: string }>, pathname: string) {
  return items.filter((item) => pathname === item.href || pathname.startsWith(item.href + "/")).sort((a, b) => b.href.length - a.href.length)[0]?.href;
}
