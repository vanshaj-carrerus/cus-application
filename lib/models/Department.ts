import { Schema, model, models, type Document, type Model, type Types } from "mongoose";

/**
 * Departments and the teams inside them. Super admins add, rename and delete them (lib/services/orgService.ts); nothing is
 * built in. Who belongs where is stored on the user (User.departmentIds / User.teamIds).
 */
export interface IDepartment extends Document {
  name: string;
  /** The name in lower case, so "Sales" and "sales" can't both exist. */
  nameKey: string;
  createdAt: Date;
  updatedAt: Date;
}

const DepartmentSchema = new Schema<IDepartment>(
  {
    name: { type: String, required: true, trim: true },
    nameKey: { type: String, required: true, unique: true },
  },
  { timestamps: true }
);

export const Department: Model<IDepartment> = models.Department || model<IDepartment>("Department", DepartmentSchema);

export interface ITeam extends Document {
  name: string;
  nameKey: string;
  departmentId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const TeamSchema = new Schema<ITeam>(
  {
    name: { type: String, required: true, trim: true },
    nameKey: { type: String, required: true },
    departmentId: { type: Schema.Types.ObjectId, ref: "Department", required: true },
  },
  { timestamps: true }
);

TeamSchema.index({ departmentId: 1, nameKey: 1 }, { unique: true });

export const Team: Model<ITeam> = models.Team || model<ITeam>("Team", TeamSchema);
