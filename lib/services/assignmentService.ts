import { Types } from "mongoose";
import { HttpError } from "@/lib/api/http";
import { ensurePermissionsLoaded, hasPermission } from "@/lib/auth/rbac";
import { STAFF_ROLES, isRole, rankOf } from "@/lib/auth/roles";
import { assertCandidateAccess, peopleInScope } from "@/lib/auth/scope";
import { connectDB } from "@/lib/db/mongodb";
import { Candidate } from "@/lib/models/Candidate";
import { User } from "@/lib/models/User";
import type { Role } from "@/lib/models/enums";
import { audit } from "./auditService";
import { unitLabels } from "./orgService";
import type { Actor } from "./userAdminService";

/**
 * Who works on a candidate. Candidate.assigneeIds holds everyone assigned; assignedRecruiterId is the main one (new
 * applications are filed under them) and is always one of assigneeIds. Only this file writes either after creation.
 */

export interface Assignee {
  id: string;
  name: string;
  role: Role;
  isActive: boolean;
}

export interface AssignOption extends Assignee {
  units: string[];
}

export interface AssignmentView {
  assignees: Assignee[];
  /** People the viewer may add or remove. Empty when they can't assign. */
  options: AssignOption[];
  /** Assigned people the viewer can't take off: they belong to someone else's department. */
  locked: string[];
  canAssign: boolean;
}

interface Assigned {
  assigneeIds?: Types.ObjectId[] | null;
  assignedRecruiterId?: Types.ObjectId | null;
}

/** Everyone assigned to a candidate, including records saved before several people could be. */
export const assigneeIdsOf = (c: Assigned): string[] => (c.assigneeIds?.length ? c.assigneeIds.map(String) : c.assignedRecruiterId ? [String(c.assignedRecruiterId)] : []);

type LeanPerson = { _id: Types.ObjectId; name: string; role: Role; isActive?: boolean; departmentIds?: Types.ObjectId[]; teamIds?: Types.ObjectId[] };
const toAssignee = (u: LeanPerson): Assignee => ({ id: String(u._id), name: u.name, role: u.role, isActive: u.isActive !== false });

/** Names for the people assigned to each of these candidates, by candidate id. */
export async function assigneesByCandidate(candidates: Array<Assigned & { _id: unknown }>): Promise<Map<string, Assignee[]>> {
  const ids = [...new Set(candidates.flatMap(assigneeIdsOf))];
  const people = ids.length ? await User.find({ _id: { $in: ids }, deletedAt: null }).select("name role isActive").lean<LeanPerson[]>() : [];
  const byId = new Map(people.map((p) => [String(p._id), toAssignee(p)]));
  return new Map(candidates.map((c) => [String(c._id), assigneeIdsOf(c).flatMap((id) => byId.get(id) ?? [])]));
}

export async function mayAssign(role: Role): Promise<boolean> {
  await ensurePermissionsLoaded();
  return (role === "SUPER_ADMIN" || role === "ADMIN") && hasPermission(role, "candidates:write");
}

/** Active staff the actor may assign: anyone for a super admin; themselves and the people they handle for an admin. */
async function assignable(actor: Pick<Actor, "id" | "role">): Promise<LeanPerson[]> {
  const people = await peopleInScope({ sub: actor.id, role: actor.role });
  return User.find({ deletedAt: null, isActive: { $ne: false }, role: { $in: STAFF_ROLES }, ...(people ? { _id: { $in: people } } : {}) })
    .select("name role isActive departmentIds teamIds")
    .lean<LeanPerson[]>();
}

export async function getAssignment(actor: Pick<Actor, "id" | "role">, candidateId: string): Promise<AssignmentView> {
  await connectDB();
  await assertCandidateAccess({ sub: actor.id, role: actor.role }, candidateId);
  const candidate = await Candidate.findById(candidateId).select("assigneeIds assignedRecruiterId").lean<Assigned & { _id: Types.ObjectId }>();
  if (!candidate) throw new HttpError(404, "Candidate not found");
  const canAssign = await mayAssign(actor.role);
  const [assignees, people, labels] = await Promise.all([assigneesByCandidate([candidate]), canAssign ? assignable(actor) : [], unitLabels()]);
  const scope = canAssign ? await peopleInScope({ sub: actor.id, role: actor.role }) : [];
  const locked = scope ? assigneeIdsOf(candidate).filter((id) => !scope.some((p) => String(p) === id)) : [];
  const options = people
    .filter((p) => isRole(p.role))
    .map((p) => ({ ...toAssignee(p), units: labels(p).map((u) => u.label) }))
    .sort((a, b) => rankOf(b.role) - rankOf(a.role) || a.name.localeCompare(b.name));
  return { assignees: assignees.get(String(candidate._id)) ?? [], options, locked, canAssign };
}

