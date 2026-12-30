"use client";

import { useEffect, useState } from "react";
import { AgentPanel } from "@/components/shared/agent-panel";
import { Skeleton } from "@/components/ui/skeleton";
import { Page, PageHeader } from "@/components/ui/page";

export default function PortalAgentPage() {
  const [candidateId, setCandidateId] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/portal/me")
      .then((r) => r.json())
      .then((d) => setCandidateId(d.candidate?._id ?? null));
  }, []);

  return (
    <Page>
      <PageHeader title="Auto-apply agent" description={<>Finds jobs that match your profile on the job portals you choose and applies for you, from this browser.</>} />
      {candidateId ? <AgentPanel candidateId={candidateId} applicationsHref="/portal/applications" /> : <Skeleton className="h-64 w-full" />}
    </Page>
  );
}
