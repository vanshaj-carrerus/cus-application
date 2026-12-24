import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { actorOf, listUsers } from "@/lib/services/userAdminService";

/**
 * Users & roles → Users. ?q= searches name and email; ?role= a role or STAFF; ?status= active | deactivated;
 * ?unit= department:<id> | team:<id> | none; ?page=, ?limit=. Admins get only the people they handle and their candidates' logins.
 * New accounts are made by invitation (POST /api/invites), so there's no POST here.
 */
export const GET = withAuth(async (req: NextRequest, { user }) => {
  const sp = req.nextUrl.searchParams;
  const result = await listUsers(actorOf(user, req), {
    q: sp.get("q") ?? undefined,
    role: sp.get("role") ?? undefined,
    status: sp.get("status") ?? undefined,
    unit: sp.get("unit") ?? undefined,
    page: Number(sp.get("page")) || 1,
    limit: Number(sp.get("limit")) || 25,
  });
  return NextResponse.json(result);
}, "users:manage");
