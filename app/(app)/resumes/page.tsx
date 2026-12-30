"use client";

import { useEffect, useState, useCallback } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { confirmAction, toast } from "@/components/ui/feedback";
import { EmptyState, Page, PageHeader, Row, RowList } from "@/components/ui/page";
import { ScoreRing } from "@/components/ui/score-ring";
import { Skeleton } from "@/components/ui/skeleton";
import { FileStack, FileText, Trash2 } from "lucide-react";

interface ResumeRow {
  _id: string;
  label: string;
  isTailored: boolean;
  aiQuality?: { score?: number };
  candidateId?: { name: string };
  jobId?: { title: string; company: string };
  createdAt: string;
}

export default function ResumesPage() {
  const [resumes, setResumes] = useState<ResumeRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetch("/api/resumes");
    const data = await res.json();
    setResumes(data.resumes ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch on mount
    load();
  }, [load]);

  async function handleDelete(resumeId: string) {
    if (!(await confirmAction({ title: "Delete this resume version?", text: "This cannot be undone.", action: "Delete resume", destructive: true }))) return;
    setDeletingId(resumeId);
    try {
      const res = await fetch(`/api/resumes/${resumeId}`, { method: "DELETE" });
      if (res.ok) {
        setResumes((list) => list.filter((r) => r._id !== resumeId));
        toast.success("Resume deleted.");
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "The resume couldn't be deleted.");
      }
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <Page width="medium">
      <PageHeader title="Resumes" description="Every version on file, including the ones tailored to a job." />

      {loading ? (
        <Skeleton className="h-96 w-full" />
      ) : resumes.length === 0 ? (
        <EmptyState icon={FileStack} title="No resume versions yet">
          Find jobs for a candidate and each one gets its own tailored resume, listed here.
        </EmptyState>
      ) : (
        <RowList>
          {resumes.map((r) => (
            <Row key={r._id}>
              {r.aiQuality?.score != null ? (
                <ScoreRing score={r.aiQuality.score} size={40} label="resume quality" />
              ) : (
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-400">
                  <FileText className="size-4" />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-slate-900">{r.label}</div>
                <div className="truncate text-sm text-slate-500">
                  {[r.candidateId?.name, r.jobId && `for ${r.jobId.title} at ${r.jobId.company}`].filter(Boolean).join(", ")}
                </div>
              </div>
              {r.isTailored && <Badge variant="info">Tailored</Badge>}
              <Button variant="ghost" size="icon" className="size-8 text-slate-400 hover:bg-red-50 hover:text-red-600" disabled={deletingId === r._id} onClick={() => handleDelete(r._id)} aria-label={`Delete ${r.label}`} title="Delete">
                <Trash2 />
              </Button>
            </Row>
          ))}
        </RowList>
      )}
    </Page>
  );
}
