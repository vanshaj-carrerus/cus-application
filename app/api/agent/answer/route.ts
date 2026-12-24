import { NextResponse } from "next/server";
import { withHelperAuth } from "@/lib/api/helperAuth";
import { connectDB } from "@/lib/db/mongodb";
import { resolveHelperCandidate } from "@/lib/portals/helperCandidate";
import { answerForm, type FormQuestion } from "@/lib/agent/answerForm";

export const runtime = "nodejs";
export const maxDuration = 90;

/** The questions on a form, answered by the AI from the candidate's whole record. */
export const POST = withHelperAuth(async (req, { user }) => {
  await connectDB();
  const body = (await req.json().catch(() => null)) as { candidateId?: string; questions?: FormQuestion[]; job?: { title?: string; company?: string; description?: string; url?: string } } | null;
  const candidateId = await resolveHelperCandidate(user, body?.candidateId);
  if (!candidateId) return NextResponse.json({ error: "candidateId is required" }, { status: 400 });
  try {
    return NextResponse.json({ answers: await answerForm(candidateId, Array.isArray(body?.questions) ? body!.questions! : [], body?.job ?? {}) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not answer the questions" });
  }
});
