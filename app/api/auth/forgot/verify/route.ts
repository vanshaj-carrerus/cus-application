import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { errorToResponse } from "@/lib/api/handler";
import { clientIp, readJson } from "@/lib/api/http";
import { verifyResetCode } from "@/lib/services/forgotPasswordService";

const bodySchema = z.strictObject({ email: z.email().max(254), code: z.string().regex(/^\d{6}$/, "Enter the 6 digits from the email.") });

/** Public (no sign-in): the emailed code is the proof. Returns a one-time token for choosing a new password. */
export async function POST(req: NextRequest) {
  try {
    const { email, code } = await readJson(req, bodySchema);
    return NextResponse.json(await verifyResetCode(email, code, clientIp(req)));
  } catch (err) {
    return errorToResponse(err);
  }
}
