import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { assertCandidateAccess, byCandidateFilter } from "@/lib/auth/scope";
import { connectDB } from "@/lib/db/mongodb";
import { Application } from "@/lib/models/Application";

export const GET = withAuth(async (req: NextRequest, { user }) => {
  await connectDB();
  const { searchParams } = req.nextUrl;
  const filter: Record<string, unknown> = {};
  for (const key of ["candidateId", "jobId", "recruiterId", "status"]) {
    const value = searchParams.get(key);
    if (value) filter[key] = value;
  }

  // ?automationStatus=READY_TO_APPLY,IN_PROGRESS  (comma-separated)
  const automationStatus = searchParams.get("automationStatus");
  if (automationStatus) filter.automationStatus = { $in: automationStatus.split(",") };
  const limit = Math.min(Number(searchParams.get("limit")) || 100, 300);

  // Only applications of candidates this person may work on; a candidate login only ever gets its own. $and, so a
  // candidateId in the request can narrow that down but never widen it.
  const applications = await Application.find({ $and: [filter, await byCandidateFilter(user)] })
    .select("-timeline -notes -confirmationData")
    .populate("candidateId", "name email")
    .populate("jobId", "title company location applicationUrl")
    .populate("resumeVersionId", "fileUrl")
    .sort({ updatedAt: -1 })
    .limit(limit)
    .lean();
  return NextResponse.json({ applications });
}, "applications:read");

export const POST = withAuth(async (req: NextRequest, { user }) => {
  await connectDB();
  const body = await req.json();
  await assertCandidateAccess(user, body.candidateId);
  const application = await Application.create({
    ...body,
    recruiterId: user.sub,
    status: body.status ?? "DRAFT",
    timeline: [{ status: body.status ?? "DRAFT", changedBy: user.sub, changedAt: new Date() }],
  });
  return NextResponse.json({ application }, { status: 201 });
}, "applications:write");
