import { test } from "node:test";
import assert from "node:assert/strict";
import { PERMISSIONS, ROLES } from "@/lib/models/enums";
import {
  ALL_PERMISSIONS,
  CANDIDATE_GRANTABLE,
  PERMISSION_INFO,
  ROLE_INFO,
  canGrant,
  defaultPermissions,
  effectivePermissions,
  inviteStatus,
  invitableRoles,
  isRoleEditable,
  outranks,
  overrideFor,
  passwordProblem,
  roleChangeOptions,
} from "./roles";

test("every permission and role has screen text", () => {
  for (const p of ALL_PERMISSIONS) assert.ok(PERMISSION_INFO[p]?.label, `missing PERMISSION_INFO for ${p}`);
  for (const r of ROLES) assert.ok(ROLE_INFO[r]?.label, `missing ROLE_INFO for ${r}`);
});

test("defaults match the matrix in enums.ts", () => {
  for (const role of ROLES.filter((r) => r !== "SUPER_ADMIN")) {
    const expected = ALL_PERMISSIONS.filter((p) => (PERMISSIONS[p] as readonly string[]).includes(role));
    assert.deepEqual(defaultPermissions(role), expected, role);
  }
  assert.deepEqual(defaultPermissions("SUPER_ADMIN"), ALL_PERMISSIONS);
});

test("super admins always hold everything, whatever is stored", () => {
  assert.deepEqual(effectivePermissions("SUPER_ADMIN", { removed: ALL_PERMISSIONS }), ALL_PERMISSIONS);
  assert.equal(isRoleEditable("SUPER_ADMIN"), false);
});

test("overrides add and remove on top of the defaults", () => {
  const perms = effectivePermissions("RECRUITER", { added: ["users:manage"], removed: ["jobs:read"] });
  assert.ok(perms.includes("users:manage"));
  assert.ok(!perms.includes("jobs:read"));
  assert.ok(perms.includes("candidates:read"), "untouched defaults stay");
});

test("unknown permissions in a stored override are ignored", () => {
  assert.deepEqual(effectivePermissions("RECRUITER", { added: ["nonsense:thing"] }), defaultPermissions("RECRUITER"));
});

test("candidate logins can never be given permissions that show other people's data", () => {
  for (const p of ALL_PERMISSIONS) assert.equal(canGrant("CANDIDATE", p), CANDIDATE_GRANTABLE.includes(p), p);
  const perms = effectivePermissions("CANDIDATE", { added: ["candidates:read", "users:manage", "admin:manage"] });
  assert.ok(!perms.includes("candidates:read"));
  assert.ok(!perms.includes("users:manage"));
  assert.ok(!perms.includes("admin:manage"));
});

test("client logins keep their defaults until client data separation exists", () => {
  assert.equal(isRoleEditable("CLIENT"), false);
  assert.deepEqual(effectivePermissions("CLIENT", { added: ["candidates:read"], removed: ["jobs:read"] }), defaultPermissions("CLIENT"));
});

test("overrideFor round-trips and is empty for the defaults", () => {
  assert.deepEqual(overrideFor("ADMIN", defaultPermissions("ADMIN")), { added: [], removed: [] });
  const wanted = [...defaultPermissions("HIRING_MANAGER").filter((p) => p !== "analytics:read"), "users:manage" as const];
  const override = overrideFor("HIRING_MANAGER", wanted);
  assert.deepEqual(override, { added: ["users:manage"], removed: ["analytics:read"] });
  assert.deepEqual(new Set(effectivePermissions("HIRING_MANAGER", override)), new Set(wanted));
});

test("rank: people manage only those ranked below them; super admins manage everyone", () => {
  assert.ok(outranks("SUPER_ADMIN", "SUPER_ADMIN"));
  assert.ok(outranks("ADMIN", "RECRUITER"));
  assert.ok(!outranks("ADMIN", "ADMIN"));
  assert.ok(!outranks("ADMIN", "SUPER_ADMIN"));
  assert.ok(!outranks("RECRUITER", "HIRING_MANAGER"), "peers can't manage each other");
  assert.ok(outranks("RECRUITER", "CANDIDATE"));
  assert.ok(!outranks("CANDIDATE", "CANDIDATE"));
});

test("who can invite whom", () => {
  assert.deepEqual(invitableRoles("SUPER_ADMIN"), ["SUPER_ADMIN", "ADMIN", "RECRUITER", "HIRING_MANAGER", "CANDIDATE"]);
  assert.deepEqual(invitableRoles("ADMIN"), ["RECRUITER", "HIRING_MANAGER", "CANDIDATE"]);
  assert.deepEqual(invitableRoles("RECRUITER"), ["CANDIDATE"]);
  assert.deepEqual(invitableRoles("CANDIDATE"), []);
  for (const r of ROLES) assert.ok(!invitableRoles(r).includes("CLIENT"), "client invites are off");
});

test("role changes stay among staff roles the actor outranks", () => {
  assert.deepEqual(roleChangeOptions("ADMIN", "RECRUITER"), ["RECRUITER", "HIRING_MANAGER"]);
  assert.deepEqual(roleChangeOptions("ADMIN", "ADMIN"), [], "admins can't change other admins");
  assert.deepEqual(roleChangeOptions("SUPER_ADMIN", "ADMIN"), ["SUPER_ADMIN", "ADMIN", "RECRUITER", "HIRING_MANAGER"]);
  assert.deepEqual(roleChangeOptions("SUPER_ADMIN", "CANDIDATE"), [], "candidate logins keep their role");
  assert.deepEqual(roleChangeOptions("SUPER_ADMIN", "CLIENT"), []);
});

test("invite status", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  assert.equal(inviteStatus({ expiresAt: "2026-12-24T00:00:00Z" }, now), "PENDING");
  assert.equal(inviteStatus({ expiresAt: "2026-12-23T11:59:59Z" }, now), "EXPIRED");
  assert.equal(inviteStatus({ expiresAt: "2026-12-24T00:00:00Z", revokedAt: new Date(now) }, now), "REVOKED");
  assert.equal(inviteStatus({ expiresAt: "2026-12-20T00:00:00Z", acceptedAt: new Date(now) }, now), "ACCEPTED", "accepted wins over expired");
});

test("password rules", () => {
  assert.match(passwordProblem("short1") ?? "", /at least 8/);
  assert.match(passwordProblem("aaaaaaaaaa") ?? "", /repeated/);
  assert.match(passwordProblem("abcdefghij") ?? "", /number or symbol/);
  assert.match(passwordProblem("12345678") ?? "", /number or symbol|letters/);
  assert.match(passwordProblem("jane@x.com1", "JANE@x.com1") ?? "", /email/);
  assert.match(passwordProblem("a1" + "é".repeat(36)) ?? "", /at most 72/, "counts bytes, not characters");
  assert.equal(passwordProblem("correct horse 7"), null);
  assert.equal(passwordProblem("Tr0ub4dor&3"), null);
});
