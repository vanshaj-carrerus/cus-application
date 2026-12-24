import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/api/handler";
import { appBaseUrl, readJson } from "@/lib/api/http";
import { actorOf } from "@/lib/services/userAdminService";
import { resendInvite } from "@/lib/services/inviteService";

const bodySchema = z.strictObject({ delivery: z.enum(["email", "link"]).default("email") });

/** A new link with a fresh 7-day expiry, by email or handed back. The previous link stops working. */
export const POST = withAuth(async (req: NextRequest, { user, params }) => {
  const { delivery } = await readJson(req, bodySchema);
  return NextResponse.json(await resendInvite(actorOf(user, req), params.id, delivery, appBaseUrl(req)));
}, "users:manage");
