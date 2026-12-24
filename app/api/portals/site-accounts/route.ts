import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { connectDB } from "@/lib/db/mongodb";
import { canAccessCandidate } from "@/lib/auth/scope";
import type { SessionPayload } from "@/lib/auth/session";
import { SiteAccount } from "@/lib/models/SiteAccount";
import { decryptSecret } from "@/lib/security/crypto";

/** Staff pass candidateId; a candidate login is always pinned to its own id from the session. */
async function resolveCandidateId(user: SessionPayload, requested: unknown): Promise<string | null> {
  const id = user.role === "CANDIDATE" ? user.candidateId : typeof requested === "string" ? requested : undefined;
  if (!id || !(await canAccessCandidate(user, id))) return null;
  return id;
}

/**
 * The logins the automation created for a candidate on employers' careers sites. The list never carries passwords;
 * `?reveal=<id>` returns one password, to the candidate or the staff who work on them, so it can be used by hand.
 */
export const GET = withAuth(async (req: NextRequest, { user }) => {
  const candidateId = await resolveCandidateId(user, req.nextUrl.searchParams.get("candidateId"));
  if (!candidateId) return NextResponse.json({ error: "candidateId is required" }, { status: 400 });
  await connectDB();

  const reveal = req.nextUrl.searchParams.get("reveal");
  if (reveal) {
    const row = await SiteAccount.findOne({ _id: reveal, candidateId }).select("+encryptedPassword");
    if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ password: decryptSecret(row.encryptedPassword) });
  }
  const rows = await SiteAccount.find({ candidateId }).sort({ updatedAt: -1 }).lean();
  return NextResponse.json({ accounts: rows.map((r) => ({ _id: String(r._id), site: r.site, email: r.email, createdAt: r.createdAt })) });
}, "assist:use");

export const DELETE = withAuth(async (req: NextRequest, { user }) => {
  const candidateId = await resolveCandidateId(user, req.nextUrl.searchParams.get("candidateId"));
  const id = req.nextUrl.searchParams.get("id");
  if (!candidateId || !id) return NextResponse.json({ error: "candidateId and id are required" }, { status: 400 });
  await connectDB();
  await SiteAccount.deleteOne({ _id: id, candidateId });
  return NextResponse.json({ ok: true });
}, "assist:use");
