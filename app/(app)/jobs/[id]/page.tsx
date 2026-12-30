"use client";

import { useEffect, useState, useCallback, use } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Page, PageHeader } from "@/components/ui/page";
import { ScoreRing } from "@/components/ui/score-ring";
import { confirmAction, toast } from "@/components/ui/feedback";
import { statusLabel } from "@/lib/status-label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Sparkles, Trash2 } from "lucide-react";

interface JobDetail {
  _id: string;
  title: string;
  company: string;
  location?: string;
  remoteType: string;
  description: string;
  skills: string[];
  status: string;
  aiScore?: number;
  aiDifficulty?: string;
  aiDifficultyReasoning?: string;
  aiAnalysis?: {
    summary?: string;
    mustHaveSkills?: string[];
    niceToHaveSkills?: string[];
    hiddenRequirements?: { text: string }[];
    screeningQuestions?: string[];
    searchKeywords?: string[];
    qualityScore?: number;
    qualityBreakdown?: Record<string, number>;
    qualityIssues?: string[];
  };
}

export default function JobDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [job, setJob] = useState<JobDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetch(`/api/jobs/${id}`);
    const data = await res.json();
    setJob(data.job ?? null);
    setLoading(false);
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch on mount
    load();
  }, [load]);

  async function handleAnalyze() {
    setAnalyzing(true);
    try {
      await fetch(`/api/jobs/${id}/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      await load();
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleDelete() {
    if (!(await confirmAction({ title: "Delete this job?", text: "This also deletes every application submitted against it. This cannot be undone.", action: "Delete job", destructive: true }))) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/jobs/${id}`, { method: "DELETE" });
      if (res.ok) {
        toast.success("Job deleted.");
        router.push("/jobs");
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "The job couldn't be deleted.");
      }
    } finally {
      setDeleting(false);
    }
  }

  if (loading && !job) return <Skeleton className="mx-auto h-96 w-full max-w-4xl" />;
  if (!job) return <p className="text-sm text-slate-500">Job not found.</p>;

  return (
    <Page width="medium">
      <PageHeader
        title={job.title}
        description={`${job.company} · ${job.location || job.remoteType}`}
        back={{ href: "/jobs", label: "Jobs" }}
        actions={<>
          <Button onClick={handleAnalyze} disabled={analyzing}>
            <Sparkles className={analyzing ? "animate-pulse" : ""} />
            {analyzing ? "Analyzing…" : job.aiAnalysis ? "Re-analyze with AI" : "Analyze with AI"}
          </Button>
          <Button variant="outline" className="text-red-600 hover:border-red-200 hover:bg-red-50" onClick={handleDelete} disabled={deleting}>
            <Trash2 />
            {deleting ? "Deleting…" : "Delete"}
          </Button>
        </>}
      />

      {job.aiAnalysis?.summary && (
        <Card>
          <CardHeader>
            <CardTitle>AI summary</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-slate-700">{job.aiAnalysis.summary}</CardContent>
        </Card>
      )}

      {(job.aiScore != null || job.aiDifficulty) && (
        <div className="grid gap-5 sm:grid-cols-2">
          {job.aiScore != null && (
            <Card>
              <CardContent className="flex gap-4 p-5">
                <ScoreRing score={job.aiScore} size={64} label="job quality" />
                <div>
                <div className="text-sm font-medium text-slate-900">Job quality</div>
                {job.aiAnalysis?.qualityIssues?.map((issue, i) => (
                  <p key={i} className="mt-1 text-xs text-amber-700">
                    {issue}
                  </p>
                ))}
                </div>
              </CardContent>
            </Card>
          )}
          {job.aiDifficulty && (
            <Card>
              <CardContent className="p-5">
                <div className="text-sm font-medium text-slate-900">Estimated difficulty to fill</div>
                <Badge variant={job.aiDifficulty === "EASY" ? "success" : job.aiDifficulty === "MODERATE" ? "warning" : "danger"} className="mt-1">
                  {statusLabel(job.aiDifficulty)}
                </Badge>
                <p className="mt-1 text-xs text-slate-500">{job.aiDifficultyReasoning}</p>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {job.aiAnalysis && (
        <div className="grid gap-5 sm:grid-cols-2">
          <SkillList title="Must-have skills" items={job.aiAnalysis.mustHaveSkills} />
          <SkillList title="Nice-to-have skills" items={job.aiAnalysis.niceToHaveSkills} />
        </div>
      )}

      {!!job.aiAnalysis?.hiddenRequirements?.length && (
        <Card>
          <CardHeader>
            <CardTitle>Hidden requirements (inferred)</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-1 pl-4 text-sm text-slate-700">
              {job.aiAnalysis.hiddenRequirements.map((h, i) => (
                <li key={i}>{h.text}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {!!job.aiAnalysis?.screeningQuestions?.length && (
        <Card>
          <CardHeader>
            <CardTitle>Screening questions</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="list-decimal space-y-1 pl-4 text-sm text-slate-700">
              {job.aiAnalysis.screeningQuestions.map((q, i) => (
                <li key={i}>{q}</li>
              ))}
            </ol>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Description</CardTitle>
        </CardHeader>
        <CardContent className="max-w-[70ch] whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{job.description}</CardContent>
      </Card>
    </Page>
  );
}

function SkillList({ title, items }: { title: string; items?: string[] }) {
  if (!items?.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-1.5">
        {items.map((s) => (
          <Badge key={s} variant="secondary">
            {s}
          </Badge>
        ))}
      </CardContent>
    </Card>
  );
}
