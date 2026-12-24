import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { actorOf, signOutEverywhere } from "@/lib/services/userAdminService";

/** Signs the user out of every browser and disconnects their extensions. Their account stays as it is. */
export const DELETE = withAuth(async (req: NextRequest, { user, params }) => {
  return NextResponse.json(await signOutEverywhere(actorOf(user, req), params.id));
}, "users:manage");
