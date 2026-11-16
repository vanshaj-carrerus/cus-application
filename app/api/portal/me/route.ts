import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { connectDB } from "@/lib/db/mongodb";
import { Candidate } from "@/lib/models/Candidate";

// Fields a candidate may edit on their own profile. Deliberately excludes anything
// recruiter/pipeline-owned: status, assignedRecruiterId, aiProfile, resumeFiles, etc.
const EDITABLE_FIELDS = [
  "phone",
  "location",
  "expectedSalary",
  "currentSalary",
  "servingNoticePeriod",
  "lastWorkingDay",
  "reasonForChange",
  "willingToTravel",
  "dateOfBirth",
  "gender",
  "nationality",
  "maritalStatus",
  "currency",
  "noticePeriod",
  "preferredRoles",
  "preferredLocations",
  "workAuthorization",
  "requiresSponsorship",
  "willingToRelocate",
  "remotePreference",
  "address",
  "linkedinUrl",
  "portfolioUrl",
  "githubUrl",
] as const;

function requireCandidateSession(user: { role: string; candidateId?: string }) {
  if (user.role !== "CANDIDATE" || !user.candidateId) {
    return NextResponse.json({ error: "This endpoint is for candidate logins only" }, { status: 403 });
  }
  return null;
}

export const GET = withAuth(async (_req: NextRequest, { user }) => {
  const denied = requireCandidateSession(user);
  if (denied) return denied;

  await connectDB();
  const candidate = await Candidate.findById(user.candidateId);
  if (!candidate) return NextResponse.json({ error: "Candidate profile not found" }, { status: 404 });
  return NextResponse.json({ candidate });
});

export const PATCH = withAuth(async (req: NextRequest, { user }) => {
  const denied = requireCandidateSession(user);
  if (denied) return denied;

  await connectDB();
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const update: Record<string, unknown> = {};
  for (const field of EDITABLE_FIELDS) {
    if (field in body) update[field] = body[field];
  }

  // The address is merged field by field (two forms edit it), and the one-line "location" every search and form uses is
  // always derived from it, so the city shown in the profile is the city the automation uses.
  const current = await Candidate.findById(user.candidateId).select("address location");
  if (!current) return NextResponse.json({ error: "Candidate profile not found" }, { status: 404 });
  if (update.address && typeof update.address === "object") {
    const merged = { ...JSON.parse(JSON.stringify(current.address ?? {})), ...(update.address as Record<string, string>) };
    update.address = merged;
  }
  const addr = (update.address as { city?: string; state?: string; country?: string } | undefined) ?? current.address;
  if (addr?.city?.trim()) update.location = [addr.city, addr.state, addr.country].map((p) => p?.trim()).filter(Boolean).join(", ");

  const candidate = await Candidate.findByIdAndUpdate(user.candidateId, { $set: update }, { new: true });
  if (!candidate) return NextResponse.json({ error: "Candidate profile not found" }, { status: 404 });
  return NextResponse.json({ candidate });
});
