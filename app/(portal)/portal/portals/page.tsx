"use client";

import { PortalsPanel } from "@/components/shared/portals-panel";
import { Page, PageHeader } from "@/components/ui/page";

export default function CandidatePortalsPage() {
  return (
    <Page>
      <PageHeader title="My portals" description={<>Connect your job-portal accounts so we can work with your profiles and applications.</>} />
      <PortalsPanel />
    </Page>
  );
}
