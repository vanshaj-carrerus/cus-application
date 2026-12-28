import type { IAgentJob } from "@/lib/models/AgentRun";

/**
 * How far each portal's auto-apply can be trusted, worked out from its runs. Only supervised runs can prove a portal: a person checked
 * those applications. The other runs show how often it finishes and what stops it.
 */

export type ReliabilityStatus = "UNTESTED" | "TESTING" | "READY" | "NEEDS_WORK";

export interface PortalReliability {
  portal: string;
  status: ReliabilityStatus;
  /** The latest supervised applications (at most WINDOW) and how many a person sent without changing anything. */
  checked: number;
  clean: number;
  /** Every run in the period. */
  applied: number;
  notFinished: number;
  lastSupervisedAt?: string;
  problems: Array<{ text: string; count: number }>;
}

/** Judged on the latest 10 supervised applications; ready from 5 of them with 80% clean. */
export const WINDOW = 10;
export const MIN_CHECKED = 5;
export const READY_SHARE = 0.8;

type Run = { supervised?: boolean; jobs: IAgentJob[] };

const DECISIONS: Record<string, string> = { WRONG_ANSWERS: "Turned down: wrong answers", WRONG_JOB: "Turned down: wrong job", PAGE_PROBLEM: "Turned down: page broken" };

/** What went wrong with one job, in words that group with the same problem on other jobs. */
function problemsOf(job: IAgentJob): string[] {
  const out = (job.review?.corrected ?? []).map((label) => `Corrected: ${label}`);
  const decision = job.review && DECISIONS[job.review.decision];
  if (decision) out.push(decision);
  else if (job.outcome === "FAILED" || job.outcome === "NEEDS_HUMAN") out.push((job.reason || "No reason given").slice(0, 140));
  return out;
}

export function portalReliability(runs: Run[]): PortalReliability[] {
  const byPortal = new Map<string, Array<{ job: IAgentJob; supervised: boolean }>>();
  for (const run of runs) for (const job of run.jobs ?? []) byPortal.set(job.portal, [...(byPortal.get(job.portal) ?? []), { job, supervised: !!run.supervised }]);

  return [...byPortal].map(([portal, rows]) => {
    // A job skipped on sight (not a match, already applied) says nothing about filling in forms.
    const tried = rows.filter(({ job }) => job.outcome !== "SKIPPED" || job.review).sort((a, b) => new Date(b.job.at).getTime() - new Date(a.job.at).getTime());
    const latest = tried.filter((r) => r.supervised).slice(0, WINDOW);
    const clean = latest.filter(({ job }) => job.outcome === "APPLIED" && job.review?.decision === "APPROVED" && !job.review.corrected?.length).length;
    const share = latest.length ? clean / latest.length : 0;
    const status: ReliabilityStatus = latest.length === 0 ? "UNTESTED" : latest.length < MIN_CHECKED ? "TESTING" : share >= READY_SHARE ? "READY" : "NEEDS_WORK";

    const counts = new Map<string, { text: string; count: number }>();
    for (const { job } of tried.slice(0, 50)) {
      for (const text of problemsOf(job)) {
        const key = text.toLowerCase().replace(/\d+/g, "#");
        counts.set(key, { text: counts.get(key)?.text ?? text, count: (counts.get(key)?.count ?? 0) + 1 });
      }
    }
    return {
      portal,
      status,
      checked: latest.length,
      clean,
      applied: tried.filter(({ job }) => job.outcome === "APPLIED").length,
      notFinished: tried.filter(({ job }) => job.outcome === "FAILED" || job.outcome === "NEEDS_HUMAN").length,
      lastSupervisedAt: latest[0] ? new Date(latest[0].job.at).toISOString() : undefined,
      problems: [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 3),
    };
  });
}
