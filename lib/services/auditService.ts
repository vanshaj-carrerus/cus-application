import { Types } from "mongoose";
import { AuditLog } from "@/lib/models/AuditLog";
import { Candidate } from "@/lib/models/Candidate";
import { Invite } from "@/lib/models/Invite";
import { User } from "@/lib/models/User";
import { candidateFilter, inviteFilter, userFilter, type ScopeUser } from "@/lib/auth/scope";

/** The account and permission events recorded for Users & roles → Activity. */
export const ACCESS_AUDIT_ACTIONS = [
  "USER_INVITED",
  "INVITE_RESENT",
  "INVITE_REVOKED",
  "INVITE_ACCEPTED",
  "USER_UPDATED",
  "USER_ROLE_CHANGED",
  "USER_DEACTIVATED",
  "USER_REACTIVATED",
  "USER_DELETED",
  "USER_SIGNED_OUT",
  "PASSWORD_RESET_SENT",
  "PASSWORD_RESET_COMPLETED",
  "PASSWORD_CODE_SENT",
  "PASSWORD_CODE_VERIFIED",
  "PORTAL_LOGIN_SET",
  "PERMISSIONS_CHANGED",
  "USER_UNITS_CHANGED",
  "ORG_CHANGED",
  "CANDIDATE_ASSIGNED",
] as const;
export type AccessAuditAction = (typeof ACCESS_AUDIT_ACTIONS)[number];

export const ACCESS_ENTITY_TYPES = ["USER", "INVITE", "PERMISSIONS", "ORG", "CANDIDATE"] as const;
export type AccessEntityType = (typeof ACCESS_ENTITY_TYPES)[number];

export interface AuditEntry {
  actorId?: string;
  action: AccessAuditAction;
  entityType: AccessEntityType;
  entityId?: string | Types.ObjectId;
  summary: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  ip?: string;
}

/** Records an event. Never throws: a failure to log must not undo or block the change itself. */
export async function audit(entry: AuditEntry): Promise<void> {
  try {
    await AuditLog.create({
      userId: entry.actorId && Types.ObjectId.isValid(entry.actorId) ? entry.actorId : undefined,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId && Types.ObjectId.isValid(String(entry.entityId)) ? entry.entityId : undefined,
      summary: entry.summary.slice(0, 500),
      before: entry.before,
      after: entry.after,
      ip: entry.ip,
    });
  } catch (err) {
    console.error(`[audit] could not record ${entry.action}`, err);
  }
}

export interface ActivityItem {
  id: string;
  action: string;
  entityType: string;
  summary: string;
  actor: { id: string; name: string; email: string } | null;
  ip?: string;
  createdAt: string;
}

/** Newest first. `before` is the createdAt of the last item already shown (for "Load more"). */
export async function listAccessActivity(viewer: ScopeUser, opts: { limit?: number; before?: Date }): Promise<{ items: ActivityItem[]; nextBefore: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const filter: Record<string, unknown> = { entityType: { $in: ACCESS_ENTITY_TYPES } };
  if (viewer.role !== "SUPER_ADMIN") {
    // What they did themselves, and what happened to the accounts, invites and candidates they may see.
    const [users, invites, candidates] = await Promise.all([
      userFilter(viewer).then((f) => User.find(f).distinct("_id")),
      inviteFilter(viewer).then((f) => Invite.find(f).distinct("_id")),
      candidateFilter(viewer).then((f) => Candidate.find(f).distinct("_id")),
    ]);
    filter.$or = [{ userId: viewer.sub }, { entityId: { $in: [...users, ...invites, ...candidates] } }];
  }
  if (opts.before && !Number.isNaN(opts.before.getTime())) filter.createdAt = { $lt: opts.before };

  const rows = await AuditLog.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit + 1)
    .populate<{ userId: { _id: Types.ObjectId; name: string; email: string } | null }>("userId", "name email")
    .lean();

  const items = rows.slice(0, limit).map((r) => ({
    id: String(r._id),
    action: r.action,
    entityType: r.entityType,
    summary: r.summary ?? r.action,
    actor: r.userId ? { id: String(r.userId._id), name: r.userId.name, email: r.userId.email } : null,
    ip: r.ip,
    createdAt: new Date(r.createdAt).toISOString(),
  }));
  return { items, nextBefore: rows.length > limit ? items[items.length - 1].createdAt : null };
}
