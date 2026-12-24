import { Schema, model, models, type Document, type Model, type Types } from "mongoose";
import { ROLES, type Role } from "./enums";

export const INVITE_KINDS = ["INVITE", "PASSWORD_RESET"] as const;
export type InviteKind = (typeof INVITE_KINDS)[number];

/**
 * A one-time link: an invitation to create an account (INVITE), or a link for an existing user to choose a new password
 * (PASSWORD_RESET). Only a SHA-256 hash of the token is stored; the link itself exists only in the email or in the reply
 * to the admin who created it. Resending makes a new token, so an older link stops working.
 */
export interface IInvite extends Document {
  kind: InviteKind;
  email: string;
  name?: string;
  role: Role;
  /** INVITE with role CANDIDATE: the candidate record the new login belongs to. */
  candidateId?: Types.ObjectId;
  /** Staff invites: the departments and teams the new account is placed in. */
  departmentIds: Types.ObjectId[];
  teamIds: Types.ObjectId[];
  /** PASSWORD_RESET: whose password. */
  userId?: Types.ObjectId;
  tokenHash: string;
  message?: string;
  invitedBy: Types.ObjectId;
  expiresAt: Date;
  acceptedAt?: Date;
  acceptedUserId?: Types.ObjectId;
  revokedAt?: Date;
  revokedBy?: Types.ObjectId;
  lastSentAt?: Date;
  sendCount: number;
  lastSendError?: string;
  createdAt: Date;
  updatedAt: Date;
}

const InviteSchema = new Schema<IInvite>(
  {
    kind: { type: String, enum: INVITE_KINDS, required: true, default: "INVITE" },
    email: { type: String, required: true, lowercase: true, trim: true },
    name: { type: String, trim: true },
    role: { type: String, enum: ROLES, required: true },
    candidateId: { type: Schema.Types.ObjectId, ref: "Candidate" },
    departmentIds: { type: [{ type: Schema.Types.ObjectId, ref: "Department" }], default: [] },
    teamIds: { type: [{ type: Schema.Types.ObjectId, ref: "Team" }], default: [] },
    userId: { type: Schema.Types.ObjectId, ref: "User" },
    tokenHash: { type: String, required: true, unique: true },
    message: String,
    invitedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    expiresAt: { type: Date, required: true },
    acceptedAt: Date,
    acceptedUserId: { type: Schema.Types.ObjectId, ref: "User" },
    revokedAt: Date,
    revokedBy: { type: Schema.Types.ObjectId, ref: "User" },
    lastSentAt: Date,
    sendCount: { type: Number, default: 0 },
    lastSendError: String,
  },
  { timestamps: true }
);

InviteSchema.index({ kind: 1, email: 1, createdAt: -1 });
InviteSchema.index({ kind: 1, candidateId: 1 }, { sparse: true });
InviteSchema.index({ kind: 1, userId: 1 }, { sparse: true });
InviteSchema.index({ invitedBy: 1 });
// Old links are cleared out 30 days after they expire. The audit log keeps the history.
InviteSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });

export const Invite: Model<IInvite> = models.Invite || model<IInvite>("Invite", InviteSchema);
