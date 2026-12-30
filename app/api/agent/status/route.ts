import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { connectDB } from "@/lib/db/mongodb";
import { canAccessCandidate } from "@/lib/auth/scope";
import { AgentRun } from "@/lib/models/AgentRun";
import { Application } from "@/lib/models/Application";
import { Job } from "@/lib/models/Job";
import { saveRunSummary } from "@/lib/agent/runSummary";

export const runtime = "nodejs";

const candidateOf = (req: NextRequest, user: { role: string; candidateId?: string }, fromBody?: string) =>
  user.role === "CANDIDATE" ? user.candidateId : (fromBody ?? req.nextUrl.searchParams.get("candidateId") ?? undefined);

/** For the Agent page: the latest run (counters, log, jobs) and the applications the agent has sent. */
export const GET = withAuth(async (req, { user }) => {
  await connectDB();
  const candidateId = candidateOf(req, user);
  if (!candidateId || !(await canAccessCandidate(user, candidateId))) return NextResponse.json({ error: "candidateId is required" }, { status: 400 });

  const run = await AgentRun.findOne({ candidateId }).sort({ startedAt: -1 }).lean();
  const apps = await Application.find({ candidateId, status: "APPLIED" }).sort({ appliedAt: -1 }).limit(30).select("jobId appliedAt applicationProofScreenshot confirmationData").lean();
  const jobs = await Job.find({ _id: { $in: apps.map((a) => a.jobId) } }).select("title company source location sourceUrl").lean();
  const byId = new Map(jobs.map((j) => [String(j._id), j]));
  return NextResponse.json({
    run: run ? { ...run, _id: String(run._id), jobs: (run.jobs ?? []).slice(-120).reverse(), log: (run.log ?? []).slice(-60) } : null,
    applications: apps.map((a) => {
      const j = byId.get(String(a.jobId));
      return { id: String(a._id), title: j?.title, company: j?.company, portal: j?.source, location: j?.location, url: j?.sourceUrl, appliedAt: a.appliedAt, proof: a.applicationProofScreenshot };
    }),
  });
}, "assist:use");

/** Stop button; "summarize" writes the AI summary of the latest run again (a run that was closed without finishing has none). */
export const POST = withAuth(async (req, { user }) => {
  await connectDB();
  const body = (await req.json().catch(() => null)) as { candidateId?: string; action?: string } | null;
  const candidateId = candidateOf(req, user, body?.candidateId);
  if (!candidateId || !(await canAccessCandidate(user, candidateId))) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  if (body?.action === "summarize") {
    const latest = await AgentRun.findOne({ candidateId }).sort({ startedAt: -1 }).select("_id").lean();
    const summary = latest ? await saveRunSummary(String(latest._id), candidateId) : null;
    return summary ? NextResponse.json({ summary }) : NextResponse.json({ error: "There is no run to summarize yet." }, { status: 404 });
  }
  if (body?.action !== "stop") return NextResponse.json({ error: "Bad request" }, { status: 400 });
  await AgentRun.updateMany({ candidateId, state: { $in: ["RUNNING", "PAUSED"] } }, { $set: { stopRequested: true, message: "Stopping after the current job…" } });
  return NextResponse.json({ ok: true });
}, "assist:use");
