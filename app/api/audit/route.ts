import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { connectDB } from "@/lib/db/mongodb";
import { listAccessActivity } from "@/lib/services/auditService";

/** Users & roles → Activity: account and permission changes, newest first. ?before=<ISO time> pages back. Admins: only about their people and candidates. */
export const GET = withAuth(async (req: NextRequest, { user }) => {
  await connectDB();
  const sp = req.nextUrl.searchParams;
  const before = sp.get("before");
  return NextResponse.json(await listAccessActivity(user, { limit: Number(sp.get("limit")) || 50, before: before ? new Date(before) : undefined }));
}, "users:manage");
