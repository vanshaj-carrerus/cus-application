import { Candidate } from "@/lib/models/Candidate";
import { AutoApplyProfile } from "@/lib/models/AutoApplyProfile";
import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { buildFacts } from "@/lib/automation/answerModel";
import { getDossier } from "@/lib/automation/dossier";
import { fallbackSearches, loadResumeText, type SearchSpec } from "@/lib/services/portalApplyService";

/**
 * The supervisor of a Start run. Every 50 steps the extension sends what it has been doing. When applications are not going through
 * (none sent for about three minutes, pacing breaks not counted) the AI reads the steps, says why, and chooses the change most likely to
 * get applications moving:
 *   widen_dates  look further back (two weeks, then a month; never older)
 *   other_role   search a job title the candidate already has in their profile that this run has not tried
 *   new_roles    read the resume, find more job titles it could fit that mean something different from the ones already used, add them to the
 *                candidate's profile so the next run starts with them, and search them
 *   none         the problem is not the search (a sign-in, a site error): leave the search alone
 * It never applies to anything itself; it only changes what the run searches for.
 */

export interface ReviewInput {
  steps: string[];
  stats: { applied: number; skipped: number; failed: number; idleSeconds: number };
  current?: SearchSpec;
  tried: string[];
  /** How many times this run has already changed its search because of a review. */
  level: number;
  /** Which portal the run is on (LinkedIn runs never drop the candidate's city). */
  portal?: string;
}

export type ReviewAction = "none" | "widen_dates" | "other_role" | "new_roles";

export interface ReviewOutcome {
  action: ReviewAction;
  diagnosis: string;
  dateLevel?: number;
  titles?: string[];
  searches?: Array<SearchSpec & { fallbacks?: SearchSpec[] }>;
}

const MAX_DATE_LEVEL = 2; // a month at most
const clean = (list: Array<string | undefined>) => [...new Set(list.map((t) => (t ?? "").trim()).filter(Boolean))];

/* ── are two job titles the same job? ─────────────────────────────────── */

