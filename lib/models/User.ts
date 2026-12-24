import { Schema, model, models, type Document, type Model, type Types } from "mongoose";
import { ROLES, type Role } from "./enums";

export interface IUser extends Document {
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
  avatarUrl?: string;
  phone?: string;
  isActive: boolean;
  lastLoginAt?: Date;
  candidateId?: Types.ObjectId; // set when role === "CANDIDATE"; links the login to their Candidate record
  /** Departments and teams this person is in. For an admin: the ones they handle (see lib/auth/scope.ts). A team is not repeated as its department. */
  departmentIds: Types.ObjectId[];
  teamIds: Types.ObjectId[];
  /** Part of every session token. Raising it signs the user out everywhere (deactivation, password reset, "sign out of all devices"). */
  tokenVersion: number;
  invitedBy?: Types.ObjectId;
  deactivatedAt?: Date;
  /**
   * Set when an admin deletes the user. The record stays, with its email replaced and its password scrambled, so past
   * applications and logs still show who did what; deleted users never appear in lists and can't sign in.
   */
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ROLES, required: true, default: "RECRUITER" },
    avatarUrl: String,
    phone: String,
    isActive: { type: Boolean, default: true },
    lastLoginAt: Date,
    candidateId: { type: Schema.Types.ObjectId, ref: "Candidate" },
    departmentIds: { type: [{ type: Schema.Types.ObjectId, ref: "Department" }], default: [] },
    teamIds: { type: [{ type: Schema.Types.ObjectId, ref: "Team" }], default: [] },
    tokenVersion: { type: Number, default: 0 },
    invitedBy: { type: Schema.Types.ObjectId, ref: "User" },
    deactivatedAt: Date,
    deletedAt: Date,
  },
  { timestamps: true }
);

UserSchema.index({ role: 1 });
UserSchema.index({ departmentIds: 1 });
UserSchema.index({ teamIds: 1 });
UserSchema.index({ candidateId: 1 }, { sparse: true });

export const User: Model<IUser> = models.User || model<IUser>("User", UserSchema);
