import { NextResponse } from "next/server";
import { portalReliability } from "@/lib/agent/reliability";
import { withAuth } from "@/lib/api/handler";
import { byCandidateFilter } from "@/lib/auth/scope";
import { connectDB } from "@/lib/db/mongodb";
import { AgentRun } from "@/lib/models/AgentRun";

export const runtime = "nodejs";

const DAYS = 90;

/** How each portal has been doing, over the candidates this person works on (a candidate: their own runs). */
export const GET = withAuth(async (_req, { user }) => {
  await connectDB();
  const mine = user.role === "CANDIDATE" ? (user.candidateId ? { candidateId: user.candidateId } : null) : await byCandidateFilter(user);
  if (!mine) return NextResponse.json({ portals: [] });
  const runs = await AgentRun.find({ ...mine, startedAt: { $gt: new Date(Date.now() - DAYS * 86_400_000) } })
    .sort({ startedAt: -1 })
    .limit(300)
    .select("supervised jobs")
    .lean();
  return NextResponse.json({ portals: portalReliability(runs) });
}, "assist:use");
