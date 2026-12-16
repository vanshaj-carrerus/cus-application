import { NextResponse } from "next/server";
import { withHelperAuth } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { resolveHelperCandidate } from "@/lib/portals/helperCandidate";
import { recordResult } from "@/lib/services/portalApplyService";
import { AgentRun } from "@/lib/models/AgentRun";

export const runtime = "nodejs";
export const maxDuration = 60;

type Outcome = "APPLIED" | "SKIPPED" | "FAILED" | "NEEDS_HUMAN";

/**
 * How one job ended. An APPLIED job becomes an Application (shown on the Applications page with its proof); every outcome is also a row
 * in the run's job list. Returns whether the person asked the run to stop.
 */
export const POST = withHelperAuth(async (req, { user }) => {
  await connectDB();
  const body = (await req.json().catch(() => null)) as { candidateId?: string; runId?: string; portal?: string; job?: { id: string; title: string; company?: string; location?: string; url?: string }; outcome?: Outcome; reason?: string; pageUrl?: string; screenshot?: string } | null;
  const candidateId = await resolveHelperCandidate(user, body?.candidateId);
  if (!body?.job?.id || !body.portal || !body.outcome || !candidateId) return NextResponse.json({ error: "Bad request" }, { status: 400 });

  await recordResult(candidateId, user.sub, body.portal, body.job, body.outcome, body.reason, body.pageUrl, body.screenshot);

  let stop = false;
  if (body.runId) {
    const counter = body.outcome === "APPLIED" ? "applied" : body.outcome === "SKIPPED" ? "skipped" : "failed";
    const run = await AgentRun.findOneAndUpdate(
      { _id: body.runId, candidateId },
      {
        $inc: { [counter]: 1 },
        $push: { jobs: { $each: [{ portal: body.portal, jobId: body.job.id, title: body.job.title.slice(0, 200), company: body.job.company?.slice(0, 120), location: body.job.location?.slice(0, 120), url: body.job.url?.slice(0, 400), outcome: body.outcome, reason: body.reason?.slice(0, 300), at: new Date() }], $slice: -300 } },
      },
      { new: true }
    ).select("stopRequested");
    stop = !!run?.stopRequested;
  }
  return NextResponse.json({ stop });
});
