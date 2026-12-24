import { Types } from "mongoose";
import { HttpError } from "@/lib/api/http";
import { connectDB } from "@/lib/db/mongodb";
import { Candidate } from "@/lib/models/Candidate";
import { Team } from "@/lib/models/Department";
import { User } from "@/lib/models/User";
import type { Role } from "@/lib/models/enums";

/**
 * Whose records someone may see and change. Permissions (rbac.ts) say WHAT a role can do; this says TO WHOM:
 *  - super admins: everyone and everything;
 *  - admins: candidates assigned to them or to a recruiter / hiring manager in the departments and teams they handle;
 *  - recruiters and hiring managers: candidates assigned to them;
 *  - candidate logins: their own record.
 * Every query reads the current assignments, so a change applies on the person's next request.
 */

export interface ScopeUser {
  sub: string;
  role: Role;
  /** Candidate logins only: from the signed session, never from the request. */
  candidateId?: string;
}

type Filter = Record<string, unknown>;

/** The staff an admin handles through departments and teams. Other admins are never among them. */
export const MANAGED_ROLES: Role[] = ["RECRUITER", "HIRING_MANAGER"];

const NOTHING: Filter = { _id: { $in: [] } };
const oid = (id: string) => new Types.ObjectId(id);

export interface Area {
  /** Departments handled as a whole. */
  departmentIds: Types.ObjectId[];
  /** Teams handled: those given one by one, plus every team of the departments above. */
  teamIds: Types.ObjectId[];
}

/** The departments and teams an admin handles. Null: all of them (super admin). Everyone else handles none. */
export async function areaOf(user: Pick<ScopeUser, "sub" | "role">): Promise<Area | null> {
  if (user.role === "SUPER_ADMIN") return null;
  if (user.role !== "ADMIN") return { departmentIds: [], teamIds: [] };
  await connectDB();
  const me = await User.findById(user.sub).select("departmentIds teamIds").lean<{ departmentIds?: Types.ObjectId[]; teamIds?: Types.ObjectId[] }>();
  const departmentIds = me?.departmentIds ?? [];
  const inDepartments = departmentIds.length ? await Team.find({ departmentId: { $in: departmentIds } }).distinct("_id") : [];
  return { departmentIds, teamIds: [...(me?.teamIds ?? []), ...(inDepartments as Types.ObjectId[])] };
}

const inArea = (area: Area): Filter => ({
  role: { $in: MANAGED_ROLES },
  $or: [{ departmentIds: { $in: area.departmentIds } }, { teamIds: { $in: area.teamIds } }],
});

/** The user themselves plus the staff they handle (deactivated ones too: their candidates still need someone). Null: everyone. */
export async function peopleInScope(user: Pick<ScopeUser, "sub" | "role">): Promise<Types.ObjectId[] | null> {
  const area = await areaOf(user);
  if (!area) return null;
  const self = oid(user.sub);
  if (!area.departmentIds.length && !area.teamIds.length) return [self];
  const people = await User.find({ deletedAt: null, ...inArea(area) }).distinct("_id");
  return [self, ...(people as Types.ObjectId[])];
}

/** A Candidate query matching only the candidates this person may work on ({} for a super admin). */
export async function candidateFilter(user: ScopeUser): Promise<Filter> {
  if (user.role === "CANDIDATE") return user.candidateId && Types.ObjectId.isValid(user.candidateId) ? { _id: oid(user.candidateId) } : NOTHING;
  const people = await peopleInScope(user);
  if (!people) return {};
  // assignedRecruiterId is always one of assigneeIds; candidates saved before assigneeIds existed only have the former.
  return { $or: [{ assigneeIds: { $in: people } }, { assignedRecruiterId: { $in: people } }] };
}

/** A filter for records that carry a candidateId (applications, resumes, matches, interviews…). */
export async function byCandidateFilter(user: ScopeUser): Promise<Filter> {
  if (user.role === "SUPER_ADMIN") return {};
  await connectDB();
  return { candidateId: { $in: await Candidate.find(await candidateFilter(user)).distinct("_id") } };
}

/** Whether this person may work on this candidate. Async: always await it. */
export async function canAccessCandidate(user: ScopeUser, candidateId: unknown): Promise<boolean> {
  const id = String(candidateId ?? "");
  if (!Types.ObjectId.isValid(id)) return false;
  if (user.role === "SUPER_ADMIN") return true;
  if (user.role === "CANDIDATE") return !!user.candidateId && id === user.candidateId;
  await connectDB();
  return !!(await Candidate.exists({ $and: [{ _id: oid(id) }, await candidateFilter(user)] }));
}

/** Answers 404 (not 403, which would confirm the record exists) unless this person may work on this candidate. */
export async function assertCandidateAccess(user: ScopeUser, candidateId: unknown, what = "Candidate"): Promise<void> {
  if (!(await canAccessCandidate(user, candidateId))) throw new HttpError(404, `${what} not found`);
}

/** A User query for the accounts someone sees in Users & roles: themselves, the staff they handle, and their candidates' logins. */
export async function userFilter(user: ScopeUser): Promise<Filter> {
  const area = await areaOf(user);
  if (!area) return {};
  const candidates = await byCandidateFilter(user);
  return { $or: [{ _id: oid(user.sub) }, inArea(area), { role: "CANDIDATE", ...candidates }] };
}

/** An Invite query on the same terms, plus every invite they sent themselves. */
export async function inviteFilter(user: ScopeUser): Promise<Filter> {
  const area = await areaOf(user);
  if (!area) return {};
  const candidates = await byCandidateFilter(user);
  return { $or: [{ invitedBy: oid(user.sub) }, inArea(area), { role: "CANDIDATE", ...candidates }] };
}
