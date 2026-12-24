"use client";

import { Fragment, useEffect, useState } from "react";
import { Check, Lock, Minus, RotateCcw, ShieldAlert } from "lucide-react";
import type { Permission, Role } from "@/lib/models/enums";
import { ALL_PERMISSIONS, PERMISSION_GROUPS, PERMISSION_INFO, roleLabel } from "@/lib/auth/roles";
import type { PermissionMatrixView, RolePermissionsView } from "@/lib/services/permissionService";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "./dialogs";
import { ErrorLine, api, plural, type Notify } from "./shared";
import { cn } from "@/lib/utils";

type Draft = Partial<Record<Role, Permission[]>>;
interface Change {
  role: Role;
  added: Permission[];
  removed: Permission[];
}

const draftFrom = (view: PermissionMatrixView): Draft => Object.fromEntries(view.roles.map((r) => [r.role, [...r.permissions]]));

function changesBetween(view: PermissionMatrixView, draft: Draft): Change[] {
  return view.roles
    .filter((r) => r.editable)
    .map((r) => {
      const before = new Set(r.permissions);
      const after = new Set(draft[r.role] ?? r.permissions);
      return {
        role: r.role,
        added: ALL_PERMISSIONS.filter((p) => after.has(p) && !before.has(p)),
        removed: ALL_PERMISSIONS.filter((p) => before.has(p) && !after.has(p)),
      };
    })
    .filter((c) => c.added.length || c.removed.length);
}

/** Changes that can lock people out of something important, said out loud before saving. */
function warningsFor(changes: Change[]): string[] {
  const warnings: string[] = [];
  for (const c of changes) {
    if (c.removed.includes("users:manage")) warnings.push(`${roleLabel(c.role)}s will no longer be able to open Users & roles.`);
    if (c.removed.includes("admin:manage")) warnings.push(`${roleLabel(c.role)}s will no longer see the Admin page.`);
    if (c.added.includes("users:manage") && c.role !== "ADMIN") warnings.push(`${roleLabel(c.role)}s will be able to invite and manage users ranked below them.`);
  }
  return warnings;
}

