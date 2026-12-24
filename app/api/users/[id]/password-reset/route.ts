import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/api/handler";
import { appBaseUrl, readJson } from "@/lib/api/http";
import { actorOf } from "@/lib/services/userAdminService";
import { createPasswordReset } from "@/lib/services/inviteService";

const bodySchema = z.strictObject({ delivery: z.enum(["email", "link"]).default("email") });

/** Emails the user a link to choose a new password, or returns the link for the admin to pass on. */
export const POST = withAuth(async (req: NextRequest, { user, params }) => {
  const { delivery } = await readJson(req, bodySchema);
  return NextResponse.json(await createPasswordReset(actorOf(user, req), params.id, delivery, appBaseUrl(req)));
}, "users:manage");
