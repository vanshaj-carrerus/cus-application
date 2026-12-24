import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/api/handler";
import { readJson } from "@/lib/api/http";
import { createDepartment } from "@/lib/services/orgService";
import { actorOf } from "@/lib/services/userAdminService";

const bodySchema = z.strictObject({ name: z.string().trim().min(1, "Enter a name.").max(60) });

/** Super admins only (checked in orgService). Every change answers with the updated list. */
export const POST = withAuth(async (req: NextRequest, { user }) => {
  const { name } = await readJson(req, bodySchema);
  return NextResponse.json(await createDepartment(actorOf(user, req), name), { status: 201 });
}, "users:manage");
