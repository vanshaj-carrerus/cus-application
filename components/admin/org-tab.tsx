"use client";

import { useState } from "react";
import { Building2, Pencil, Plus, Trash2, Users } from "lucide-react";
import type { OrgDepartment, OrgTeam, OrgView } from "@/lib/services/orgService";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog } from "./dialogs";
import { ErrorLine, FieldLabel, api, plural, type Notify } from "./shared";

type Naming = { kind: "department" } | { kind: "team"; department: OrgDepartment } | { kind: "rename-department"; department: OrgDepartment } | { kind: "rename-team"; team: OrgTeam };
type Deleting = { kind: "department"; department: OrgDepartment } | { kind: "team"; department: OrgDepartment; team: OrgTeam };

/** Departments and their teams. Super admins edit them; admins see the ones they handle. */
export function OrgTab({ org, error, onChanged, onShowPeople, notify }: { org: OrgView | null; error: string | null; onChanged: () => void; onShowPeople: (unit: string) => void; notify: Notify }) {
  const [naming, setNaming] = useState<Naming | null>(null);
  const [deleting, setDeleting] = useState<Deleting | null>(null);

  if (!org) return error ? <ErrorLine text={error} /> : <Skeleton className="h-64 w-full" />;

  async function save(name: string) {
    if (!naming) return;
    if (naming.kind === "department") await api("/api/org/departments", { json: { name } });
    else if (naming.kind === "team") await api("/api/org/teams", { json: { departmentId: naming.department.id, name } });
    else if (naming.kind === "rename-department") await api(`/api/org/departments/${naming.department.id}`, { method: "PATCH", json: { name } });
    else await api(`/api/org/teams/${naming.team.id}`, { method: "PATCH", json: { name } });
    notify({ tone: "success", text: naming.kind === "department" || naming.kind === "team" ? `Added ${name}.` : `Renamed to ${name}.` });
    onChanged();
  }

  async function remove() {
    if (!deleting) return;
    const { id, name } = deleting.kind === "team" ? deleting.team : deleting.department;
    await api(`/api/org/${deleting.kind}s/${id}`, { method: "DELETE" });
    notify({ tone: "success", text: `Deleted ${name}.` });
    onChanged();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-500">
          {org.canEdit
            ? "Admins manage the people in the departments and teams you give them, and see those people's candidates. Place people from the Users tab."
            : "These are the departments and teams you handle. Only super admins can change them."}
        </p>
        {org.canEdit && (
          <Button onClick={() => setNaming({ kind: "department" })}>
            <Plus /> Add department
          </Button>
        )}
      </div>

      {org.departments.length === 0 && (
        <p className="rounded-xl border border-slate-200 bg-white px-4 py-10 text-center text-sm text-slate-500">
          {org.canEdit ? "No departments yet. Add one to start organising your people." : "You don't handle any department or team yet. Ask a super admin to give you one."}
        </p>
      )}

      {org.departments.map((d) => (
        <section key={d.id} aria-label={d.name} className="rounded-xl border border-slate-200 bg-white">
          <header className="flex flex-wrap items-center gap-2 px-4 py-3">
            <Building2 className="h-4 w-4 shrink-0 text-slate-400" />
            <h2 className="font-medium text-slate-900">{d.name}</h2>
            {d.whole && <PeopleLink n={d.people} onClick={() => onShowPeople(`department:${d.id}`)} />}
            {org.canEdit && (
              <div className="ml-auto flex items-center gap-1">
                <Button variant="outline" size="sm" onClick={() => setNaming({ kind: "team", department: d })}>
                  <Plus /> Add team
                </Button>
                <RowActions name={d.name} onRename={() => setNaming({ kind: "rename-department", department: d })} onDelete={() => setDeleting({ kind: "department", department: d })} />
              </div>
            )}
          </header>
          {d.teams.length > 0 && (
            <ul className="border-t border-slate-100">
              {d.teams.map((t) => (
                <li key={t.id} className="flex items-center gap-2 border-b border-slate-100 py-1.5 pl-10 pr-4 text-sm last:border-b-0">
                  <Users className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="text-slate-800">{t.name}</span>
                  <PeopleLink n={t.people} onClick={() => onShowPeople(`team:${t.id}`)} />
                  {org.canEdit && (
                    <div className="ml-auto">
                      <RowActions name={t.name} onRename={() => setNaming({ kind: "rename-team", team: t })} onDelete={() => setDeleting({ kind: "team", department: d, team: t })} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}

      <Dialog open={!!naming} onOpenChange={(open) => !open && setNaming(null)}>
        <DialogContent className="max-w-sm">{naming && <NameForm naming={naming} onClose={() => setNaming(null)} onSave={save} />}</DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={deleting ? `Delete ${deleting.kind === "team" ? deleting.team.name : deleting.department.name}?` : ""}
        description={deleting && <DeleteText d={deleting} />}
        confirmLabel={deleting?.kind === "team" ? "Delete team" : "Delete department"}
        destructive
        onConfirm={remove}
      />
    </div>
  );
}

function DeleteText({ d }: { d: Deleting }) {
  if (d.kind === "team") {
    return (
      <>
        <p>Its recruiters and hiring managers move to {d.department.name} itself. Nobody loses their account or candidates.</p>
        <p>Admins who handle only this team no longer see its people.</p>
      </>
    );
  }
  const teams = d.department.teams.length;
  return (
    <>
      <p>
        {teams > 0 && `Its ${plural(teams, "team")} ${teams === 1 ? "is" : "are"} deleted too. `}
        {d.department.people > 0 ? `${plural(d.department.people, "person is", "people are")} taken out of it but keep their accounts and candidates.` : "Nobody is in it."}
      </p>
      <p>Its admins no longer see those people or their candidates. Anyone left without a department is managed by super admins only.</p>
    </>
  );
}

function PeopleLink({ n, onClick }: { n: number; onClick: () => void }) {
  if (!n) return <span className="text-xs text-slate-400">Nobody yet</span>;
  return (
    <button type="button" onClick={onClick} className="text-xs text-slate-500 underline-offset-2 hover:text-slate-900 hover:underline">
      {plural(n, "person", "people")}
    </button>
  );
}

function RowActions({ name, onRename, onDelete }: { name: string; onRename: () => void; onDelete: () => void }) {
  return (
    <>
      <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onRename} aria-label={`Rename ${name}`}>
        <Pencil />
      </Button>
      <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onDelete} aria-label={`Delete ${name}`}>
        <Trash2 />
      </Button>
    </>
  );
}

function NameForm({ naming, onClose, onSave }: { naming: Naming; onClose: () => void; onSave: (name: string) => Promise<void> }) {
  const [name, setName] = useState(naming.kind === "rename-department" ? naming.department.name : naming.kind === "rename-team" ? naming.team.name : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title =
    naming.kind === "department" ? "Add a department" : naming.kind === "team" ? `Add a team to ${naming.department.name}` : `Rename ${naming.kind === "rename-team" ? naming.team.name : naming.department.name}`;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSave(name.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "It couldn't be saved.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{naming.kind === "department" || naming.kind === "team" ? "You can rename or delete it at any time." : "People stay where they are."}</DialogDescription>
      </DialogHeader>
      <div>
        <FieldLabel htmlFor="org-name">Name</FieldLabel>
        <Input id="org-name" autoFocus autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
      </div>
      <ErrorLine text={error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !name.trim()}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}
