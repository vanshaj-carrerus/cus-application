"use client";

import { useEffect, useState, useCallback, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { confirmAction, toast } from "@/components/ui/feedback";
import { NativeSelect } from "@/components/ui/native-select";
import { EmptyState, Page, PageHeader, Row, RowLink, RowList } from "@/components/ui/page";
import { ScoreRing } from "@/components/ui/score-ring";
import { Skeleton } from "@/components/ui/skeleton";
import { FileText, Trash2 } from "lucide-react";
import { statusLabel } from "@/lib/status-label";
import { cn } from "@/lib/utils";
import { APPLICATION_STATUSES } from "@/lib/models/enums";

interface ApplicationRow {
  _id: string;
  status: string;
  automationStatus?: string;
  matchScore?: number;
  candidateId?: { _id: string; name: string };
  jobId?: { title: string; company: string };
  appliedAt?: string;
  updatedAt: string;
}

type SortOption = "updated_desc" | "updated_asc" | "applied_desc" | "candidate_asc" | "job_asc";

const SORT_LABELS: Record<SortOption, string> = {
  updated_desc: "Last activity (newest first)",
  updated_asc: "Last activity (oldest first)",
  applied_desc: "Applied date (newest first)",
  candidate_asc: "Candidate name (A–Z)",
  job_asc: "Job title (A–Z)",
};

function sortApplications(list: ApplicationRow[], sortBy: SortOption): ApplicationRow[] {
  const copy = [...list];
  switch (sortBy) {
    case "updated_desc":
      return copy.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    case "updated_asc":
      return copy.sort((a, b) => new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime());
    case "applied_desc":
      return copy.sort((a, b) => {
        const bTime = b.appliedAt ? new Date(b.appliedAt).getTime() : 0;
        const aTime = a.appliedAt ? new Date(a.appliedAt).getTime() : 0;
        return bTime - aTime;
      });
    case "candidate_asc":
      return copy.sort((a, b) => (a.candidateId?.name ?? "").localeCompare(b.candidateId?.name ?? ""));
    case "job_asc":
      return copy.sort((a, b) => (a.jobId?.title ?? "").localeCompare(b.jobId?.title ?? ""));
  }
}

interface CandidateOption {
  _id: string;
  name: string;
}

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "success" | "warning" | "danger" | "info"> = {
  PENDING_MATCHING: "secondary",
  DRAFT: "secondary",
  PREPARING: "secondary",
  TAILORED: "info",
  PENDING_APPROVAL: "warning",
  APPROVED: "info",
  SUBMITTED: "info",
  APPLIED: "info",
  SCREENING: "info",
  INTERVIEW: "warning",
  OFFER: "success",
  HIRED: "success",
  REJECTED: "danger",
  WITHDRAWN: "danger",
};

const AUTOMATION_VARIANT: Record<string, "default" | "secondary" | "outline" | "success" | "warning" | "danger" | "info"> = {
  NOT_QUEUED: "secondary",
  QUEUED: "secondary",
  READY_TO_APPLY: "warning",
  APPLY_REQUESTED: "info",
  IN_PROGRESS: "info",
  AWAITING_REVIEW: "warning",
  SUBMITTED: "success",
  FAILED: "danger",
};

function ApplicationsPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const candidateId = searchParams.get("candidateId") ?? "";

  const [applications, setApplications] = useState<ApplicationRow[]>([]);
  const [candidates, setCandidates] = useState<CandidateOption[]>([]);
  const [loading, setLoading] = useState(true);
  /** Which status is shown; "" is all of them. */
  const [stage, setStage] = useState("");
  const [sortBy, setSortBy] = useState<SortOption>("updated_desc");
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (candidateId) params.set("candidateId", candidateId);
    const res = await fetch(`/api/applications?${params.toString()}`);
    const data = await res.json();
    setApplications(data.applications ?? []);
    setLoading(false);
  }, [candidateId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial + filter-change data fetch
    load();
  }, [load]);

  useEffect(() => {
    fetch("/api/candidates?limit=100")
      .then((r) => r.json())
      .then((d) => setCandidates(d.candidates ?? []));
  }, []);

  async function handleDelete(applicationId: string) {
    if (!(await confirmAction({ title: "Delete this application?", text: "This cannot be undone.", action: "Delete application", destructive: true }))) return;
    setDeletingId(applicationId);
    try {
      const res = await fetch(`/api/applications/${applicationId}`, { method: "DELETE" });
      if (res.ok) {
        setApplications((list) => list.filter((a) => a._id !== applicationId));
        toast.success("Application deleted.");
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "The application couldn't be deleted.");
      }
    } finally {
      setDeletingId(null);
    }
  }

  function selectCandidate(value: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set("candidateId", value);
    else params.delete("candidateId");
    router.push(`/applications?${params.toString()}`);
  }

  const sortedApplications = sortApplications(applications, sortBy);
  const grouped = APPLICATION_STATUSES.map((status) => ({
    status,
    items: sortedApplications.filter((a) => a.status === status),
  })).filter((g) => g.items.length > 0);

  const selectedCandidate = candidates.find((c) => c._id === candidateId);

  // A stage that has just been emptied (its last application deleted) falls back to all.
  const shownStage = grouped.some((g) => g.status === stage) ? stage : "";
  const shown = shownStage ? grouped.filter((g) => g.status === shownStage) : grouped;

  return (
    <Page>
      <PageHeader
        title="Applications"
        description={
          selectedCandidate ? (
            <>
              Showing applications for <span className="font-medium text-slate-700">{selectedCandidate.name}</span>.{" "}
              <button className="font-medium text-brand-600 underline-offset-2 hover:underline" onClick={() => selectCandidate("")}>
                Show everyone
              </button>
            </>
          ) : (
            "Every application, from matching through to an offer."
          )
        }
        actions={
          <>
            <NativeSelect aria-label="Candidate" className="min-w-44 flex-1 md:flex-none" value={candidateId} onChange={(e) => selectCandidate(e.target.value)}>
              <option value="">All candidates</option>
              {candidates.map((c) => (
                <option key={c._id} value={c._id}>
                  {c.name}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect aria-label="Sort by" className="min-w-44 flex-1 md:flex-none" value={sortBy} onChange={(e) => setSortBy(e.target.value as SortOption)}>
              {(Object.keys(SORT_LABELS) as SortOption[]).map((key) => (
                <option key={key} value={key}>
                  {SORT_LABELS[key]}
                </option>
              ))}
            </NativeSelect>
          </>
        }
      />

      {loading ? (
        <Skeleton className="h-96 w-full" />
      ) : applications.length === 0 ? (
        <EmptyState icon={FileText} title={candidateId ? "No applications for this candidate yet" : "No applications yet"}>
          Find jobs from a candidate&apos;s profile or the apply queue, and each application shows up here.
        </EmptyState>
      ) : (
        <>
          <div role="group" aria-label="Filter by status" className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none] md:mx-0 md:flex-wrap md:px-0">
            {[{ status: "", items: applications }, ...grouped].map((g) => {
              const on = g.status === shownStage;
              return (
                <button
                  key={g.status}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setStage(g.status)}
                  className={cn(
                    "flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors",
                    on ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
                  )}
                >
                  {g.status ? statusLabel(g.status) : "All"}
                  <span className={cn("text-xs tabular-nums", on ? "text-brand-100" : "text-slate-400")}>{g.items.length}</span>
                </button>
              );
            })}
          </div>

          {shown.map((g) => (
            <section key={g.status} aria-label={statusLabel(g.status)}>
              <div className="mb-2 flex items-center gap-2">
                <Badge variant={STATUS_VARIANT[g.status] ?? "secondary"}>{statusLabel(g.status)}</Badge>
                <span className="text-xs tabular-nums text-slate-500">{g.items.length}</span>
              </div>
              <RowList>
                {g.items.map((a) => (
                  <Row key={a._id}>
                    {a.matchScore != null ? <ScoreRing score={a.matchScore} size={40} /> : <span className="grid size-10 shrink-0 place-items-center rounded-full border-[3px] border-slate-100 text-slate-400" title="No match score">–</span>}
                    <div className="min-w-0 flex-1">
                      <RowLink href={`/applications/${a._id}`}>{a.candidateId?.name ?? "Unknown candidate"}</RowLink>
                      <p className="truncate text-sm text-slate-500">
                        {a.jobId?.title}
                        {a.jobId?.company && ` at ${a.jobId.company}`}
                      </p>
                    </div>
                    {a.automationStatus && a.automationStatus !== "NOT_QUEUED" && (
                      <Badge variant={AUTOMATION_VARIANT[a.automationStatus] ?? "secondary"} className="hidden sm:inline-flex">
                        {statusLabel(a.automationStatus)}
                      </Badge>
                    )}
                    <span className="hidden w-36 shrink-0 text-right text-sm tabular-nums text-slate-500 md:block">
                      {a.appliedAt ? "Applied" : "Updated"} {new Date(a.appliedAt ?? a.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="relative z-10 size-8 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      disabled={deletingId === a._id}
                      onClick={() => handleDelete(a._id)}
                      aria-label={`Delete ${a.candidateId?.name ?? "this"} application`}
                      title="Delete"
                    >
                      <Trash2 />
                    </Button>
                  </Row>
                ))}
              </RowList>
            </section>
          ))}
        </>
      )}
    </Page>
  );
}

export default function ApplicationsPage() {
  return (
    <Suspense fallback={<Skeleton className="mx-auto h-96 w-full max-w-6xl" />}>
      <ApplicationsPageInner />
    </Suspense>
  );
}
