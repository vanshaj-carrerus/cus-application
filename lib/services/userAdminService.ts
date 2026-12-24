import { randomBytes } from "node:crypto";
import { Types } from "mongoose";
import type { NextRequest } from "next/server";
import type { SessionPayload } from "@/lib/auth/session";
import { connectDB } from "@/lib/db/mongodb";
import { User } from "@/lib/models/User";
import { Invite } from "@/lib/models/Invite";
import { HelperToken } from "@/lib/models/HelperToken";
import { Candidate } from "@/lib/models/Candidate";
import { ROLES, type Role } from "@/lib/models/enums";
import { HttpError, clientIp, escapeRegex } from "@/lib/api/http";
import { hashPassword } from "@/lib/auth/session";
import { forgetSessionUser } from "@/lib/auth/current-user";
import { ensurePermissionsLoaded, hasPermission } from "@/lib/auth/rbac";
import { EMAIL_PATTERN, ROLE_INFO, STAFF_ROLES, isRole, outranks, roleChangeOptions, roleLabel } from "@/lib/auth/roles";
import { audit, type AccessAuditAction } from "./auditService";

/**
 * Everything an admin can do to a user account, with the rules that keep it safe:
 *  - you only manage people ranked below you (super admins manage everyone), and never your own role, status or account;
 *  - there is always at least one active super admin;
 *  - candidate and client logins keep their role; staff can't become candidate logins;
 *  - losing access is immediate: deactivating, deleting and "sign out of all devices" raise the user's token version
 *    (every session they hold stops working) and disconnect their browser extensions.
 */

export interface Actor {
  id: string;
  role: Role;
  name: string;
  ip?: string;
}

/** The signed-in person making a change, as the services expect them. */
export const actorOf = (user: SessionPayload, req: NextRequest): Actor => ({ id: user.sub, role: user.role, name: user.name, ip: clientIp(req) });

/** The routes check this too; repeating it here keeps the rule true however these functions get called. */
export async function assertMayManageUsers(actor: Actor) {
  await ensurePermissionsLoaded();
  if (!hasPermission(actor.role, "users:manage")) throw new HttpError(403, "Your role can't manage users.");
}

const LIVE = { deletedAt: null };

export interface UserRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  deactivatedAt: string | null;
  candidate: { id: string; name: string } | null;
  invitedBy: { id: string; name: string } | null;
  extensionConnections: number;
}

interface LeanUser {
  _id: Types.ObjectId;
  name: string;
  email: string;
  role: Role;
  isActive?: boolean;
  lastLoginAt?: Date;
  createdAt: Date;
  deactivatedAt?: Date;
  candidateId?: unknown;
  invitedBy?: unknown;
  tokenVersion?: number;
}

const iso = (d?: Date | null) => (d ? new Date(d).toISOString() : null);
const isDuplicateKey = (err: unknown) => (err as { code?: number })?.code === 11000;

/** A populated reference as { id, name }; null when nothing was found (e.g. the record was deleted). */
function refOf(value: unknown): { id: string; name: string } | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { _id?: Types.ObjectId; name?: string };
  return v._id ? { id: String(v._id), name: v.name ?? "" } : null;
}

const ROW_FIELDS = "name email role isActive lastLoginAt createdAt deactivatedAt candidateId invitedBy";

