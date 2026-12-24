import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api/handler";
import { computeRecruitmentAnalytics, generateAiInsights } from "@/lib/services/analyticsService";

export const GET = withAuth(async (_req, { user }) => {
  const analytics = await computeRecruitmentAnalytics(user);
  const insights = await generateAiInsights(analytics.metrics, { topSkills: analytics.topSkills, hardestJobs: analytics.hardestJobs });
  return NextResponse.json({ ...analytics, insights });
}, "analytics:read");
