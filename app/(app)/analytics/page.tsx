"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/feedback";
import { Page, PageHeader, StatStrip } from "@/components/ui/page";
import { statusLabel } from "@/lib/status-label";
import { BarChart, Bar, LabelList, XAxis, YAxis, ResponsiveContainer, Tooltip } from "recharts";
import Link from "next/link";
import { Sparkles } from "lucide-react";

interface Analytics {
  metrics: {
    jobsImported: number;
    candidates: number;
    applications: number;
    interviews: number;
    offers: number;
    hires: number;
    matchRate: number;
    interviewRate: number;
    offerRate: number;
    hireRate: number;
  };
  topSkills: { _id: string; count: number }[];
  hardestJobs: { _id: string; title: string; company: string; aiDifficulty: string; aiDifficultyReasoning: string }[];
}

export default function AnalyticsPage() {
  const [data, setData] = useState<Analytics | null>(null);
  const [insights, setInsights] = useState<string | null>(null);
  const [loadingInsights, setLoadingInsights] = useState(false);

  useEffect(() => {
    fetch("/api/analytics")
      .then((r) => r.json())
      .then(setData);
  }, []);

  async function loadInsights() {
    setLoadingInsights(true);
    try {
      const res = await fetch("/api/analytics/ai-insights");
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.insights) setInsights(d.insights);
      else toast.error(d.error ?? "The AI couldn't write insights this time. Try again in a minute.");
    } finally {
      setLoadingInsights(false);
    }
  }

  if (!data) return <Skeleton className="mx-auto h-96 w-full max-w-6xl" />;

  const m = data.metrics;

  return (
    <Page>
      <PageHeader title="Analytics" description="Counts cover the candidates you can see. Jobs are shared by everyone." />

      <StatStrip
        items={[
          { label: "Jobs imported", value: m.jobsImported },
          { label: "Candidates", value: m.candidates },
          { label: "Applications", value: m.applications },
          { label: "Interviews", value: m.interviews },
          { label: "Offers", value: m.offers },
          { label: "Hires", value: m.hires },
        ]}
      />
      <StatStrip
        items={[
          { label: "Applications per 100 candidates", value: `${m.matchRate}%` },
          { label: "Applications to interviews", value: `${m.interviewRate}%` },
          { label: "Interviews to offers", value: `${m.offerRate}%` },
          { label: "Offers to hires", value: `${m.hireRate}%` },
        ]}
      />

      <div className="grid items-start gap-5 lg:grid-cols-2">
      {!!data.topSkills?.length && (
        <Card>
          <CardHeader>
            <CardTitle>Most in-demand skills</CardTitle>
            <CardDescription>How many imported jobs ask for each skill</CardDescription>
          </CardHeader>
          <CardContent style={{ height: data.topSkills.length * 32 + 24 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.topSkills} layout="vertical" margin={{ left: 0, right: 36 }}>
                <XAxis type="number" hide />
                <YAxis dataKey="_id" type="category" width={112} axisLine={false} tickLine={false} interval={0} tick={{ fontSize: 12, fill: "var(--color-slate-600)" }} />
                <Tooltip
                  cursor={{ fill: "var(--color-slate-50)" }}
                  formatter={(value) => [value, "Jobs"]}
                  contentStyle={{ borderRadius: 10, borderColor: "var(--color-slate-200)", boxShadow: "var(--shadow-md)", fontSize: 12 }}
                  itemStyle={{ color: "var(--color-slate-700)" }}
                />
                <Bar dataKey="count" fill="var(--color-brand-500)" radius={[0, 4, 4, 0]} barSize={14}>
                  <LabelList dataKey="count" position="right" fontSize={12} fill="var(--color-slate-600)" />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      )}

      {!!data.hardestJobs?.length && (
        <Card>
          <CardHeader>
            <CardTitle>Hardest jobs to fill</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-slate-100">
              {data.hardestJobs.slice(0, 5).map((j) => (
                <li key={j._id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <Link href={`/jobs/${j._id}`} className="text-sm font-medium text-slate-900 transition-colors hover:text-brand-700">
                      {j.title}
                    </Link>
                    <p className="text-sm text-slate-500">{j.company}</p>
                    {j.aiDifficultyReasoning && <p className="mt-1 line-clamp-2 text-xs text-slate-500">{j.aiDifficultyReasoning}</p>}
                  </div>
                  <Badge variant={j.aiDifficulty === "VERY_DIFFICULT" ? "danger" : "warning"}>{statusLabel(j.aiDifficulty)}</Badge>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      </div>

      <Card>
        <CardHeader className="flex-row items-center justify-between pb-5">
          <CardTitle>AI insights</CardTitle>
          <Button size="sm" variant="secondary" onClick={loadInsights} disabled={loadingInsights}>
            <Sparkles className={loadingInsights ? "animate-pulse" : ""} />
            {loadingInsights ? "Analyzing…" : "Generate insights"}
          </Button>
        </CardHeader>
        {insights && <CardContent className="whitespace-pre-wrap text-sm text-slate-700">{insights}</CardContent>}
      </Card>
    </Page>
  );
}
