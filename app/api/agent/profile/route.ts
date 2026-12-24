import { NextResponse } from "next/server";
import { withHelperAuth } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { resolveHelperCandidate } from "@/lib/portals/helperCandidate";
import { buildAgentProfile } from "@/lib/agent/profile";

export const runtime = "nodejs";
export const maxDuration = 60;

/** The candidate's data and search plan for a run. */
export const GET = withHelperAuth(async (req, { user }) => {
  await connectDB();
  const candidateId = await resolveHelperCandidate(user, req.nextUrl.searchParams.get("candidateId") ?? undefined);
  if (!candidateId) return NextResponse.json({ error: "candidateId is required" }, { status: 400 });
  try {
    return NextResponse.json(await buildAgentProfile(candidateId));
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not load the candidate" }, { status });
  }
});
