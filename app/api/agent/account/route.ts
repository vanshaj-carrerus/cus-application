import { NextResponse } from "next/server";
import { withHelperAuth } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { resolveHelperCandidate } from "@/lib/portals/helperCandidate";
import { accountFor, findAccount } from "@/lib/automation/siteAccounts";
import { Candidate } from "@/lib/models/Candidate";

export const runtime = "nodejs";

/**
 * The candidate's login for a site. `create: false` only looks; otherwise the account is created when there is none: a random password is
 * generated and SAVED (encrypted, SiteAccount) before it is returned, so it can never be typed into a site and then lost.
 * The saved logins show up in the candidate's "site accounts" list.
 */
export const POST = withHelperAuth(async (req, { user }) => {
  await connectDB();
  const body = (await req.json().catch(() => null)) as { candidateId?: string; host?: string; create?: boolean } | null;
  const candidateId = await resolveHelperCandidate(user, body?.candidateId);
  const host = String(body?.host ?? "").trim();
  if (!candidateId || !host) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  if (body?.create === false) return NextResponse.json((await findAccount(candidateId, host)) ?? { none: true });
  const candidate = await Candidate.findById(candidateId).select("email");
  if (!candidate?.email) return NextResponse.json({ error: "The candidate has no email address on file" });
  return NextResponse.json(await accountFor(candidateId, host, candidate.email));
});
