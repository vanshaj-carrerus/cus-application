import { Types } from "mongoose";
import { connectDB } from "@/lib/db/mongodb";
import { Invite, type IInvite, type InviteKind } from "@/lib/models/Invite";
import { User } from "@/lib/models/User";
import { Candidate } from "@/lib/models/Candidate";
import type { Role } from "@/lib/models/enums";
import { HttpError } from "@/lib/api/http";
import { hashPassword } from "@/lib/auth/session";
import { forgetSessionUser } from "@/lib/auth/current-user";
import { ensurePermissionsLoaded, hasPermission } from "@/lib/auth/rbac";
import { EMAIL_PATTERN, invitableRoles, inviteStatus, outranks, passwordProblem, roleLabel, type InviteStatus } from "@/lib/auth/roles";
import { hashLinkToken, newLinkToken } from "@/lib/security/tokens";
import { isMailConfigured, sendMail } from "@/lib/email/mailer";
import { inviteEmail, passwordResetEmail } from "@/lib/email/templates";
import { audit } from "./auditService";
import { assertMayManageUsers, type Actor } from "./userAdminService";

/**
 * Invitations and password-reset links. Each link is a one-time token whose SHA-256 hash is stored (Invite). Links go out by
 * email when the server has SMTP settings; otherwise, or when the admin asks for it, the admin gets the link to pass on.
 * Resending makes a new token, so an older link stops working.
 */

const INVITE_DAYS = 7;
const RESET_HOURS = 24;
const LIVE = { deletedAt: null };

export type Delivery = "email" | "link";

export interface DeliveryResult {
  /** True when the email went out. */
  emailSent: boolean;
  /** Present when no email went out: the admin shares this link themselves. Shown once; it can't be fetched again. */
  link?: string;
  /** Why the email didn't go out, when one was asked for. */
  emailError?: string;
}

export interface InviteRow {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: InviteStatus;
  candidate: { id: string; name: string } | null;
  invitedBy: { id: string; name: string } | null;
  createdAt: string;
  expiresAt: string;
  lastSentAt: string | null;
  sendCount: number;
  lastSendError: string | null;
  acceptedAt: string | null;
  revokedAt: string | null;
}

const iso = (d?: Date | null) => (d ? new Date(d).toISOString() : null);
const refOf = (value: unknown): { id: string; name: string } | null => {
  const v = value as { _id?: Types.ObjectId; name?: string } | null | undefined;
  return v && typeof v === "object" && v._id ? { id: String(v._id), name: v.name ?? "" } : null;
};
const article = (word: string) => (/^[aeiou]/i.test(word) ? "an" : "a");

type LeanInvite = Omit<IInvite, "candidateId" | "invitedBy"> & { _id: Types.ObjectId; candidateId?: unknown; invitedBy?: unknown };

function toRow(i: LeanInvite, now: number): InviteRow {
  return {
    id: String(i._id),
    email: i.email,
    name: i.name ?? "",
    role: i.role,
    status: inviteStatus(i, now),
    candidate: refOf(i.candidateId),
    invitedBy: refOf(i.invitedBy),
    createdAt: iso(i.createdAt) ?? "",
    expiresAt: iso(i.expiresAt) ?? "",
    lastSentAt: iso(i.lastSentAt),
    sendCount: i.sendCount ?? 0,
    lastSendError: i.lastSendError ?? null,
    acceptedAt: iso(i.acceptedAt),
    revokedAt: iso(i.revokedAt),
  };
}

async function inviteRow(id: Types.ObjectId | string): Promise<InviteRow> {
  const i = await Invite.findById(id).populate("candidateId", "name").populate("invitedBy", "name").lean<LeanInvite>();
  if (!i) throw new HttpError(404, "Invite not found.");
  return toRow(i, Date.now());
}

/** Open invites (waiting or expired: both can be resent), or every invite. Password-reset links aren't listed here. */
export async function listInvites(opts: { status?: string }): Promise<InviteRow[]> {
  await connectDB();
  const filter: Record<string, unknown> = { kind: "INVITE" };
  if (opts.status !== "all") Object.assign(filter, { acceptedAt: null, revokedAt: null });
  const rows = await Invite.find(filter).sort({ createdAt: -1 }).limit(200).populate("candidateId", "name").populate("invitedBy", "name").lean<LeanInvite[]>();
  const now = Date.now();
  return rows.map((r) => toRow(r, now));
}

