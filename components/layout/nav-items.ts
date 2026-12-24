import type { Permission, Role } from "@/lib/models/enums";

export interface NavItem {
  href: string;
  label: string;
  icon: string; // lucide icon name, resolved in sidebar.tsx
  roles?: Role[]; // omit = all roles
  /** Shown only to roles that hold this permission (admins can change who does in Users & roles). */
  permission?: Permission;
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Command Center", icon: "LayoutDashboard" },
  { href: "/jobs", label: "Jobs", icon: "Briefcase" },
  { href: "/candidates", label: "Candidates", icon: "Users" },
  { href: "/applications", label: "Applications", icon: "FileText" },
  { href: "/resumes", label: "Resumes", icon: "FileStack" },
  { href: "/analytics", label: "Analytics", icon: "BarChart3" },
  { href: "/apply-queue", label: "Apply queue", icon: "Bot" },
  { href: "/agent", label: "Auto-apply agent", icon: "Bot" },
  { href: "/portals", label: "Portals", icon: "Plug", roles: ["SUPER_ADMIN", "ADMIN", "RECRUITER"] },
  { href: "/admin/users", label: "Users & roles", icon: "UserCog", permission: "users:manage" },
  { href: "/admin", label: "Admin", icon: "ShieldCheck", permission: "admin:manage" },
  { href: "/settings", label: "Settings", icon: "Settings" },
];
