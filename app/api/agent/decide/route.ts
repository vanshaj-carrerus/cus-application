import { NextResponse } from "next/server";
import { withHelperAuth } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { resolveHelperCandidate } from "@/lib/portals/helperCandidate";
import { decideStep, type PageSnapshot } from "@/lib/agent/decideStep";
import { extractJobs, type PageLink } from "@/lib/agent/extractJobs";
import { AGENT_MIN_FIT_SCORE, assessFit } from "@/lib/automation/jobFit";
import { Candidate } from "@/lib/models/Candidate";
import { loadResumeText } from "@/lib/services/portalApplyService";

export const runtime = "nodejs";
export const maxDuration = 90;

type Body = { candidateId?: string } & (
  | { mode: "step"; snapshot: PageSnapshot; job?: { title?: string; company?: string }; portal?: string; history?: string[]; hint?: string }
  | { mode: "extract"; links: PageLink[] }
  | { mode: "fit"; job: { title: string; company?: string; location?: string; description?: string } }
);

/** Page understanding: what to do next on a page, which links are jobs, and whether the resume fits a job. */
export const POST = withHelperAuth(async (req, { user }) => {
  await connectDB();
  const body = (await req.json().catch(() => null)) as Body | null;
  const candidateId = await resolveHelperCandidate(user, body?.candidateId);
  if (!body?.mode || !candidateId) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  try {
    if (body.mode === "step") return NextResponse.json({ step: await decideStep(candidateId, body) });
    if (body.mode === "extract") return NextResponse.json({ jobs: await extractJobs(Array.isArray(body.links) ? body.links : []) });
    if (body.mode === "fit") {
      const candidate = await Candidate.findById(candidateId);
      if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
      return NextResponse.json({ verdict: await assessFit(candidate, await loadResumeText(candidateId), { ...body.job, company: body.job.company ?? "" }, { minScore: AGENT_MIN_FIT_SCORE }) });
    }
    return NextResponse.json({ error: "Unknown mode" }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "The AI could not be reached" });
  }
});
