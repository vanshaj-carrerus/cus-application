import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/api/handler";
import { readJson } from "@/lib/api/http";
import { createTeam } from "@/lib/services/orgService";
import { actorOf } from "@/lib/services/userAdminService";

const bodySchema = z.strictObject({ departmentId: z.string().max(40), name: z.string().trim().min(1, "Enter a name.").max(60) });

/** Super admins only (checked in orgService). */
export const POST = withAuth(async (req: NextRequest, { user }) => {
  const { departmentId, name } = await readJson(req, bodySchema);
  return NextResponse.json(await createTeam(actorOf(user, req), departmentId, name), { status: 201 });
}, "users:manage");
