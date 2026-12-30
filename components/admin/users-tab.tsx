"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, KeyRound, LogOut, MoreHorizontal, Pencil, Search, Trash2, UserCheck, UserX } from "lucide-react";
import { ROLES } from "@/lib/models/enums";
import { outranks, roleLabel } from "@/lib/auth/roles";
import type { OrgView } from "@/lib/services/orgService";
import type { UserListResult, UserRow } from "@/lib/services/userAdminService";
import type { DeliveryResult } from "@/lib/services/inviteService";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "./dialogs";
import { EditUserDialog } from "./edit-user-dialog";
import { ErrorLine, Initials, RoleBadge, When, api, plural, useDebounced, type Me, type Notify, type SharedLink } from "./shared";

type Pending = { kind: "deactivate" | "delete" | "signout" | "reset"; user: UserRow };

interface Reasons {
  edit: string | null;
  reset: string | null;
  signOut: string | null;
  deactivate: string | null;
  reactivate: string | null;
  remove: string | null;
}

/** Why each action is unavailable for this row (null = available). The server applies the same rules. */
function reasonsFor(me: Me, user: UserRow, activeSuperAdmins: number): Reasons {
  const self = user.id === me.id;
  const rank = outranks(me.role, user.role) ? null : `Only people ranked above ${roleLabel(user.role)} can do this.`;
  const lastSuper = user.role === "SUPER_ADMIN" && user.isActive && activeSuperAdmins <= 1 ? "They're the last active super admin." : null;
  return {
    edit: self ? null : rank,
    reset: self ? "Use your own sign-in to change your password." : rank ?? (user.isActive ? null : "Reactivate them first."),
    signOut: self ? "That would sign you out." : rank,
    deactivate: self ? "You can't deactivate yourself." : rank ?? lastSuper,
    reactivate: self ? null : rank,
    remove: self ? "You can't delete yourself." : rank ?? lastSuper,
  };
}

