import { getCurrentUser } from "@/lib/auth/current-user";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Page, PageHeader } from "@/components/ui/page";
import { roleLabel } from "@/lib/auth/roles";

export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  return (
    <Page width="narrow">
      <PageHeader title="Settings" />

      <Card>
        <CardHeader>
          <CardTitle>Profile</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <div className="text-xs text-slate-500">Name</div>
            <div className="text-slate-900">{user.name}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Email</div>
            <div className="text-slate-900">{user.email}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Role</div>
            <div className="text-slate-900">{roleLabel(user.role)}</div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Notification preferences</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-slate-500">
          Notification preferences (email digest frequency, in-app alert types) are configured by an admin under Admin → System settings.
        </CardContent>
      </Card>
    </Page>
  );
}
