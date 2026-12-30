"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, Page, PageHeader, StatStrip } from "@/components/ui/page";
import { Skeleton } from "@/components/ui/skeleton";
import { statusLabel } from "@/lib/status-label";

interface CandidateProfile {
  name: string;
  aiProfile?: { headline?: string };
}

interface ApplicationSummary {
  status: string;
}

export default function PortalOverviewPage() {
  const [candidate, setCandidate] = useState<CandidateProfile | null>(null);
  const [applications, setApplications] = useState<ApplicationSummary[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([fetch("/api/portal/me").then((r) => r.json()), fetch("/api/portal/applications").then((r) => r.json())])
      .then(([meData, appsData]) => {
        setCandidate(meData.candidate ?? null);
        setApplications(appsData.applications ?? []);
      })
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <Skeleton className="h-64 w-full mx-auto max-w-4xl" />;

  const counts = applications.reduce<Record<string, number>>((acc, a) => {
    acc[a.status] = (acc[a.status] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <Page width="medium">
      <PageHeader
        title={candidate?.name ? `Welcome, ${candidate.name.split(" ")[0]}` : "Welcome"}
        description={candidate?.aiProfile?.headline}
        actions={
          <Button asChild variant="outline">
            <Link href="/portal/profile">Update my profile</Link>
          </Button>
        }
      />

      <section aria-labelledby="your-applications">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 id="your-applications" className="text-lg font-semibold text-slate-900">
            Your applications
          </h2>
          {applications.length > 0 && (
            <Link href="/portal/applications" className="group inline-flex items-center gap-1 text-sm font-medium text-brand-600">
              See all {applications.length} <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
            </Link>
          )}
        </div>
        {applications.length === 0 ? (
          <EmptyState icon={FileText} title="No applications yet">
            Your recruiting team finds matching jobs, prepares a tailored resume and cover letter for each, and applies for you. Check back soon.
          </EmptyState>
        ) : (
          <StatStrip items={Object.entries(counts).map(([status, count]) => ({ label: statusLabel(status), value: count, href: "/portal/applications" }))} />
        )}
      </section>
    </Page>
  );
}
