import { NextResponse } from "next/server";
import { withHelperAuth } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { Candidate, type ICandidate } from "@/lib/models/Candidate";
import { resolveHelperCandidate } from "@/lib/portals/helperCandidate";
import { accountFor, findAccount } from "@/lib/automation/siteAccounts";
import { chooseOption, decideNextStep, type StepSnapshot } from "@/lib/automation/stepDecider";
import { analysePage, type PageSnapshot } from "@/lib/automation/pageAnalysis";
import { localAnswerBackend } from "@/lib/automation/localAnswerBackend";
import type { FormQuestion, JobInfo } from "@/lib/automation/formEngine";
import { PortalSyncError } from "@/lib/services/portalSyncService";
import { assessFit } from "@/lib/automation/jobFit";
import { captchaSolverConfigured, solveCaptcha, type CaptchaRequest } from "@/lib/automation/captchaSolver";
import { triageJobs, type TriageCard } from "@/lib/automation/jobTriage";
import { reviewRun, type ReviewInput } from "@/lib/automation/runSupervisor";
import { assessOpenings } from "@/lib/automation/openings";
import { composeApplicationEmail, type EmailJob } from "@/lib/automation/applyEmail";
import { fixRejectedField, type RejectedField } from "@/lib/automation/fieldFix";
import { claimJob, findRecentApplication, finishApply, loadCandidateResume, loadResumeText, planApply, recordResult, setApplyState, type JobResult } from "@/lib/services/portalApplyService";

export const runtime = "nodejs";
export const maxDuration = 90;

type Body = { candidateId?: string; portal?: string } & (
  | { action: "plan" }
  | { action: "resume" }
  | { action: "review"; input: ReviewInput }
  | { action: "triage"; cards: TriageCard[] }
  | { action: "claim"; job: JobResult }
  | { action: "progress"; state: "RUNNING" | "PAUSED"; message: string }
  | { action: "answers"; job?: JobInfo; request: { action: "lookup"; asked: Array<{ id: string; label: string }> } | { action: "ask"; questions: FormQuestion[]; job?: JobInfo } | { action: "page"; page: PageSnapshot; job?: JobInfo } | { action: "next"; snapshot: StepSnapshot; job?: JobInfo } | { action: "account"; host: string; create?: boolean } | { action: "choose"; question: string; options: string[] } | ({ action: "captcha" } & CaptchaRequest) | { action: "applied"; jobId: string } | { action: "openings"; pageText: string } | { action: "fit" } | { action: "composeEmail"; to: string } | { action: "fixfield"; field: RejectedField } | { action: "used"; savedIds: string[] } | { action: "needed"; questions: Array<{ label: string; options?: string[]; required?: boolean }>; askedOn?: string } }
  | { action: "result"; job: JobResult; outcome: "APPLIED" | "SKIPPED" | "FAILED" | "NEEDS_HUMAN"; reason?: string; pageUrl?: string; screenshot?: string }
  | { action: "finish"; state: "DONE" | "STOPPED" | "FAILED"; message: string }
);

/** What a sign-up form can ask about the candidate, from their record (never invented: a missing value is left out). */
const candidateFacts = (c: ICandidate): Record<string, unknown> => {
  const current = c.experience?.find((e) => e.isCurrent) ?? c.experience?.[0];
  const top = c.education?.[0];
  const facts: Record<string, unknown> = {
    workStatus: (c.yearsOfExperience ?? 0) > 0 || (c.experience?.length ?? 0) > 0 ? "Experienced (has work experience)" : "Fresher",
    totalExperienceYears: c.yearsOfExperience,
    currentTitle: current?.title,
    currentCompany: current?.company,
    keySkills: [...(c.technicalSkills ?? []), ...(c.skills ?? [])].filter((v, i, a) => v && a.indexOf(v) === i).slice(0, 15),
    currentLocation: c.address?.city ? [c.address.city, c.address.state, c.address.country].filter(Boolean).join(", ") : c.location,
    preferredLocations: c.preferredLocations,
    noticePeriod: c.noticePeriod,
    currentSalary: c.currentSalary,
    expectedSalary: c.expectedSalary,
    education: top ? [top.degree, top.field, top.institution, top.endDate].filter(Boolean).join(", ") : undefined,
    careerLevel: c.careerLevel,
  };
  return Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0)));
};

