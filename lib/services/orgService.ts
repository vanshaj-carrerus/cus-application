import { Types } from "mongoose";
import { HttpError } from "@/lib/api/http";
import { MANAGED_ROLES, areaOf, type Area } from "@/lib/auth/scope";
import { connectDB } from "@/lib/db/mongodb";
import { Department, Team } from "@/lib/models/Department";
import { Invite } from "@/lib/models/Invite";
import { User } from "@/lib/models/User";
import type { Role } from "@/lib/models/enums";
import { audit } from "./auditService";
import type { Actor } from "./userAdminService";

/** Departments and teams: super admins manage them; admins see the ones they handle, to place their people in. */

export interface UnitIds {
  departmentIds: string[];
  teamIds: string[];
}

export interface OrgTeam {
  id: string;
  name: string;
  people: number;
}

export interface OrgDepartment {
  id: string;
  name: string;
  /** False: the viewer only handles some of its teams, so they can't place anyone in the department itself. */
  whole: boolean;
  /** Everyone placed in the department or in one of its teams (of those the viewer handles), counted once. */
  people: number;
  teams: OrgTeam[];
}

export interface OrgView {
  canEdit: boolean;
  departments: OrgDepartment[];
}

const has = (ids: Types.ObjectId[], id: unknown) => ids.some((x) => String(x) === String(id));
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

export async function listOrg(actor: Pick<Actor, "id" | "role">): Promise<OrgView> {
  await connectDB();
  const [area, departments, teams, people] = await Promise.all([
    areaOf({ sub: actor.id, role: actor.role }),
    Department.find({}).lean(),
    Team.find({}).lean(),
    User.find({ deletedAt: null, $or: [{ "departmentIds.0": { $exists: true } }, { "teamIds.0": { $exists: true } }] })
      .select("departmentIds teamIds")
      .lean<Array<{ departmentIds?: Types.ObjectId[]; teamIds?: Types.ObjectId[] }>>(),
  ]);
  const view = departments.map((d) => {
    const whole = !area || has(area.departmentIds, d._id);
    const own = teams.filter((t) => String(t.departmentId) === String(d._id) && (whole || has(area!.teamIds, t._id)));
    return {
      id: String(d._id),
      name: d.name,
      whole,
      people: people.filter((p) => (whole && has(p.departmentIds ?? [], d._id)) || own.some((t) => has(p.teamIds ?? [], t._id))).length,
      teams: own
        .map((t) => ({ id: String(t._id), name: t.name, people: people.filter((p) => has(p.teamIds ?? [], t._id)).length }))
        .sort(byName),
    };
  });
  return { canEdit: actor.role === "SUPER_ADMIN", departments: view.filter((d) => d.whole || d.teams.length).sort(byName) };
}

function assertSuper(actor: Actor) {
  if (actor.role !== "SUPER_ADMIN") throw new HttpError(403, "Only super admins can change departments and teams.");
}

function cleanName(raw: string): { name: string; nameKey: string } {
  const name = raw.trim().replace(/\s+/g, " ").slice(0, 60);
  if (!name) throw new HttpError(400, "Enter a name.");
  return { name, nameKey: name.toLowerCase() };
}

/** Runs a write, turning a duplicate-name error into a message for the person. */
async function unique<T>(run: () => Promise<T>, message: string): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) throw new HttpError(409, message);
    throw err;
  }
}

const log = (actor: Actor, id: unknown, summary: string) =>
  audit({ actorId: actor.id, action: "ORG_CHANGED", entityType: "ORG", entityId: String(id), summary, ip: actor.ip });

async function findDepartment(id: string) {
  const d = Types.ObjectId.isValid(id) ? await Department.findById(id) : null;
  if (!d) throw new HttpError(404, "That department no longer exists.");
  return d;
}

async function findTeam(id: string) {
  const t = Types.ObjectId.isValid(id) ? await Team.findById(id) : null;
  if (!t) throw new HttpError(404, "That team no longer exists.");
  return t;
}

export async function createDepartment(actor: Actor, rawName: string): Promise<OrgView> {
  assertSuper(actor);
  await connectDB();
  const n = cleanName(rawName);
  const d = await unique(() => Department.create(n), `There's already a department called ${n.name}.`);
  await log(actor, d._id, `Added the ${n.name} department`);
  return listOrg(actor);
}

export async function renameDepartment(actor: Actor, id: string, rawName: string): Promise<OrgView> {
  assertSuper(actor);
  await connectDB();
  const d = await findDepartment(id);
  const n = cleanName(rawName);
  if (n.name === d.name) return listOrg(actor);
  await unique(() => Department.updateOne({ _id: d._id }, { $set: n }), `There's already a department called ${n.name}.`);
  await log(actor, d._id, `Renamed the ${d.name} department to ${n.name}`);
  return listOrg(actor);
}

/** Deletes a department and its teams. People keep their accounts and candidates; they're just no longer placed there. */
export async function deleteDepartment(actor: Actor, id: string): Promise<OrgView> {
  assertSuper(actor);
  await connectDB();
  const d = await findDepartment(id);
  const teamIds = await Team.find({ departmentId: d._id }).distinct("_id");
  const pull = { $pull: { departmentIds: d._id, teamIds: { $in: teamIds } } };
  await User.updateMany({}, pull);
  await Invite.updateMany({}, pull);
  await Team.deleteMany({ departmentId: d._id });
  await d.deleteOne();
  await log(actor, d._id, `Deleted the ${d.name} department${teamIds.length ? ` and its ${teamIds.length} team${teamIds.length === 1 ? "" : "s"}` : ""}`);
  return listOrg(actor);
}

