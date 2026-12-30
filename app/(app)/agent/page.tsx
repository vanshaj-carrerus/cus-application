"use client";

import { useEffect, useState } from "react";
import { UserSearch } from "lucide-react";
import { NativeSelect } from "@/components/ui/native-select";
import { AgentPanel } from "@/components/shared/agent-panel";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, Page, PageHeader } from "@/components/ui/page";

interface CandidateRow {
  _id: string;
  name: string;
  email?: string;
}

export default function AgentPage() {
  const [candidates, setCandidates] = useState<CandidateRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [candidateId, setCandidateId] = useState("");

  useEffect(() => {
    fetch("/api/candidates?limit=100")
      .then((r) => r.json())
      .then((d) => setCandidates(d.candidates ?? []))
      .finally(() => setLoading(false));
  }, []);

  return (
    <Page>
      <PageHeader title="Auto-apply agent" description={<>One extension that finds, shortlists and applies to jobs on any portal or company site, using the candidate&rsquo;s profile and the AI.</>} />
      {loading ? (
        <Skeleton className="h-9 w-72" />
      ) : (
        <NativeSelect
          aria-label="Candidate"
          className="h-10 w-full max-w-sm" value={candidateId} onChange={(e) => setCandidateId(e.target.value)}>
          <option value="">Select a candidate…</option>
          {candidates.map((c) => (
            <option key={c._id} value={c._id}>
              {c.name}
              {c.email ? ` — ${c.email}` : ""}
            </option>
          ))}
        </NativeSelect>
      )}
      {candidateId ? <AgentPanel key={candidateId} candidateId={candidateId} applicationsHref="/applications" /> : !loading && <EmptyState icon={UserSearch} title="Pick a candidate to run the agent for" />}
    </Page>
  );
}