const linkFor = (baseUrl: string, token: string) => `${baseUrl}/accept-invite?token=${encodeURIComponent(token)}`;

/** Sends the invite or reset email, or hands back the link when email is off, failed, or the admin asked for the link. */
async function deliver(invite: IInvite, token: string, opts: { baseUrl: string; delivery: Delivery; actorName: string; targetName?: string }): Promise<DeliveryResult> {
  const link = linkFor(opts.baseUrl, token);
  if (opts.delivery === "link") return { emailSent: false, link };
  if (!isMailConfigured()) {
    await Invite.updateOne({ _id: invite._id }, { $set: { lastSendError: "Email isn't set up on this server." } });
    return { emailSent: false, link, emailError: "Email isn't set up on this server yet, so nothing was sent. Share this link instead." };
  }
  try {
    const mail =
      invite.kind === "INVITE"
        ? inviteEmail({ inviteeName: invite.name, inviterName: opts.actorName, roleLabel: roleLabel(invite.role), url: link, expiresAt: invite.expiresAt, message: invite.message })
        : passwordResetEmail({ name: opts.targetName || invite.name || invite.email, requestedBy: opts.actorName, url: link, expiresAt: invite.expiresAt });
    await sendMail({ to: invite.email, ...mail });
    await Invite.updateOne({ _id: invite._id }, { $set: { lastSentAt: new Date() }, $inc: { sendCount: 1 }, $unset: { lastSendError: 1 } });
    return { emailSent: true };
  } catch (err) {
    const reason = (err instanceof Error ? err.message : String(err)).slice(0, 240);
    console.error(`[invites] email to ${invite.email} failed`, err);
    await Invite.updateOne({ _id: invite._id }, { $set: { lastSendError: reason } });
    return { emailSent: false, link, emailError: `The email couldn't be sent (${reason}). Share this link instead.` };
  }
}

function assertCanInviteAs(actor: Actor, role: Role) {
  if (role === "CLIENT") throw new HttpError(400, "Client logins aren't available yet: client data separation isn't built.");
  if (!invitableRoles(actor.role).includes(role)) throw new HttpError(403, `You can't invite people as ${article(roleLabel(role))} ${roleLabel(role)}.`);
}

export async function createInvite(
  actor: Actor,
  input: { email?: string; name?: string; role: Role; candidateId?: string; message?: string; delivery: Delivery },
  baseUrl: string
): Promise<DeliveryResult & { invite: InviteRow }> {
  await connectDB();
  await assertMayManageUsers(actor);
  assertCanInviteAs(actor, input.role);

  let email = input.email?.trim().toLowerCase() ?? "";
  let name = input.name?.trim() ?? "";
  let candidateId: Types.ObjectId | undefined;

  if (input.role === "CANDIDATE") {
    if (!input.candidateId || !Types.ObjectId.isValid(input.candidateId)) throw new HttpError(400, "Pick the candidate this login is for.");
    const candidate = await Candidate.findById(input.candidateId).select("name email").lean<{ _id: Types.ObjectId; name: string; email?: string }>();
    if (!candidate) throw new HttpError(404, "That candidate no longer exists.");
    const login = await User.findOne({ role: "CANDIDATE", candidateId: candidate._id, ...LIVE }).select("email").lean<{ email: string }>();
    if (login) throw new HttpError(409, `${candidate.name} already has a portal login (${login.email}).`);
    candidateId = candidate._id;
    email ||= candidate.email?.trim().toLowerCase() ?? "";
    name ||= candidate.name;
  } else if (input.candidateId) {
    throw new HttpError(400, "Only candidate logins are linked to a candidate record.");
  }

  if (!EMAIL_PATTERN.test(email)) throw new HttpError(400, "Enter a valid email address.");
  const existing = await User.findOne({ email, ...LIVE }).select("isActive").lean<{ isActive?: boolean }>();
  if (existing) {
    throw new HttpError(409, existing.isActive === false ? `${email} has an account that's deactivated. Reactivate it on the Users tab instead.` : `${email} already has an account.`);
  }

  // One open invite per address: a new one replaces the old (its link stops working).
  const replaced = await Invite.updateMany({ kind: "INVITE", email, acceptedAt: null, revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: actor.id } });

  const token = newLinkToken();
  const invite = await Invite.create({
    kind: "INVITE",
    email,
    name: name || undefined,
    role: input.role,
    candidateId,
    tokenHash: hashLinkToken(token),
    message: input.message?.trim() || undefined,
    invitedBy: actor.id,
    expiresAt: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000),
  });

  const result = await deliver(invite, token, { baseUrl, delivery: input.delivery, actorName: actor.name });
  await audit({
    actorId: actor.id,
    action: "USER_INVITED",
    entityType: "INVITE",
    entityId: invite._id,
    summary: `Invited ${email} as ${article(roleLabel(input.role))} ${roleLabel(input.role)}${result.emailSent ? " by email" : " with a link"}${replaced.modifiedCount ? " (replacing an earlier invite)" : ""}`,
    after: { email, role: input.role, candidateId: candidateId ? String(candidateId) : undefined, emailSent: result.emailSent },
    ip: actor.ip,
  });
  return { ...result, invite: await inviteRow(invite._id) };
}

