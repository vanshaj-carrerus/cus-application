import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { assertCandidateAccess } from "@/lib/auth/scope";
import { connectDB } from "@/lib/db/mongodb";
import { Application } from "@/lib/models/Application";
import { ApplicationAttempt } from "@/lib/models/ApplicationAttempt";

export const GET = withAuth(async (_req: NextRequest, { params, user }) => {
  await connectDB();

  const application = await Application.findById(params.id).select("candidateId");
  await assertCandidateAccess(user, application?.candidateId, "Application");

  const attempts = await ApplicationAttempt.find({ applicationId: params.id }).sort({ attemptNumber: -1 });
  return NextResponse.json({ attempts });
}, "applications:read");
