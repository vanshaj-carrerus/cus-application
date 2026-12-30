"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Page, PageHeader, StatStrip } from "@/components/ui/page";
import { statusLabel } from "@/lib/status-label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";

interface Health {
  database?: { status: string; error?: string };
  jobApi?: { lastSync: { status: string; at: string; fetched: number } | null };
  aiApi?: { status: string; failedRequests: number; totalRequests: number };
}

interface MemberStats {
  userId: string;
  name: string;
  today: number;
  week: number;
  month: number;
  total: number;
}

export default function AdminPage() {
  const [health, setHealth] = useState<Health | null>(null);
  const [members, setMembers] = useState<MemberStats[] | null>(null);
  const [queue, setQueue] = useState<{ ready: number; inBrowser: number; needsPreparing: number } | null>(null);
  const [topCandidates, setTopCandidates] = useState<Array<{ candidateId: string; name: string; week: number; total: number }>>([]);

  useEffect(() => {
    fetch("/api/system/health")
      .then((r) => r.json())
      .then(setHealth);
    fetch("/api/analytics/marketing")
      .then((r) => r.json())
      .then((d) => {
        setMembers(d.members ?? []);
        setQueue(d.queue ?? null);
        setTopCandidates(d.topCandidates ?? []);
      })
      .catch(() => setMembers([]));
  }, []);

  return (
    <Page width="medium">
      <PageHeader title="Admin" description="System health and who is applying." />

      {!health ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-3">
          <StatusCard label="Database" status={health.database?.status} />
          <StatusCard label="Job API" status={health.jobApi?.lastSync?.status ?? "NO SYNC YET"} />
          <StatusCard label="AI API" status={health.aiApi?.status} />
        </div>
      )}

      {health?.aiApi && (
        <Card>
          <CardHeader>
            <CardTitle>AI usage</CardTitle>
          </CardHeader>
          <CardContent className="flex gap-6 text-sm">
            <div>
              <div className="text-xl font-semibold">{health.aiApi.totalRequests}</div>
              <div className="text-xs text-slate-500">Total AI analyses</div>
            </div>
            <div>
              <div className="text-xl font-semibold">{health.aiApi.failedRequests}</div>
              <div className="text-xs text-slate-500">Failed</div>
            </div>
          </CardContent>
        </Card>
      )}

      {health?.jobApi?.lastSync && (
        <Card>
          <CardHeader>
            <CardTitle>Last job sync</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-slate-700">
            {statusLabel(health.jobApi.lastSync.status)}: {health.jobApi.lastSync.fetched} jobs fetched at{" "}
            {new Date(health.jobApi.lastSync.at).toLocaleString()}
          </CardContent>
        </Card>
      )}

      {queue && (
        <StatStrip
          items={[
            { label: "Ready to apply", value: queue.ready },
            { label: "Open in a browser", value: queue.inBrowser },
            { label: "Needs preparing", value: queue.needsPreparing },
          ]}
        />
      )}

      <Card>
        <CardHeader>
          <CardTitle>Applications submitted per team member</CardTitle>
        </CardHeader>
        <CardContent>
          {members === null ? (
            <Skeleton className="h-16 w-full" />
          ) : members.length === 0 ? (
            <p className="text-sm text-slate-500">No applications have been submitted through the apply queue yet.</p>
          ) : (
            <div className="relative overflow-x-auto"><table className="w-full min-w-md text-sm tabular-nums">
              <thead>
                <tr className="text-left text-xs text-slate-500">
                  <th className="py-1 font-medium">Team member</th>
                  <th className="py-1 text-right font-medium">Today</th>
                  <th className="py-1 text-right font-medium">Last 7 days</th>
                  <th className="py-1 text-right font-medium">Last 30 days</th>
                  <th className="py-1 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.userId} className="border-t border-slate-100">
                    <td className="py-1.5">{m.name}</td>
                    <td className="py-1.5 text-right">{m.today}</td>
                    <td className="py-1.5 text-right">{m.week}</td>
                    <td className="py-1.5 text-right">{m.month}</td>
                    <td className="py-1.5 text-right font-medium">{m.total}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </CardContent>
      </Card>

      {topCandidates.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Candidates with the most applications</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="relative overflow-x-auto"><table className="w-full min-w-md text-sm tabular-nums">
              <thead>
                <tr className="text-left text-xs text-slate-500">
                  <th className="py-1 font-medium">Candidate</th>
                  <th className="py-1 text-right font-medium">Last 7 days</th>
                  <th className="py-1 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {topCandidates.map((c) => (
                  <tr key={c.candidateId} className="border-t border-slate-100">
                    <td className="py-1.5">
                      <a href={`/candidates/${c.candidateId}`} className="hover:underline">
                        {c.name}
                      </a>
                    </td>
                    <td className="py-1.5 text-right">{c.week}</td>
                    <td className="py-1.5 text-right font-medium">{c.total}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>User management</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-slate-500">
          Invite people, change roles and permissions, and deactivate or delete accounts in{" "}
          <Link href="/admin/users" className="font-medium text-brand-600 underline underline-offset-2">
            Users &amp; roles
          </Link>
          .
        </CardContent>
      </Card>
    </Page>
  );
}

function StatusCard({ label, status }: { label: string; status?: string }) {
  const up = status === "UP" || status === "SUCCESS";
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-xs text-slate-500">{label}</div>
        <Badge variant={up ? "success" : status === "NO SYNC YET" ? "secondary" : "danger"} className="mt-1">
          {statusLabel(status ?? "UNKNOWN")}
        </Badge>
      </CardContent>
    </Card>
  );
}