async function loadOpenInvite(id: string): Promise<IInvite> {
  if (!Types.ObjectId.isValid(id)) throw new HttpError(404, "Invite not found.");
  const invite = await Invite.findOne({ _id: id, kind: "INVITE" });
  if (!invite) throw new HttpError(404, "Invite not found.");
  if (invite.acceptedAt) throw new HttpError(409, "This invite was already accepted.");
  if (invite.revokedAt) throw new HttpError(409, "This invite was cancelled. Send a new one instead.");
  return invite;
}

/** Sends the invite again with a new link and a fresh expiry; the previous link stops working. */
export async function resendInvite(actor: Actor, id: string, delivery: Delivery, baseUrl: string): Promise<DeliveryResult & { invite: InviteRow }> {
  await connectDB();
  await assertMayManageUsers(actor);
  const invite = await loadOpenInvite(id);
  assertCanInviteAs(actor, invite.role);
  if (await User.exists({ email: invite.email, ...LIVE })) throw new HttpError(409, `${invite.email} already has an account.`);
  if (invite.role === "CANDIDATE") {
    if (!(await Candidate.exists({ _id: invite.candidateId }))) throw new HttpError(409, "The candidate this invite was for no longer exists. Cancel it.");
    if (await User.exists({ role: "CANDIDATE", candidateId: invite.candidateId, ...LIVE })) throw new HttpError(409, "This candidate already has a portal login. Cancel the invite.");
  }

  const token = newLinkToken();
  invite.tokenHash = hashLinkToken(token);
  invite.expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);
  await invite.save();

  const result = await deliver(invite, token, { baseUrl, delivery, actorName: actor.name });
  await audit({
    actorId: actor.id,
    action: "INVITE_RESENT",
    entityType: "INVITE",
    entityId: invite._id,
    summary: `${result.emailSent ? "Resent the invite to" : "Made a new invite link for"} ${invite.email}`,
    ip: actor.ip,
  });
  return { ...result, invite: await inviteRow(invite._id) };
}

export async function revokeInvite(actor: Actor, id: string): Promise<InviteRow> {
  await connectDB();
  await assertMayManageUsers(actor);
  const invite = await loadOpenInvite(id);
  if (!outranks(actor.role, invite.role)) throw new HttpError(403, `You can't cancel invites for the ${roleLabel(invite.role)} role.`);
  invite.revokedAt = new Date();
  invite.revokedBy = new Types.ObjectId(actor.id);
  await invite.save();
  await audit({ actorId: actor.id, action: "INVITE_REVOKED", entityType: "INVITE", entityId: invite._id, summary: `Cancelled the invite for ${invite.email}`, ip: actor.ip });
  return inviteRow(invite._id);
}