async function connectionCounts(ids: Types.ObjectId[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await HelperToken.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { userId: { $in: ids }, revokedAt: { $exists: false } } },
    { $group: { _id: "$userId", n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

function toRow(u: LeanUser, connections: number): UserRow {
  return {
    id: String(u._id),
    name: u.name,
    email: u.email,
    role: u.role,
    isActive: u.isActive !== false,
    lastLoginAt: iso(u.lastLoginAt),
    createdAt: iso(u.createdAt) ?? new Date(0).toISOString(),
    deactivatedAt: iso(u.deactivatedAt),
    candidate: refOf(u.candidateId),
    invitedBy: refOf(u.invitedBy),
    extensionConnections: connections,
  };
}

export async function getUserRow(id: string): Promise<UserRow> {
  await connectDB();
  const u = await User.findOne({ _id: id, ...LIVE }).select(ROW_FIELDS).populate("candidateId", "name").populate("invitedBy", "name").lean<LeanUser>();
  if (!u) throw new HttpError(404, "User not found. They may have been deleted.");
  return toRow(u, (await connectionCounts([u._id])).get(String(u._id)) ?? 0);
}

export async function userCounts() {
  const groups = await User.aggregate<{ _id: { role: Role; active: boolean }; n: number }>([
    { $match: { deletedAt: null } },
    { $group: { _id: { role: "$role", active: { $ne: ["$isActive", false] } }, n: { $sum: 1 } } },
  ]);
  const byRole = Object.fromEntries(ROLES.map((r) => [r, 0])) as Record<Role, number>;
  const activeByRole = { ...byRole };
  let active = 0;
  let deactivated = 0;
  for (const g of groups) {
    if (!isRole(g._id.role)) continue;
    byRole[g._id.role] += g.n;
    if (g._id.active) {
      active += g.n;
      activeByRole[g._id.role] += g.n;
    } else deactivated += g.n;
  }
  return { total: active + deactivated, active, deactivated, byRole, activeByRole };
}

export async function listUsers(params: { q?: string; role?: string; status?: string; page?: number; limit?: number }) {
  await connectDB();
  const limit = Math.min(Math.max(Math.trunc(params.limit ?? 25) || 25, 1), 100);
  const page = Math.max(Math.trunc(params.page ?? 1) || 1, 1);

  const filter: Record<string, unknown> = { ...LIVE };
  if (params.role === "STAFF") filter.role = { $in: STAFF_ROLES };
  else if (isRole(params.role)) filter.role = params.role;
  if (params.status === "active") filter.isActive = { $ne: false };
  else if (params.status === "deactivated") filter.isActive = false;
  const q = params.q?.trim().slice(0, 100);
  if (q) {
    const re = new RegExp(escapeRegex(q), "i");
    filter.$or = [{ name: re }, { email: re }];
  }

  const [rows, total, counts, pendingInvites] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .select(ROW_FIELDS)
      .populate("candidateId", "name")
      .populate("invitedBy", "name")
      .lean<LeanUser[]>(),
    User.countDocuments(filter),
    userCounts(),
    Invite.countDocuments({ kind: "INVITE", acceptedAt: null, revokedAt: null, expiresAt: { $gt: new Date() } }),
  ]);
  const connections = await connectionCounts(rows.map((r) => r._id));

  return {
    users: rows.map((r) => toRow(r, connections.get(String(r._id)) ?? 0)),
    total,
    page,
    limit,
    pages: Math.max(1, Math.ceil(total / limit)),
    counts: { ...counts, pendingInvites },
  };
}

export type UserListResult = Awaited<ReturnType<typeof listUsers>>;

async function loadUser(id: string): Promise<LeanUser> {
  if (!Types.ObjectId.isValid(id)) throw new HttpError(404, "User not found.");
  const user = await User.findOne({ _id: id, ...LIVE }).select("name email role isActive candidateId tokenVersion deactivatedAt").lean<LeanUser>();
  if (!user) throw new HttpError(404, "User not found. They may have been deleted.");
  return user;
}

function assertManageable(actor: Actor, target: LeanUser, verb: string) {
  if (String(target._id) === actor.id) throw new HttpError(403, `You can't ${verb} your own account.`);
  if (!outranks(actor.role, target.role)) throw new HttpError(403, `You can't ${verb} a ${roleLabel(target.role)}. Only people ranked above that role can.`);
}

async function assertKeepsASuperAdmin(target: LeanUser, verb: string) {
  if (target.role !== "SUPER_ADMIN" || target.isActive === false) return;
  const others = await User.countDocuments({ _id: { $ne: target._id }, role: "SUPER_ADMIN", isActive: { $ne: false }, ...LIVE });
  if (others === 0) throw new HttpError(409, `You can't ${verb} the last active super admin. Make someone else a super admin first.`);
}

/** Disconnects the user's browser extensions (their pairing tokens stop working). Returns how many were connected. */
async function disconnectExtensions(userId: Types.ObjectId): Promise<number> {
  const res = await HelperToken.updateMany({ userId, revokedAt: { $exists: false } }, { $set: { revokedAt: new Date() } });
  return res.modifiedCount ?? 0;
}

/** Cancels the open invites someone sent and the password-reset links waiting for them: they must not outlive the person's access. */
async function cancelOpenLinks(userId: Types.ObjectId, actorId: string) {
  await Invite.updateMany(
    { $or: [{ invitedBy: userId }, { kind: "PASSWORD_RESET", userId }], acceptedAt: null, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedBy: actorId } }
  );
}

