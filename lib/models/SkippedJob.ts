import { Schema, model, models, type Document, type Model, type Types } from "mongoose";

/**
 * A job the candidate's resume does not fit, found by an auto-apply run. It leaves no Application (nothing shows as a draft); this
 * only remembers the job so later searches do not check it again. Forgotten after 30 days, when the posting is old anyway.
 */
export interface ISkippedJob extends Document {
  candidateId: Types.ObjectId;
  portal: string;
  externalJobId: string;
  reason?: string;
  createdAt: Date;
}

const SkippedJobSchema = new Schema<ISkippedJob>(
  {
    candidateId: { type: Schema.Types.ObjectId, ref: "Candidate", required: true },
    portal: { type: String, required: true },
    externalJobId: { type: String, required: true },
    reason: String,
    createdAt: { type: Date, default: Date.now, expires: 30 * 24 * 60 * 60 },
  },
  { timestamps: false }
);

SkippedJobSchema.index({ candidateId: 1, portal: 1, externalJobId: 1 }, { unique: true });

export const SkippedJob: Model<ISkippedJob> = models.SkippedJob || model<ISkippedJob>("SkippedJob", SkippedJobSchema);
