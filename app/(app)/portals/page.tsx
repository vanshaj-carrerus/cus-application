"use client";

import { useEffect, useState } from "react";
import { UserSearch } from "lucide-react";
import { NativeSelect } from "@/components/ui/native-select";
import { PortalsPanel } from "@/components/shared/portals-panel";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, Page, PageHeader } from "@/components/ui/page";

interface CandidateRow {
  _id: string;
  name: string;
  email?: string;
}

export default function PortalsPage() {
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
      <PageHeader title="Portals" description={<>Connect a candidate&rsquo;s job-portal accounts (LinkedIn, Indeed, Naukri and more).</>} />

      {loading ? (
        <Skeleton className="h-9 w-72" />
      ) : (
        <NativeSelect
          aria-label="Candidate"
          className="h-10 w-full max-w-sm"
          value={candidateId}
          onChange={(e) => setCandidateId(e.target.value)}
        >
          <option value="">Select a candidate…</option>
          {candidates.map((c) => (
            <option key={c._id} value={c._id}>
              {c.name}
              {c.email ? ` — ${c.email}` : ""}
            </option>
          ))}
        </NativeSelect>
      )}

      {candidateId ? <PortalsPanel key={candidateId} candidateId={candidateId} /> : !loading && <EmptyState icon={UserSearch} title="Pick a candidate to manage their portals" />}
    </Page>
  );
}
