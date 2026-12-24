import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { computeRecruitmentAnalytics } from "@/lib/services/analyticsService";

export const GET = withAuth(async (_req, { user }) => {
  const analytics = await computeRecruitmentAnalytics(user);
  return NextResponse.json(analytics);
}, "analytics:read");
