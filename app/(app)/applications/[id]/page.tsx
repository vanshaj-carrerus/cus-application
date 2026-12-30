"use client";

import { useEffect, useState, useCallback, use } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Page, PageHeader } from "@/components/ui/page";
import { NativeSelect } from "@/components/ui/native-select";
import { confirmAction, toast } from "@/components/ui/feedback";
import { statusLabel } from "@/lib/status-label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Trash2 } from "lucide-react";
import { APPLICATION_STATUSES } from "@/lib/models/enums";

interface ApplicationDetail {
  _id: string;
  status: string;
  automationStatus?: string;
  failureReason?: string;
  applicationProofScreenshot?: string;
  matchScore?: number;
  coverLetter?: string;
  candidateId?: { _id: string; name: string; email?: string };
  jobId?: { _id: string; title: string; company: string; applicationUrl?: string };
  resumeVersionId?: { _id: string; label: string; fileUrl?: string; isTailored?: boolean };
  timeline: { status?: string; note?: string; changedAt: string }[];
  notes: { text: string; createdAt: string }[];
}

interface AttemptStep {
  step: string;
  status: string;
  message?: string;
  screenshotUrl?: string;
  timestamp: string;
}

interface Attempt {
  _id: string;
  board: string;
  attemptNumber: number;
  status: string;
  errorMessage?: string;
  steps: AttemptStep[];
  startedAt: string;
  finishedAt?: string;
}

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

const ATTEMPT_STEP_VARIANT: Record<string, "default" | "secondary" | "outline" | "success" | "warning" | "danger" | "info"> = {
  STARTED: "info",
  SUCCESS: "success",
  FAILED: "danger",
  SKIPPED: "secondary",
};

const ATTEMPT_STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "success" | "warning" | "danger" | "info"> = {
  PENDING: "secondary",
  RUNNING: "info",
  SUCCESS: "success",
  FAILED: "danger",
  NEEDS_REVIEW: "warning",
  BLOCKED_CAPTCHA: "warning",
  BLOCKED_LOGIN_REQUIRED: "warning",
  BLOCKED_OTP_REQUIRED: "warning",
};

