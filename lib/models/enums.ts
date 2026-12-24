export const ROLES = [
  "SUPER_ADMIN",
  "ADMIN",
  "RECRUITER",
  "HIRING_MANAGER",
  "CANDIDATE",
  "CLIENT",
] as const;
export type Role = (typeof ROLES)[number];

export const JOB_STATUSES = ["ACTIVE", "PAUSED", "CLOSED", "EXPIRED", "DRAFT"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const REMOTE_TYPES = ["ONSITE", "REMOTE", "HYBRID", "UNKNOWN"] as const;
export type RemoteType = (typeof REMOTE_TYPES)[number];

export const EMPLOYMENT_TYPES = [
  "FULL_TIME",
  "PART_TIME",
  "CONTRACT",
  "INTERNSHIP",
  "TEMPORARY",
  "UNKNOWN",
] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const CANDIDATE_STATUSES = [
  "NEW",
  "ACTIVE",
  "PASSIVE",
  "IN_PROCESS",
  "PLACED",
  "DO_NOT_CONTACT",
  "ARCHIVED",
] as const;
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number];

export const APPLICATION_STATUSES = [
  "PENDING_MATCHING",
  "DRAFT",
  "PREPARING",
  "TAILORED",
  "PENDING_APPROVAL",
  "APPROVED",
  "SUBMITTED",
  "APPLIED",
  "SCREENING",
  "INTERVIEW",
  "OFFER",
  "HIRED",
  "REJECTED",
  "WITHDRAWN",
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const AUTOMATION_STATUSES = [
  "NOT_QUEUED",
  "QUEUED",
  "IN_PROGRESS",
  "AWAITING_REVIEW",
  "READY_TO_APPLY", // resume + cover letter are ready; waiting for a marketer to click Apply
  "APPLY_REQUESTED", // a marketer clicked Apply; waiting for their assistant browser to pick it up
  "SUBMITTED",
  "FAILED",
] as const;
export type AutomationStatus = (typeof AUTOMATION_STATUSES)[number];

export const AI_ANALYSIS_TYPES = [
  "JOB_ANALYSIS",
  "CANDIDATE_ANALYSIS",
  "JOB_MATCH",
  "RESUME_ANALYSIS",
  "RESUME_TAILOR",
  "COVER_LETTER",
  "INTERVIEW_ANALYSIS",
  "JOB_DIFFICULTY",
  "CANDIDATE_INSIGHT",
  "CLIENT_INSIGHT",
] as const;
export type AiAnalysisType = (typeof AI_ANALYSIS_TYPES)[number];

export const AI_ANALYSIS_STATUSES = ["PENDING", "PROCESSING", "COMPLETED", "FAILED"] as const;
export type AiAnalysisStatus = (typeof AI_ANALYSIS_STATUSES)[number];

export const RECOMMENDATIONS = [
  "STRONGLY_RECOMMEND",
  "RECOMMEND",
  "REVIEW",
  "WEAK_MATCH",
  "DO_NOT_RECOMMEND",
] as const;
export type Recommendation = (typeof RECOMMENDATIONS)[number];

export const JOB_DIFFICULTIES = ["EASY", "MODERATE", "DIFFICULT", "VERY_DIFFICULT"] as const;
export type JobDifficulty = (typeof JOB_DIFFICULTIES)[number];

export const NOTIFICATION_TYPES = [
  "JOB_MATCH",
  "APPLICATION_UPDATE",
  "INTERVIEW_REMINDER",
  "TASK_DUE",
  "SYSTEM",
  "AI_INSIGHT",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const AI_ACTIONS = [
  "AI_MATCH_CREATED",
  "AI_RESUME_GENERATED",
  "AI_COVER_LETTER_GENERATED",
  "AI_EMAIL_GENERATED",
  "AI_JOB_ANALYZED",
  "AI_CANDIDATE_ANALYZED",
  "AI_RESUME_ANALYZED",
  "AI_INTERVIEW_QUESTIONS_GENERATED",
  "AI_INTERVIEW_SUMMARIZED",
  "AI_SEARCH_PERFORMED",
  "AI_COPILOT_TOOL_CALL",
  "AI_JOB_DIFFICULTY_PREDICTED",
  "AI_NEXT_ACTION_SUGGESTED",
] as const;
export type AiActionType = (typeof AI_ACTIONS)[number];

export const JOB_BOARDS = [
  "LINKEDIN",
  "INDEED",
  "NAUKRI",
  "DICE",
  "GLASSDOOR",
  "MONSTER",
  "ZIPRECRUITER",
  "OTHER",
] as const;
export type JobBoard = (typeof JOB_BOARDS)[number];

export const CREDENTIAL_STATUSES = ["ACTIVE", "INVALID", "LOCKED", "NEEDS_2FA"] as const;
export type CredentialStatus = (typeof CREDENTIAL_STATUSES)[number];

export const AUTO_APPLY_MODES = ["AUTO", "REVIEW_FIRST"] as const;
export type AutoApplyMode = (typeof AUTO_APPLY_MODES)[number];

export const ATTEMPT_STATUSES = [
  "PENDING",
  "RUNNING",
  "SUCCESS",
  "FAILED",
  "NEEDS_REVIEW",
  "BLOCKED_CAPTCHA",
  "BLOCKED_LOGIN_REQUIRED",
  "BLOCKED_OTP_REQUIRED",
] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export const OWNER_TYPES = ["USER", "CANDIDATE"] as const;
export type OwnerType = (typeof OWNER_TYPES)[number];

// Default permission matrix: which roles can perform which actions.
// Admins can change it in Users & roles → Roles & permissions; the changes are stored as overrides
// (RolePermission) on top of these defaults, and lib/auth/rbac.ts applies them.
export const PERMISSIONS = {
  "jobs:read": ["SUPER_ADMIN", "ADMIN", "RECRUITER", "HIRING_MANAGER", "CLIENT"],
  "jobs:write": ["SUPER_ADMIN", "ADMIN", "RECRUITER"],
  "jobs:sync": ["SUPER_ADMIN", "ADMIN"],
  "candidates:read": ["SUPER_ADMIN", "ADMIN", "RECRUITER", "HIRING_MANAGER"],
  "candidates:write": ["SUPER_ADMIN", "ADMIN", "RECRUITER"],
  "matching:read": ["SUPER_ADMIN", "ADMIN", "RECRUITER", "HIRING_MANAGER"],
  "matching:write": ["SUPER_ADMIN", "ADMIN", "RECRUITER"],
  "applications:read": ["SUPER_ADMIN", "ADMIN", "RECRUITER", "HIRING_MANAGER", "CLIENT", "CANDIDATE"],
  "applications:write": ["SUPER_ADMIN", "ADMIN", "RECRUITER"],
  "applications:approve": ["SUPER_ADMIN", "ADMIN", "RECRUITER", "HIRING_MANAGER"],
  "resumes:read": ["SUPER_ADMIN", "ADMIN", "RECRUITER", "HIRING_MANAGER"],
  "resumes:write": ["SUPER_ADMIN", "ADMIN", "RECRUITER"],
  "analytics:read": ["SUPER_ADMIN", "ADMIN", "RECRUITER", "HIRING_MANAGER", "CLIENT"],
  "ai:copilot": ["SUPER_ADMIN", "ADMIN", "RECRUITER", "HIRING_MANAGER"],
  "admin:manage": ["SUPER_ADMIN", "ADMIN"],
  // Invite, edit, deactivate and delete users. Whom a person may manage also depends on rank (lib/auth/roles.ts).
  "users:manage": ["SUPER_ADMIN", "ADMIN"],
  "clients:read": ["SUPER_ADMIN", "ADMIN", "RECRUITER", "HIRING_MANAGER"],
  "clients:write": ["SUPER_ADMIN", "ADMIN"],
  "autoapply:manage": ["SUPER_ADMIN", "ADMIN", "RECRUITER"],
  // Find jobs, prepare, apply (through the browser extension) and record applications. Candidates may do this for themselves only.
  "assist:use": ["SUPER_ADMIN", "ADMIN", "RECRUITER", "CANDIDATE"],
} as const;
export type Permission = keyof typeof PERMISSIONS;
