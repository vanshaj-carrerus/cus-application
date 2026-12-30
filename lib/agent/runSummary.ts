import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { AgentRun, type IAgentJob } from "@/lib/models/AgentRun";

/**
 * The summary of one auto-apply run for the recruiter: what was sent, what was skipped and why, what did not finish, and what to do
 * next. The counts and the grouped reasons are worked out from the run's own job list; the AI only writes them up in words and suggests
 * the next steps, and it is told to use nothing beyond that list. When the AI cannot be reached a plain summary is kept instead.
 */

export interface RunSummary {
  text: string;
  nextSteps: string[];
  counts: { applied: number; skipped: number; failed: number; needsHuman: number };
  /** The most common reasons jobs were skipped or did not finish, most common first. */
  reasons: Array<{ outcome: string; text: string; count: number }>;
  byPortal: Array<{ portal: string; applied: number; skipped: number; failed: number; needsHuman: number }>;
  /** False when the words are the plain fallback, not the AI's. */
  ai: boolean;
  at: string;
}

const KEY = (s: string) => s.toLowerCase().replace(/\d+/g, "#").replace(/[^a-z# ]+/g, " ").replace(/\s+/g, " ").trim();

export function summarizeCounts(jobs: IAgentJob[]): Pick<RunSummary, "counts" | "reasons" | "byPortal"> {
  const counts = { applied: 0, skipped: 0, failed: 0, needsHuman: 0 };
  const portals = new Map<string, { portal: string; applied: number; skipped: number; failed: number; needsHuman: number }>();
  const reasons = new Map<string, { outcome: string; text: string; count: number }>();
  for (const j of jobs) {
    const p = (portals.get(j.portal) ?? { portal: j.portal, applied: 0, skipped: 0, failed: 0, needsHuman: 0 });
    portals.set(j.portal, p);
    if (j.outcome === "APPLIED") {
      counts.applied++;
      p.applied++;
      continue;
    }
    if (j.outcome === "SKIPPED") {
      counts.skipped++;
      p.skipped++;
    } else if (j.outcome === "NEEDS_HUMAN") {
      counts.needsHuman++;
      p.needsHuman++;
    } else {
      counts.failed++;
      p.failed++;
    }
    const text = (j.reason || "No reason recorded").slice(0, 160);
    const key = `${j.outcome}|${KEY(text).slice(0, 80)}`;
    const cur = reasons.get(key);
    reasons.set(key, { outcome: j.outcome, text: cur?.text ?? text, count: (cur?.count ?? 0) + 1 });
  }
  return {
    counts,
    reasons: [...reasons.values()].sort((a, b) => b.count - a.count).slice(0, 8),
    byPortal: [...portals.values()],
  };
}

function plainText(c: ReturnType<typeof summarizeCounts>): string {
  const { applied, skipped, failed, needsHuman } = c.counts;
  const total = applied + skipped + failed + needsHuman;
  if (total === 0) return "No job was finished in this run yet.";
  const top = c.reasons[0];
  return `${applied} applied, ${skipped} skipped, ${failed} did not finish and ${needsHuman} need the candidate (${total} jobs).${top ? ` The most common reason: "${top.text}" (${top.count}).` : ""}`;
}

/** Writes the run's summary onto the run and returns it; null when there is no such run for this candidate. */
export async function saveRunSummary(runId: string, candidateId: string): Promise<RunSummary | null> {
  const run = await AgentRun.findOne({ _id: runId, candidateId }).select("jobs").lean();
  if (!run) return null;
  const summary = await summarizeRun(run.jobs ?? []);
  await AgentRun.updateOne({ _id: runId, candidateId }, { $set: { summary } });
  return summary;
}

export async function summarizeRun(jobs: IAgentJob[], meta: { candidate?: string } = {}): Promise<RunSummary> {
  const grouped = summarizeCounts(jobs);
  const at = new Date().toISOString();
  if (jobs.length === 0) return { ...grouped, text: "No job was finished in this run yet.", nextSteps: [], ai: false, at };

  const rows = jobs.slice(0, 80).map((j) => ({ portal: j.portal, title: j.title.slice(0, 100), company: j.company?.slice(0, 60), outcome: j.outcome, reason: j.reason?.slice(0, 160), review: j.review?.decision }));
  const prompt = `You are the recruiter's assistant for an auto-apply run. Write a short, plain summary of this run for the recruiter, and say what to do next.

Use ONLY the counts and job rows below. Do not invent a job, a company, a number or a cause. Say which portal did what, what was sent, what was skipped and why (skips for "not a match" or "already applied" are normal and need no action), and which failures or "needs the candidate" cases can be fixed (a missing profile value, a site that needs a login or a code, a job that is closed). For each fixable problem give one concrete next step.

COUNTS ${JSON.stringify({ ...grouped.counts, perPortal: grouped.byPortal })}
MOST COMMON REASONS ${JSON.stringify(grouped.reasons)}
${meta.candidate ? `CANDIDATE ${meta.candidate}\n` : ""}JOBS (up to 80) ${JSON.stringify(rows)}

Return JSON only: {"summary":"4 to 6 sentences","nextSteps":["one concrete step each, at most 5"]}`;

  try {
    const { data } = await runJsonPrompt<{ summary?: string; nextSteps?: string[] }>(prompt);
    const text = typeof data?.summary === "string" && data.summary.trim() ? data.summary.trim().slice(0, 1200) : "";
    if (!text) throw new Error("empty summary");
    return {
      ...grouped,
      text,
      nextSteps: (Array.isArray(data.nextSteps) ? data.nextSteps : []).map((s) => String(s).trim().slice(0, 240)).filter(Boolean).slice(0, 5),
      ai: true,
      at,
    };
  } catch {
    return { ...grouped, text: plainText(grouped), nextSteps: [], ai: false, at };
  }
}
