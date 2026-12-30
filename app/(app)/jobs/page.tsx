"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Page, PageHeader, Row, RowLink, RowList } from "@/components/ui/page";
import { Pager } from "@/components/ui/pager";
import { ScoreRing } from "@/components/ui/score-ring";
import { SearchField } from "@/components/ui/search-field";
import { Skeleton } from "@/components/ui/skeleton";
import { confirmAction, toast } from "@/components/ui/feedback";
import { useDebounced } from "@/components/ui/use-debounced";
import { statusLabel } from "@/lib/status-label";
import { Briefcase, RefreshCw, Trash2 } from "lucide-react";

interface JobRow {
  _id: string;
  title: string;
  company: string;
  location?: string;
  remoteType: string;
  skills: string[];
  aiScore?: number;
  aiDifficulty?: string;
  status: string;
  postedAt?: string;
}

export default function JobsPage() {
  // null until the first answer; later searches keep the current rows on screen (dimmed) while the next ones load.
  const [jobs, setJobs] = useState<JobRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [count, setCount] = useState({ total: 0, pages: 1 });
  const q = useDebounced(search.trim());
  const latest = useRef(0);
  const [syncing, setSyncing] = useState(false);
  const [syncQuery, setSyncQuery] = useState("software engineer");
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true);
    const params = new URLSearchParams({ page: String(page) });
    if (q) params.set("q", q);
    const data = await fetch(`/api/jobs?${params}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (request !== latest.current) return; // a newer search already went out
    // The last row of the last page was deleted: step back a page rather than show an empty one.
    if (data && page > 1 && !data.jobs?.length) return setPage(page - 1);
    if (!data) toast.error("The jobs couldn't be loaded. Check your connection and try again.");
    setJobs((rows) => data?.jobs ?? rows ?? []);
    if (data) setCount({ total: data.total ?? 0, pages: data.pages ?? 1 });
    setLoading(false);
  }, [q, page]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch on mount
    load();
  }, [load]);

  async function handleDelete(jobId: string) {
    if (!(await confirmAction({ title: "Delete this job?", text: "This also deletes every application submitted against it. This cannot be undone.", action: "Delete job", destructive: true }))) return;
    setDeletingId(jobId);
    try {
      const res = await fetch(`/api/jobs/${jobId}`, { method: "DELETE" });
      if (res.ok) {
        toast.success("Job deleted.");
        await load();
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "The job couldn't be deleted.");
      }
    } finally {
      setDeletingId(null);
    }
  }

  async function handleSync() {
    setSyncing(true);
    try {
      const res = await fetch("/api/jobs/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: syncQuery }),
      });
      if (res.ok) {
        toast.success(`Synced jobs for “${syncQuery}”.`);
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "The jobs couldn't be synced.");
      }
      await load();
    } finally {
      setSyncing(false);
    }
  }

  return (
    <Page>
      <PageHeader title="Jobs" description="Live listings to match candidates against." />

      <div className="flex flex-col justify-between gap-3 lg:flex-row">
        <SearchField
          aria-label="Search jobs"
          placeholder="Search jobs"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSync();
          }}
        >
          <Input aria-label="What to import" value={syncQuery} onChange={(e) => setSyncQuery(e.target.value)} className="min-w-0 sm:w-60" placeholder="e.g. remote react developer" />
          <Button type="submit" disabled={syncing} variant="outline">
            <RefreshCw className={syncing ? "animate-spin" : ""} />
            {syncing ? "Importing…" : "Import jobs"}
          </Button>
        </form>
      </div>

      {!jobs ? (
        <Skeleton className="h-96 w-full" />
      ) : jobs.length === 0 ? (
        <EmptyState icon={Briefcase} title={q ? `No jobs match “${q}”` : "No jobs yet"}>
          {q ? "Try a job title, a company or a skill." : "Type what you're hiring for above and choose Import jobs to bring in real listings."}
        </EmptyState>
      ) : (
        <RowList aria-busy={loading} className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          {jobs.map((job) => (
            <Row key={job._id}>
              {job.aiScore != null ? <ScoreRing score={job.aiScore} size={40} label="job quality" /> : <span className="grid size-10 shrink-0 place-items-center rounded-full border-[3px] border-slate-100 text-slate-400" title="Not analyzed yet">–</span>}
              <div className="min-w-0 flex-1">
                <RowLink href={`/jobs/${job._id}`}>{job.title}</RowLink>
                <p className="truncate text-sm text-slate-500">
                  {job.company} · {job.location || job.remoteType}
                </p>
              </div>
              <div className="hidden w-72 shrink-0 items-center gap-1 overflow-hidden lg:flex">
                {job.skills.slice(0, 3).map((s) => (
                  <Badge key={s} variant="secondary" className="min-w-0">
                    <span className="truncate">{s}</span>
                  </Badge>
                ))}
                {job.skills.length > 3 && <span className="px-1 py-0.5 text-xs text-slate-500">+{job.skills.length - 3}</span>}
              </div>
              <div className="hidden w-28 shrink-0 text-right sm:block">
                {job.aiDifficulty && <Badge variant={job.aiDifficulty === "EASY" ? "success" : job.aiDifficulty === "MODERATE" ? "warning" : "danger"}>{statusLabel(job.aiDifficulty)}</Badge>}
              </div>
              <Button variant="ghost" size="icon" className="relative z-10 size-8 text-slate-400 hover:bg-red-50 hover:text-red-600" disabled={deletingId === job._id} onClick={() => handleDelete(job._id)} aria-label={`Delete ${job.title}`} title="Delete">
                <Trash2 />
              </Button>
            </Row>
          ))}
        </RowList>
      )}
      <Pager page={page} pages={count.pages} total={count.total} noun="jobs" onPage={setPage} />
    </Page>
  );
}
