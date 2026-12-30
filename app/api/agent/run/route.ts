import { NextResponse } from "next/server";
import { withHelperAuth } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { resolveHelperCandidate } from "@/lib/portals/helperCandidate";
import { AgentRun } from "@/lib/models/AgentRun";
import { saveRunSummary } from "@/lib/agent/runSummary";

export const runtime = "nodejs";
export const maxDuration = 60;

type Body = { candidateId?: string; runId?: string } & (
  | { action: "start"; portals: string[]; target?: number; supervised?: boolean }
  | { action: "progress"; text?: string; state?: "RUNNING" | "PAUSED" }
  | { action: "finish"; state: "DONE" | "STOPPED" | "FAILED"; message?: string }
);

/** The run's record: opened when Start is pressed, a log line and state while it works, closed when it ends. */
export const POST = withHelperAuth(async (req, { user }) => {
  await connectDB();
  const body = (await req.json().catch(() => null)) as Body | null;
  const candidateId = await resolveHelperCandidate(user, body?.candidateId);
  if (!body?.action || !candidateId) return NextResponse.json({ error: "Bad request" }, { status: 400 });

  if (body.action === "start") {
    // A run still marked as going for this candidate (its browser was closed) is ended first.
    await AgentRun.updateMany({ candidateId, state: { $in: ["RUNNING", "PAUSED"] } }, { $set: { state: "STOPPED", message: "Replaced by a newer run", finishedAt: new Date() } });
    const run = await AgentRun.create({ candidateId, userId: user.sub, portals: (body.portals ?? []).slice(0, 12), target: Math.max(1, Math.min(200, Number(body.target) || 10)) * Math.max(1, (body.portals ?? []).length), supervised: body.supervised === true, state: "RUNNING", message: "Starting…" });
    return NextResponse.json({ runId: String(run._id) });
  }

  if (!body.runId) return NextResponse.json({ error: "runId is required" }, { status: 400 });
  if (body.action === "progress") {
    const run = await AgentRun.findOneAndUpdate(
      { _id: body.runId, candidateId },
      {
        ...(body.state ? { $set: { state: body.state, ...(body.text ? { message: body.text.slice(0, 300) } : {}) } } : body.text ? { $set: { message: body.text.slice(0, 300) } } : {}),
        ...(body.text ? { $push: { log: { $each: [{ at: new Date(), text: body.text.slice(0, 300) }], $slice: -200 } } } : {}),
      },
      { new: true }
    ).select("stopRequested");
    return NextResponse.json({ stop: !!run?.stopRequested });
  }
  if (body.action === "finish") {
    await AgentRun.updateOne({ _id: body.runId, candidateId }, { $set: { state: body.state, message: body.message?.slice(0, 300), finishedAt: new Date() } });
    // The run's write-up is made as it ends; a failure to reach the AI leaves the plain summary, never blocks the finish.
    await saveRunSummary(body.runId, candidateId);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
});