const describe = (u: Pick<LeanUser, "name" | "email">) => `${u.name} (${u.email})`;

export async function updateUser(actor: Actor, id: string, patch: { name?: string; email?: string; role?: Role; isActive?: boolean }): Promise<UserRow> {
  await connectDB();
  await assertMayManageUsers(actor);
  const user = await loadUser(id);
  const self = String(user._id) === actor.id;
  if (!self && !outranks(actor.role, user.role)) {
    throw new HttpError(403, `You can't edit a ${roleLabel(user.role)}. Only people ranked above that role can.`);
  }

  const $set: Record<string, unknown> = {};
  const $unset: Record<string, 1> = {};
  let signOut = false;
  const events: Array<{ action: AccessAuditAction; summary: string }> = [];

  const name = patch.name?.trim();
  if (name !== undefined && name !== user.name) {
    if (!name) throw new HttpError(400, "Name can't be empty.");
    $set.name = name.slice(0, 100);
  }

  const email = patch.email?.trim().toLowerCase();
  if (email !== undefined && email !== user.email) {
    if (!EMAIL_PATTERN.test(email)) throw new HttpError(400, "Enter a valid email address.");
    if (await User.exists({ email, _id: { $ne: user._id } })) throw new HttpError(409, `Another account already uses ${email}.`);
    $set.email = email;
  }

  if (patch.role !== undefined && patch.role !== user.role) {
    if (self) throw new HttpError(403, "You can't change your own role. Ask another admin to do it.");
    if (!ROLE_INFO[user.role]?.staff) {
      throw new HttpError(400, `${roleLabel(user.role)} logins keep their role: they belong to their ${user.role === "CANDIDATE" ? "candidate record" : "client"}.`);
    }
    if (!ROLE_INFO[patch.role]?.staff) {
      throw new HttpError(400, `Staff accounts can't become ${roleLabel(patch.role)} logins. Invite the person with that role instead.`);
    }
    if (!roleChangeOptions(actor.role, user.role).includes(patch.role)) throw new HttpError(403, `You can't give the ${roleLabel(patch.role)} role.`);
    await assertKeepsASuperAdmin(user, "change the role of");
    $set.role = patch.role;
    events.push({ action: "USER_ROLE_CHANGED", summary: `Changed ${describe(user)} from ${roleLabel(user.role)} to ${roleLabel(patch.role)}` });
  }

  const wasActive = user.isActive !== false;
  if (patch.isActive !== undefined && patch.isActive !== wasActive) {
    if (self) throw new HttpError(403, "You can't deactivate your own account.");
    if (!patch.isActive) {
      await assertKeepsASuperAdmin(user, "deactivate");
      $set.isActive = false;
      $set.deactivatedAt = new Date();
      signOut = true;
      events.push({ action: "USER_DEACTIVATED", summary: `Deactivated ${describe(user)}` });
    } else {
      $set.isActive = true;
      $unset.deactivatedAt = 1;
      events.push({ action: "USER_REACTIVATED", summary: `Reactivated ${describe(user)}` });
    }
  }

  const details = [$set.name ? `name to "${$set.name}"` : null, $set.email ? `email to ${$set.email}` : null].filter(Boolean);
  if (details.length) events.unshift({ action: "USER_UPDATED", summary: `Changed ${describe(user)}: ${details.join(", ")}` });
  if (!events.length) return getUserRow(String(user._id));

  const update: Record<string, unknown> = {};
  if (Object.keys($set).length) update.$set = $set;
  if (Object.keys($unset).length) update.$unset = $unset;
  if (signOut) update.$inc = { tokenVersion: 1 };
  try {
    const res = await User.updateOne({ _id: user._id, ...LIVE }, update, { runValidators: true });
    if (res.matchedCount === 0) throw new HttpError(404, "User not found. They may have been deleted.");
  } catch (err) {
    if (isDuplicateKey(err)) throw new HttpError(409, `Another account already uses ${email}.`);
    throw err;
  }
  forgetSessionUser(String(user._id));

  if (signOut) {
    await disconnectExtensions(user._id);
    await cancelOpenLinks(user._id, actor.id);
  } else if ($set.email) {
    // A password-reset link that went to the old address must not keep working.
    await Invite.updateMany({ kind: "PASSWORD_RESET", userId: user._id, acceptedAt: null, revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: actor.id } });
  }

  const before = { name: user.name, email: user.email, role: user.role, isActive: wasActive };
  const after = { ...before, ...$set };
  delete (after as Record<string, unknown>).deactivatedAt;
  for (const e of events) {
    await audit({ actorId: actor.id, action: e.action, entityType: "USER", entityId: user._id, summary: e.summary, before, after, ip: actor.ip });
  }
  return getUserRow(String(user._id));
}

