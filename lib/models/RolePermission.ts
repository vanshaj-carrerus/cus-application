import { Schema, model, models, type Document, type Model, type Types } from "mongoose";
import { ROLES, type Role } from "./enums";

/**
 * An admin's change to one role's permissions, kept as a difference from the defaults in enums.ts (see lib/auth/roles.ts).
 * No document for a role means it uses the defaults.
 */
export interface IRolePermission extends Document {
  role: Role;
  added: string[];
  removed: string[];
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const RolePermissionSchema = new Schema<IRolePermission>(
  {
    role: { type: String, enum: ROLES, required: true, unique: true },
    added: { type: [String], default: [] },
    removed: { type: [String], default: [] },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

export const RolePermission: Model<IRolePermission> = models.RolePermission || model<IRolePermission>("RolePermission", RolePermissionSchema);
