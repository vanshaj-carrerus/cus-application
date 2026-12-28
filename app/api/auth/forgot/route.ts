import { NextResponse, after, type NextRequest } from "next/server";
import { z } from "zod";
import { errorToResponse } from "@/lib/api/handler";
import { clientIp, readJson } from "@/lib/api/http";
import { requestResetCode } from "@/lib/services/forgotPasswordService";

const bodySchema = z.strictObject({ email: z.email("Enter a valid email address.").max(254) });

/** Public (no sign-in): emails a code to someone who forgot their password. Answers the same whether or not the address has an account. */
export async function POST(req: NextRequest) {
  try {
    const { email } = await readJson(req, bodySchema);
    const { deliver } = await requestResetCode(email, clientIp(req));
    after(deliver);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorToResponse(err);
  }
}
