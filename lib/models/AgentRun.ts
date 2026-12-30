import { Schema, model, models, type Document, type Model, type Types } from "mongoose";

/**
 * One run of the all-portal agent extension: which portals it works on, its counters, a short log and one row per job it
 * handled. The extension writes it through /api/agent/run and /api/agent/result; the Agent page reads it.
 */
export type AgentRunState = "RUNNING" | "PAUSED" | "DONE" | "STOPPED" | "FAILED";

export const REVIEW_DECISIONS = ["APPROVED", "WRONG_ANSWERS", "WRONG_JOB", "PAGE_PROBLEM"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export interface IAgentJob {
  portal: string;
  jobId: string;
  title: string;
  company?: string;
  location?: string;
  url?: string;
  outcome: "APPLIED" | "SKIPPED" | "FAILED" | "NEEDS_HUMAN";
  reason?: string;
  /** Supervised runs: what the person decided before it was sent, and the questions whose answer they corrected. */
  review?: { decision: ReviewDecision; corrected: string[] };
  at: Date;
}

export interface IAgentRun extends Document {
  candidateId: Types.ObjectId;
  userId: Types.ObjectId;
  portals: string[];
  state: AgentRunState;
  message?: string;
  target: number;
  applied: number;
  skipped: number;
  failed: number;
  jobs: IAgentJob[];
  log: Array<{ at: Date; text: string }>;
  stopRequested?: boolean;
  /** A person approved every application before it was sent. */
  supervised?: boolean;
  /** The AI's write-up of the run (see lib/agent/runSummary.ts), made when the run ends or when asked for. */
  summary?: unknown;
  startedAt: Date;
  finishedAt?: Date;
}

const JobSchema = new Schema<IAgentJob>(
  { portal: String, jobId: String, title: String, company: String, location: String, url: String, outcome: String, reason: String, review: { type: new Schema({ decision: String, corrected: [String] }, { _id: false }) }, at: Date },
  { _id: false }
);
const LogSchema = new Schema({ at: Date, text: String }, { _id: false });

const AgentRunSchema = new Schema<IAgentRun>(
  {
    candidateId: { type: Schema.Types.ObjectId, ref: "Candidate", required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    portals: { type: [String], default: [] },
    state: { type: String, enum: ["RUNNING", "PAUSED", "DONE", "STOPPED", "FAILED"], default: "RUNNING" },
    message: String,
    target: { type: Number, default: 10 },
    applied: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    jobs: { type: [JobSchema], default: [] },
    log: { type: [LogSchema], default: [] },
    stopRequested: Boolean,
    supervised: Boolean,
    summary: { type: Schema.Types.Mixed },
    startedAt: { type: Date, default: Date.now },
    finishedAt: Date,
  },
  { timestamps: false }
);
AgentRunSchema.index({ candidateId: 1, startedAt: -1 });

export const AgentRun: Model<IAgentRun> = models.AgentRun || model<IAgentRun>("AgentRun", AgentRunSchema);
