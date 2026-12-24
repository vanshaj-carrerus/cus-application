import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { assertCandidateAccess } from "@/lib/auth/scope";
import { connectDB } from "@/lib/db/mongodb";
import { Application } from "@/lib/models/Application";
import { ApplicationAttempt } from "@/lib/models/ApplicationAttempt";

export const GET = withAuth(async (_req: NextRequest, { params, user }) => {
  await connectDB();
  const application = await Application.findById(params.id).populate("candidateId").populate("jobId").populate("resumeVersionId");
  if (!application) return NextResponse.json({ error: "Application not found" }, { status: 404 });

  // Same check as the list route: an id must never be enough to read someone else's application.
  await assertCandidateAccess(user, application.candidateId?._id ?? application.candidateId, "Application");

  return NextResponse.json({ application });
}, "applications:read");

export const PATCH = withAuth(async (req: NextRequest, { params, user }) => {
  await connectDB();
  const body = (await req.json()) as { status?: string; note?: string; [key: string]: unknown };
  const application = await Application.findById(params.id);
  if (!application) return NextResponse.json({ error: "Application not found" }, { status: 404 });
  await assertCandidateAccess(user, application.candidateId, "Application");

  if (body.status && body.status !== application.status) {
    application.status = body.status as typeof application.status;
    application.timeline.push({
      status: application.status,
      note: body.note,
      changedBy: user.sub as unknown as never,
      changedAt: new Date(),
    });
  }

  // An application can't be moved to another candidate or owner this way: that would sidestep who may work on whom.
  const { status: _status, note: _note, _id, candidateId: _candidateId, recruiterId: _recruiterId, ...rest } = body;
  void [_status, _note, _id, _candidateId, _recruiterId];
  Object.assign(application, rest);

  await application.save();
  return NextResponse.json({ application });
}, "applications:write");

export const DELETE = withAuth(async (_req: NextRequest, { params, user }) => {
  await connectDB();
  const application = await Application.findById(params.id);
  if (!application) return NextResponse.json({ error: "Application not found" }, { status: 404 });
  await assertCandidateAccess(user, application.candidateId, "Application");

  await ApplicationAttempt.deleteMany({ applicationId: application._id });
  await application.deleteOne();

  return NextResponse.json({ deleted: true });
}, "applications:write");
