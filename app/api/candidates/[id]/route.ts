import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { connectDB } from "@/lib/db/mongodb";
import { Candidate } from "@/lib/models/Candidate";
import { Application } from "@/lib/models/Application";
import { ApplicationAttempt } from "@/lib/models/ApplicationAttempt";
import { Resume } from "@/lib/models/Resume";
import { AutoApplyProfile } from "@/lib/models/AutoApplyProfile";
import { User } from "@/lib/models/User";
import { Invite } from "@/lib/models/Invite";
import { forgetSessionUser } from "@/lib/auth/current-user";
import { deleteStoredFile } from "@/lib/storage/fileStorage";
import { assertCandidateAccess } from "@/lib/auth/scope";

export const GET = withAuth(async (_req: NextRequest, { params, user }) => {
  await connectDB();
  await assertCandidateAccess(user, params.id);
  const candidate = await Candidate.findById(params.id);
  if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
  return NextResponse.json({ candidate });
}, "candidates:read");

export const PATCH = withAuth(async (req: NextRequest, { params, user }) => {
  await connectDB();
  await assertCandidateAccess(user, params.id);
  // Plain fields only, and never who is assigned: that has its own rules (/assignees).
  const { _id, assigneeIds, assignedRecruiterId, ...fields } = await req.json();
  void [_id, assigneeIds, assignedRecruiterId];
  const body = Object.fromEntries(Object.entries(fields).filter(([key]) => !/^\$|^(_id|assigneeIds|assignedRecruiterId)(\.|$)/.test(key)));
  const candidate = await Candidate.findByIdAndUpdate(params.id, { $set: body }, { new: true });
  if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
  return NextResponse.json({ candidate });
}, "candidates:write");

/**
 * Deleting a candidate cascades through everything that only makes sense tied to
 * them: applications (and their automation attempts), resume versions and their
 * stored files, the auto-apply profile, and the
 * portal login account. Nothing here is meaningful once the candidate is gone.
 */
export const DELETE = withAuth(async (_req: NextRequest, { params, user }) => {
  await connectDB();
  await assertCandidateAccess(user, params.id);
  const candidate = await Candidate.findById(params.id);
  if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });

  await ApplicationAttempt.deleteMany({ candidateId: candidate._id });
  await Application.deleteMany({ candidateId: candidate._id });

  const resumes = await Resume.find({ candidateId: candidate._id }).select("fileUrl");
  await Promise.all(resumes.map((r) => (r.fileUrl ? deleteStoredFile(r.fileUrl) : Promise.resolve())));
  await Resume.deleteMany({ candidateId: candidate._id });

  await AutoApplyProfile.deleteMany({ candidateId: candidate._id });
  const logins = await User.find({ candidateId: candidate._id, role: "CANDIDATE" }).select("_id").lean();
  await User.deleteMany({ candidateId: candidate._id, role: "CANDIDATE" });
  for (const login of logins) forgetSessionUser(String(login._id));
  // An open invite to a portal login for this candidate can never be used now.
  await Invite.updateMany({ candidateId: candidate._id, acceptedAt: null, revokedAt: null }, { $set: { revokedAt: new Date() } });

  await candidate.deleteOne();

  return NextResponse.json({ deleted: true });
}, "candidates:write");
