import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/api/handler";
import { readJson } from "@/lib/api/http";
import { deleteTeam, renameTeam } from "@/lib/services/orgService";
import { actorOf } from "@/lib/services/userAdminService";

const bodySchema = z.strictObject({ name: z.string().trim().min(1, "Enter a name.").max(60) });

/** Super admins only (checked in orgService). */
export const PATCH = withAuth(async (req: NextRequest, { user, params }) => {
  const { name } = await readJson(req, bodySchema);
  return NextResponse.json(await renameTeam(actorOf(user, req), params.id, name));
}, "users:manage");

/** Its recruiters and hiring managers move to the department itself. */
export const DELETE = withAuth(async (req: NextRequest, { user, params }) => {
  return NextResponse.json(await deleteTeam(actorOf(user, req), params.id));
}, "users:manage");