export async function createTeam(actor: Actor, departmentId: string, rawName: string): Promise<OrgView> {
  assertSuper(actor);
  await connectDB();
  const d = await findDepartment(departmentId);
  const n = cleanName(rawName);
  const t = await unique(() => Team.create({ ...n, departmentId: d._id }), `${d.name} already has a team called ${n.name}.`);
  await log(actor, t._id, `Added the ${n.name} team to ${d.name}`);
  return listOrg(actor);
}

export async function renameTeam(actor: Actor, id: string, rawName: string): Promise<OrgView> {
  assertSuper(actor);
  await connectDB();
  const t = await findTeam(id);
  const n = cleanName(rawName);
  if (n.name === t.name) return listOrg(actor);
  await unique(() => Team.updateOne({ _id: t._id }, { $set: n }), `That department already has a team called ${n.name}.`);
  await log(actor, t._id, `Renamed the ${t.name} team to ${n.name}`);
  return listOrg(actor);
}

/**
 * Deletes a team. Its recruiters and hiring managers move to the department itself, so its admins still see them. An admin
 * who handled only this team is NOT moved: that would hand them the whole department.
 */
export async function deleteTeam(actor: Actor, id: string): Promise<OrgView> {
  assertSuper(actor);
  await connectDB();
  const t = await findTeam(id);
  const members = { teamIds: t._id, role: { $in: MANAGED_ROLES } };
  await User.updateMany(members, { $addToSet: { departmentIds: t.departmentId } });
  await Invite.updateMany(members, { $addToSet: { departmentIds: t.departmentId } });
  await User.updateMany({ teamIds: t._id }, { $pull: { teamIds: t._id } });
  await Invite.updateMany({ teamIds: t._id }, { $pull: { teamIds: t._id } });
  await t.deleteOne();
  await log(actor, t._id, `Deleted the ${t.name} team`);
  return listOrg(actor);
}

/* ---------- placing people ---------- */

const covers = (area: Area | null, kind: "department" | "team", id: string) => !area || has(kind === "department" ? area.departmentIds : area.teamIds, id);

/** The units that still exist, without duplicates. */
async function existing(units: UnitIds): Promise<UnitIds> {
  const valid = (ids: string[]) => ids.filter((id) => Types.ObjectId.isValid(id));
  const [departments, teams] = await Promise.all([
    Department.find({ _id: { $in: valid(units.departmentIds) } }).distinct("_id"),
    Team.find({ _id: { $in: valid(units.teamIds) } }).distinct("_id"),
  ]);
  return { departmentIds: departments.map(String), teamIds: teams.map(String) };
}

/**
 * Checks the departments and teams wanted for someone. Super admins place anyone anywhere. Others may only add or remove
 * units they handle (the person's other units stay), and must leave the person in at least one.
 */
export async function checkUnits(actor: Pick<Actor, "id" | "role">, role: Role, wanted: UnitIds, current: UnitIds = { departmentIds: [], teamIds: [] }): Promise<UnitIds> {
  if (role === "SUPER_ADMIN" || role === "CANDIDATE") return { departmentIds: [], teamIds: [] };
  const units = await existing(wanted);
  if (units.departmentIds.length !== new Set(wanted.departmentIds).size || units.teamIds.length !== new Set(wanted.teamIds).size) {
    throw new HttpError(409, "One of those departments or teams no longer exists. Reload the page and try again.");
  }
  const area = await areaOf({ sub: actor.id, role: actor.role });
  if (!area) return units;
  const changed = (a: string[], b: string[]) => [...a.filter((x) => !b.includes(x)), ...b.filter((x) => !a.includes(x))];
  const outside =
    changed(units.departmentIds, current.departmentIds).some((id) => !covers(area, "department", id)) ||
    changed(units.teamIds, current.teamIds).some((id) => !covers(area, "team", id));
  if (outside) throw new HttpError(403, "You can only use the departments and teams you handle.");
  if (!units.departmentIds.length && !units.teamIds.length) {
    throw new HttpError(
      400,
      area.departmentIds.length || area.teamIds.length ? "Pick at least one department or team." : "You don't handle any department or team yet. Ask a super admin to give you one."
    );
  }
  return units;
}

/** For an invite being accepted: its units that still exist and that the person who sent it still handles. */
export async function unitsStillGrantable(inviter: { id: string; role: Role }, units: UnitIds): Promise<UnitIds> {
  const [still, area] = await Promise.all([existing(units), areaOf({ sub: inviter.id, role: inviter.role })]);
  return { departmentIds: still.departmentIds.filter((id) => covers(area, "department", id)), teamIds: still.teamIds.filter((id) => covers(area, "team", id)) };
}

export interface UnitRef {
  kind: "department" | "team";
  id: string;
  /** "Sales", or "Sales › Team A" for a team. */
  label: string;
}

/** Turns stored unit ids into names, for many people at once. */
export async function unitLabels(): Promise<(units: { departmentIds?: unknown[]; teamIds?: unknown[] }) => UnitRef[]> {
  const [departments, teams] = await Promise.all([Department.find({}).select("name").lean(), Team.find({}).select("name departmentId").lean()]);
  const dept = new Map(departments.map((d) => [String(d._id), d.name]));
  const team = new Map(teams.map((t) => [String(t._id), `${dept.get(String(t.departmentId)) ?? "?"} › ${t.name}`]));
  const refs = (kind: UnitRef["kind"], ids: unknown[] | undefined, names: Map<string, string>) =>
    (ids ?? []).flatMap((id) => (names.has(String(id)) ? [{ kind, id: String(id), label: names.get(String(id))! }] : []));
  return (u) => [...refs("department", u.departmentIds, dept), ...refs("team", u.teamIds, team)].sort((a, b) => a.label.localeCompare(b.label));
}
