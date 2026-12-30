"use client";

import { useEffect, useState } from "react";
import { EmptyState, Page, PageHeader, Row, RowLink, RowList } from "@/components/ui/page";
import { toast } from "@/components/ui/feedback";
import { statusLabel } from "@/lib/status-label";
import { FileText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { requestPortalApply } from "@/components/shared/helper-setup";

interface ApplicationRow {
  _id: string;
  status: string;
  automationStatus?: string;
  failureReason?: string;
  appliedAt?: string;
  jobId?: { title: string; company: string; location?: string; source?: string };
  updatedAt: string;
}

const PORTAL_NAMES: Record<string, string> = { LINKEDIN: "LinkedIn", INDEED: "Indeed", GLASSDOOR: "Glassdoor" };
const portalName = (s?: string) => (s ? PORTAL_NAMES[s] ?? s.charAt(0) + s.slice(1).toLowerCase() : null);

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "success" | "warning" | "danger" | "info"> = {
  PENDING_MATCHING: "secondary",
  DRAFT: "secondary",
  PREPARING: "secondary",
  TAILORED: "info",
  PENDING_APPROVAL: "warning",
  APPROVED: "info",
  SUBMITTED: "info",
  APPLIED: "success",
  SCREENING: "info",
  INTERVIEW: "warning",
  OFFER: "success",
  HIRED: "success",
  REJECTED: "danger",
  WITHDRAWN: "danger",
};

/** Plain-language progress for the candidate, from where the application is in our team's apply process. */
function progressLabel(a: ApplicationRow): string | null {
  if (a.status !== "TAILORED" && a.status !== "PENDING_MATCHING") return null;
  switch (a.automationStatus) {
    case "QUEUED":
      return "We found this job and are preparing your resume and cover letter";
    case "READY_TO_APPLY":
      return "Your resume and cover letter are ready. Our team will apply shortly";
    case "APPLY_REQUESTED":
    case "IN_PROGRESS":
      return "Our team is submitting your application now";
    default:
      return null;
  }
}

export default function PortalApplicationsPage() {
  const [applications, setApplications] = useState<ApplicationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState<string | null>(null);

  /** Puts an unfinished application at the front of the next run and starts that run in this browser. */
  async function retry(id: string) {
    setRetrying(id);
    try {
      const res = await fetch(`/api/portal/applications/${id}/retry`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Could not retry");
      const started = await requestPortalApply(data.portal);
      if (started.ok) toast.success("Retrying: a window opened to apply again.");
      else toast.error(started.error ?? "Could not start the run.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not retry");
    } finally {
      setRetrying(null);
    }
  }

  useEffect(() => {
    fetch("/api/portal/applications")
      .then((r) => r.json())
      .then((d) => setApplications(d.applications ?? []))
      .finally(() => setLoading(false));
  }, []);

  return (
    <Page width="medium">
      <PageHeader title="My applications" description="Where each application stands." />

      {loading ? (
        <Skeleton className="h-64 w-full" />
      ) : applications.length === 0 ? (
        <EmptyState icon={FileText} title="No applications yet">
          Your recruiting team finds matching jobs and applies for you. Each one shows up here.
        </EmptyState>
      ) : (
        <RowList>
          {applications.map((a) => (
            <Row key={a._id}>
                  <div className="min-w-0 flex-1 text-sm">
                    <RowLink href={`/portal/applications/${a._id}`}>
                      {a.jobId?.title} {a.jobId?.company && `at ${a.jobId.company}`}
                    </RowLink>
                    {a.jobId?.location && <div className="text-xs text-slate-500">{a.jobId.location}</div>}
                    {(a.status === "APPLIED" || portalName(a.jobId?.source)) && (
                      <div className="text-xs text-slate-500">
                        {portalName(a.jobId?.source) && <>via {portalName(a.jobId?.source)}</>}
                        {a.status === "APPLIED" && a.appliedAt && <>{portalName(a.jobId?.source) ? " · " : ""}Applied {new Date(a.appliedAt).toLocaleString()}</>}
                      </div>
                    )}
                    {progressLabel(a) && <div className="text-xs text-brand-700">{progressLabel(a)}</div>}
                    {a.status === "DRAFT" && a.failureReason && <div className={`text-xs ${a.automationStatus === "AWAITING_REVIEW" ? "text-amber-700" : "text-red-700"}`}>{a.automationStatus === "AWAITING_REVIEW" ? "" : "Not finished: "}{a.failureReason.slice(0, 160)}</div>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {a.status === "DRAFT" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="relative z-10"
                        disabled={retrying === a._id}
                        onClick={() => {
                          void retry(a._id);
                        }}
                      >
                        {retrying === a._id ? "Retrying…" : "Retry"}
                      </Button>
                    )}
                    <Badge variant={STATUS_VARIANT[a.status] ?? "secondary"}>{statusLabel(a.status)}</Badge>
                  </div>
                </Row>
          ))}
        </RowList>
      )}
    </Page>
  );
}
