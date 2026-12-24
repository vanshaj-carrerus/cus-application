import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { assertCandidateAccess } from "@/lib/auth/scope";
import { connectDB } from "@/lib/db/mongodb";
import { Resume } from "@/lib/models/Resume";
import { analyzeResumeQuality } from "@/lib/services/resumeService";

export const POST = withAuth(async (req: NextRequest, { user }) => {
  const { resumeId } = (await req.json()) as { resumeId: string };
  if (!resumeId) return NextResponse.json({ error: "resumeId is required" }, { status: 400 });
  await connectDB();
  const resume = await Resume.findById(resumeId).select("candidateId");
  await assertCandidateAccess(user, resume?.candidateId, "Resume");
  const result = await analyzeResumeQuality(resumeId, { userId: user.sub });
  return NextResponse.json({ result });
}, "resumes:write");
