import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { candidateOptions } from "@/lib/services/userAdminService";

/** Candidates to choose from when inviting someone with the Candidate role. ?q= searches name and email. */
export const GET = withAuth(async (req: NextRequest, { user }) => {
  return NextResponse.json({ candidates: await candidateOptions(user, req.nextUrl.searchParams.get("q") ?? undefined) });
}, "users:manage");
