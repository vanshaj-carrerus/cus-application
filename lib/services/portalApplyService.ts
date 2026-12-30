import { saveFile } from "@/lib/storage/fileStorage";
import { readFile } from "node:fs/promises";
import { Application } from "@/lib/models/Application";
import { AutoApplyProfile } from "@/lib/models/AutoApplyProfile";
import { Candidate } from "@/lib/models/Candidate";
import { getDossier } from "@/lib/automation/dossier";
import { Job } from "@/lib/models/Job";
import { Resume } from "@/lib/models/Resume";
import { materializeStoredFile } from "@/lib/storage/fileStorage";
import { PortalJobClaim } from "@/lib/models/PortalJobClaim";
import { SkippedJob } from "@/lib/models/SkippedJob";
import { PortalSnapshot, type PortalApplyRun } from "@/lib/models/PortalSnapshot";
import { getPortal } from "@/lib/portals/catalog";
import { PortalConnection } from "@/lib/models/PortalConnection";
import { PortalSyncError } from "@/lib/services/portalSyncService";

const MAX_SEARCHES = 6;
const LOG_LIMIT = 100;
/** One Start run works until this many applications are sent (or there is nothing left to apply to). */
/** No limit on applications: a run goes on until its searches are used up. (A number, not Infinity, because the plan travels as JSON.) */
export const RUN_TARGET = 100_000;
/** A job that failed is tried again on later Starts, up to this many attempts in all. */
const MAX_ATTEMPTS = 4;

export interface ApplyJobCard {
  id: string;
  title: string;
  company?: string;
  location?: string;
  url?: string;
}

export interface SearchSpec {
  keywords: string;
  location: string;
  /** How far back to look: 0 the normal recent window, 1 and 2 progressively older, 3 any date. Each portal maps it to its own filter. */
  dateLevel?: number;
}

export interface ApplyPlan {
  /** Each search carries the looser searches to try, in order, when it finds nothing. */
  searches: Array<SearchSpec & { fallbacks?: SearchSpec[] }>;
  /** Applications this run sends before it finishes. */
  runTarget: number;
  /** The candidate only wants remote jobs: portals that have a remote filter switch it on. */
  remoteOnly?: boolean;
  /** Applications left under today's cap. */
  remaining: number;
  excludeKeywords: string[];
  candidate: { name: string; email?: string; phone?: string; location?: string; linkedinUrl?: string; portfolioUrl?: string; githubUrl?: string; yearsOfExperience?: number };
  /** Portal job ids this candidate already has an application for, so a re-run never applies twice. */
  appliedIds: string[];
  /** Applications that were started but not finished (a question needed the candidate, a step stalled). Done first. */
  retryJobs: ApplyJobCard[];
}

/** There is no daily limit: a candidate may apply to as many jobs as the searches turn up. */
const NO_DAILY_LIMIT = 1_000_000;

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

const MAX_FALLBACKS = 16;

/** A job the candidate has successfully applied to is not applied to again for this long. */
export const APPLIED_WINDOW_MS = 15 * 24 * 60 * 60_000;

