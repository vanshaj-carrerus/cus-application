import { ROLES, type Permission, type Role } from "@/lib/models/enums";
import { connectDB } from "@/lib/db/mongodb";
import { RolePermission } from "@/lib/models/RolePermission";
import { effectivePermissions, type PermissionOverride } from "./roles";

/**
 * Which role holds which permission: the defaults in lib/models/enums.ts plus what admins changed (RolePermission documents).
 * Held in memory and re-read at most every RELOAD_MS, so a change made through another server process applies within that
 * time; a change made in this process applies at once (reloadPermissions).
 *
 * In a request, await ensurePermissionsLoaded() before hasPermission(); withAuth and withHelperAuth do.
 */

const RELOAD_MS = 15_000;

type Matrix = Record<Role, ReadonlySet<Permission>>;
interface PermissionCache {
  matrix: Matrix;
  loadedAt: number;
  loadedOnce: boolean;
  inflight?: Promise<void>;
}

function buildMatrix(overrides: Map<string, PermissionOverride>): Matrix {
  const matrix = {} as Record<Role, ReadonlySet<Permission>>;
  for (const role of ROLES) matrix[role] = new Set(effectivePermissions(role, overrides.get(role)));
  return matrix;
}

const g = globalThis as unknown as { __rolePermissionCache?: PermissionCache };
const cache: PermissionCache = (g.__rolePermissionCache ??= { matrix: buildMatrix(new Map()), loadedAt: 0, loadedOnce: false });

async function load(): Promise<void> {
  try {
    await connectDB();
    const docs = await RolePermission.find({}).select("role added removed").lean();
    cache.matrix = buildMatrix(new Map(docs.map((d) => [d.role, { added: d.added, removed: d.removed }])));
    cache.loadedAt = Date.now();
    cache.loadedOnce = true;
  } catch (err) {
    // Never read yet: refuse rather than fall back to the defaults, which may hold permissions an admin took away.
    if (!cache.loadedOnce) throw err;
    console.error("[permissions] reload failed; keeping the permissions read last time", err);
    cache.loadedAt = Date.now() - RELOAD_MS + 2_000; // try again in about 2 seconds
  }
}

export async function ensurePermissionsLoaded(): Promise<void> {
  if (cache.loadedOnce && Date.now() - cache.loadedAt < RELOAD_MS) return;
  cache.inflight ??= load().finally(() => {
    cache.inflight = undefined;
  });
  await cache.inflight;
}

/** Re-reads the stored permissions now, e.g. right after an admin saved a change. */
export async function reloadPermissions(): Promise<void> {
  await cache.inflight?.catch(() => {});
  cache.inflight = load().finally(() => {
    cache.inflight = undefined;
  });
  await cache.inflight;
}

export function hasPermission(role: Role, permission: Permission): boolean {
  if (role === "SUPER_ADMIN") return true;
  return cache.matrix[role]?.has(permission) ?? false;
}

export function permissionsForRole(role: Role): Permission[] {
  return [...(cache.matrix[role] ?? [])];
}

export function assertPermission(role: Role, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw new ForbiddenError(`Role ${role} lacks permission ${permission}`);
  }
}

export class ForbiddenError extends Error {
  status = 403;
}
