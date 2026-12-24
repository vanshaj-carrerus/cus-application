import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ShieldOff } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { ensurePermissionsLoaded, hasPermission } from "@/lib/auth/rbac";
import { isMailConfigured } from "@/lib/email/mailer";
import { UserManagement } from "@/components/admin/user-management";

export const metadata: Metadata = { title: "Users & roles" };

export default async function UsersAndRolesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/admin/users");
  await ensurePermissionsLoaded();

  if (!hasPermission(user.role, "users:manage")) {
    return (
      <div className="mx-auto mt-16 flex max-w-md flex-col items-center gap-3 text-center">
        <ShieldOff className="h-8 w-8 text-slate-400" />
        <h1 className="text-lg font-semibold text-slate-900">You can&apos;t manage users</h1>
        <p className="text-sm text-slate-500">Your role doesn&apos;t include the Manage users permission. Ask a super admin if you need it.</p>
        <Link href="/dashboard" className="text-sm font-medium text-slate-900 underline underline-offset-4">
          Back to the dashboard
        </Link>
      </div>
    );
  }

  return <UserManagement me={{ id: user.sub, name: user.name, role: user.role }} mailConfigured={isMailConfigured()} />;
}
