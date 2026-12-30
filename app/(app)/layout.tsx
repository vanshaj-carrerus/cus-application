import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { ensurePermissionsLoaded, permissionsForRole } from "@/lib/auth/rbac";
import { CommandMenu } from "@/components/layout/command-menu";
import { MobileNav, Sidebar } from "@/components/layout/sidebar";
import { Topbar } from "@/components/layout/topbar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role === "CANDIDATE") redirect("/portal");
  await ensurePermissionsLoaded();
  const permissions = permissionsForRole(user.role);

  return (
    <div className="flex min-h-screen w-full">
      <Sidebar role={user.role} permissions={permissions} />
      <div className="flex min-h-screen min-w-0 flex-1 flex-col">
        <Topbar
          name={user.name}
          role={user.role}
          start={
            <>
              <MobileNav role={user.role} permissions={permissions} />
              <CommandMenu role={user.role} permissions={permissions} />
            </>
          }
        />
        <main className="flex-1 px-4 py-6 md:px-8 md:py-8">{children}</main>
      </div>
    </div>
  );
}