export async function deleteUser(actor: Actor, id: string): Promise<void> {
  await connectDB();
  await assertMayManageUsers(actor);
  const user = await loadUser(id);
  assertManageable(actor, user, "delete");
  await assertKeepsASuperAdmin(user, "delete");

  const now = new Date();
  const scrambled = await hashPassword(randomBytes(24).toString("base64url"));
  const res = await User.updateOne(
    { _id: user._id, ...LIVE },
    {
      $set: {
        deletedAt: now,
        isActive: false,
        deactivatedAt: user.deactivatedAt ?? now,
        // Frees the address, so the same person can be invited again later.
        email: `deleted+${user._id}.${now.getTime()}@deleted.invalid`,
        passwordHash: scrambled,
      },
      $inc: { tokenVersion: 1 },
    }
  );
  if (res.matchedCount === 0) throw new HttpError(404, "User not found. They may have been deleted.");
  forgetSessionUser(String(user._id));
  await disconnectExtensions(user._id);
  await cancelOpenLinks(user._id, actor.id);
  await audit({
    actorId: actor.id,
    action: "USER_DELETED",
    entityType: "USER",
    entityId: user._id,
    summary: `Deleted ${describe(user)}, ${roleLabel(user.role)}`,
    before: { name: user.name, email: user.email, role: user.role },
    ip: actor.ip,
  });
}

export async function signOutEverywhere(actor: Actor, id: string): Promise<{ extensionsDisconnected: number }> {
  await connectDB();
  await assertMayManageUsers(actor);
  const user = await loadUser(id);
  assertManageable(actor, user, "sign out");
  await User.updateOne({ _id: user._id, ...LIVE }, { $inc: { tokenVersion: 1 } });
  forgetSessionUser(String(user._id));
  const extensionsDisconnected = await disconnectExtensions(user._id);
  await audit({
    actorId: actor.id,
    action: "USER_SIGNED_OUT",
    entityType: "USER",
    entityId: user._id,
    summary: `Signed ${describe(user)} out of every device${extensionsDisconnected ? ` and disconnected ${extensionsDisconnected} extension${extensionsDisconnected === 1 ? "" : "s"}` : ""}`,
    ip: actor.ip,
  });
  return { extensionsDisconnected };
}

export interface CandidateOption {
  id: string;
  name: string;
  email: string;
  login: { email: string; isActive: boolean } | null;
  invitePending: boolean;
}

/** Candidates to pick from when inviting someone with the Candidate role, with whether each already has a login or an open invite. */
export async function candidateOptions(q?: string): Promise<CandidateOption[]> {
  await connectDB();
  const filter: Record<string, unknown> = {};
  const text = q?.trim().slice(0, 100);
  if (text) {
    const re = new RegExp(escapeRegex(text), "i");
    filter.$or = [{ name: re }, { email: re }];
  }
  const candidates = await Candidate.find(filter).sort({ updatedAt: -1 }).limit(15).select("name email").lean<Array<{ _id: Types.ObjectId; name: string; email?: string }>>();
  const ids = candidates.map((c) => c._id);
  const [logins, invites] = await Promise.all([
    User.find({ role: "CANDIDATE", candidateId: { $in: ids }, ...LIVE }).select("candidateId email isActive").lean<Array<{ candidateId: Types.ObjectId; email: string; isActive?: boolean }>>(),
    Invite.find({ kind: "INVITE", candidateId: { $in: ids }, acceptedAt: null, revokedAt: null, expiresAt: { $gt: new Date() } }).select("candidateId").lean<Array<{ candidateId: Types.ObjectId }>>(),
  ]);
  const loginBy = new Map(logins.map((l) => [String(l.candidateId), { email: l.email, isActive: l.isActive !== false }]));
  const invited = new Set(invites.map((i) => String(i.candidateId)));
  return candidates.map((c) => ({
    id: String(c._id),
    name: c.name,
    email: c.email ?? "",
    login: loginBy.get(String(c._id)) ?? null,
    invitePending: invited.has(String(c._id)),
  }));
}
