import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { Types } from "mongoose";
import { env } from "@/lib/env";
import { HttpError } from "@/lib/api/http";
import { connectDB } from "@/lib/db/mongodb";
import { isMailConfigured, sendMail } from "@/lib/email/mailer";
import { resetCodeEmail } from "@/lib/email/templates";
import { Invite } from "@/lib/models/Invite";
import { ResetCode } from "@/lib/models/ResetCode";
import type { Role } from "@/lib/models/enums";
import { User } from "@/lib/models/User";
import { hashLinkToken, newLinkToken } from "@/lib/security/tokens";
import { audit } from "./auditService";

/**
 * "Forgot password", without an admin:
 *   1. requestResetCode: a six-digit code is emailed to the address.
 *   2. verifyResetCode: typing it back proves the person reads that mailbox, and returns a one-time password-reset token.
 *   3. The token is used on the page admins' reset links open too (/accept-invite, acceptLink in inviteService).
 * No answer here says whether an address has an account.
 */

export const CODE_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const RESEND_SECONDS = 60;
const CODES_PER_HOUR = 5;
const REQUESTS_PER_IP_PER_HOUR = 30;
const RESET_MINUTES = 15;
const HOUR = 60 * 60 * 1000;

const BAD_CODE = "That code isn't right, or it has expired. Check the newest email, or ask for a new code.";

const hashCode = (id: Types.ObjectId, code: string) => createHmac("sha256", env.authSecret).update(`reset-code:${id}:${code}`).digest("hex");
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

type Account = { _id: Types.ObjectId; name: string; email: string; role: Role };
const accountFor = (filter: Record<string, unknown>) => User.findOne({ ...filter, isActive: { $ne: false }, deletedAt: null }).select("name email role").lean<Account>();

/**
 * Records a code for the address. `deliver` emails it: run it after answering, so that a known address doesn't take longer to
 * answer than an unknown one. It never throws.
 */
export async function requestResetCode(rawEmail: string, ip?: string): Promise<{ deliver: () => Promise<void> }> {
  if (!isMailConfigured()) throw new HttpError(503, "This server can't send email yet. Ask your admin for a password reset link.");
  await connectDB();
  const email = rawEmail.trim().toLowerCase();
  const hourAgo = new Date(Date.now() - HOUR);

  const [recent, fromIp] = await Promise.all([
    ResetCode.find({ email, createdAt: { $gt: hourAgo } }).sort({ createdAt: -1 }).select("createdAt").lean(),
    ip ? ResetCode.countDocuments({ ip, createdAt: { $gt: hourAgo } }) : 0,
  ]);
  const wait = recent[0] ? Math.ceil((recent[0].createdAt.getTime() + RESEND_SECONDS * 1000 - Date.now()) / 1000) : 0;
  if (wait > 0) throw new HttpError(429, `A code was just sent. You can ask for another in ${wait} second${wait === 1 ? "" : "s"}.`);
  if (recent.length >= CODES_PER_HOUR || fromIp >= REQUESTS_PER_IP_PER_HOUR) throw new HttpError(429, "Too many codes were asked for. Try again in an hour, or ask your admin for a reset link.");

  const user = await accountFor({ email });
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const _id = new Types.ObjectId();
  await ResetCode.create({ _id, email, userId: user?._id, codeHash: hashCode(_id, code), expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000), ip });

  return {
    deliver: async () => {
      if (!user) return;
      try {
        await sendMail({ to: user.email, ...resetCodeEmail({ name: user.name, code, minutes: CODE_MINUTES }) });
        await audit({ actorId: String(user._id), action: "PASSWORD_CODE_SENT", entityType: "USER", entityId: user._id, summary: `Emailed a password reset code to ${user.name} (${user.email}), asked for on the sign-in page`, ip });
      } catch (err) {
        console.error(`[forgot-password] the code for ${user.email} could not be emailed`, err);
      }
    },
  };
}

/** Checks the newest code for the address. Each try is counted before comparing, so parallel guesses can't get extra tries. */
export async function verifyResetCode(rawEmail: string, code: string, ip?: string): Promise<{ token: string }> {
  await connectDB();
  const email = rawEmail.trim().toLowerCase();
  const newest = await ResetCode.findOne({ email }).sort({ createdAt: -1, _id: -1 }).select("_id").lean();
  const entry = newest
    ? await ResetCode.findOneAndUpdate(
        { _id: newest._id, usedAt: null, expiresAt: { $gt: new Date() }, attempts: { $lt: MAX_ATTEMPTS } },
        { $inc: { attempts: 1 } },
        { returnDocument: "after" }
      ).lean()
    : null;
  if (!entry || !entry.userId || !sameHash(entry.codeHash, hashCode(entry._id, code))) {
    throw new HttpError(400, entry && entry.attempts >= MAX_ATTEMPTS ? "Too many wrong codes. Ask for a new one." : BAD_CODE);
  }
  const claimed = await ResetCode.updateOne({ _id: entry._id, usedAt: null }, { $set: { usedAt: new Date() } });
  // The address must still be the account's: an admin may have changed it since the code went out.
  const user = claimed.modifiedCount ? await accountFor({ _id: entry.userId, email }) : null;
  if (!user) throw new HttpError(400, BAD_CODE);

  await Invite.updateMany({ kind: "PASSWORD_RESET", userId: user._id, acceptedAt: null, revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: user._id } });
  const token = newLinkToken();
  await Invite.create({
    kind: "PASSWORD_RESET",
    email: user.email,
    name: user.name,
    role: user.role,
    userId: user._id,
    tokenHash: hashLinkToken(token),
    invitedBy: user._id,
    expiresAt: new Date(Date.now() + RESET_MINUTES * 60_000),
  });
  await audit({ actorId: String(user._id), action: "PASSWORD_CODE_VERIFIED", entityType: "USER", entityId: user._id, summary: `${user.name} (${user.email}) confirmed their email with a code to choose a new password`, ip });
  return { token };
}