const hasAccount = async (candidateId: unknown, url: string) => {
  try {
    return !!(await findAccount(candidateId as never, new URL(url).hostname));
  } catch {
    return false;
  }
};

/** The server half of a Start run: the plan, answers to the form's questions, and the record of each job. */
export const POST = withHelperAuth(async (req, { user }) => {
  await connectDB();
  const body = (await req.json().catch(() => null)) as Body | null;
  if (!body?.action || !body.portal) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  const candidateId = await resolveHelperCandidate(user, body.candidateId);
  if (!candidateId) return NextResponse.json({ error: "candidateId is required" }, { status: 400 });

  try {
    switch (body.action) {
      case "plan":
        return NextResponse.json(await planApply(candidateId, body.portal));

      case "review":
        // The run's supervisor: are applications going through? If not, what should the search change to?
        try {
          return NextResponse.json({ outcome: await reviewRun(candidateId, body.input) });
        } catch (err) {
          return NextResponse.json({ error: err instanceof Error ? err.message : "Could not review the run" });
        }

      case "triage":
        // LinkedIn: a page of search results judged against the candidate's saved profile. A failure here must not stop the run: the client then keeps every card.
        try {
          return NextResponse.json({ verdicts: await triageJobs(candidateId, Array.isArray(body.cards) ? body.cards : []) });
        } catch (err) {
          return NextResponse.json({ error: err instanceof Error ? err.message : "Could not shortlist the jobs" });
        }

      case "resume":
        return NextResponse.json({ resume: await loadCandidateResume(candidateId) });

      case "claim":
        return NextResponse.json({ ok: await claimJob(candidateId, body.portal, body.job.id) });

      case "progress":
        await setApplyState(candidateId, body.portal, body.state, body.message ?? "");
        return NextResponse.json({ ok: true });

      case "result":
        return NextResponse.json(await recordResult(candidateId, user.sub, body.portal, body.job, body.outcome, body.reason, body.pageUrl, body.screenshot));

      case "finish":
        await finishApply(candidateId, body.portal, body.state, body.message ?? "");
        return NextResponse.json({ ok: true });

      case "answers": {
        const candidate = await Candidate.findById(candidateId);
        if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
        const backend = localAnswerBackend(candidate);
        const r = body.request;
        switch (r?.action) {
          case "lookup":
            return NextResponse.json({ answers: Array.from(await backend.lookupSaved(r.asked ?? []), ([id, v]) => ({ id, ...v })) });
          case "ask":
            return NextResponse.json({ answers: await backend.askModel(r.questions ?? [], body.job ?? r.job ?? { title: "", company: "" }) });
          case "page":
            try {
              return NextResponse.json({ verdict: await analysePage(r.page, body.job ?? r.job ?? { title: "", company: "" }) });
            } catch (err) {
              return NextResponse.json({ error: err instanceof Error ? err.message : "AI page analysis failed" });
            }
          case "next":
            try {
              return NextResponse.json({
                plan: await decideNextStep(r.snapshot, body.job ?? r.job ?? { title: "", company: "" }, { name: candidate.name, email: candidate.email }, await hasAccount(candidate._id, r.snapshot.url), candidateFacts(candidate)),
              });
            } catch (err) {
              return NextResponse.json({ error: err instanceof Error ? err.message : "AI could not decide" });
            }
          case "choose":
            try {
              const facts = { name: candidate.name, location: candidate.location, address: { city: candidate.address?.city, state: candidate.address?.state, country: candidate.address?.country }, preferredLocations: candidate.preferredLocations };
              return NextResponse.json({ index: await chooseOption(String(r.question ?? "").slice(0, 300), (r.options ?? []).slice(0, 25).map((o) => String(o).slice(0, 120)), facts) });
            } catch (err) {
              return NextResponse.json({ error: err instanceof Error ? err.message : "AI could not choose" });
            }
          case "captcha":
            // A CAPTCHA the extension found on a page, solved through 2Captcha. No key or a failure means a person ticks it.
            if (!captchaSolverConfigured()) return NextResponse.json({ error: "No CAPTCHA solver key is set" });
            try {
              return NextResponse.json({ token: await solveCaptcha({ kind: r.kind, sitekey: String(r.sitekey ?? ""), pageUrl: String(r.pageUrl ?? ""), action: r.action, invisible: r.invisible, enterprise: r.enterprise }) });
            } catch (err) {
              return NextResponse.json({ error: err instanceof Error ? err.message : "Could not solve the CAPTCHA" });
            }
          case "account":
            if (r.create === false) return NextResponse.json((await findAccount(candidate._id as never, String(r.host ?? ""))) ?? { none: true });
            if (!candidate.email) return NextResponse.json({ error: "The candidate has no email" });
            return NextResponse.json(await accountFor(candidate._id as never, String(r.host ?? ""), candidate.email));
          case "fixfield":
            try {
              return NextResponse.json({ value: await fixRejectedField(r.field, candidate) });
            } catch (err) {
              return NextResponse.json({ error: err instanceof Error ? err.message : "Could not fix the field" });
            }
          case "openings":
            // A careers page that lists several openings: which one (if any) fits the resume?
            try {
              return NextResponse.json({ verdict: await assessOpenings(candidate, await loadResumeText(candidateId), body.job ?? { title: "", company: "" }, String(r.pageText ?? "").slice(0, 12_000)) });
            } catch (err) {
              return NextResponse.json({ error: err instanceof Error ? err.message : "Could not read the openings" });
            }
          case "applied":
            // Already applied to this job (successfully, within 15 days)? Checked before anything is opened or compared.
            try {
              const hit = await findRecentApplication(candidateId, body.portal as string, { id: String(r.jobId ?? "").split("@")[0], title: body.job?.title, company: body.job?.company });
              return NextResponse.json({ applied: hit ? { on: hit.on, via: hit.via, how: hit.how } : null });
            } catch (err) {
              return NextResponse.json({ error: err instanceof Error ? err.message : "Could not check", applied: null });
            }
          case "composeEmail":
            // The email for a job that is applied to by email: written from the candidate's resume and profile, never invented.
            try {
              const job = (body.job ?? { title: "", company: "" }) as EmailJob;
              return NextResponse.json({ email: await composeApplicationEmail(candidate, await loadResumeText(candidateId), job, String(r.to ?? "").slice(0, 200)) });
            } catch (err) {
              return NextResponse.json({ error: err instanceof Error ? err.message : "Could not write the email" });
            }
          case "fit":
            // Does the resume fit this job? If the AI cannot be reached the run carries on (a check that fails must not stop applying).
            try {
              return NextResponse.json({ verdict: await assessFit(candidate, await loadResumeText(candidateId), (body.job ?? { title: "", company: "" }) as JobInfo & { location?: string }) });
            } catch (err) {
              return NextResponse.json({ error: err instanceof Error ? err.message : "Could not compare the resume" });
            }
          case "used":
            await backend.markUsed(r.savedIds ?? []);
            return NextResponse.json({ ok: true });
          case "needed":
            return NextResponse.json({ created: await backend.recordNeeded(r.questions ?? [], r.askedOn) });
        }
        return NextResponse.json({ error: "Unknown request" }, { status: 400 });
      }
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    if (err instanceof PortalSyncError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}, "assist:use");