/**
 * Sets who works on a candidate. An admin can add or remove only themselves and the people they handle; anyone else already
 * assigned stays, and at least one of the admin's own people must remain (or the candidate would vanish from their view).
 */
export async function setAssignees(actor: Actor, candidateId: string, wanted: string[]): Promise<AssignmentView> {
  await connectDB();
  if (!(await mayAssign(actor.role))) throw new HttpError(403, "Only admins and super admins can assign candidates.");
  await assertCandidateAccess({ sub: actor.id, role: actor.role }, candidateId);
  const candidate = await Candidate.findById(candidateId).select("name assigneeIds assignedRecruiterId").lean<Assigned & { _id: Types.ObjectId; name: string }>();
  if (!candidate) throw new HttpError(404, "Candidate not found");

  const before = assigneeIdsOf(candidate);
  const want = [...new Set(wanted)];
  const [options, scope] = await Promise.all([assignable(actor), peopleInScope({ sub: actor.id, role: actor.role })]);
  const inScope = (id: string) => !scope || scope.some((p) => String(p) === id);

  const added = want.filter((id) => !before.includes(id));
  if (added.some((id) => !options.some((o) => String(o._id) === id))) {
    throw new HttpError(403, scope ? "You can only assign yourself and active people in the departments and teams you handle." : "One of those people no longer has an active staff account.");
  }
  const after = [...before.filter((id) => want.includes(id) || !inScope(id)), ...added];
  if (scope && !after.some(inScope)) throw new HttpError(400, "Keep at least one of your own people on this candidate. To hand it to another department, ask a super admin.");

  const removed = before.filter((id) => !after.includes(id));
  if (!added.length && !removed.length) return getAssignment(actor, candidateId);

  const main = candidate.assignedRecruiterId ? String(candidate.assignedRecruiterId) : "";
  const next = after.includes(main) ? main : after[0];
  await Candidate.updateOne({ _id: candidate._id }, next ? { $set: { assigneeIds: after, assignedRecruiterId: next } } : { $set: { assigneeIds: [] }, $unset: { assignedRecruiterId: 1 } });

  const names = new Map((await User.find({ _id: { $in: [...added, ...removed] } }).select("name").lean()).map((u) => [String(u._id), u.name]));
  const list = (ids: string[]) => ids.map((id) => names.get(id) ?? "a deleted user").join(", ");
  await audit({
    actorId: actor.id,
    action: "CANDIDATE_ASSIGNED",
    entityType: "CANDIDATE",
    entityId: candidate._id,
    summary: [added.length ? `Assigned ${candidate.name} to ${list(added)}` : "", removed.length ? `${added.length ? "and removed" : "Removed"} ${list(removed)}${added.length ? "" : ` from ${candidate.name}`}` : ""].filter(Boolean).join(" "),
    before: { assigneeIds: before },
    after: { assigneeIds: after },
    ip: actor.ip,
  });
  return getAssignment(actor, candidateId);
}

/** Takes a deleted user off their candidates. A candidate left with nobody goes to `fallbackId`, so none gets lost. */
export async function handOverCandidates(userId: Types.ObjectId, fallbackId: string): Promise<number> {
  const rows = await Candidate.find({ $or: [{ assigneeIds: userId }, { assignedRecruiterId: userId }] })
    .select("assigneeIds assignedRecruiterId")
    .lean<Array<Assigned & { _id: Types.ObjectId }>>();
  let handedOver = 0;
  for (const c of rows) {
    let left = assigneeIdsOf(c).filter((id) => id !== String(userId));
    if (!left.length) {
      left = [fallbackId];
      handedOver++;
    }
    const main = String(c.assignedRecruiterId ?? "");
    await Candidate.updateOne({ _id: c._id }, { $set: { assigneeIds: left, assignedRecruiterId: left.includes(main) ? main : left[0] } });
  }
  return handedOver;
}
