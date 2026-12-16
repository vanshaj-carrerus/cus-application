import { NextResponse } from "next/server";
import { withHelperAuth } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { resolveHelperCandidate } from "@/lib/portals/helperCandidate";
import { composeApplicationEmail } from "@/lib/automation/applyEmail";
import { Candidate } from "@/lib/models/Candidate";
import { loadResumeText } from "@/lib/services/portalApplyService";

export const runtime = "nodejs";
export const maxDuration = 60;

/** For a job that is applied to by email: the email the candidate would write (subject and body), from their resume and profile. */
export const POST = withHelperAuth(async (req, { user }) => {
  await connectDB();
  const body = (await req.json().catch(() => null)) as { candidateId?: string; to?: string; job?: { title?: string; company?: string; description?: string; location?: string } } | null;
  const candidateId = await resolveHelperCandidate(user, body?.candidateId);
  if (!candidateId || !body?.to) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  const candidate = await Candidate.findById(candidateId);
  if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
  try {
    const job = { title: String(body.job?.title ?? ""), company: String(body.job?.company ?? ""), description: body.job?.description, location: body.job?.location };
    return NextResponse.json({ email: await composeApplicationEmail(candidate, await loadResumeText(candidateId), job, String(body.to).slice(0, 200)) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not write the email" });
  }
});
