import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { connectDB } from "@/lib/db/mongodb";
import { Candidate } from "@/lib/models/Candidate";
import { analyzeCandidate } from "@/lib/services/candidateAnalysisService";
import { assigneesByCandidate } from "@/lib/services/assignmentService";
import { candidateFilter } from "@/lib/auth/scope";

export const GET = withAuth(async (req: NextRequest, { user }) => {
  await connectDB();
  const { searchParams } = req.nextUrl;
  const page = Number(searchParams.get("page") ?? "1");
  const limit = Math.min(Number(searchParams.get("limit") ?? "20"), 100);
  const status = searchParams.get("status");
  const q = searchParams.get("q");

  // Only the candidates this person may work on.
  const filter: Record<string, unknown> = { ...(await candidateFilter(user)) };
  if (status) filter.status = status;
  if (q) filter.$text = { $search: q };

  const [candidates, total] = await Promise.all([
    Candidate.find(filter)
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Candidate.countDocuments(filter),
  ]);

  const assignees = await assigneesByCandidate(candidates);
  const rows = candidates.map((c) => ({ ...c.toObject(), assignees: assignees.get(String(c._id)) ?? [] }));
  return NextResponse.json({ candidates: rows, total, page, limit, pages: Math.ceil(total / limit) });
}, "candidates:read");

export const POST = withAuth(async (req: NextRequest, { user }) => {
  await connectDB();
  const body = await req.json();
  // Whoever adds a candidate works on them; others are added through /assignees.
  const candidate = await Candidate.create({ ...body, assigneeIds: [user.sub], assignedRecruiterId: user.sub, source: body.source ?? "MANUAL" });

  // AI candidate intelligence runs automatically on creation — no manual "Analyze" click needed.
  // A transient AI failure must never block candidate creation, so this is best-effort.
  try {
    await analyzeCandidate(String(candidate._id), { userId: user.sub });
  } catch (err) {
    console.error(`Auto-analysis failed for candidate ${candidate._id}:`, err);
  }

  const withProfile = await Candidate.findById(candidate._id);
  return NextResponse.json({ candidate: withProfile }, { status: 201 });
}, "candidates:write");
