import { NextResponse } from "next/server";
import { withHelperAuth } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { resolveHelperCandidate } from "@/lib/portals/helperCandidate";
import { triageJobs, type TriageCard } from "@/lib/automation/jobTriage";

export const runtime = "nodejs";
export const maxDuration = 90;

/** A page of search results shortlisted against the candidate's profile. */
export const POST = withHelperAuth(async (req, { user }) => {
  await connectDB();
  const body = (await req.json().catch(() => null)) as { candidateId?: string; cards?: TriageCard[] } | null;
  const candidateId = await resolveHelperCandidate(user, body?.candidateId);
  if (!candidateId) return NextResponse.json({ error: "candidateId is required" }, { status: 400 });
  try {
    return NextResponse.json({ verdicts: await triageJobs(candidateId, Array.isArray(body?.cards) ? body!.cards! : []) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not shortlist the jobs" });
  }
});
