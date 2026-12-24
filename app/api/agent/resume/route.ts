import { NextResponse } from "next/server";
import { withHelperAuth } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { resolveHelperCandidate } from "@/lib/portals/helperCandidate";
import { loadCandidateResume } from "@/lib/services/portalApplyService";

export const runtime = "nodejs";

/** The candidate's resume file (base64), to attach to uploads. */
export const GET = withHelperAuth(async (req, { user }) => {
  await connectDB();
  const candidateId = await resolveHelperCandidate(user, req.nextUrl.searchParams.get("candidateId") ?? undefined);
  if (!candidateId) return NextResponse.json({ error: "candidateId is required" }, { status: 400 });
  return NextResponse.json({ resume: await loadCandidateResume(candidateId) });
});
