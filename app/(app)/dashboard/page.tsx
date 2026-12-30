import Link from "next/link";
import { ArrowRight, Sparkles } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getCommandCenter } from "@/lib/services/dashboardService";
import { getApplyQueueSummary } from "@/lib/services/applyQueueStats";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, Page, PageHeader, Row, RowLink, RowList, StatStrip } from "@/components/ui/page";
import { ScoreRing } from "@/components/ui/score-ring";

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export default async function DashboardPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  const [data, apply] = await Promise.all([getCommandCenter(user), getApplyQueueSummary(user)]);

  return (
    <Page>
      <PageHeader title={`${greeting()}, ${user.name.split(" ")[0]}`} description="Here's what needs your attention." />

      <StatStrip
        items={[
          { label: "High matches", value: data.stats.highMatchCandidates },
          { label: "Strong job matches", value: data.stats.strongJobMatchCount },
          { label: "Need action", value: data.stats.applicationsNeedingAction, href: "/applications" },
          { label: "Interviews today", value: data.stats.interviewsToday },
          { label: "Not contacted", value: data.stats.uncontactedCandidates, href: "/candidates" },
          { label: "Difficult jobs", value: data.stats.difficultJobs, href: "/jobs" },
        ]}
      />

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section aria-labelledby="priorities">
          <h2 id="priorities" className="mb-3 text-lg font-semibold text-slate-900">
            Best matches to act on
          </h2>
          {data.priorities.length === 0 ? (
            <EmptyState icon={Sparkles} title="No high-priority matches right now">
              Matches scoring 85 or more show up here once candidates have been matched to jobs.
            </EmptyState>
          ) : (
            <RowList>
              {data.priorities.map((p) => (
                <Row key={p.id} className="items-start">
                  <ScoreRing score={p.score} size={48} />
                  <div className="min-w-0 flex-1">
                    {p.entityId ? <RowLink href={`/candidates/${p.entityId}`}>{p.name}</RowLink> : <span className="font-medium text-slate-900">{p.name}</span>}
                    <p className="text-sm text-slate-600">{p.detail}</p>
                    <p className="mt-1.5 line-clamp-2 text-sm text-slate-500">{p.why}</p>
                  </div>
                  <span className="hidden shrink-0 items-center gap-1 pt-0.5 text-sm font-medium text-brand-600 sm:flex">
                    {p.action}
                    <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
                  </span>
                </Row>
              ))}
            </RowList>
          )}
        </section>

        <div className="flex flex-col gap-5 lg:pt-10">
          <ApplyQueueCard queue={apply.queue} today={apply.me.today} week={apply.me.week} />
          <Card>
            <CardHeader>
              <CardTitle>AI insights</CardTitle>
            </CardHeader>
            <CardContent>
              {data.insights.length === 0 ? (
                <p className="text-sm text-slate-500">No standout signals yet. Sync jobs and add candidates to start generating insights.</p>
              ) : (
                <ul className="space-y-2.5">
                  {data.insights.map((insight) => (
                    <li key={insight} className="flex items-start gap-2.5 text-sm text-slate-700">
                      <span className="mt-[0.45rem] size-1.5 shrink-0 rounded-full bg-spark-400" />
                      {insight}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </Page>
  );
}

function ApplyQueueCard({ queue, today, week }: { queue: { ready: number; inBrowser: number; needsPreparing: number }; today: number; week: number }) {
  const parts = [
    { label: "Ready to apply", value: queue.ready, color: "bg-brand-300" },
    { label: "Open in a browser", value: queue.inBrowser, color: "bg-spark-400" },
    { label: "Need preparing", value: queue.needsPreparing, color: "bg-white/30" },
  ];
  const total = parts.reduce((sum, p) => sum + p.value, 0);

  return (
    <section className="rounded-xl bg-brand-900 p-5 text-white shadow-md">
      <h2 className="text-lg font-semibold">Apply queue</h2>
      <p className="mt-1 text-sm text-brand-100">
        You applied to {today} today and {week} in the last 7 days.
      </p>
      <div className="mt-4 flex h-2 origin-left gap-0.5 overflow-hidden rounded-full bg-white/10" style={{ animation: "grow 700ms var(--ease-out) 200ms backwards" }} aria-hidden>
        {total > 0 && parts.filter((p) => p.value > 0).map((p) => <span key={p.label} className={p.color} style={{ flexGrow: p.value }} />)}
      </div>
      <dl className="mt-4 space-y-2 text-sm">
        {parts.map((p) => (
          <div key={p.label} className="flex items-center gap-2">
            <span className={`size-2 rounded-full ${p.color}`} />
            <dt className="text-brand-100">{p.label}</dt>
            <dd className="ml-auto font-semibold tabular-nums">{p.value}</dd>
          </div>
        ))}
      </dl>
      <Button asChild className="mt-5 w-full bg-white text-brand-800 hover:bg-brand-50">
        <Link href="/apply-queue">
          Open the queue <ArrowRight />
        </Link>
      </Button>
    </section>
  );
}
