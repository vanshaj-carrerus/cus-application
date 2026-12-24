import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/api/handler";
import { readJson } from "@/lib/api/http";
import { actorOf } from "@/lib/services/userAdminService";
import { permissionMatrix, savePermissionMatrix } from "@/lib/services/permissionService";

const saveSchema = z.strictObject({
  /** role → every permission that role should have. Roles left out stay as they are. */
  roles: z.record(z.string(), z.array(z.string()).max(100)),
});

export const GET = withAuth(async (_req: NextRequest, { user }) => {
  return NextResponse.json(await permissionMatrix(user.role));
}, "users:manage");

/** Super admins only (checked in savePermissionMatrix). */
export const PUT = withAuth(async (req: NextRequest, { user }) => {
  const { roles } = await readJson(req, saveSchema);
  return NextResponse.json(await savePermissionMatrix(actorOf(user, req), roles));
}, "users:manage");
