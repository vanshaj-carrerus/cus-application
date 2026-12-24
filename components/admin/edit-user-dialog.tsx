"use client";

import { useState } from "react";
import type { Role } from "@/lib/models/enums";
import { ROLE_INFO, outranks, roleChangeOptions, roleLabel } from "@/lib/auth/roles";
import type { OrgView } from "@/lib/services/orgService";
import type { UserRow } from "@/lib/services/userAdminService";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorLine, FieldLabel, api, type Me } from "./shared";
import { UnitPicker, sameUnits, unitIdsOf } from "./unit-picker";

export function EditUserDialog(props: { org: OrgView | null; user: UserRow | null; me: Me; lastSuperAdmin: boolean; onClose: () => void; onSaved: (user: UserRow, message: string) => void }) {
  return (
    <Dialog open={!!props.user} onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent className="max-w-md">{props.user && <EditForm {...props} user={props.user} />}</DialogContent>
    </Dialog>
  );
}

function roleNote(me: Me, user: UserRow, lastSuperAdmin: boolean): string | null {
  if (user.id === me.id) return "You can't change your own role. Ask another admin.";
  if (!ROLE_INFO[user.role].staff) return "Candidate logins keep their role: they belong to their candidate record.";
  if (!outranks(me.role, user.role)) return `Only people ranked above ${roleLabel(user.role)} can change this role.`;
  if (lastSuperAdmin) return "This is the last active super admin. Make someone else a super admin before changing this role.";
  return null;
}

function EditForm({ org, user, me, lastSuperAdmin, onClose, onSaved }: { org: OrgView | null; user: UserRow; me: Me; lastSuperAdmin: boolean; onClose: () => void; onSaved: (user: UserRow, message: string) => void }) {
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [role, setRole] = useState<Role>(user.role);
  const [units, setUnits] = useState(() => unitIdsOf(user.units));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const note = roleNote(me, user, lastSuperAdmin);
  const options = note ? [user.role] : roleChangeOptions(me.role, user.role);
  const canEditDetails = user.id === me.id || outranks(me.role, user.role);

  const showUnits = !!org && canEditDetails && user.id !== me.id && ROLE_INFO[role].staff && role !== "SUPER_ADMIN";
  const known = new Set(org?.departments.flatMap((d) => [...(d.whole ? [d.id] : []), ...d.teams.map((t) => t.id)]));
  const keep = user.units.filter((u) => !known.has(u.id));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const patch: Record<string, unknown> = {};
    if (name.trim() !== user.name) patch.name = name.trim();
    if (email.trim().toLowerCase() !== user.email) patch.email = email.trim();
    if (role !== user.role) patch.role = role;
    if (showUnits && !sameUnits(units, unitIdsOf(user.units))) patch.units = units;
    if (!Object.keys(patch).length) return onClose();
    setBusy(true);
    try {
      const { user: saved } = await api<{ user: UserRow }>(`/api/users/${user.id}`, { method: "PATCH", json: patch });
      onSaved(saved, patch.role ? `${saved.name} is now ${/^[aeiou]/i.test(roleLabel(saved.role)) ? "an" : "a"} ${roleLabel(saved.role)}.` : `Saved ${saved.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The changes couldn't be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Edit {user.name}</DialogTitle>
        <DialogDescription>Changes apply straight away, including on devices where they&apos;re signed in.</DialogDescription>
      </DialogHeader>

      <div>
        <FieldLabel htmlFor="edit-name">Name</FieldLabel>
        <Input id="edit-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} disabled={!canEditDetails} />
      </div>
      <div>
        <FieldLabel htmlFor="edit-email" hint="Used to sign in">
          Email
        </FieldLabel>
        <Input id="edit-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required disabled={!canEditDetails} />
      </div>
      <div>
        <FieldLabel htmlFor="edit-role">Role</FieldLabel>
        <NativeSelect id="edit-role" className="w-full" value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={!!note}>
          {options.map((r) => (
            <option key={r} value={r}>
              {roleLabel(r)}
            </option>
          ))}
        </NativeSelect>
        <p className="mt-1 text-xs text-slate-500">{note ?? ROLE_INFO[role].description}</p>
      </div>

      {showUnits && <UnitPicker departments={org.departments} role={role} value={units} onChange={setUnits} keep={keep} />}

      <ErrorLine text={error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !canEditDetails}>
          {busy ? "Saving…" : "Save changes"}
        </Button>
      </DialogFooter>
    </form>
  );
}
