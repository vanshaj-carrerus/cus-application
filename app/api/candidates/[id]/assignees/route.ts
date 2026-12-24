import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/api/handler";
import { readJson } from "@/lib/api/http";
import { getAssignment, setAssignees } from "@/lib/services/assignmentService";
import { actorOf } from "@/lib/services/userAdminService";

const bodySchema = z.strictObject({ userIds: z.array(z.string().max(40)).max(100) });

/** Who works on this candidate and, for admins and super admins, whom they may assign. */
export const GET = withAuth(async (req: NextRequest, { user, params }) => NextResponse.json(await getAssignment(actorOf(user, req), params.id)), "candidates:read");

/** Admins and super admins: sets who works on this candidate (the rules are in assignmentService). */
export const PUT = withAuth(async (req: NextRequest, { user, params }) => {
  const { userIds } = await readJson(req, bodySchema);
  return NextResponse.json(await setAssignees(actorOf(user, req), params.id, userIds));
}, "candidates:write");
