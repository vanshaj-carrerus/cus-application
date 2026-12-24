import { NextResponse } from "next/server";
import { withHelperAuth } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { resolveHelperCandidate } from "@/lib/portals/helperCandidate";
import { captchaSolverConfigured, solveCaptcha, type CaptchaKind } from "@/lib/automation/captchaSolver";

export const runtime = "nodejs";
export const maxDuration = 130;

/** A CAPTCHA the agent found on a page, solved through 2Captcha (the key stays here). The agent falls back to waiting for a person on any error. */
export const POST = withHelperAuth(async (req, { user }) => {
  await connectDB();
  const body = (await req.json().catch(() => null)) as { candidateId?: string; kind?: CaptchaKind; sitekey?: string; pageUrl?: string; action?: string; invisible?: boolean; enterprise?: boolean } | null;
  const candidateId = await resolveHelperCandidate(user, body?.candidateId);
  if (!candidateId || !body?.kind) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  if (!captchaSolverConfigured()) return NextResponse.json({ error: "No CAPTCHA solver key is set (CAPTCHA_API_KEY)" });
  try {
    return NextResponse.json({ token: await solveCaptcha({ kind: body.kind, sitekey: String(body.sitekey ?? ""), pageUrl: String(body.pageUrl ?? ""), action: body.action, invisible: body.invisible, enterprise: body.enterprise }) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not solve the CAPTCHA" });
  }
});