export function UsersTab(props: {
  org: OrgView | null;
  /** "department:<id>", "team:<id>", "none" or "" for everyone. */
  unit: string;
  onUnitChange: (unit: string) => void;
  me: Me;
  version: number;
  mailConfigured: boolean;
  onChanged: () => void;
  notify: Notify;
  showLink: (link: SharedLink) => void;
}) {
  const { org, unit, onUnitChange, me, version, mailConfigured, onChanged, notify, showLink } = props;
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 300);
  const [role, setRole] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [resetDelivery, setResetDelivery] = useState<"email" | "link">(mailConfigured ? "email" : "link");

  const query = new URLSearchParams({ page: String(page), limit: "25", ...(q && { q }), ...(role && { role }), ...(status && { status }), ...(unit && { unit }) }).toString();
  const key = `${query}#${version}`;
  const [result, setResult] = useState<{ key: string; data?: UserListResult; error?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<UserListResult>(`/api/users?${query}`).then(
      (data) => !cancelled && setResult({ key, data }),
      (err: Error) => !cancelled && setResult({ key, error: err.message })
    );
    return () => {
      cancelled = true;
    };
  }, [key, query]);

  const loading = result?.key !== key;
  const data = result?.data;
  const activeSuperAdmins = data?.counts.activeByRole.SUPER_ADMIN ?? 0;

  async function reactivate(user: UserRow) {
    try {
      await api(`/api/users/${user.id}`, { method: "PATCH", json: { isActive: true } });
      notify({ tone: "success", text: `${user.name} can sign in again.` });
      onChanged();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Couldn't reactivate." });
    }
  }

  async function runPending(p: Pending) {
    const { user } = p;
    if (p.kind === "deactivate") {
      await api(`/api/users/${user.id}`, { method: "PATCH", json: { isActive: false } });
      notify({ tone: "success", text: `${user.name} is deactivated and was signed out everywhere.` });
    } else if (p.kind === "delete") {
      await api(`/api/users/${user.id}`, { method: "DELETE" });
      notify({ tone: "success", text: `${user.name} was deleted.` });
      if (data && data.users.length === 1 && page > 1) setPage(page - 1);
    } else if (p.kind === "signout") {
      const r = await api<{ extensionsDisconnected: number }>(`/api/users/${user.id}/sessions`, { method: "DELETE" });
      notify({ tone: "success", text: `${user.name} was signed out everywhere${r.extensionsDisconnected ? ` and ${plural(r.extensionsDisconnected, "extension")} disconnected` : ""}.` });
    } else {
      const r = await api<DeliveryResult>(`/api/users/${user.id}/password-reset`, { json: { delivery: resetDelivery } });
      if (r.link) showLink({ title: `Password reset link for ${user.name}`, email: user.email, link: r.link, emailError: r.emailError, validFor: "24 hours" });
      else notify({ tone: "success", text: `Sent a password reset link to ${user.email}.` });
    }
    onChanged();
  }

  const setFilter = (fn: () => void) => {
    fn();
    setPage(1);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <Input aria-label="Search users" placeholder="Search by name or email" className="pl-8" value={search} onChange={(e) => setFilter(() => setSearch(e.target.value))} />
        </div>
        <NativeSelect aria-label="Filter by role" value={role} onChange={(e) => setFilter(() => setRole(e.target.value))}>
          <option value="">All roles</option>
          <option value="STAFF">Staff only</option>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {roleLabel(r)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect aria-label="Filter by status" value={status} onChange={(e) => setFilter(() => setStatus(e.target.value))}>
          <option value="">Active and deactivated</option>
          <option value="active">Active</option>
          <option value="deactivated">Deactivated</option>
        </NativeSelect>
        {!!org?.departments.length && (
          <NativeSelect aria-label="Filter by department or team" value={unit} onChange={(e) => setFilter(() => onUnitChange(e.target.value))}>
            <option value="">All departments</option>
            {org.departments.flatMap((d) => [
              ...(d.whole ? [<option key={d.id} value={`department:${d.id}`}>{d.name}</option>] : []),
              ...d.teams.map((t) => <option key={t.id} value={`team:${t.id}`}>{`${d.name} › ${t.name}`}</option>),
            ])}
            {org.canEdit && <option value="none">Staff without a department</option>}
          </NativeSelect>
        )}
      </div>

      {result?.error && result.key === key && <ErrorLine text={result.error} />}

      <div className="relative overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full min-w-225 text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-500">
              <th className="px-4 py-2.5 font-medium">User</th>
              <th className="px-3 py-2.5 font-medium">Role</th>
              <th className="px-3 py-2.5 font-medium">Departments &amp; teams</th>
              <th className="px-3 py-2.5 font-medium">Status</th>
              <th className="px-3 py-2.5 font-medium">Last sign-in</th>
              <th className="px-3 py-2.5 font-medium">Added</th>
              <th className="w-12 px-3 py-2.5">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {loading && !data
              ? Array.from({ length: 5 }, (_, i) => (
                  <tr key={i} className="border-b border-slate-100 last:border-0">
                    <td className="px-4 py-3" colSpan={7}>
                      <Skeleton className="h-8 w-full" />
                    </td>
                  </tr>
                ))
              : data?.users.map((u) => (
                  <UserRowView
                    key={u.id}
                    user={u}
                    me={me}
                    reasons={reasonsFor(me, u, activeSuperAdmins)}
                    dim={loading}
                    onEdit={() => setEditing(u)}
                    onReactivate={() => reactivate(u)}
                    onAsk={(kind) => {
                      if (kind === "reset") setResetDelivery(mailConfigured ? "email" : "link");
                      setPending({ kind, user: u });
                    }}
                  />
                ))}
            {!loading && data?.users.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">
                  {q || role || status || unit ? "No users match these filters." : "No users yet."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {data && data.total > 0 && (
        <div className="flex items-center justify-between text-xs text-slate-500">
          <span>
            {(data.page - 1) * data.limit + 1}–{Math.min(data.page * data.limit, data.total)} of {data.total}
          </span>
          {data.pages > 1 && (
            <div className="flex items-center gap-1">
              <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>
                <ChevronLeft /> Previous
              </Button>
              <span className="px-2">
                Page {data.page} of {data.pages}
              </span>
              <Button variant="outline" size="sm" disabled={page >= data.pages || loading} onClick={() => setPage(page + 1)}>
                Next <ChevronRight />
              </Button>
            </div>
          )}
        </div>
      )}

      <EditUserDialog
        org={org}
        user={editing}
        me={me}
        lastSuperAdmin={!!editing && editing.role === "SUPER_ADMIN" && editing.isActive && activeSuperAdmins <= 1}
        onClose={() => setEditing(null)}
        onSaved={(_saved, message) => {
          setEditing(null);
          notify({ tone: "success", text: message });
          onChanged();
        }}
      />

      <ConfirmDialog
        open={!!pending}
        onOpenChange={(open) => !open && setPending(null)}
        title={pending ? confirmTitle(pending) : ""}
        description={pending ? confirmText(pending) : null}
        confirmLabel={pending ? confirmLabel(pending) : ""}
        destructive={pending?.kind === "delete" || pending?.kind === "deactivate"}
        onConfirm={() => (pending ? runPending(pending) : Promise.resolve())}
      >
        {pending?.kind === "reset" && (
          <fieldset className="grid gap-2 text-sm">
            <label className={`flex items-center gap-2 ${mailConfigured ? "" : "opacity-50"}`}>
              <input type="radio" name="reset-delivery" checked={resetDelivery === "email"} disabled={!mailConfigured} onChange={() => setResetDelivery("email")} />
              Email it to {pending.user.email}
              {!mailConfigured && <span className="text-xs text-slate-500">(email isn&apos;t set up)</span>}
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="reset-delivery" checked={resetDelivery === "link"} onChange={() => setResetDelivery("link")} />
              Give me the link to send myself
            </label>
          </fieldset>
        )}
      </ConfirmDialog>
    </div>
  );
}

function confirmTitle(p: Pending) {
  return {
    deactivate: `Deactivate ${p.user.name}?`,
    delete: `Delete ${p.user.name}?`,
    signout: `Sign ${p.user.name} out everywhere?`,
    reset: `Reset ${p.user.name}'s password?`,
  }[p.kind];
}

function confirmLabel(p: Pending) {
  return { deactivate: "Deactivate", delete: "Delete user", signout: "Sign out everywhere", reset: "Create reset link" }[p.kind];
}

function confirmText(p: Pending): React.ReactNode {
  switch (p.kind) {
    case "deactivate":
      return (
        <>
          <p>They&apos;re signed out on every device right away and can&apos;t sign in until you reactivate them. Their browser extensions are disconnected and invites they sent are cancelled.</p>
          <p>Nothing else changes; you can reactivate them at any time.</p>
        </>
      );
    case "delete":
      return (
        <>
          <p>They lose access immediately and disappear from this list. This can&apos;t be undone.</p>
          {p.user.candidates > 0 && <p>Candidates only they were assigned to are assigned to you instead, so none gets lost.</p>}
          <p>Past applications and activity keep their name. The email address {p.user.email} can be invited again later.</p>
        </>
      );
    case "signout":
      return <p>Every browser where they&apos;re signed in will ask them to sign in again, and their browser extensions will need to reconnect. Their account isn&apos;t changed.</p>;
    case "reset":
      return <p>They get a link to choose a new password, valid for 24 hours. Their current password keeps working until they use it.</p>;
  }
}

function UserRowView(props: {
  user: UserRow;
  me: Me;
  reasons: Reasons;
  dim: boolean;
  onEdit: () => void;
  onReactivate: () => void;
  onAsk: (kind: Pending["kind"]) => void;
}) {
  const { user: u, me, reasons, dim } = props;
  const self = u.id === me.id;
  return (
    <tr className={`border-b border-slate-100 last:border-0 ${dim ? "opacity-60" : ""}`}>
      <td className="px-4 py-2.5">
        <div className="flex items-center gap-3">
          <Initials name={u.name} muted={!u.isActive} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className={`truncate font-medium ${u.isActive ? "text-slate-900" : "text-slate-500"}`}>{u.name}</span>
              {self && <span className="rounded bg-slate-100 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-slate-500">You</span>}
            </div>
            <div className="truncate text-xs text-slate-500">{u.email}</div>
            {u.candidate && (
              <Link href={`/candidates/${u.candidate.id}`} className="text-xs text-slate-500 underline-offset-2 hover:text-slate-900 hover:underline">
                Candidate profile: {u.candidate.name}
              </Link>
            )}
          </div>
        </div>
      </td>
      <td className="px-3 py-2.5">
        <RoleBadge role={u.role} />
        {u.candidates > 0 && <div className="mt-0.5 text-[11px] text-slate-500">{plural(u.candidates, "candidate")} assigned</div>}
      </td>
      <td className="px-3 py-2.5 text-xs text-slate-600">
        {u.units.length > 0 ? (
          <ul>
            {u.units.map((x) => (
              <li key={x.id}>{x.label}</li>
            ))}
          </ul>
        ) : u.role === "SUPER_ADMIN" ? (
          <span className="text-slate-400">Everything</span>
        ) : u.role === "CANDIDATE" ? null : (
          <span className="text-amber-700">None</span>
        )}
      </td>
      <td className="px-3 py-2.5">
        {u.isActive ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-emerald-700">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Active
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500" title={u.deactivatedAt ? `Deactivated ${new Date(u.deactivatedAt).toLocaleString()}` : undefined}>
            <span className="h-1.5 w-1.5 rounded-full bg-slate-400" /> Deactivated
          </span>
        )}
        {u.extensionConnections > 0 && <div className="mt-0.5 text-[11px] text-slate-400">{plural(u.extensionConnections, "extension")} connected</div>}
      </td>
      <td className="px-3 py-2.5 text-xs text-slate-600">
        <When at={u.lastLoginAt} />
      </td>
      <td className="px-3 py-2.5 text-xs text-slate-600">
        <When at={u.createdAt} />
        {u.invitedBy && <div className="text-[11px] text-slate-400">by {u.invitedBy.name}</div>}
      </td>
      <td className="px-3 py-2.5 text-right">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Actions for ${u.name}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel className="truncate">{u.email}</DropdownMenuLabel>
            <MenuAction reason={reasons.edit} onSelect={props.onEdit} icon={<Pencil />} label="Edit details, role and teams" />
            <MenuAction reason={reasons.reset} onSelect={() => props.onAsk("reset")} icon={<KeyRound />} label="Send password reset link" />
            <MenuAction reason={reasons.signOut} onSelect={() => props.onAsk("signout")} icon={<LogOut />} label="Sign out everywhere" />
            <DropdownMenuSeparator />
            {u.isActive ? (
              <MenuAction reason={reasons.deactivate} onSelect={() => props.onAsk("deactivate")} icon={<UserX />} label="Deactivate" destructive />
            ) : (
              <MenuAction reason={reasons.reactivate} onSelect={props.onReactivate} icon={<UserCheck />} label="Reactivate" />
            )}
            <MenuAction reason={reasons.remove} onSelect={() => props.onAsk("delete")} icon={<Trash2 />} label="Delete user" destructive />
          </DropdownMenuContent>
        </DropdownMenu>
      </td>
    </tr>
  );
}

function MenuAction({ reason, onSelect, icon, label, destructive }: { reason: string | null; onSelect: () => void; icon: React.ReactNode; label: string; destructive?: boolean }) {
  return (
    <DropdownMenuItem disabled={!!reason} onSelect={onSelect} destructive={destructive} title={reason ?? undefined}>
      {icon}
      <span className="flex flex-col">
        <span>{label}</span>
        {reason && <span className="text-[11px] leading-tight text-slate-500">{reason}</span>}
      </span>
    </DropdownMenuItem>
  );
}
