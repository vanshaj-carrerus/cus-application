import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { listUsers } from "@/lib/services/userAdminService";

/**
 * Users & roles → Users. ?q= searches name and email; ?role= a role or STAFF; ?status= active | deactivated; ?page=, ?limit=.
 * New accounts are made by invitation (POST /api/invites), so there's no POST here.
 */
export const GET = withAuth(async (req: NextRequest) => {
  const sp = req.nextUrl.searchParams;
  const result = await listUsers({
    q: sp.get("q") ?? undefined,
    role: sp.get("role") ?? undefined,
    status: sp.get("status") ?? undefined,
    page: Number(sp.get("page")) || 1,
    limit: Number(sp.get("limit")) || 25,
  });
  return NextResponse.json(result);
}, "users:manage");