const baseTitle = (t: string) =>
  t
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ") // (Immediate Joiner), [Remote]
    .split(/\s[|\u2013\u2014-]\s/)[0] // "Title | City", "Title - Company"
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const baseCompany = (c: string) => c.toLowerCase().replace(/\b(pvt|private|ltd|limited|llp|inc|llc|corp|corporation|technologies|technology|solutions|software|infotech|systems)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Has this candidate already applied to this job, successfully and within the last 15 days? Matches the same job on the same portal
 * (its number), and the same job found on another portal (same company and same title). Only applications that went through count;
 * drafts and failures do not. Returns when and where, or null.
 */
export async function findRecentApplication(candidateId: string, portal: string, job: { id: string; title?: string; company?: string }): Promise<{ on: Date; via: string; how: "same job" | "same title and company" } | null> {
  const since = new Date(Date.now() - APPLIED_WINDOW_MS);
  const sent = await Application.find({ candidateId, status: "APPLIED", appliedAt: { $gte: since } }).select("jobId appliedAt").lean();
  if (sent.length === 0) return null;
  const jobs = await Job.find({ _id: { $in: sent.map((a) => a.jobId) } }).select("source externalJobId title company").lean();
  const wantTitle = baseTitle(job.title ?? "");
  const wantCompany = job.company && job.company !== "Unknown company" ? baseCompany(job.company) : "";
  for (const application of sent) {
    const found = jobs.find((j) => String(j._id) === String(application.jobId));
    if (!found) continue;
    const via = getPortal(found.source)?.name ?? found.source ?? "a portal";
    if (found.source === portal && found.externalJobId === job.id) return { on: application.appliedAt as Date, via, how: "same job" };
    const haveCompany = found.company && found.company !== "Unknown company" ? baseCompany(found.company) : "";
    if (wantTitle && wantCompany && haveCompany && baseTitle(found.title) === wantTitle && (haveCompany === wantCompany || haveCompany.includes(wantCompany) || wantCompany.includes(haveCompany))) {
      return { on: application.appliedAt as Date, via, how: "same title and company" };
    }
  }
  return null;
}

/**
 * The looser searches to try when this one finds nothing, least important change first: older jobs (the date filter widens
 * a step at a time), then without the city, then other job titles (with, then without the city). A part marked "must" in the
 * profile is never changed.
 */
export function fallbackSearches(s: SearchSpec, profile: { alternateKeywords?: string[]; titleRequired?: boolean; locationRequired?: boolean; recentRequired?: boolean; keepCity?: boolean }): SearchSpec[] {
  const out: SearchSpec[] = [];
  const add = (keywords: string, location: string, dateLevel: number) => {
    if (keywords === s.keywords && location === s.location && dateLevel === 0) return; // the search itself
    if (!out.some((o) => o.keywords === keywords && o.location === location && (o.dateLevel ?? 0) === dateLevel)) out.push({ keywords, location, ...(dateLevel ? { dateLevel } : {}) });
  };
  const widerDates = profile.recentRequired ? [] : [1, 2]; // 1 = two weeks, 2 = a month; never older than a month
  // LinkedIn only: the candidate's place from the profile is never loosened, since a search "anywhere" fills the run with jobs in other cities.
  const canDropCity = !!s.location && !profile.locationRequired && !profile.keepCity;
  const alternates = profile.titleRequired ? [] : (profile.alternateKeywords ?? []).map((t) => t.trim()).filter((t) => t && t.toLowerCase() !== s.keywords.toLowerCase());

  for (const level of widerDates) add(s.keywords, s.location, level); // same search, older jobs
  if (canDropCity) for (const level of [0, ...widerDates]) add(s.keywords, "", level); // no city
  for (const title of alternates) {
    for (const level of [0, ...widerDates.slice(0, 1)]) {
      add(title, s.location, level);
      if (canDropCity) add(title, "", level);
    }
  }
  return out.slice(0, MAX_FALLBACKS);
}

/** Everything a Start run needs, or a PortalSyncError saying what to set up first. Also opens the run record. */
export async function planApply(candidateId: string, portal: string): Promise<ApplyPlan> {
  if (!getPortal(portal)?.autoApply) throw new PortalSyncError("Auto-apply isn't available for this portal yet");
  if (!(await PortalConnection.exists({ candidateId, portal }))) throw new PortalSyncError(`Connect ${getPortal(portal)?.name ?? "this portal"} first.`, 409);

  const [candidate, profile] = await Promise.all([Candidate.findById(candidateId), AutoApplyProfile.findOne({ candidateId })]);
  if (!candidate) throw new PortalSyncError("Candidate not found", 404);
  // Starting a run refreshes the AI's reading of the candidate's record (cached on the candidate, rebuilt when the record changed),
  // so the first form question is answered from an up-to-date summary instead of waiting for it.
  void getDossier(candidate).catch(() => undefined);
  const clean = (list: string[] | undefined) => [...new Set((list ?? []).map((t) => t.trim()).filter(Boolean))];
  // The candidate's own profile (My Profile) decides what to search for; the auto-apply settings fill in what it leaves empty.
  const roles = clean(candidate.preferredRoles);
  const titles = roles.length ? roles : clean(profile?.keywords);
  if (!profile || titles.length === 0) throw new PortalSyncError("Add the preferred roles in the candidate's profile (or search keywords in Auto-apply settings) first.", 409);

  if (profile.appliedTodayResetAt < startOfToday()) {
    profile.appliedToday = 0;
    profile.appliedTodayResetAt = new Date();
    await profile.save();
  }
  const remaining = NO_DAILY_LIMIT;

  // Where to search, most deliberate first: the cities the candidate chose to search in, else the city they live in (address),
  // else their one-line location, else the auto-apply settings.
  const preferred = clean(candidate.preferredLocations);
  const home = [candidate.address?.city, candidate.address?.state, candidate.address?.country].map((p) => p?.trim()).filter(Boolean).join(", ");
  const mine = preferred.length ? preferred : clean(home ? [home] : candidate.location ? [candidate.location] : []);
  const chosen = mine.length ? mine : clean(profile.locations ?? []);
  const locations = chosen.length ? chosen : [""];
  // Other titles to try when these find nothing: the auto-apply keywords and alternates that are not already being searched.
  const alternateKeywords = clean([...(roles.length ? (profile.keywords ?? []) : []), ...(profile.alternateKeywords ?? [])]).filter((t) => !titles.some((x) => x.toLowerCase() === t.toLowerCase()));
  const searches = titles
    .flatMap((keywords) => locations.map((location) => ({ keywords, location })))
    .slice(0, MAX_SEARCHES)
    .map((s) => ({ ...s, fallbacks: fallbackSearches(s, { ...profile.toObject(), alternateKeywords, keepCity: portal === "LINKEDIN" }) }));

  // Unfinished applications come first; everything else the candidate already has (sent or queued) is never searched for again.
  const [apps, unfinished] = await Promise.all([
    Application.find({ candidateId, automationStatus: { $ne: "FAILED" } }).select("jobId status appliedAt").lean(),
    Application.find({ candidateId, automationStatus: "FAILED", status: { $ne: "APPLIED" }, "confirmationData.attempts": { $lt: MAX_ATTEMPTS } }).sort({ updatedAt: -1 }).limit(15).select("jobId").lean(),
  ]);
  const [jobs, retry] = await Promise.all([
    // Sent applications count only for 15 days (after that the job may be applied for again); drafts and queued ones always count.
    Job.find({ _id: { $in: apps.filter((a) => a.status !== "APPLIED" || (a.appliedAt && a.appliedAt.getTime() >= Date.now() - APPLIED_WINDOW_MS)).map((a) => a.jobId) }, source: portal }).select("externalJobId").lean(),
    Job.find({ _id: { $in: unfinished.map((a) => a.jobId) }, source: portal }).lean(),
  ]);
  const retryJobs: ApplyJobCard[] = unfinished
    .map((a) => retry.find((j) => String(j._id) === String(a.jobId)))
    .filter((j): j is NonNullable<typeof j> => !!j)
    .map((j) => ({ id: j.externalJobId, title: j.title, company: j.company === "Unknown company" ? undefined : j.company, location: j.location, url: j.applicationUrl }));

  // Another Start while runs are going adds a run to the same record; otherwise a fresh record begins.
  const current = (await PortalSnapshot.findOne({ candidateId, portal }).select("apply"))?.apply as PortalApplyRun | undefined;
  const ongoing = !!current && (current.state === "RUNNING" || current.state === "PAUSED") && (current.activeRuns ?? 0) > 0 && Date.now() - new Date(current.startedAt).getTime() < 3 * 60 * 60_000;
  if (ongoing) {
    await PortalSnapshot.updateOne({ candidateId, portal }, { $inc: { "apply.activeRuns": 1 }, $set: { "apply.message": "Another run started" } });
  } else {
    const run: PortalApplyRun = { state: "RUNNING", message: "Starting…", startedAt: new Date(), activeRuns: 1, applied: 0, skipped: 0, failed: 0, log: [] };
    await PortalSnapshot.updateOne({ candidateId, portal }, { $set: { apply: run } }, { upsert: true });
  }

  return {
    searches,
    runTarget: RUN_TARGET,
    remoteOnly: candidate.remotePreference === "REMOTE",
    remaining,
    excludeKeywords: profile.excludeKeywords,
    candidate: {
      name: candidate.name,
      email: candidate.email,
      phone: candidate.phone,
      location: candidate.location,
      linkedinUrl: candidate.linkedinUrl,
      portfolioUrl: candidate.portfolioUrl,
      githubUrl: candidate.githubUrl,
      yearsOfExperience: candidate.yearsOfExperience,
    },
    // Jobs the resume was already found not to fit are not looked at again either.
    appliedIds: [...jobs.map((j) => j.externalJobId), ...(await SkippedJob.find({ candidateId, portal }).select("externalJobId").lean()).map((j) => j.externalJobId)],
    retryJobs,
  };
}

/** Progress from a run. It never turns a Stop request back into "running". */
export async function setApplyState(candidateId: string, portal: string, state: PortalApplyRun["state"], message: string) {
  await PortalSnapshot.updateOne({ candidateId, portal, "apply.state": { $exists: true } }, { $set: { "apply.message": message.slice(0, 300) } });
  if (state === "RUNNING" || state === "PAUSED") {
    await PortalSnapshot.updateOne({ candidateId, portal, "apply.state": { $in: ["RUNNING", "PAUSED"] } }, { $set: { "apply.state": state } });
  }
}

/** One run ended. The record only becomes finished when the last run has. */
export async function finishApply(candidateId: string, portal: string, state: "DONE" | "STOPPED" | "FAILED", message: string) {
  const snap = await PortalSnapshot.findOneAndUpdate({ candidateId, portal, "apply.activeRuns": { $gt: 0 } }, { $inc: { "apply.activeRuns": -1 } }, { new: true }).select("apply");
  const left = Number(snap?.apply?.activeRuns ?? 0);
  if (left > 0) {
    await PortalSnapshot.updateOne({ candidateId, portal }, { $set: { "apply.message": `A run finished (${message.slice(0, 120)}). ${left} still working.` } });
    return;
  }
  await PortalSnapshot.updateOne(
    { candidateId, portal, "apply.state": { $exists: true } },
    { $set: { "apply.state": state, "apply.message": message.slice(0, 600), "apply.finishedAt": new Date() } }
  );
}

/** A run asks for a job before opening it. False means another run already has it. */
export async function claimJob(candidateId: string, portal: string, externalJobId: string): Promise<boolean> {
  try {
    await PortalJobClaim.create({ candidateId, portal, externalJobId });
    return true;
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return false;
    throw err;
  }
}

/** The person pressed Stop: the extension sees this on its next result and ends the run cleanly. */
export async function requestStop(candidateId: string, portal: string) {
  await PortalSnapshot.updateOne(
    { candidateId, portal, "apply.state": { $in: ["RUNNING", "PAUSED"] } },
    { $set: { "apply.state": "STOPPING", "apply.message": "Stopping after the current job…" } }
  );
}

export interface JobResult {
  id: string;
  title: string;
  company?: string;
  location?: string;
  url?: string;
}

/** Records what happened to one job. Returns whether the run should stop and how many applications are left today. */
export async function recordResult(candidateId: string, userId: string, portal: string, job: JobResult, outcome: string, reason?: string, pageUrl?: string, screenshotBase64?: string) {
  const title = (job.title || "Untitled job").slice(0, 300);
  const company = job.company?.slice(0, 200);

  const candidate = outcome === "APPLIED" || outcome === "FAILED" || outcome === "NEEDS_HUMAN" ? await Candidate.findById(candidateId).select("assignedRecruiterId") : null;
  const now = new Date();
  const portalName = getPortal(portal)?.name ?? portal;

  if (outcome === "FAILED") {
    // A job that did not go through leaves no Application behind, so nothing shows as a draft. Only an Application that already
    // exists (from an earlier run) keeps the reason and attempt count, so it can be retried; the next search finds new failures again.
    const jobDoc = await Job.findOne({ source: portal, externalJobId: job.id }).select("_id");
    const existing = jobDoc ? await Application.findOne({ candidateId, jobId: jobDoc._id }).select("status") : null;
    if (jobDoc && existing && existing.status !== "APPLIED") {
      await Application.updateOne({ _id: existing._id }, { $set: { automationStatus: "FAILED", failureReason: (reason ?? "Not finished").slice(0, 500) }, $inc: { "confirmationData.attempts": 1 } });
    }
  }

  if (outcome === "NEEDS_HUMAN") {
    // A person has to do something (sign in, answer a question, fix a step). The application is kept as a draft that says so,
    // and the candidate can retry it from My Applications once it is sorted out.
    const url = job.url?.slice(0, 500);
    const jobDoc = await Job.findOneAndUpdate(
      { source: portal, externalJobId: job.id },
      { $setOnInsert: { title, company: company || "Unknown company", description: `Found through ${portalName}. The posting text was not stored.`, location: job.location?.slice(0, 200), applicationUrl: url, sourceUrl: url, status: "ACTIVE" } },
      { upsert: true, new: true }
    );
    if (company && jobDoc.company === "Unknown company") await Job.updateOne({ _id: jobDoc._id }, { $set: { company } });
    const already = await Application.findOne({ candidateId, jobId: jobDoc._id }).select("status");
    if (already?.status !== "APPLIED") {
      await Application.updateOne(
        { candidateId, jobId: jobDoc._id },
        {
          $set: { automationStatus: "AWAITING_REVIEW", failureReason: `Needs a person: ${(reason ?? "this step").slice(0, 450)}` },
          $setOnInsert: { recruiterId: candidate?.assignedRecruiterId ?? userId, status: "DRAFT" },
        },
        { upsert: true }
      );
    }
  }

  if (outcome === "APPLIED") {
    const url = job.url?.slice(0, 500);
    const jobDoc = await Job.findOneAndUpdate(
      { source: portal, externalJobId: job.id },
      { $setOnInsert: { title, company: company || "Unknown company", description: `Applied through ${portalName}. The posting text was not stored.`, location: job.location?.slice(0, 200), applicationUrl: url, sourceUrl: url, status: "ACTIVE" } },
      { upsert: true, new: true }
    );
    // A company name learned later replaces the placeholder.
    if (company && jobDoc.company === "Unknown company") await Job.updateOne({ _id: jobDoc._id }, { $set: { company } });
    // A picture of the confirmation page is kept as proof (JPEG only, size-capped). A bad or missing image never loses the application.
    let proofUrl: string | undefined;
    if (screenshotBase64 && screenshotBase64.length < 4_000_000) {
      try {
        const bytes = Buffer.from(screenshotBase64, "base64");
        if (bytes[0] === 0xff && bytes[1] === 0xd8) proofUrl = (await saveFile(bytes, { subdir: `proofs/${candidateId}`, extension: "jpg" })).url;
      } catch {
        /* proof is optional */
      }
    }
    // The Application is only created here, once the application has really gone through.
    await Application.updateOne(
      { candidateId, jobId: jobDoc._id },
      {
        $set: { status: "APPLIED", appliedAt: now, appliedBy: userId, automationStatus: "SUBMITTED", ...(proofUrl ? { applicationProofScreenshot: proofUrl } : {}), ...(pageUrl && /^https?:/i.test(pageUrl) ? { "confirmationData.submittedUrl": pageUrl.slice(0, 800) } : {}) },
        $unset: { failureReason: "" },
        $setOnInsert: { recruiterId: candidate?.assignedRecruiterId ?? userId },
        $push: { timeline: { status: "APPLIED", note: `Applied automatically on ${portalName}`, changedAt: now } },
      },
      { upsert: true }
    );
    await AutoApplyProfile.updateOne({ candidateId }, { $inc: { appliedToday: 1 }, $set: { lastRunAt: now } });
  }

  // A job the resume does not fit is remembered (no Application, no draft) so it is not checked again.
  if (outcome === "SKIPPED" && /^not a match/i.test(reason ?? "")) {
    await SkippedJob.updateOne({ candidateId, portal, externalJobId: job.id }, { $set: { reason: reason?.slice(0, 300) } }, { upsert: true }).catch(() => undefined);
  }

  if (outcome !== "APPLIED") await PortalJobClaim.deleteOne({ candidateId, portal, externalJobId: job.id });

  const counter = outcome === "APPLIED" ? "apply.applied" : outcome === "SKIPPED" ? "apply.skipped" : "apply.failed";
  await PortalSnapshot.updateOne(
    { candidateId, portal },
    {
      $inc: { [counter]: 1 },
      $push: { "apply.log": { $each: [{ at: new Date(), title, company, outcome, reason: reason?.slice(0, 300) }], $slice: -LOG_LIMIT } },
    }
  );

  const snap = await PortalSnapshot.findOne({ candidateId, portal }).select("apply.state apply.applied");
  const leftToday = NO_DAILY_LIMIT;
  // Each run counts its own applications against the run target; the server only knows today's cap, shared by every run.
  return { stop: snap?.apply?.state === "STOPPING", remaining: leftToday };
}

/** The text of the same resume loadCandidateResume attaches (the chosen base resume, else the newest), for comparing it with a job. */
/**
 * The resume as the candidate wrote it. Facts for forms, fit checks and emails come from this text only: a tailored version is written
 * for one job and may leave things out or reword them, so it is used only when no original text was ever saved.
 */
export async function loadResumeText(candidateId: string): Promise<string> {
  const profile = await AutoApplyProfile.findOne({ candidateId }).select("baseResumeId");
  const chosen = profile?.baseResumeId ? await Resume.findById(profile.baseResumeId).select("extractedText tailoredContent") : null;
  const newest = chosen ?? (await Resume.findOne({ candidateId }).sort({ isTailored: 1, createdAt: -1 }).select("extractedText tailoredContent"));
  const text = newest?.extractedText || newest?.tailoredContent;
  if (text) return text;
  return (await Candidate.findById(candidateId).select("resumeText"))?.resumeText ?? "";
}

/** The candidate's own resume file (the one chosen in their Auto-apply settings, else the newest uploaded one), for the extension to attach. */
export async function loadCandidateResume(candidateId: string): Promise<{ name: string; mime: string; base64: string } | null> {
  const profile = await AutoApplyProfile.findOne({ candidateId }).select("baseResumeId");
  const chosen = profile?.baseResumeId ? await Resume.findById(profile.baseResumeId).select("fileUrl") : null;
  const newest = chosen?.fileUrl ? chosen : await Resume.findOne({ candidateId, fileUrl: { $exists: true, $ne: "" } }).sort({ isTailored: 1, createdAt: -1 }).select("fileUrl");
  const candidate = await Candidate.findById(candidateId).select("name resumeFiles");
  const url = newest?.fileUrl ?? candidate?.resumeFiles?.at(-1)?.url;
  if (!url || !candidate) return null;

  const file = await materializeStoredFile(url);
  try {
    const bytes = await readFile(file.path);
    const ext = (url.split("?")[0].match(/\.(pdf|docx?)$/i)?.[1] ?? "pdf").toLowerCase();
    const mime = ext === "pdf" ? "application/pdf" : ext === "doc" ? "application/msword" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    return { name: `${candidate.name.replace(/[^a-z0-9]+/gi, "_")}_Resume.${ext}`, mime, base64: bytes.toString("base64") };
  } finally {
    await file.cleanup();
  }
}
