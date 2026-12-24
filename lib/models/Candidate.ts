import { Schema, model, models, type Document, type Model, type Types } from "mongoose";
import { CANDIDATE_STATUSES, type CandidateStatus } from "./enums";

export interface ICandidateExperience {
  title: string;
  company: string;
  startDate?: string;
  endDate?: string;
  isCurrent?: boolean;
  description?: string;
}

export interface ICandidateEducation {
  institution: string;
  degree?: string;
  field?: string;
  startDate?: string;
  endDate?: string;
}

export interface ICandidateAiProfile {
  headline?: string;
  overview?: string;
  careerLevel?: string;
  primarySkills?: string[];
  bestFitRoles?: string[];
  strengths?: string[];
  potentialGaps?: string[];
  yearsOfExperience?: number;
  analyzedAt?: Date;
  model?: string;
}

export interface ICandidateAddress {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
}

export interface ICandidate extends Document {
  name: string;
  email?: string;
  phone?: string;
  location?: string;
  skills: string[];
  technicalSkills: string[];
  softSkills: string[];
  experience: ICandidateExperience[];
  education: ICandidateEducation[];
  certifications: string[];
  projects: { name: string; description?: string }[];
  industries: string[];
  yearsOfExperience?: number;
  careerLevel?: string;
  noticePeriod?: string;
  expectedSalary?: number;
  currency?: string;
  /** Current pay per year (current CTC), in the same currency as expectedSalary. */
  currentSalary?: number;
  /** Still working a notice period, and when it ends. */
  servingNoticePeriod?: boolean;
  lastWorkingDay?: string;
  /** Short truthful reason for looking for a change, for the forms that ask. */
  reasonForChange?: string;
  willingToTravel?: boolean;
  /** YYYY-MM-DD */
  dateOfBirth?: string;
  gender?: string;
  nationality?: string;
  maritalStatus?: string;
  // Facts application forms ask for. The apply flow only ever answers a question with what is
  // recorded here — a field left unset means the application stops for a human, never a guess.
  workAuthorization?: string; // e.g. "US citizen", "H-1B", "Authorized to work in India"
  requiresSponsorship?: boolean;
  willingToRelocate?: boolean;
  /** Where the candidate wants to work: any, or only on-site / hybrid / remote jobs. Job searches use it as a filter. */
  remotePreference?: "ANY" | "ONSITE" | "HYBRID" | "REMOTE";
  address?: ICandidateAddress;
  linkedinUrl?: string;
  portfolioUrl?: string;
  githubUrl?: string;
  preferredRoles: string[];
  preferredLocations: string[];
  resumeFiles: { url: string; filename: string; uploadedAt: Date }[];
  resumeText?: string;
  aiProfile?: ICandidateAiProfile;
  /** AI-read summary of the whole profile for filling application forms (see lib/automation/dossier.ts). */
  applicationDossier?: Record<string, unknown>;
  dossierAt?: Date;
  status: CandidateStatus;
  /** Everyone who works on this candidate. Change it through lib/services/assignmentService.ts. */
  assigneeIds: Types.ObjectId[];
  /** The main one of assigneeIds: new applications are filed under them. */
  assignedRecruiterId?: Types.ObjectId;
  lastContactedAt?: Date;
  source?: string;
  createdAt: Date;
  updatedAt: Date;
}

const CandidateSchema = new Schema<ICandidate>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: String,
    location: String,
    skills: { type: [String], default: [] },
    technicalSkills: { type: [String], default: [] },
    softSkills: { type: [String], default: [] },
    experience: [
      {
        title: String,
        company: String,
        startDate: String,
        endDate: String,
        isCurrent: Boolean,
        description: String,
      },
    ],
    education: [
      {
        institution: String,
        degree: String,
        field: String,
        startDate: String,
        endDate: String,
      },
    ],
    certifications: { type: [String], default: [] },
    projects: [{ name: String, description: String }],
    industries: { type: [String], default: [] },
    yearsOfExperience: Number,
    careerLevel: String,
    noticePeriod: String,
    expectedSalary: Number,
    currency: String,
    currentSalary: Number,
    servingNoticePeriod: Boolean,
    lastWorkingDay: String,
    reasonForChange: String,
    willingToTravel: Boolean,
    dateOfBirth: String,
    gender: String,
    nationality: String,
    maritalStatus: String,
    workAuthorization: String,
    requiresSponsorship: Boolean,
    willingToRelocate: Boolean,
    remotePreference: { type: String, enum: ["ANY", "ONSITE", "HYBRID", "REMOTE"] },
    address: { line1: String, line2: String, city: String, state: String, postalCode: String, country: String },
    linkedinUrl: String,
    portfolioUrl: String,
    githubUrl: String,
    preferredRoles: { type: [String], default: [] },
    preferredLocations: { type: [String], default: [] },
    resumeFiles: [{ url: String, filename: String, uploadedAt: Date }],
    resumeText: String,
    aiProfile: { type: Schema.Types.Mixed },
    applicationDossier: { type: Schema.Types.Mixed },
    dossierAt: Date,
    status: { type: String, enum: CANDIDATE_STATUSES, default: "NEW" },
    assigneeIds: { type: [{ type: Schema.Types.ObjectId, ref: "User" }], default: [] },
    assignedRecruiterId: { type: Schema.Types.ObjectId, ref: "User" },
    lastContactedAt: Date,
    source: String,
  },
  { timestamps: true }
);

CandidateSchema.index({ name: "text", resumeText: "text", skills: "text" });
CandidateSchema.index({ email: 1 });
CandidateSchema.index({ status: 1 });
CandidateSchema.index({ skills: 1 });
CandidateSchema.index({ assignedRecruiterId: 1 });
CandidateSchema.index({ assigneeIds: 1 });

export const Candidate: Model<ICandidate> = models.Candidate || model<ICandidate>("Candidate", CandidateSchema);
