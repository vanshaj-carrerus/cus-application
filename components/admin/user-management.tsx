"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleCheck, CircleX, MailPlus, X } from "lucide-react";
import { invitableRoles } from "@/lib/auth/roles";
import type { OrgView } from "@/lib/services/orgService";
import type { UserListResult } from "@/lib/services/userAdminService";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { ShareLinkDialog } from "./dialogs";
import { InviteDialog, type InviteResult } from "./invite-dialog";
import { UsersTab } from "./users-tab";
import { InvitesTab } from "./invites-tab";
import { PermissionsTab } from "./permissions-tab";
import { ActivityTab } from "./activity-tab";
import { OrgTab } from "./org-tab";
import { api, type Me, type Notify, type SharedLink } from "./shared";

type Counts = UserListResult["counts"];

export function UserManagement({ me, mailConfigured }: { me: Me; mailConfigured: boolean }) {
  const [tab, setTab] = useState("users");
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string; id: number } | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [shared, setShared] = useState<SharedLink | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [org, setOrg] = useState<OrgView | null>(null);
  const [orgError, setOrgError] = useState<string | null>(null);
  /** The Users tab's department/team filter; the Departments tab sets it too. */
  const [unit, setUnit] = useState("");
  const canInvite = invitableRoles(me.role).length > 0;

  const notify: Notify = useCallback((n) => setNotice({ ...n, id: Date.now() }), []);
  const changed = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    api<UserListResult>("/api/users?limit=1").then(
      (d) => !cancelled && setCounts(d.counts),
      () => {}
    );
    api<OrgView>("/api/org").then(
      (o) => !cancelled && setOrg(o),
      (err: Error) => !cancelled && setOrgError(err.message)
    );
    return () => {
      cancelled = true;
    };
  }, [version]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), notice.tone === "error" ? 9000 : 5000);
    return () => clearTimeout(t);
  }, [notice]);

  function onInvited(r: InviteResult) {
    setInviteOpen(false);
    if (r.link) setShared({ title: `Invite link for ${r.invite.email}`, email: r.invite.email, link: r.link, emailError: r.emailError, validFor: "7 days" });
    else notify({ tone: "success", text: `Invite sent to ${r.invite.email}.` });
    changed();
  }

  const staffActive = counts ? counts.activeByRole.SUPER_ADMIN + counts.activeByRole.ADMIN + counts.activeByRole.RECRUITER + counts.activeByRole.HIRING_MANAGER : null;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Users &amp; roles</h1>
          <p className="text-sm text-slate-500">Invite people, place them in departments and teams, and control what each role can do.</p>
        </div>
        <div className="flex items-center gap-3">
          <span
            className={cn("inline-flex items-center gap-1.5 text-xs", mailConfigured ? "text-emerald-700" : "text-amber-700")}
            title={mailConfigured ? "Invites and reset links go out by email." : "Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and SMTP_FROM on the server to send email."}
          >
            <span className={cn("h-1.5 w-1.5 rounded-full", mailConfigured ? "bg-emerald-500" : "bg-amber-500")} />
            {mailConfigured ? "Email is on" : "Email is off: you share invite links yourself"}
          </span>
          {canInvite && (
            <Button onClick={() => setInviteOpen(true)}>
              <MailPlus /> Invite someone
            </Button>
          )}
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Active users" value={counts?.active} />
        <Stat label="Staff" value={staffActive} />
        <Stat label="Candidates with a login" value={counts?.activeByRole.CANDIDATE} />
        <Stat label="Open invites" value={counts?.pendingInvites} />
        <Stat label="Deactivated" value={counts?.deactivated} />
      </div>

      {notice && (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            "flex items-start gap-2 rounded-lg border px-3 py-2 text-sm",
            notice.tone === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-700"
          )}
        >
          {notice.tone === "success" ? <CircleCheck className="mt-0.5 h-4 w-4 shrink-0" /> : <CircleX className="mt-0.5 h-4 w-4 shrink-0" />}
          <span className="flex-1">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="rounded p-0.5 opacity-70 hover:opacity-100" aria-label="Dismiss">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="users">Users</TabsTrigger>
          <TabsTrigger value="invites">
            Invites
            {!!counts?.pendingInvites && <span className="rounded-full bg-slate-900 px-1.5 text-[10px] font-semibold leading-4 text-white">{counts.pendingInvites}</span>}
          </TabsTrigger>
          <TabsTrigger value="org">Departments &amp; teams</TabsTrigger>
          <TabsTrigger value="permissions">Roles &amp; permissions</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>
        <TabsContent value="users" className="mt-4">
          <UsersTab org={org} unit={unitExists(org, unit) ? unit : ""} onUnitChange={setUnit} me={me} version={version} mailConfigured={mailConfigured} onChanged={changed} notify={notify} showLink={setShared} />
        </TabsContent>
        <TabsContent value="invites" className="mt-4">
          <InvitesTab me={me} version={version} mailConfigured={mailConfigured} onChanged={changed} notify={notify} showLink={setShared} onInvite={() => setInviteOpen(true)} />
        </TabsContent>
        <TabsContent value="org" className="mt-4">
          <OrgTab
            org={org}
            error={orgError}
            onChanged={changed}
            notify={notify}
            onShowPeople={(u) => {
              setUnit(u);
              setTab("users");
            }}
          />
        </TabsContent>
        <TabsContent value="permissions" className="mt-4">
          <PermissionsTab onChanged={changed} notify={notify} />
        </TabsContent>
        <TabsContent value="activity" className="mt-4">
          <ActivityTab version={version} />
        </TabsContent>
      </Tabs>

      <InviteDialog org={org} open={inviteOpen} onOpenChange={setInviteOpen} me={me} mailConfigured={mailConfigured} onInvited={onInvited} />
      <ShareLinkDialog shared={shared} onClose={() => setShared(null)} />
    </div>
  );
}

/** False once a filtered department or team has been deleted, so the filter falls back to everyone. */
function unitExists(org: OrgView | null, unit: string) {
  if (!org || unit === "none") return true;
  return org.departments.some((d) => `department:${d.id}` === unit || d.teams.some((t) => `team:${t.id}` === unit));
}

function Stat({ label, value }: { label: string; value: number | null | undefined }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
      <div className="text-xl font-semibold tabular-nums text-slate-900">{value ?? "–"}</div>
      <div className="text-xs text-slate-500">{label}</div>
    </div>
  );
}
