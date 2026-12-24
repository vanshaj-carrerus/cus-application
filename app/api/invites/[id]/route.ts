import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { actorOf } from "@/lib/services/userAdminService";
import { revokeInvite } from "@/lib/services/inviteService";

/** Cancels an open invite: its link stops working. */
export const DELETE = withAuth(async (req: NextRequest, { user, params }) => {
  return NextResponse.json({ invite: await revokeInvite(actorOf(user, req), params.id) });
}, "users:manage");
