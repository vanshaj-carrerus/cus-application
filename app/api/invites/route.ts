import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/api/handler";
import { appBaseUrl, readJson } from "@/lib/api/http";
import { ROLES } from "@/lib/models/enums";
import { unitsSchema } from "@/lib/api/units";
import { actorOf } from "@/lib/services/userAdminService";
import { createInvite, listInvites } from "@/lib/services/inviteService";

const createSchema = z.strictObject({
  /** Optional for a candidate login: it defaults to the candidate's email. */
  email: z.string().trim().toLowerCase().max(254).optional(),
  name: z.string().trim().max(100).optional(),
  role: z.enum(ROLES),
  candidateId: z.string().trim().max(40).optional(),
  units: unitsSchema.optional(),
  message: z.string().trim().max(1000).optional(),
  delivery: z.enum(["email", "link"]).default("email"),
});

/** ?status=all includes accepted and cancelled invites; the default is open ones (waiting or expired). */
export const GET = withAuth(async (req: NextRequest, { user }) => {
  return NextResponse.json({ invites: await listInvites(user, { status: req.nextUrl.searchParams.get("status") ?? undefined }) });
}, "users:manage");

export const POST = withAuth(async (req: NextRequest, { user }) => {
  const body = await readJson(req, createSchema);
  return NextResponse.json(await createInvite(actorOf(user, req), body, appBaseUrl(req)), { status: 201 });
}, "users:manage");