/** A link for an existing user to choose a new password. Their current password keeps working until they do. */
export async function createPasswordReset(actor: Actor, userId: string, delivery: Delivery, baseUrl: string): Promise<DeliveryResult> {
  await connectDB();
  await assertMayManageUsers(actor);
  if (!Types.ObjectId.isValid(userId)) throw new HttpError(404, "User not found.");
  const user = await User.findOne({ _id: userId, ...LIVE }).select("name email role isActive").lean<{ _id: Types.ObjectId; name: string; email: string; role: Role; isActive?: boolean }>();
  if (!user) throw new HttpError(404, "User not found. They may have been deleted.");
  if (String(user._id) === actor.id) throw new HttpError(403, "You can't send yourself a reset link from here.");
  if (!outranks(actor.role, user.role)) throw new HttpError(403, `You can't reset the password of a ${roleLabel(user.role)}.`);
  if (user.isActive === false) throw new HttpError(409, `${user.name} is deactivated. Reactivate them first.`);

  await Invite.updateMany({ kind: "PASSWORD_RESET", userId: user._id, acceptedAt: null, revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: actor.id } });
  const token = newLinkToken();
  const invite = await Invite.create({
    kind: "PASSWORD_RESET",
    email: user.email,
    name: user.name,
    role: user.role,
    userId: user._id,
    tokenHash: hashLinkToken(token),
    invitedBy: actor.id,
    expiresAt: new Date(Date.now() + RESET_HOURS * 60 * 60 * 1000),
  });
  const result = await deliver(invite, token, { baseUrl, delivery, actorName: actor.name, targetName: user.name });
  await audit({
    actorId: actor.id,
    action: "PASSWORD_RESET_SENT",
    entityType: "USER",
    entityId: user._id,
    summary: `${result.emailSent ? "Emailed" : "Made"} a password reset link for ${user.name} (${user.email})`,
    ip: actor.ip,
  });
  return result;
}

export type LinkState = "valid" | "expired" | "used" | "revoked" | "invalid";

export interface LinkInfo {
  state: LinkState;
  kind?: InviteKind;
  email?: string;
  name?: string;
  role?: Role;
  roleLabel?: string;
  invitedByName?: string;
  expiresAt?: string;
}

/** What a link is for and whether it still works, for the accept page. Reveals nothing for an unknown token. */
export async function describeLink(token: string): Promise<LinkInfo> {
  if (!token || token.length < 20 || token.length > 200) return { state: "invalid" };
  await connectDB();
  const invite = await Invite.findOne({ tokenHash: hashLinkToken(token) }).populate<{ invitedBy: { name?: string } | null }>("invitedBy", "name").lean();
  if (!invite) return { state: "invalid" };
  const status = inviteStatus(invite, Date.now());
  const state: LinkState = status === "PENDING" ? "valid" : status === "EXPIRED" ? "expired" : status === "ACCEPTED" ? "used" : "revoked";
  return {
    state,
    kind: invite.kind,
    email: invite.email,
    name: invite.name,
    role: invite.role,
    roleLabel: roleLabel(invite.role),
    invitedByName: invite.invitedBy?.name,
    expiresAt: iso(invite.expiresAt) ?? undefined,
  };
}

const LINK_PROBLEMS: Record<Exclude<LinkState, "valid">, string> = {
  invalid: "This link isn't valid. Check that you copied all of it, or ask for a new one.",
  expired: "This link has expired. Ask your admin to send a new one.",
  used: "This link was already used. Sign in instead.",
  revoked: "This link was cancelled. Ask your admin for a new one.",
};

export interface AcceptedAccount {
  id: string;
  name: string;
  email: string;
  role: Role;
  candidateId?: string;
  tokenVersion: number;
}

/**
 * Uses a link: creates the account (invite) or sets the new password (reset). The link is claimed atomically first, so two
 * submissions can never both succeed; if creating the account then fails, the claim is undone and the link still works.
 */
export async function acceptLink(token: string, input: { name?: string; password: string }, ip?: string): Promise<AcceptedAccount> {
  const info = await describeLink(token);
  if (info.state !== "valid") throw new HttpError(410, LINK_PROBLEMS[info.state]);

  const problem = passwordProblem(input.password, info.email);
  if (problem) throw new HttpError(400, problem);

  const now = new Date();
  const invite = await Invite.findOneAndUpdate(
    { tokenHash: hashLinkToken(token), acceptedAt: null, revokedAt: null, expiresAt: { $gt: now } },
    { $set: { acceptedAt: now } },
    { returnDocument: "after" }
  );
  if (!invite) throw new HttpError(410, "This link was just used or cancelled. Sign in, or ask for a new link.");

  try {
    if (invite.kind === "PASSWORD_RESET") return await completeReset(invite, input.password, ip);
    return await createInvitedAccount(invite, input, ip);
  } catch (err) {
    // 410: the link can never work now (its sender lost access, the account or candidate is gone): show it as cancelled.
    // Anything else: undo the claim, so the same link can be tried again.
    if (err instanceof HttpError && err.status === 410) {
      await Invite.updateOne({ _id: invite._id }, { $unset: { acceptedAt: 1 }, $set: { revokedAt: new Date() } });
    } else {
      await Invite.updateOne({ _id: invite._id }, { $unset: { acceptedAt: 1 } });
    }
    throw err;
  }
}

