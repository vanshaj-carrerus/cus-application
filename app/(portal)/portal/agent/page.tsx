"use client";

import { useEffect, useState } from "react";
import { AgentPanel } from "@/components/shared/agent-panel";
import { Skeleton } from "@/components/ui/skeleton";

export default function PortalAgentPage() {
  const [candidateId, setCandidateId] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/portal/me")
      .then((r) => r.json())
      .then((d) => setCandidateId(d.candidate?._id ?? null));
  }, []);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Auto-apply agent</h1>
        <p className="text-sm text-slate-500">Finds jobs that match your profile on the job portals you choose and applies for you, from this browser.</p>
      </div>
      {candidateId ? <AgentPanel candidateId={candidateId} applicationsHref="/portal/applications" /> : <Skeleton className="h-64 w-full" />}
    </div>
  );
}
