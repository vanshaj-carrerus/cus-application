import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { ensurePermissionsLoaded, permissionsForRole } from "@/lib/auth/rbac";
import { Sidebar } from "@/components/layout/sidebar";
import { Topbar } from "@/components/layout/topbar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role === "CANDIDATE") redirect("/portal");
  await ensurePermissionsLoaded();

  return (
    <div className="flex min-h-screen w-full">
      <Sidebar role={user.role} permissions={permissionsForRole(user.role)} />
      <div className="flex min-h-screen flex-1 flex-col">
        <Topbar name={user.name} role={user.role} />
        <main className="flex-1 overflow-y-auto p-4 md:p-6">{children}</main>
      </div>
    </div>
  );
}