async function completeReset(invite: IInvite, password: string, ip?: string): Promise<AcceptedAccount> {
  const passwordHash = await hashPassword(password);
  const user = await User.findOneAndUpdate(
    { _id: invite.userId, ...LIVE, isActive: { $ne: false } },
    { $set: { passwordHash, lastLoginAt: new Date() }, $inc: { tokenVersion: 1 } },
    { returnDocument: "after" }
  ).lean<{ _id: Types.ObjectId; name: string; email: string; role: Role; candidateId?: Types.ObjectId; tokenVersion?: number }>();
  if (!user) throw new HttpError(410, "This account is deactivated or no longer exists. Ask your admin.");
  forgetSessionUser(String(user._id));
  await Invite.updateOne({ _id: invite._id }, { $set: { acceptedUserId: user._id } });
  await Invite.updateMany({ kind: "PASSWORD_RESET", userId: user._id, _id: { $ne: invite._id }, acceptedAt: null, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await audit({
    actorId: String(user._id),
    action: "PASSWORD_RESET_COMPLETED",
    entityType: "USER",
    entityId: user._id,
    summary: `${user.name} (${user.email}) chose a new password and was signed out everywhere else`,
    ip,
  });
  return { id: String(user._id), name: user.name, email: user.email, role: user.role, candidateId: user.candidateId ? String(user.candidateId) : undefined, tokenVersion: user.tokenVersion ?? 0 };
}

async function createInvitedAccount(invite: IInvite, input: { name?: string; password: string }, ip?: string): Promise<AcceptedAccount> {
  // The person who sent the invite must still be allowed to give this role, or the invite dies with their access.
  const inviter = await User.findOne({ _id: invite.invitedBy, ...LIVE }).select("name role isActive").lean<{ name: string; role: Role; isActive?: boolean }>();
  await ensurePermissionsLoaded();
  if (!inviter || inviter.isActive === false || !hasPermission(inviter.role, "users:manage") || !outranks(inviter.role, invite.role)) {
    throw new HttpError(410, "This invite is no longer valid because the person who sent it can't invite people anymore. Ask for a new invite.");
  }

  if (await User.exists({ email: invite.email, ...LIVE })) throw new HttpError(409, `${invite.email} already has an account. Sign in instead.`);

  let candidateId: Types.ObjectId | undefined;
  let fallbackName = invite.name;
  if (invite.role === "CANDIDATE") {
    const candidate = await Candidate.findById(invite.candidateId).select("name").lean<{ _id: Types.ObjectId; name: string }>();
    if (!candidate) throw new HttpError(410, "The candidate profile this invite was for no longer exists. Ask for a new invite.");
    if (await User.exists({ role: "CANDIDATE", candidateId: candidate._id, ...LIVE })) throw new HttpError(409, "This candidate already has a portal login. Sign in instead.");
    candidateId = candidate._id;
    fallbackName ||= candidate.name;
  }

  const name = (input.name?.trim() || fallbackName || invite.email.split("@")[0]).slice(0, 100);
  let user;
  try {
    user = await User.create({
      name,
      email: invite.email,
      passwordHash: await hashPassword(input.password),
      role: invite.role,
      candidateId,
      invitedBy: invite.invitedBy,
      isActive: true,
      tokenVersion: 0,
      lastLoginAt: new Date(),
    });
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) throw new HttpError(409, `${invite.email} already has an account. Sign in instead.`);
    throw err;
  }

  await Invite.updateOne({ _id: invite._id }, { $set: { acceptedUserId: user._id } });
  await audit({
    actorId: String(user._id),
    action: "INVITE_ACCEPTED",
    entityType: "USER",
    entityId: user._id,
    summary: `${name} (${invite.email}) accepted the invite and joined as ${article(roleLabel(invite.role))} ${roleLabel(invite.role)}`,
    after: { name, email: invite.email, role: invite.role, invitedBy: String(invite.invitedBy) },
    ip,
  });
  return { id: String(user._id), name: user.name, email: user.email, role: user.role, candidateId: candidateId ? String(candidateId) : undefined, tokenVersion: 0 };
}
