import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { listOrg } from "@/lib/services/orgService";
import { actorOf } from "@/lib/services/userAdminService";

/** Departments and their teams: all of them for a super admin, the ones they handle for an admin. */
export const GET = withAuth(async (req: NextRequest, { user }) => NextResponse.json(await listOrg(actorOf(user, req))), "users:manage");
