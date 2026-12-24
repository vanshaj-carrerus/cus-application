import { PERMISSIONS, ROLES, type Permission, type Role } from "@/lib/models/enums";

/**
 * Roles, ranks and the permission catalogue: plain data and rules, no database. The server enforces these; the admin screens
 * import the same functions only to grey out what the server would refuse anyway.
 */

export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const isRole = (value: unknown): value is Role => typeof value === "string" && (ROLES as readonly string[]).includes(value);
export const isPermission = (value: unknown): value is Permission => typeof value === "string" && value in PERMISSIONS;

export interface RoleInfo {
  label: string;
  description: string;
  /** Higher outranks lower. People manage only users ranked below them; super admins manage everyone. */
  rank: number;
  /** Staff work inside the company. Candidate and client logins come from outside and must only ever see their own records. */
  staff: boolean;
}

export const ROLE_INFO: Record<Role, RoleInfo> = {
  SUPER_ADMIN: { label: "Super admin", description: "Everything, including roles and permissions. Can't be restricted.", rank: 100, staff: true },
  ADMIN: { label: "Admin", description: "Runs the workspace: manages users and sees all data.", rank: 80, staff: true },
  RECRUITER: { label: "Recruiter", description: "Works with candidates, jobs and applications.", rank: 50, staff: true },
  HIRING_MANAGER: { label: "Hiring manager", description: "Reviews candidates and their applications.", rank: 50, staff: true },
  CLIENT: { label: "Client", description: "Client company login. Not available yet: client data separation isn't built.", rank: 20, staff: false },
  CANDIDATE: { label: "Candidate", description: "Signs in to the candidate portal to follow and run their own applications.", rank: 10, staff: false },
};

export const STAFF_ROLES: Role[] = ROLES.filter((r) => ROLE_INFO[r].staff);
export const roleLabel = (role: Role) => ROLE_INFO[role]?.label ?? role;
export const rankOf = (role: Role) => ROLE_INFO[role]?.rank ?? 0;

export const PERMISSION_GROUPS = ["Jobs", "Candidates", "Applications", "Resumes", "Insights", "Clients", "Administration"] as const;

export interface PermissionInfo {
  group: (typeof PERMISSION_GROUPS)[number];
  label: string;
  description: string;
  /** false: no screen or API checks it yet, so changing it has no effect today. */
  inUse: boolean;
}

export const PERMISSION_INFO: Record<Permission, PermissionInfo> = {
  "jobs:read": { group: "Jobs", label: "View jobs", description: "See the job list and job details.", inUse: true },
  "jobs:write": { group: "Jobs", label: "Edit jobs", description: "Add and change jobs and run AI job analysis.", inUse: true },
  "jobs:sync": { group: "Jobs", label: "Import jobs", description: "Pull new jobs from the job feed.", inUse: true },
  "candidates:read": { group: "Candidates", label: "View candidates", description: "See every candidate's profile and saved answers, and use AI search.", inUse: true },
  "candidates:write": { group: "Candidates", label: "Edit candidates", description: "Add, change and delete candidates, upload resumes and set up candidate portal logins.", inUse: true },
  "matching:read": { group: "Candidates", label: "View job matches", description: "See candidate-to-job match scores.", inUse: false },
  "matching:write": { group: "Candidates", label: "Run matching", description: "Create and change job matches.", inUse: false },
  "applications:read": { group: "Applications", label: "View applications", description: "See applications and their attempts. Candidates only ever see their own.", inUse: true },
  "applications:write": { group: "Applications", label: "Edit applications", description: "Create, change and delete applications.", inUse: true },
  "applications:approve": { group: "Applications", label: "Approve applications", description: "Approve applications before they go out.", inUse: false },
  "assist:use": { group: "Applications", label: "Apply with the extensions", description: "Find jobs, prepare resumes and apply through the browser extensions. Candidates only for themselves.", inUse: true },
  "autoapply:manage": { group: "Applications", label: "Manage auto-apply", description: "Edit candidates' auto-apply profiles and import jobs for auto-apply.", inUse: true },
  "resumes:read": { group: "Resumes", label: "View resumes", description: "See resumes and their versions.", inUse: true },
  "resumes:write": { group: "Resumes", label: "Edit resumes", description: "Tailor resumes, write cover letters and run resume analysis.", inUse: true },
  "analytics:read": { group: "Insights", label: "View analytics", description: "See analytics and AI insights.", inUse: true },
  "ai:copilot": { group: "Insights", label: "AI copilot", description: "Use the AI copilot.", inUse: false },
  "clients:read": { group: "Clients", label: "View clients", description: "See client companies.", inUse: false },
  "clients:write": { group: "Clients", label: "Edit clients", description: "Manage client companies.", inUse: false },
  "admin:manage": { group: "Administration", label: "System admin", description: "Open the Admin page: system health and AI usage.", inUse: true },
  "users:manage": { group: "Administration", label: "Manage users", description: "Invite people and edit, deactivate or delete users ranked below them.", inUse: true },
};

