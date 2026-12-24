import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/api/handler";
import { readJson } from "@/lib/api/http";
import { ROLES } from "@/lib/models/enums";
import { EMAIL_PATTERN } from "@/lib/auth/roles";
import { unitsSchema } from "@/lib/api/units";
import { actorOf, deleteUser, getUserRow, updateUser } from "@/lib/services/userAdminService";

const patchSchema = z.strictObject({
  name: z.string().trim().min(1, "Name can't be empty.").max(100).optional(),
  email: z.string().trim().toLowerCase().max(254).regex(EMAIL_PATTERN, "Enter a valid email address.").optional(),
  role: z.enum(ROLES).optional(),
  isActive: z.boolean().optional(),
  /** Both together: everything the person should be in afterwards. */
  units: unitsSchema.optional(),
});

export const GET = withAuth(async (req: NextRequest, { user, params }) => {
  return NextResponse.json({ user: await getUserRow(actorOf(user, req), params.id) });
}, "users:manage");

/** Name, email, role, departments and teams, and active/deactivated. Deactivating signs the person out everywhere at once. */
export const PATCH = withAuth(async (req: NextRequest, { user, params }) => {
  const body = await readJson(req, patchSchema);
  return NextResponse.json({ user: await updateUser(actorOf(user, req), params.id, body) });
}, "users:manage");

/** Removes the account: it can't sign in and disappears from lists; past records keep the name. */
export const DELETE = withAuth(async (req: NextRequest, { user, params }) => {
  await deleteUser(actorOf(user, req), params.id);
  return NextResponse.json({ deleted: true });
}, "users:manage");
