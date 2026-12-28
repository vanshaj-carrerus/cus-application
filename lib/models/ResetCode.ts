import { Schema, model, models, type Document, type Model, type Types } from "mongoose";

/**
 * A six-digit code emailed to someone who forgot their password. One is recorded for every request, also when no account has
 * that address (then nothing is emailed), so limits and answers are the same either way and don't reveal who has an account.
 */
export interface IResetCode extends Document {
  email: string;
  /** Missing when no active account has this address. */
  userId?: Types.ObjectId;
  /** Keyed hash (HMAC) of the code: six digits alone would be guessed from a plain hash. */
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  usedAt?: Date;
  ip?: string;
  createdAt: Date;
}

const ResetCodeSchema = new Schema<IResetCode>(
  {
    email: { type: String, required: true, lowercase: true, trim: true },
    userId: { type: Schema.Types.ObjectId, ref: "User" },
    codeHash: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
    usedAt: Date,
    ip: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
ResetCodeSchema.index({ email: 1, createdAt: -1 });
ResetCodeSchema.index({ ip: 1, createdAt: -1 });
// Kept for a day (the hourly limits count them), then cleared.
ResetCodeSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 });

export const ResetCode: Model<IResetCode> = models.ResetCode || model<IResetCode>("ResetCode", ResetCodeSchema);
