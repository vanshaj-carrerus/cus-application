import { connectDB } from "@/lib/db/mongodb";
import { RolePermission } from "@/lib/models/RolePermission";
import { ROLES, type Permission, type Role } from "@/lib/models/enums";
import { HttpError } from "@/lib/api/http";
import { reloadPermissions } from "@/lib/auth/rbac";
import {
  ALL_PERMISSIONS,
  CANDIDATE_GRANTABLE,
  PERMISSION_INFO,
  ROLE_INFO,
  canGrant,
  defaultPermissions,
  effectivePermissions,
  isPermission,
  isRole,
  isRoleEditable,
  overrideFor,
  roleLabel,
  type PermissionInfo,
  type RoleInfo,
} from "@/lib/auth/roles";
import { audit } from "./auditService";
import { userCounts, type Actor } from "./userAdminService";

export interface RolePermissionsView extends RoleInfo {
  role: Role;
  editable: boolean;
  activeUsers: number;
  permissions: Permission[];
  defaults: Permission[];
  grantable: Permission[];
  customized: boolean;
  updatedAt: string | null;
}

export interface PermissionMatrixView {
  canEdit: boolean;
  permissions: Array<PermissionInfo & { key: Permission; candidateSafe: boolean }>;
  roles: RolePermissionsView[];
}

/** Every role's permissions as stored right now (read fresh, not from the in-memory copy). */
export async function permissionMatrix(actorRole: Role): Promise<PermissionMatrixView> {
  await connectDB();
  const [docs, counts] = await Promise.all([RolePermission.find({}).lean(), userCounts()]);
  const custom = new Map(docs.map((d) => [d.role, d]));
  return {
    canEdit: actorRole === "SUPER_ADMIN",
    permissions: ALL_PERMISSIONS.map((key) => ({ key, ...PERMISSION_INFO[key], candidateSafe: CANDIDATE_GRANTABLE.includes(key) })),
    roles: ROLES.map((role) => {
      const doc = custom.get(role);
      const permissions = effectivePermissions(role, doc);
      const defaults = defaultPermissions(role);
      return {
        role,
        ...ROLE_INFO[role],
        editable: isRoleEditable(role),
        activeUsers: counts.activeByRole[role] ?? 0,
        permissions,
        defaults,
        grantable: ALL_PERMISSIONS.filter((p) => canGrant(role, p)),
        customized: permissions.length !== defaults.length || permissions.some((p) => !defaults.includes(p)),
        updatedAt: doc?.updatedAt ? new Date(doc.updatedAt).toISOString() : null,
      };
    }),
  };
}

/** Saves the wanted permissions for the roles given (others stay as they are). Only super admins may do this. */
export async function savePermissionMatrix(actor: Actor, wanted: Record<string, string[]>): Promise<PermissionMatrixView> {
  if (actor.role !== "SUPER_ADMIN") throw new HttpError(403, "Only super admins can change permissions.");
  await connectDB();
  const current = new Map((await RolePermission.find({}).lean()).map((d) => [d.role, d]));

  const changes: Array<{ role: Role; before: Permission[]; after: Permission[]; override: { added: Permission[]; removed: Permission[] } }> = [];
  for (const [role, list] of Object.entries(wanted)) {
    if (!isRole(role)) throw new HttpError(400, `There's no role called ${role}.`);
    if (!isRoleEditable(role)) throw new HttpError(400, `${roleLabel(role)} permissions can't be changed.`);
    const perms: Permission[] = [];
    for (const p of new Set(list)) {
      if (!isPermission(p)) throw new HttpError(400, `There's no permission called ${p}.`);
      if (!canGrant(role, p)) throw new HttpError(400, `"${PERMISSION_INFO[p].label}" can't be given to the ${roleLabel(role)} role: it would show them other people's data.`);
      perms.push(p);
    }
    const override = overrideFor(role, perms);
    const before = effectivePermissions(role, current.get(role));
    const after = effectivePermissions(role, override);
    if (before.length === after.length && before.every((p) => after.includes(p))) continue;
    changes.push({ role, before, after, override });
  }

  for (const c of changes) {
    if (!c.override.added.length && !c.override.removed.length) await RolePermission.deleteOne({ role: c.role });
    else await RolePermission.updateOne({ role: c.role }, { $set: { added: c.override.added, removed: c.override.removed, updatedBy: actor.id } }, { upsert: true });

    const gained = c.after.filter((p) => !c.before.includes(p)).map((p) => PERMISSION_INFO[p].label);
    const lost = c.before.filter((p) => !c.after.includes(p)).map((p) => PERMISSION_INFO[p].label);
    const parts = [gained.length ? `gave ${gained.join(", ")}` : "", lost.length ? `took away ${lost.join(", ")}` : ""].filter(Boolean);
    await audit({
      actorId: actor.id,
      action: "PERMISSIONS_CHANGED",
      entityType: "PERMISSIONS",
      summary: `${roleLabel(c.role)} role: ${parts.join("; ")}`,
      before: { role: c.role, permissions: c.before },
      after: { role: c.role, permissions: c.after },
      ip: actor.ip,
    });
  }

  if (changes.length) await reloadPermissions();
  return permissionMatrix(actor.role);
}
