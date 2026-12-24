import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { errorToResponse } from "@/lib/api/handler";
import { clientIp, readJson } from "@/lib/api/http";
import { signSession } from "@/lib/auth/session";
import { setSessionCookie } from "@/lib/auth/session-cookie";
import { acceptLink } from "@/lib/services/inviteService";

/**
 * Public (no sign-in): uses an invite or password-reset link. The token is the proof. On success the person is signed in
 * to the account the link was for, replacing any session this browser had.
 */
const bodySchema = z.strictObject({
  token: z.string().min(20).max(200),
  name: z.string().trim().max(100).optional(),
  password: z.string().max(200),
});

export async function POST(req: NextRequest) {
  try {
    const body = await readJson(req, bodySchema);
    const account = await acceptLink(body.token, { name: body.name, password: body.password }, clientIp(req));
    const token = await signSession({
      sub: account.id,
      email: account.email,
      role: account.role,
      name: account.name,
      candidateId: account.candidateId,
      tv: account.tokenVersion,
    });
    const res = NextResponse.json({ ok: true, redirect: account.role === "CANDIDATE" ? "/portal" : "/dashboard" });
    setSessionCookie(res, req, token);
    return res;
  } catch (err) {
    return errorToResponse(err);
  }
}
