"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { EmptyState, Page, PageHeader, Row, RowLink, RowList } from "@/components/ui/page";
import { Pager } from "@/components/ui/pager";
import { SearchField } from "@/components/ui/search-field";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/feedback";
import { useDebounced } from "@/components/ui/use-debounced";
import { Upload, UserCheck, UserPlus, Users } from "lucide-react";

interface CandidateRow {
  _id: string;
  name: string;
  location?: string;
  skills: string[];
  yearsOfExperience?: number;
  careerLevel?: string;
  status: string;
  assignees?: Array<{ id: string; name: string }>;
}

export default function CandidatesPage() {
  // null until the first answer; later searches keep the current rows on screen (dimmed) while the next ones load.
  const [candidates, setCandidates] = useState<CandidateRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [count, setCount] = useState({ total: 0, pages: 1 });
  const q = useDebounced(search.trim());
  const latest = useRef(0);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true);
    const params = new URLSearchParams({ page: String(page) });
    if (q) params.set("q", q);
    const data = await fetch(`/api/candidates?${params}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (request !== latest.current) return; // a newer search already went out
    // The last row of the last page was deleted: step back a page rather than show an empty one.
    if (data && page > 1 && !data.candidates?.length) return setPage(page - 1);
    if (!data) toast.error("The candidates couldn't be loaded. Check your connection and try again.");
    setCandidates((rows) => data?.candidates ?? rows ?? []);
    if (data) setCount({ total: data.total ?? 0, pages: data.pages ?? 1 });
    setLoading(false);
  }, [q, page]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch on mount
    load();
  }, [load]);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/candidates/upload-resume", { method: "POST", body: formData });
      if (res.ok) {
        toast.success(`Added a candidate from ${file.name}.`);
        await load();
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "The resume couldn't be uploaded.");
      }
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <Page>
      <PageHeader
        title="Candidates"
        description="Everyone you're placing. Upload a resume and the profile fills itself in."
        actions={
          <>
            <input ref={fileRef} type="file" accept=".pdf,.doc,.docx" onChange={handleUpload} className="peer sr-only" id="resume-upload" disabled={uploading} aria-label="Upload resume" />
            <Button asChild variant="outline" className={uploading ? "pointer-events-none opacity-60" : "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand-500"}>
              <label htmlFor="resume-upload" className="cursor-pointer">
                <Upload className={uploading ? "animate-pulse" : ""} />
                {uploading ? "Reading resume…" : "Upload resume"}
              </label>
            </Button>
            <Button asChild>
              <Link href="/candidates/new">
                <UserPlus />
                Add candidate
              </Link>
            </Button>
          </>
        }
      />

      <SearchField
        aria-label="Search candidates"
        placeholder="Search candidates"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setPage(1);
        }}
      />

      {!candidates ? (
        <Skeleton className="h-96 w-full" />
      ) : candidates.length === 0 ? (
        <EmptyState icon={Users} title={q ? `No candidates match “${q}”` : "No candidates here yet"}>
          {q ? "Try a name, a skill or a location." : "You see the candidates assigned to you. Upload a resume to add one."}
        </EmptyState>
      ) : (
        <RowList aria-busy={loading} className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          {candidates.map((c) => (
            <Row key={c._id}>
              <Avatar name={c.name} />
              <div className="min-w-0 flex-1">
                <RowLink href={`/candidates/${c._id}`}>{c.name}</RowLink>
                <p className="truncate text-sm text-slate-500">
                  {[c.location || "Location unknown", c.yearsOfExperience != null && `${c.yearsOfExperience} yrs`, c.careerLevel].filter(Boolean).join(" · ")}
                </p>
              </div>
              <div className="hidden w-72 shrink-0 items-center gap-1 overflow-hidden lg:flex">
                {c.skills.slice(0, 3).map((s) => (
                  <Badge key={s} variant="secondary" className="min-w-0">
                    <span className="truncate">{s}</span>
                  </Badge>
                ))}
                {c.skills.length > 3 && <span className="px-1 py-0.5 text-xs text-slate-500">+{c.skills.length - 3}</span>}
              </div>
              <div className="hidden w-44 shrink-0 text-sm sm:block">
                {c.assignees?.length ? (
                  <span className="flex items-center gap-2 text-slate-600" title={`Assigned to ${c.assignees.map((a) => a.name).join(", ")}`}>
                    <UserCheck className="size-4 shrink-0 text-slate-400" aria-hidden />
                    <span className="sr-only">Assigned to </span>
                    <span className="truncate">
                      {c.assignees[0].name}
                      {c.assignees.length > 1 && ` +${c.assignees.length - 1}`}
                    </span>
                  </span>
                ) : (
                  <span className="text-amber-700">Not assigned</span>
                )}
              </div>
            </Row>
          ))}
        </RowList>
      )}
      <Pager page={page} pages={count.pages} total={count.total} noun="candidates" onPage={setPage} />
    </Page>
  );
}