export default function ApplicationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [app, setApp] = useState<ApplicationDetail | null>(null);
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [appRes, attemptsRes] = await Promise.all([fetch(`/api/applications/${id}`), fetch(`/api/applications/${id}/attempts`)]);
    const appData = await appRes.json();
    const attemptsData = await attemptsRes.json();
    setApp(appData.application ?? null);
    setAttempts(attemptsData.attempts ?? []);
    setLoading(false);
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch on mount
    load();
  }, [load]);

  async function updateStatus(status: string) {
    setUpdating(true);
    try {
      const res = await fetch(`/api/applications/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (res.ok) toast.success(`Status changed to ${statusLabel(status)}.`);
      else toast.error((await res.json().catch(() => ({}))).error ?? "The status couldn't be changed.");
      await load();
    } finally {
      setUpdating(false);
    }
  }

  async function handleDelete() {
    if (!(await confirmAction({ title: "Delete this application?", text: "This cannot be undone.", action: "Delete application", destructive: true }))) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/applications/${id}`, { method: "DELETE" });
      if (res.ok) {
        toast.success("Application deleted.");
        router.push("/applications");
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "The application couldn't be deleted.");
      }
    } finally {
      setDeleting(false);
    }
  }

  if (loading && !app) return <Skeleton className="mx-auto h-96 w-full max-w-4xl" />;
  if (!app) return <p className="text-sm text-slate-500">Application not found.</p>;

  return (
    <Page width="medium">
      <PageHeader
        title={app.jobId?.title ?? "Application"}
        description={
          <>
            {app.candidateId?._id ? (
              <Link href={`/candidates/${app.candidateId._id}`} className="font-medium text-brand-600 underline-offset-2 hover:underline">
                {app.candidateId.name}
              </Link>
            ) : (
              app.candidateId?.name
            )}
            {app.jobId?.company && ` for ${app.jobId.company}`}
          </>
        }
        back={{ href: "/applications", label: "Applications" }}
        actions={
          <>
            {app.jobId?._id && (
              <Button variant="outline" asChild>
                <Link href={`/jobs/${app.jobId._id}`}>View job</Link>
              </Button>
            )}
            <Button variant="outline" className="text-red-600 hover:border-red-200 hover:bg-red-50" onClick={handleDelete} disabled={deleting}>
              <Trash2 />
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          </>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>Status</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2">
          <Badge variant="info">{statusLabel(app.status)}</Badge>
          {app.automationStatus && app.automationStatus !== "NOT_QUEUED" && (
            <Badge variant={AUTOMATION_VARIANT[app.automationStatus] ?? "secondary"}>Automation: {statusLabel(app.automationStatus).toLowerCase()}</Badge>
          )}
          <NativeSelect
            aria-label="Change status"
            className="ml-auto h-8"
            disabled={updating}
            value=""
            onChange={(e) => e.target.value && updateStatus(e.target.value)}
          >
            <option value="">Change status…</option>
            {APPLICATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </NativeSelect>
        </CardContent>
      </Card>

      {app.failureReason && (
        <Card className="border-red-200 bg-red-50">
          <CardHeader>
            <CardTitle className="text-red-700">Automation failed</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-red-700">{app.failureReason}</CardContent>
        </Card>
      )}

      {(app.resumeVersionId?.fileUrl || app.applicationProofScreenshot) && (
        <Card>
          <CardHeader>
            <CardTitle>Resume and proof</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {app.resumeVersionId?.fileUrl && (
              <div className="flex items-center justify-between">
                <span className="text-sm text-slate-700">Tailored resume ({app.resumeVersionId.label})</span>
                <Button variant="outline" size="sm" asChild>
                  <a href={app.resumeVersionId.fileUrl} target="_blank" rel="noreferrer">
                    View PDF
                  </a>
                </Button>
              </div>
            )}
            {app.applicationProofScreenshot && (
              <div>
                <div className="mb-1 text-sm text-slate-700">Submission proof screenshot</div>
                <a href={app.applicationProofScreenshot} target="_blank" rel="noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element -- authenticated route, not an optimizable static asset */}
                  <img src={app.applicationProofScreenshot} alt="Application submission proof" className="max-h-64 rounded-md border border-slate-200" />
                </a>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {app.coverLetter && (
        <Card>
          <CardHeader>
            <CardTitle>Cover letter</CardTitle>
          </CardHeader>
          <CardContent className="max-w-[70ch] whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{app.coverLetter}</CardContent>
        </Card>
      )}

      {attempts.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Automation attempts</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {attempts.map((attempt) => (
              <div key={attempt._id} className="rounded-md border border-slate-200 p-3">
                <div className="mb-2 flex items-center gap-2">
                  <Badge variant={ATTEMPT_STATUS_VARIANT[attempt.status] ?? "secondary"}>{statusLabel(attempt.status)}</Badge>
                  <span className="text-xs text-slate-500">
                    Attempt #{attempt.attemptNumber} · {attempt.board} · {new Date(attempt.startedAt).toLocaleString()}
                  </span>
                </div>
                {attempt.steps.length > 50 && (
                  <p className="mb-1 text-xs text-slate-400">
                    Showing last 50 of {attempt.steps.length} steps
                  </p>
                )}
                <div className="flex max-h-[500px] flex-col gap-1.5 overflow-y-auto pr-1">
                  {attempt.steps.slice(-50).map((step, i) => (
                    <div key={i} className="flex items-start gap-2 text-xs text-slate-600">
                      <Badge variant={ATTEMPT_STEP_VARIANT[step.status] ?? "secondary"} className="shrink-0">
                        {step.step}
                      </Badge>
                      <span>{step.message}</span>
                      {step.screenshotUrl && (
                        <a href={step.screenshotUrl} target="_blank" rel="noreferrer" className="underline">
                          screenshot
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Timeline</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="flex flex-col">
            {app.timeline?.map((t, i) => (
              <li key={i} className="relative flex gap-3 pb-5 text-sm last:pb-0 [&:not(:last-child)]:before:absolute [&:not(:last-child)]:before:bottom-0 [&:not(:last-child)]:before:left-[0.3125rem] [&:not(:last-child)]:before:top-4 [&:not(:last-child)]:before:w-px [&:not(:last-child)]:before:bg-slate-200">
                <span className={`mt-1 size-[0.6875rem] shrink-0 rounded-full border-2 ${i === (app.timeline?.length ?? 0) - 1 ? "border-brand-600 bg-brand-600" : "border-slate-300 bg-white"}`} />
                <div>
                  <div className="font-medium text-slate-900">{t.status ? statusLabel(t.status) : t.note}</div>
                  {t.status && t.note && <div className="text-slate-600">{t.note}</div>}
                  <div className="text-xs text-slate-500">{new Date(t.changedAt).toLocaleString()}</div>
                </div>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

    </Page>
  );
}