/** Loads once when opened (and after its own save), so changes elsewhere on the page never wipe edits that aren't saved yet. */
export function PermissionsTab({ onChanged, notify }: { onChanged: () => void; notify: Notify }) {
  const [result, setResult] = useState<{ view?: PermissionMatrixView; error?: string } | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [reviewing, setReviewing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<PermissionMatrixView>("/api/permissions").then(
      (view) => {
        if (cancelled) return;
        setResult({ view });
        setDraft(draftFrom(view));
      },
      (err: Error) => !cancelled && setResult({ error: err.message })
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const view = result?.view;
  if (result?.error && !view) return <ErrorLine text={result.error} />;
  if (!view) return <Skeleton className="h-96 w-full" />;

  const changes = changesBetween(view, draft);
  const changeCount = changes.reduce((n, c) => n + c.added.length + c.removed.length, 0);
  const has = (role: Role, p: Permission) => (draft[role] ?? []).includes(p);
  const toggle = (role: Role, p: Permission) =>
    setDraft((d) => {
      const current = d[role] ?? [];
      return { ...d, [role]: current.includes(p) ? current.filter((x) => x !== p) : [...current, p] };
    });

  async function save() {
    const roles = Object.fromEntries(changes.map((c) => [c.role, draft[c.role] ?? []]));
    const next = await api<PermissionMatrixView>("/api/permissions", { method: "PUT", json: { roles } });
    setResult({ view: next });
    setDraft(draftFrom(next));
    notify({ tone: "success", text: `Saved ${plural(changeCount, "permission change")}. They apply right away.` });
    onChanged();
  }

  return (
    <div className="flex flex-col gap-3">
      {!view.canEdit && (
        <p className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
          <Lock className="h-4 w-4 shrink-0" /> Only super admins can change permissions. This is what each role can do right now.
        </p>
      )}
      <p className="text-xs text-slate-500">
        Permissions decide what each role can open and change. Separately, people can only manage users ranked below them: Super admin, then Admin, then
        Recruiter and Hiring manager, then Client and Candidate.
      </p>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full min-w-225 border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 border-b border-slate-200 bg-slate-50 px-4 py-3 text-left text-xs font-medium text-slate-500">Permission</th>
              {view.roles.map((r) => (
                <RoleHeader key={r.role} role={r} canEdit={view.canEdit} draft={draft[r.role] ?? []} onReset={() => setDraft((d) => ({ ...d, [r.role]: [...r.defaults] }))} />
              ))}
            </tr>
          </thead>
          <tbody>
            {PERMISSION_GROUPS.map((group) => {
              const perms = view.permissions.filter((p) => p.group === group);
              if (!perms.length) return null;
              return (
                <Fragment key={group}>
                  <tr>
                    <td colSpan={view.roles.length + 1} className="border-b border-slate-100 bg-slate-50/60 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      {group}
                    </td>
                  </tr>
                  {perms.map((p) => (
                    <tr key={p.key} className="group">
                      <td className="sticky left-0 z-10 max-w-80 border-b border-slate-100 bg-white px-4 py-2.5 group-hover:bg-slate-50">
                        <div className="flex items-center gap-2 font-medium text-slate-900">
                          {p.label}
                          {!p.inUse && <span className="rounded bg-slate-100 px-1.5 py-px text-[10px] font-medium text-slate-500" title="Nothing in the app checks this permission yet, so changing it has no effect today.">Not used yet</span>}
                        </div>
                        <div className="text-xs text-slate-500">{p.description}</div>
                      </td>
                      {view.roles.map((r) => (
                        <td key={r.role} className="border-b border-slate-100 px-2 py-2.5 text-center group-hover:bg-slate-50">
                          <Cell role={r} permission={p.key} canEdit={view.canEdit} checked={has(r.role, p.key)} changed={has(r.role, p.key) !== r.permissions.includes(p.key)} onToggle={() => toggle(r.role, p.key)} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {view.canEdit && changeCount > 0 && (
        <div className="sticky bottom-4 z-20 mx-auto flex items-center gap-3 rounded-lg border border-slate-200 bg-white px-4 py-2.5 shadow-lg">
          <span className="text-sm text-slate-700">{plural(changeCount, "unsaved change")}</span>
          <Button variant="outline" size="sm" onClick={() => setDraft(draftFrom(view))}>
            Discard
          </Button>
          <Button size="sm" onClick={() => setReviewing(true)}>
            Review and save
          </Button>
        </div>
      )}

      <ConfirmDialog
        open={reviewing}
        onOpenChange={setReviewing}
        title="Save permission changes?"
        description={<p>These apply straight away to everyone with these roles, including people who are signed in now.</p>}
        confirmLabel="Save changes"
        onConfirm={save}
      >
        <ul className="space-y-2 text-sm">
          {changes.map((c) => (
            <li key={c.role} className="rounded-md border border-slate-200 p-2.5">
              <div className="mb-1 font-medium text-slate-900">{roleLabel(c.role)}</div>
              {c.added.map((p) => (
                <div key={p} className="text-emerald-700">
                  + {PERMISSION_INFO[p].label}
                </div>
              ))}
              {c.removed.map((p) => (
                <div key={p} className="text-red-700">
                  − {PERMISSION_INFO[p].label}
                </div>
              ))}
            </li>
          ))}
        </ul>
        {warningsFor(changes).map((w) => (
          <p key={w} className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /> {w}
          </p>
        ))}
      </ConfirmDialog>
    </div>
  );
}

function RoleHeader({ role, canEdit, draft, onReset }: { role: RolePermissionsView; canEdit: boolean; draft: Permission[]; onReset: () => void }) {
  const atDefaults = draft.length === role.defaults.length && role.defaults.every((p) => draft.includes(p));
  return (
    <th className="min-w-30 border-b border-slate-200 bg-slate-50 px-2 py-3 text-center align-top text-xs font-medium text-slate-500" title={role.description}>
      <div className="text-sm font-semibold text-slate-900">{role.label}</div>
      <div className="mt-0.5 font-normal">{plural(role.activeUsers, "active user")}</div>
      <div className="mt-1 flex min-h-5 flex-wrap items-center justify-center gap-1 font-normal">
        {role.role === "SUPER_ADMIN" && <span className="rounded bg-slate-900 px-1.5 py-px text-[10px] text-white">Always everything</span>}
        {role.role === "CLIENT" && <span className="rounded bg-amber-50 px-1.5 py-px text-[10px] text-amber-700">Locked for now</span>}
        {role.customized && <span className="rounded bg-blue-50 px-1.5 py-px text-[10px] text-blue-700">Customised</span>}
        {canEdit && role.editable && !atDefaults && (
          <button type="button" onClick={onReset} className="inline-flex items-center gap-0.5 rounded px-1 text-[10px] text-slate-500 underline-offset-2 hover:text-slate-900 hover:underline">
            <RotateCcw className="h-3 w-3" /> Defaults
          </button>
        )}
      </div>
    </th>
  );
}

function Cell(props: { role: RolePermissionsView; permission: Permission; canEdit: boolean; checked: boolean; changed: boolean; onToggle: () => void }) {
  const { role, permission, canEdit, checked, changed } = props;
  if (role.role === "SUPER_ADMIN") {
    return <Check className="mx-auto h-4 w-4 text-emerald-600" aria-label="Always" />;
  }
  if (!role.editable) {
    return checked ? (
      <Check className="mx-auto h-4 w-4 text-slate-400" aria-label="Yes, can't be changed yet" />
    ) : (
      <Minus className="mx-auto h-4 w-4 text-slate-300" aria-label="No, can't be changed yet" />
    );
  }
  if (!role.grantable.includes(permission)) {
    return (
      <span title={`Can't be given to ${role.label.toLowerCase()}s: it would show them other people's data.`} className="inline-flex">
        <Minus className="mx-auto h-4 w-4 text-slate-300" aria-label="Not available for this role" />
      </span>
    );
  }
  return (
    <label className={cn("inline-flex h-7 w-7 items-center justify-center rounded-md", changed && "bg-amber-100 ring-1 ring-amber-300", canEdit ? "cursor-pointer" : "cursor-default")}>
      <input
        type="checkbox"
        className="h-4 w-4 accent-slate-900 disabled:cursor-default"
        checked={checked}
        disabled={!canEdit}
        onChange={props.onToggle}
        aria-label={`${role.label}: ${PERMISSION_INFO[permission].label}`}
      />
    </label>
  );
}