/** Permissions whose screens already limit a candidate to their own records. Any other one would show a candidate login everyone's data. */
export const CANDIDATE_GRANTABLE: readonly Permission[] = ["applications:read", "assist:use"];

/** Super admins always have everything; client logins keep their defaults until client data separation exists. */
export const isRoleEditable = (role: Role) => role !== "SUPER_ADMIN" && role !== "CLIENT";

export function canGrant(role: Role, permission: Permission): boolean {
  if (!isRoleEditable(role)) return false;
  if (role === "CANDIDATE") return CANDIDATE_GRANTABLE.includes(permission);
  return true;
}

export function defaultPermissions(role: Role): Permission[] {
  if (role === "SUPER_ADMIN") return [...ALL_PERMISSIONS];
  return ALL_PERMISSIONS.filter((p) => (PERMISSIONS[p] as readonly Role[]).includes(role));
}

/** What an admin changed for a role, relative to its defaults (a RolePermission document). */
export interface PermissionOverride {
  added?: readonly string[];
  removed?: readonly string[];
}

/**
 * A role's permissions: its defaults, plus what an admin added, minus what an admin removed. Stored as a difference so that a
 * permission added to the defaults in a later release reaches every role that didn't explicitly turn it off.
 */
export function effectivePermissions(role: Role, override?: PermissionOverride | null): Permission[] {
  if (role === "SUPER_ADMIN") return [...ALL_PERMISSIONS];
  const set = new Set(defaultPermissions(role));
  if (override && isRoleEditable(role)) {
    for (const p of override.added ?? []) if (isPermission(p) && canGrant(role, p)) set.add(p);
    for (const p of override.removed ?? []) if (isPermission(p)) set.delete(p);
  }
  return ALL_PERMISSIONS.filter((p) => set.has(p));
}

/** The override that turns a role's defaults into `wanted`. Both lists empty means "use the defaults". */
export function overrideFor(role: Role, wanted: readonly Permission[]): { added: Permission[]; removed: Permission[] } {
  const defaults = new Set(defaultPermissions(role));
  const want = new Set(wanted);
  return {
    added: ALL_PERMISSIONS.filter((p) => want.has(p) && !defaults.has(p)),
    removed: ALL_PERMISSIONS.filter((p) => !want.has(p) && defaults.has(p)),
  };
}

/** Whether someone with the `actor` role may manage (edit, deactivate, delete, reset) a user with the `target` role. */
export const outranks = (actor: Role, target: Role) => actor === "SUPER_ADMIN" || rankOf(actor) > rankOf(target);

/** Roles someone may invite people as. Client logins stay off until client data separation exists. */
export const invitableRoles = (actor: Role): Role[] => ROLES.filter((r) => r !== "CLIENT" && outranks(actor, r));

/** Roles `actor` may move a user with the `current` role to. Candidate and client logins keep their role: they're tied to their records. */
export function roleChangeOptions(actor: Role, current: Role): Role[] {
  if (!ROLE_INFO[current]?.staff || !outranks(actor, current)) return [];
  return STAFF_ROLES.filter((r) => outranks(actor, r));
}

export type InviteStatus = "PENDING" | "EXPIRED" | "ACCEPTED" | "REVOKED";

export function inviteStatus(
  invite: { acceptedAt?: Date | string | null; revokedAt?: Date | string | null; expiresAt: Date | string },
  now: number
): InviteStatus {
  if (invite.acceptedAt) return "ACCEPTED";
  if (invite.revokedAt) return "REVOKED";
  return new Date(invite.expiresAt).getTime() <= now ? "EXPIRED" : "PENDING";
}

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PASSWORD_MIN_LENGTH = 8;

/** Why a new password isn't acceptable, or null when it is. Shared by the form (as a hint) and the server (as the rule). */
export function passwordProblem(password: string, email?: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  // bcrypt only looks at the first 72 bytes; anything after that would silently not count.
  if (new TextEncoder().encode(password).length > 72) return "Use at most 72 characters.";
  if (/^(.)\1+$/.test(password)) return "Don't use one character repeated.";
  if (email && password.trim().toLowerCase() === email.trim().toLowerCase()) return "Don't use your email address as the password.";
  if (!/[A-Za-z]/.test(password) || !/[^A-Za-z]/.test(password)) return "Mix letters with at least one number or symbol.";
  return null;
}