const SENIORITY = new Set(["senior", "sr", "junior", "jr", "lead", "principal", "staff", "associate", "trainee", "intern", "fresher", "entry", "level", "mid", "i", "ii", "iii"]);
const tokensOf = (title: string): Set<string> =>
  new Set(
    title
      .toLowerCase()
      .replace(/full[\s-]?stack/g, "fullstack")
      .replace(/front[\s-]?end/g, "frontend")
      .replace(/back[\s-]?end/g, "backend")
      .replace(/(node|react|next|vue|angular)\.?js/g, "$1js")
      .replace(/\b(developer|engineer|programmer|dev|specialist|consultant|executive)s?\b/g, "dev")
      .split(/[^a-z0-9+#]+/)
      .filter((t) => t.length > 0 && !SENIORITY.has(t) && !["the", "and", "of", "for", "a"].includes(t))
  );

/** The same job in other words: the same words, a seniority variant, or one title simply contained in the other. */
export function sameRole(a: string, b: string): boolean {
  const x = tokensOf(a);
  const y = tokensOf(b);
  if (x.size === 0 || y.size === 0) return false;
  const shared = [...x].filter((t) => y.has(t)).length;
  const subset = shared === Math.min(x.size, y.size) && Math.min(x.size, y.size) >= 2;
  return subset || shared / (x.size + y.size - shared) >= 0.67;
}

/* ── more job titles from the resume ──────────────────────────────────── */

export async function suggestRoles(candidateId: string, existing: string[], max = 4): Promise<string[]> {
  const candidate = await Candidate.findById(candidateId);
  if (!candidate) return [];
  const dossier = await getDossier(candidate).catch(() => null);
  const prompt = `Find more job titles for a candidate whose current searches are not finding enough jobs to apply to.

Read the RESUME and facts and list up to ${max + 2} job titles this person could realistically be hired for, that job portals use, and that are DIFFERENT in meaning from every title in "alreadyUsed".

"Different" means a different main technology, specialty or function, not another wording of the same job. These are NOT different: "Full Stack Developer" and "Full-Stack Engineer" and "Full Stack Web Developer" and "Senior Full Stack Developer" and "MERN Stack Developer". These ARE different: "Node.js Backend Developer", "React Frontend Developer", "JavaScript Software Engineer", "Web Application Developer", "API Developer", "Next.js Developer", "Software Development Engineer".
Rules:
- Each title is 2 to 5 words, a common market title, in the candidate's own field and level (never a role they have no experience in, never a role in another profession).
- No title may repeat another one in your list or mean the same as one in "alreadyUsed".
- Best fit to the resume first.

alreadyUsed: ${JSON.stringify(existing)}

RESUME
${(await loadResumeText(candidateId)).slice(0, 6000) || "(no resume text on file)"}

CANDIDATE FACTS
${JSON.stringify(buildFacts(candidate, dossier))}

Return JSON only: {"titles":["...","..."]}`;
  const { data } = await runJsonPrompt<{ titles?: unknown }>(prompt);
  const proposed = (Array.isArray(data.titles) ? data.titles : []).map((t) => String(t).replace(/\s+/g, " ").trim()).filter((t) => t.length >= 4 && t.length <= 60);
  // The AI's idea of "different" is checked again here: nothing that is the same job as an existing title or as an earlier new one gets in.
  const accepted: string[] = [];
  for (const title of proposed) {
    if ([...existing, ...accepted].some((e) => sameRole(e, title))) continue;
    accepted.push(title);
    if (accepted.length >= max) break;
  }
  return accepted;
}

/* ── the review ───────────────────────────────────────────────────────── */

export async function reviewRun(candidateId: string, input: ReviewInput): Promise<ReviewOutcome> {
  const [candidate, profile] = await Promise.all([Candidate.findById(candidateId), AutoApplyProfile.findOne({ candidateId })]);
  if (!candidate) return { action: "none", diagnosis: "Candidate not found" };
  const location = input.current?.location ?? "";
  const dateLevel = input.current?.dateLevel ?? 0;

  const profileRoles = clean([...(candidate.preferredRoles ?? []), ...(profile?.keywords ?? []), ...(profile?.alternateKeywords ?? [])]);
  const triedTitles = input.tried.map((t) => t.split("|")[0]);
  const untried = profileRoles.filter((role) => !triedTitles.some((t) => sameRole(t, role)) && !(input.current && sameRole(input.current.keywords, role)));

  const allowed: ReviewAction[] = [];
  if (dateLevel < MAX_DATE_LEVEL && !profile?.recentRequired) allowed.push("widen_dates");
  if (untried.length > 0 && !profile?.titleRequired) allowed.push("other_role");
  if (!profile?.titleRequired) allowed.push("new_roles");
  allowed.push("none");

  const prompt = `An automation is applying to jobs for a candidate on a job portal and is NOT getting applications through: none sent for ${Math.round(input.stats.idleSeconds / 60)} minutes (the deliberate pauses between jobs are not counted). Read its recent steps and decide what to change.

Its numbers: ${JSON.stringify(input.stats)}. Current search: ${JSON.stringify(input.current ?? null)}. Searches already tried: ${JSON.stringify(input.tried.slice(-12))}.

THE LAST STEPS (oldest first)
${input.steps.slice(-50).map((s, i) => `${i + 1}. ${s.slice(0, 200)}`).join("\n")}

Diagnose from the steps, then choose ONE action from: ${allowed.join(", ")}.
- "widen_dates": most jobs were skipped as already applied / not new, or the search showed only a few jobs. Looks further back (two weeks, then a month).
- "other_role": the jobs found were not a match for the resume (many "Not a match" skips) or there were very few; try another job title the candidate already has in their profile (${untried.slice(0, 5).join(", ") || "none left"}).
- "new_roles": the profile's titles do not find enough fitting jobs; the resume is read for more job titles, which are added to the profile.
- "none": the trouble is not the search: sign-in problems, the site refusing or erroring, a verification check, the candidate's missing answers, a slow page. Changing the search would not help, so leave it alone.
Prefer the least drastic change that fits what the steps show.

Return JSON only: {"good": false, "diagnosis": "one short sentence saying what is going wrong", "action": "${allowed.join("|")}"}`;

  let diagnosis = "Applications are not going through";
  let action: ReviewAction | undefined;
  try {
    const { data } = await runJsonPrompt<{ diagnosis?: string; action?: string }>(prompt);
    diagnosis = String(data.diagnosis ?? diagnosis).slice(0, 220);
    action = allowed.find((a) => a === data.action);
  } catch {
    /* the AI is unreachable: the order below decides */
  }
  // Not a usable answer (or an action that has nothing left to do): the least drastic one that is still possible.
  action ??= allowed.find((a) => a !== "none") ?? "none";

  if (action === "widen_dates") return { action, diagnosis, dateLevel: Math.min(MAX_DATE_LEVEL, dateLevel + 1) };

  const spec = (keywords: string) => ({ keywords, location, fallbacks: fallbackSearches({ keywords, location }, { alternateKeywords: [], recentRequired: profile?.recentRequired, locationRequired: profile?.locationRequired, titleRequired: true, keepCity: input.portal === "LINKEDIN" }) });

  if (action === "other_role") {
    const titles = untried.slice(0, 2);
    return { action, diagnosis, titles, searches: titles.map(spec) };
  }

  if (action === "new_roles") {
    const titles = await suggestRoles(candidateId, clean([...profileRoles, ...triedTitles, input.current?.keywords]), 4);
    if (titles.length === 0) return { action: "none", diagnosis: `${diagnosis} (no new job titles that differ from the existing ones could be found in the resume)` };
    // Remembered on the candidate, so the next run starts with them and the problem does not come back.
    await Candidate.updateOne({ _id: candidateId }, { $addToSet: { preferredRoles: { $each: titles } } });
    return { action, diagnosis, titles, searches: titles.slice(0, 3).map(spec) };
  }

  return { action: "none", diagnosis };
}
