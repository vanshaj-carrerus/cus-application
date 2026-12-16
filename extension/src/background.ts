/**
 * CUS Assist, background service worker. It owns the connection to the portal (the pairing token), starts an
 * application when the portal asks, and keeps track of which tabs belong to which application. The page-side work
 * (watching, filling) is in content.ts. Nothing here drives a page from outside: it only opens ordinary tabs.
 */

import { LINKEDIN_STEPS } from "./linkedin";
import { APPLY_PORTALS, LINKEDIN_PAGE_SIZE, MAX_BOARD_ROWS, MAX_SEARCH_PAGES, PACE_MS, isPortalHost, type ApplyPlanData, type ApplyPortal, type BoardRow, type JobCard } from "./linkedin-shared";
import { jobUrl, searchUrl } from "./portals/urls";

interface Config {
  server: string;
  token: string;
}

interface Claim {
  applicationId: string;
  candidateId: string;
  attemptId: string;
  entryUrl: string;
  candidate: Record<string, unknown>;
  job: { title: string; company: string; description?: string };
  coverLetter?: string;
  quickCopy: Array<{ label: string; value: string }>;
  resumeFileName: string;
  operatorName: string;
}

interface Session {
  claim: Claim;
  tabs: number[];
  filled: boolean;
  /** The resume was attached once. Sites clear the file input after accepting it, so the page can't be asked. */
  resumeAttached?: boolean;
  submitted: boolean;
}

const getConfig = async (): Promise<Config | null> => ((await chrome.storage.local.get("config")).config as Config | undefined) ?? null;

async function loadSessions(): Promise<Record<string, Session>> {
  return ((await chrome.storage.session.get("sessions")).sessions as Record<string, Session> | undefined) ?? {};
}
const saveSessions = (sessions: Record<string, Session>) => chrome.storage.session.set({ sessions });

async function sessionForTab(tabId: number | undefined): Promise<{ id: string; session: Session } | null> {
  if (tabId === undefined) return null;
  const sessions = await loadSessions();
  const id = Object.keys(sessions).find((k) => sessions[k].tabs.includes(tabId));
  return id ? { id, session: sessions[id] } : null;
}

async function api<T>(config: Config, route: string, init: { body?: unknown; raw?: boolean } = {}): Promise<T> {
  const res = await fetch(`${config.server}${route}`, {
    method: init.body !== undefined ? "POST" : "GET",
    headers: { Authorization: `Bearer ${config.token}`, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail.error ?? `The portal answered ${res.status}`);
  }
  return (init.raw ? res : await res.json()) as T;
}

const originOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).origin : "";
  } catch {
    return "";
  }
};

async function sendEvent(config: Config, applicationId: string, claim: Claim, body: Record<string, unknown>) {
  await api(config, `/api/helper/applications/${applicationId}/events`, { body: { attemptId: claim.attemptId, ...body } }).catch(() => undefined);
}

async function startApplication(applicationId: string): Promise<{ ok: boolean; error?: string }> {
  const config = await getConfig();
  if (!config) return { ok: false, error: "The extension isn't connected yet. Click Connect extension in the portal." };

  const sessions = await loadSessions();
  const existing = sessions[applicationId];
  if (existing) {
    // Already open: bring that tab forward instead of claiming it again.
    for (const tabId of existing.tabs) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab) {
        await chrome.tabs.update(tabId, { active: true });
        if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
        return { ok: true };
      }
    }
    delete sessions[applicationId];
  }

  let claim: Claim;
  try {
    claim = await api<Claim>(config, `/api/helper/applications/${applicationId}/claim`, { body: {} });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not open this application" };
  }
  // Register the session before the tab exists so its content script finds it straight away.
  const tab = await chrome.tabs.create({ url: claim.entryUrl, active: true });
  sessions[applicationId] = { claim, tabs: tab.id !== undefined ? [tab.id] : [], filled: false, submitted: false };
  await saveSessions(sessions);
  return { ok: true };
}

/* ── Portal sync (LinkedIn): one tab visits each page in turn; content script reads it; results go to the portal ── */

interface LinkedInSync {
  candidateId?: string;
  tabId: number;
  idx: number;
  jobs: unknown[];
}

const getLinkedInSync = async () => ((await chrome.storage.session.get("liSync")).liSync as LinkedInSync | undefined) ?? null;
const setLinkedInSync = (s: LinkedInSync | null) => (s ? chrome.storage.session.set({ liSync: s }) : chrome.storage.session.remove("liSync"));
const syncPost = (config: Config, sync: { candidateId?: string }, body: Record<string, unknown>) =>
  api(config, "/api/helper/portals/sync", { body: { portal: "LINKEDIN", candidateId: sync.candidateId, ...body } });

async function startLinkedInSync(config: Config, candidateId: string | undefined): Promise<{ ok: boolean; error?: string }> {
  const running = await getLinkedInSync();
  if (running && (await chrome.tabs.get(running.tabId).catch(() => null))) {
    await chrome.tabs.update(running.tabId, { active: true });
    return { ok: true };
  }
  try {
    await syncPost(config, { candidateId }, { type: "start" });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not start the sync" };
  }
  const tab = await chrome.tabs.create({ url: LINKEDIN_STEPS[0].url, active: true });
  if (tab.id === undefined) return { ok: false, error: "Could not open LinkedIn" };
  await setLinkedInSync({ candidateId, tabId: tab.id, idx: 0, jobs: [] });
  return { ok: true };
}

async function endLinkedInSync(config: Config, sync: LinkedInSync, error?: string) {
  await setLinkedInSync(null);
  await syncPost(config, sync, error ? { type: "error", message: error } : { type: "done" }).catch(() => undefined);
  await chrome.tabs.remove(sync.tabId).catch(() => undefined);
}

async function handleLinkedIn(message: Record<string, unknown>, sender: chrome.runtime.MessageSender, config: Config): Promise<unknown> {
  const sync = await getLinkedInSync();
  if (!sync || sender.tab?.id !== sync.tabId) return null;

  if (message.type === "liTask") return { key: LINKEDIN_STEPS[sync.idx]?.key, idx: sync.idx };

  // liResult: ignore a duplicate from a page that loaded twice (redirects)
  if (message.idx !== sync.idx) return { ok: true };
  if (typeof message.error === "string") {
    await endLinkedInSync(config, sync, message.error);
    return { ok: true };
  }
  const step = LINKEDIN_STEPS[sync.idx];
  try {
    if (step.key === "profile" || step.key === "messages") {
      await syncPost(config, sync, { type: "section", section: step.key, data: message.data });
    } else {
      sync.jobs.push(...(Array.isArray(message.data) ? message.data : []));
      if (step.key === "jobs-applied") await syncPost(config, sync, { type: "section", section: "jobs", data: sync.jobs });
    }
  } catch (err) {
    // The server already recorded why (e.g. a different LinkedIn account is signed in).
    await setLinkedInSync(null);
    await chrome.tabs.remove(sync.tabId).catch(() => undefined);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  sync.idx += 1;
  if (sync.idx >= LINKEDIN_STEPS.length) {
    await endLinkedInSync(config, sync);
    return { ok: true };
  }
  await setLinkedInSync(sync);
  await syncPost(config, sync, { type: "progress", message: `Reading LinkedIn: ${LINKEDIN_STEPS[sync.idx].key.replace("-", " ")}…` }).catch(() => undefined);
  await chrome.tabs.update(sync.tabId, { url: LINKEDIN_STEPS[sync.idx].url });
  return { ok: true };
}

/* ── Auto-apply (LinkedIn): any number of runs at once. Each run has its own window and works one job at a time (Easy Apply
   there, or the company's own site) until it has sent its target or the list ends. Runs share nothing but the candidate:
   the server hands each job to one run only. ── */

interface LinkedInApply {
  id: string;
  /** Which portal this run works on (LinkedIn, Glassdoor...). */
  portal: ApplyPortal;
  candidateId?: string;
  tabId: number;
  plan: ApplyPlanData;
  searchIdx: number;
  /** The search the tab is on now (a looser one when the saved search found nothing), and the looser ones still to try. */
  active?: SearchSpec;
  fallbacks: SearchSpec[];
  /** Every search the run has looked at ("title|city|date step"), and whether any of them showed a job. */
  tried: string[];
  foundAny: boolean;
  /** "external": the job's Apply button led to the company's own site; its tabs do the work until they report. */
  stage: "search" | "job" | "external";
  /** Jobs found by searches that came up short; kept while a wider search adds to them. */
  pool?: JobCard[];
  queue: JobCard[];
  qi: number;
  applied: number;
  seen: string[];
  seq: number;
  /** Wait before the content script starts the job that was just opened. */
  delayMs: number;
  /** How the last job ended, and the application count at the last break (for the human pace). */
  lastOutcome?: string;
  breakAt?: number;
  /** For the supervisor: when the run began, when it last sent an application, when its current pause ends, and what reviews changed. */
  startedAt?: number;
  lastAppliedAt?: number;
  paceUntil?: number;
  lastReviewAt?: number;
  reviewLevel?: number;
  skipped?: number;
  failed?: number;
  /** Tabs opened by the job's Apply button (the company's site and anything it opens). */
  extTabs: number[];
  /** LinkedIn only: the page of search results the run is on (0 is the first), and the shortlist sidebar's rows. */
  page?: number;
  board?: BoardRow[];
  /** LinkedIn: the first results page's address as LinkedIn showed it (carries the place number); later pages are this address with a start offset. */
  searchHref?: string;
}

type SearchSpec = { keywords: string; location: string; dateLevel?: number; fallbacks?: SearchSpec[] };

const WATCHDOG = "liApplyWatchdog";
const STALL_MS = 5 * 60_000;
const RUN_KEY = "liApply:";
const aliveKey = (id: string) => `liApplyAlive:${id}`;
const pausedKey = (id: string) => `liApplyPaused:${id}`;

/** Every run lives under its own storage key, so runs never overwrite each other's state. */
async function getRuns(): Promise<LinkedInApply[]> {
  const all = await chrome.storage.session.get(null);
  return Object.entries(all)
    .filter(([key]) => key.startsWith(RUN_KEY))
    .map(([, value]) => value as LinkedInApply);
}
const saveRun = (run: LinkedInApply) => chrome.storage.session.set({ [`${RUN_KEY}${run.id}`]: run });
const dropRun = (run: LinkedInApply) => chrome.storage.session.remove([`${RUN_KEY}${run.id}`, aliveKey(run.id), pausedKey(run.id)]);
const touchApply = (run: LinkedInApply) => chrome.storage.session.set({ [aliveKey(run.id)]: Date.now() });
const applyPost = <T = unknown>(config: Config, run: { candidateId?: string; portal: ApplyPortal }, body: Record<string, unknown>) =>
  api<T>(config, "/api/helper/portals/apply", { body: { portal: run.portal, candidateId: run.candidateId, ...body } });

/** The run a tab belongs to: its own tab, a tab its Apply button opened, or one of those tabs' popups. */
async function runForTab(tabId: number, openerTabId: number | undefined): Promise<LinkedInApply | null> {
  const runs = await getRuns();
  return (
    runs.find((r) => r.tabId === tabId || r.extTabs.includes(tabId)) ??
    runs.find((r) => r.stage === "external" && openerTabId !== undefined && (r.tabId === openerTabId || r.extTabs.includes(openerTabId))) ??
    null
  );
}

async function startLinkedInApply(config: Config, candidateId: string | undefined, portal: ApplyPortal): Promise<{ ok: boolean; error?: string }> {
  let plan: ApplyPlanData;
  try {
    plan = await applyPost<ApplyPlanData>(config, { candidateId, portal }, { action: "plan" });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not start" };
  }
  // Unfinished applications first (their questions may have been answered since); the search starts when they are done.
  const retry = plan.retryJobs ?? [];
  const first = (await getRuns()).length === 0;
  // A window of its own per run: a tab hidden behind others is slowed down by the browser, a window is not.
  const win = await chrome.windows.create({ url: retry.length ? jobUrl(portal, retry[0]) : searchUrl(portal, { ...plan.searches[0], remoteOnly: plan.remoteOnly, experience: plan.candidate.yearsOfExperience }), focused: first });
  const tabId = win?.tabs?.[0]?.id;
  if (tabId === undefined) return { ok: false, error: "Could not open LinkedIn" };

  const run: LinkedInApply = {
    id: crypto.randomUUID(),
    portal,
    candidateId,
    tabId,
    plan,
    searchIdx: retry.length ? -1 : 0,
    active: retry.length ? undefined : plan.searches[0],
    fallbacks: retry.length ? [] : [...(plan.searches[0]?.fallbacks ?? [])],
    tried: [],
    foundAny: false,
    stage: retry.length ? "job" : "search",
    queue: retry,
    qi: 0,
    applied: 0,
    seen: retry.map((j) => j.id),
    seq: 1,
    startedAt: Date.now(),
    paceUntil: Date.now() + PACE_MS.first * 2,
    delayMs: PACE_MS.first,
    extTabs: [],
  };
  await saveRun(run);
  await touchApply(run);
  await chrome.alarms.create(WATCHDOG, { periodInMinutes: 1 });
  return { ok: true };
}

async function closeExtTabs(run: LinkedInApply) {
  for (const id of run.extTabs) if (id !== run.tabId) await chrome.tabs.remove(id).catch(() => undefined);
  run.extTabs = [];
}

/**
 * "Already checked" and "already emailed" marks. Unlike the step list these are kept (in the extension's own storage, which survives
 * closed tabs and restarts) so a job that was checked or emailed is recognised when it comes up again. Each mark is forgotten after 30 days.
 */
const MARKS_KEY = "cusMarks";
const MARK_TTL_MS = 30 * 24 * 60 * 60_000;
const MARKS_MAX = 5_000;
type Marks = Record<string, { v: string; t: number }>;

async function loadMarks(): Promise<Marks> {
  const stored = ((await chrome.storage.local.get(MARKS_KEY))[MARKS_KEY] ?? {}) as Marks;
  const fresh = Object.fromEntries(Object.entries(stored).filter(([, m]) => typeof m?.t === "number" && Date.now() - m.t < MARK_TTL_MS));
  if (Object.keys(fresh).length !== Object.keys(stored).length) await chrome.storage.local.set({ [MARKS_KEY]: fresh });
  return fresh;
}

async function handleMark(message: Record<string, unknown>): Promise<{ value: string | null }> {
  const key = String(message.key ?? "");
  if (!key) return { value: null };
  const marks = await loadMarks();
  if (message.op === "get") return { value: marks[key]?.v ?? null };
  if (message.op === "set") {
    marks[key] = { v: String(message.value ?? "").slice(0, 200), t: Date.now() };
    // A cap, so the store can never grow without end: the oldest marks go first.
    const entries = Object.entries(marks);
    const kept = entries.length > MARKS_MAX ? Object.fromEntries(entries.sort((a, b) => b[1].t - a[1].t).slice(0, MARKS_MAX)) : marks;
    await chrome.storage.local.set({ [MARKS_KEY]: kept });
  } else if (message.op === "remove") {
    delete marks[key];
    await chrome.storage.local.set({ [MARKS_KEY]: marks });
  }
  return { value: null };
}
void loadMarks().catch(() => undefined); // old marks are dropped each time the worker starts, too

async function endLinkedInApply(config: Config, run: LinkedInApply, state: "DONE" | "STOPPED" | "FAILED", message: string) {
  // The run is over: every tab it used is told to erase what it kept (the step list and the rest). Closed tabs lose it by closing.
  for (const id of [run.tabId, ...run.extTabs]) await chrome.tabs.sendMessage(id, { type: "cusRunEnded", state }).catch(() => undefined);
  await dropRun(run);
  if ((await getRuns()).length === 0) await chrome.alarms.clear(WATCHDOG);
  await applyPost(config, run, { action: "finish", state, message }).catch(() => undefined);
  await closeExtTabs(run);
  // A failed run leaves its window open: the status box on it says what went wrong.
  if (state !== "FAILED") await chrome.tabs.remove(run.tabId).catch(() => undefined);
}

/** Moves on to the next job, the next search, or the end. */
const FALLBACK_PAUSE_MS = 15_000;
/** A search with fewer new jobs than this is widened (older jobs first, a month at most) before the run starts applying. */
const MIN_NEW_JOBS = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DATE_STEPS = ["recent", "older", "much older", "any date"];

/** What the portal card shows when every search came back empty: the filters that were tried. */
function noJobsMessage(run: LinkedInApply): string {
  const parts = run.tried.map((t) => t.split("|"));
  const uniq = (list: string[]) => [...new Set(list)].filter(Boolean).join(", ");
  const level = Math.max(0, ...parts.map((p) => Number(p[2]) || 0));
  return `No jobs found. Filters tried: titles ${uniq(parts.map((p) => p[0])) || "none"}; locations ${uniq(parts.map((p) => p[1] || "anywhere"))}; posted ${level ? `from recent up to ${DATE_STEPS[Math.min(level, 3)]}` : "recently"}. Change the keywords or locations in the profile and Start again.`;
}

/** The wait before the next job: uneven by design, shorter after a skipped job, and a few minutes' break after every few applications. */
function humanDelay(run: LinkedInApply): number {
  // Naukri's own apply is one click and the site is not as strict about pace as LinkedIn: its waits are shorter.
  const speed = run.portal === "NAUKRI" ? 0.4 : 1;
  const jitter = (base: number) => Math.round(base * speed * (0.7 + Math.random() * 0.8));
  if (run.applied === 0 && run.qi === 0 && !run.lastOutcome) return jitter(PACE_MS.first);
  if (run.applied > 0 && run.applied % PACE_MS.breakEvery === 0 && run.breakAt !== run.applied) {
    run.breakAt = run.applied;
    return Math.round((PACE_MS.breakMin + Math.random() * (PACE_MS.breakMax - PACE_MS.breakMin)) * (speed < 1 ? 0.5 : 1));
  }
  return jitter(run.lastOutcome === "SKIPPED" ? PACE_MS.afterSkip : PACE_MS.gap);
}

/** Starts the search at `index` of the run's search list: the tab goes there and the job in hand (if any) is dropped. */
async function beginSearchAt(config: Config, run: LinkedInApply, index: number, message: string) {
  run.seq += 1; // results of the job or search that was in progress are now ignored
  await closeExtTabs(run);
  run.searchIdx = index;
  run.stage = "search";
  run.queue = [];
  run.qi = 0;
  run.page = 0;
  run.pool = undefined;
  run.active = run.plan.searches[index];
  run.fallbacks = [...(run.active?.fallbacks ?? [])];
  run.paceUntil = Date.now() + PACE_MS.first * 2;
  await saveRun(run);
  await applyPost(config, run, { action: "progress", state: "RUNNING", message }).catch(() => undefined);
  await chrome.tabs.update(run.tabId, { url: searchUrl(run.portal, { ...run.plan.searches[index], remoteOnly: run.plan.remoteOnly, experience: run.plan.candidate.yearsOfExperience }) });
}

/** No application for this long (deliberate pauses not counted) means the run needs a different search. */
const STALL_REVIEW_MS = 3 * 60_000;
const MAX_REVIEW_CHANGES = 6;

/**
 * The run's supervisor. Called every 50 steps with what the run has been doing. While applications are going through nothing is done (and
 * nothing is asked of the AI). When none has gone through for three minutes the AI reads the steps, says why, and picks a change to the
 * search: older jobs, another of the candidate's job titles, or new titles worked out from the resume (also saved on the candidate's profile).
 */
async function superviseRun(config: Config, run: LinkedInApply, steps: string[]): Promise<{ note: string }> {
  const now = Date.now();
  const since = Math.max(run.lastAppliedAt ?? 0, run.startedAt ?? now, run.paceUntil ?? 0);
  const idleMs = now - since;
  const done = `${run.applied} applied, ${run.skipped ?? 0} skipped, ${run.failed ?? 0} not finished`;
  if (idleMs < STALL_REVIEW_MS) return { note: `going well (${done}${run.lastAppliedAt ? `, last application ${Math.round((now - run.lastAppliedAt) / 60_000)} min ago` : ""})` };
  if (now - (run.lastReviewAt ?? 0) < 90_000) return { note: `no applications for ${Math.round(idleMs / 60_000)} min, already reviewed a moment ago` };
  // A long application on an employer's site is not a stall.
  if (run.stage === "external" && idleMs < 8 * 60_000) return { note: `an application on the employer's site is in progress (${done})` };
  if ((run.reviewLevel ?? 0) >= MAX_REVIEW_CHANGES) return { note: `no applications for ${Math.round(idleMs / 60_000)} min; the search has already been changed ${MAX_REVIEW_CHANGES} times, so it is left as it is (${done})` };

  run.lastReviewAt = now;
  await saveRun(run);
  const reply = await applyPost<{ outcome?: { action: string; diagnosis: string; dateLevel?: number; titles?: string[]; searches?: Array<SearchSpec & { fallbacks?: SearchSpec[] }> }; error?: string }>(config, run, {
    action: "review",
    input: { steps, stats: { applied: run.applied, skipped: run.skipped ?? 0, failed: run.failed ?? 0, idleSeconds: Math.round(idleMs / 1000) }, current: run.active, tried: run.tried, level: run.reviewLevel ?? 0, portal: run.portal },
  }).catch((err) => ({ error: err instanceof Error ? err.message : "review failed" }) as { outcome?: undefined; error: string });
  const outcome = reply.outcome;
  if (!outcome) return { note: `no applications for ${Math.round(idleMs / 60_000)} min; the AI could not be reached (${String(reply.error ?? "").slice(0, 60)})` };

  const searches: Array<SearchSpec & { fallbacks?: SearchSpec[] }> = [...(outcome.searches ?? [])];
  if (outcome.action === "widen_dates" && run.active && outcome.dateLevel !== undefined) searches.push({ ...run.active, dateLevel: outcome.dateLevel, fallbacks: [] });
  if (outcome.action === "none" || searches.length === 0) return { note: `${outcome.diagnosis}. Leaving the search as it is` };

  // The new searches go next in the run's list; the run moves to the first of them now.
  run.plan.searches.splice(run.searchIdx + 1, 0, ...searches);
  run.reviewLevel = (run.reviewLevel ?? 0) + 1;
  const what =
    outcome.action === "widen_dates"
      ? `looking further back (${outcome.dateLevel === 1 ? "two weeks" : "a month"})`
      : outcome.action === "other_role"
        ? `trying other job titles from the profile: ${(outcome.titles ?? []).join(", ")}`
        : `new job titles worked out from the resume (also added to the candidate's profile): ${(outcome.titles ?? []).join(", ")}`;
  await beginSearchAt(config, run, run.searchIdx + 1, `No applications for ${Math.round(idleMs / 60_000)} minutes: ${outcome.diagnosis} Now ${what}`.slice(0, 280));
  return { note: `${outcome.diagnosis}. Now ${what}` };
}

type Verdict = { id: string; apply: boolean; score: number; reason: string };

/**
 * LinkedIn: sends every card of the results page to the AI, which judges each against the candidate's saved profile. The verdicts become
 * rows of the shortlist sidebar; the jobs it chose (best score first) are returned as the queue. If the AI cannot be reached every job
 * is kept, since the full resume check on each job's page still decides before anything is sent.
 */
async function shortlistPage(config: Config, run: LinkedInApply, jobs: JobCard[]): Promise<JobCard[]> {
  if (jobs.length === 0) return [];
  const cards = jobs.map((j) => ({ id: j.id, title: j.title, company: j.company, location: j.location, card: j.card, easy: j.easy }));
  const reply = await applyPost<{ verdicts?: Verdict[]; error?: string }>(config, run, { action: "triage", cards }).catch((err) => ({ error: err instanceof Error ? err.message : "triage failed" }) as { verdicts?: undefined; error: string });
  const verdicts = new Map((reply.verdicts ?? []).map((v) => [v.id, v]));
  const keep = (j: JobCard) => !reply.verdicts || (verdicts.get(j.id)?.apply ?? true);
  const rows: BoardRow[] = jobs.map((j) => {
    const v = verdicts.get(j.id);
    return { id: j.id, title: j.title, company: j.company, location: j.location, verdict: keep(j) ? "SELECTED" : "REJECTED", score: v?.score, reason: v?.reason ?? (reply.verdicts ? undefined : "The AI could not be reached; kept for the full check"), status: "WAITING" };
  });
  const ids = new Set(rows.map((r) => r.id));
  run.board = [...(run.board ?? []).filter((r) => !ids.has(r.id)), ...rows].slice(-MAX_BOARD_ROWS);
  const chosen = jobs.filter(keep).sort((a, b) => (verdicts.get(b.id)?.score ?? 0) - (verdicts.get(a.id)?.score ?? 0));
  await applyPost(config, run, { action: "progress", state: "RUNNING", message: `Shortlisted ${chosen.length} of ${jobs.length} jobs on page ${(run.page ?? 0) + 1}${reply.verdicts ? "" : " (the AI could not be reached, so all were kept)"}` }).catch(() => undefined);
  return chosen;
}

async function advanceLinkedInApply(config: Config, run: LinkedInApply) {
  run.seq += 1;
  await closeExtTabs(run);
  await touchApply(run);
  await chrome.storage.session.set({ [pausedKey(run.id)]: false });

  // Jobs another run already has are left to it.
  while (run.qi < run.queue.length) {
    const free = await applyPost<{ ok: boolean }>(config, run, { action: "claim", job: run.queue[run.qi] }).then((r) => r.ok).catch(() => true);
    if (free) break;
    run.seen.push(run.queue[run.qi].id);
    run.qi += 1;
  }
  // LinkedIn: the shortlist of this page is done (or empty), so the run goes on to the next page of the same search.
  if (run.portal === "LINKEDIN" && run.searchIdx >= 0 && run.qi >= run.queue.length && (run.page ?? 0) + 1 < MAX_SEARCH_PAGES) return nextSearchPage(config, run);

  if (run.qi < run.queue.length) {
    run.stage = "job";
    markBoard(run, run.queue[run.qi].id, "APPLYING");
    run.delayMs = humanDelay(run);
    run.paceUntil = Date.now() + run.delayMs + 15_000; // the deliberate wait is not a stall
    await saveRun(run);
    await applyPost(config, run, { action: "progress", state: "RUNNING", message: `Applying (${run.applied} sent so far): ${run.queue[run.qi].title}` }).catch(() => undefined);
    await chrome.tabs.update(run.tabId, { url: jobUrl(run.portal, run.queue[run.qi]) });
    return;
  }
  run.searchIdx += 1;
  if (run.searchIdx >= run.plan.searches.length) {
    await endLinkedInApply(config, run, "DONE", run.applied ? `Finished. ${run.applied} application(s) sent.` : run.foundAny ? "Finished. No new matching jobs were found." : noJobsMessage(run));
    return;
  }
  run.stage = "search";
  run.queue = [];
  run.qi = 0;
  run.page = 0;
  run.active = run.plan.searches[run.searchIdx];
  run.fallbacks = [...(run.active?.fallbacks ?? [])];
  await saveRun(run);
  await chrome.tabs.update(run.tabId, { url: searchUrl(run.portal, { ...run.plan.searches[run.searchIdx], remoteOnly: run.plan.remoteOnly, experience: run.plan.candidate.yearsOfExperience }) });
}

/** The shortlist sidebar's data: one row per job the AI looked at, kept across page loads in the run. */
function markBoard(run: LinkedInApply, id: string, status: BoardRow["status"]) {
  const row = run.board?.find((r) => r.id === id);
  if (row) row.status = status;
}

/**
 * LinkedIn: the shortlist of one results page is finished; the same search (the profile's title, place and date filter) is
 * opened at its next page, whose jobs are shortlisted in turn.
 */
async function nextSearchPage(config: Config, run: LinkedInApply) {
  run.seq += 1;
  await closeExtTabs(run);
  await touchApply(run);
  await chrome.storage.session.set({ [pausedKey(run.id)]: false });
  run.page = (run.page ?? 0) + 1;
  run.stage = "search";
  run.queue = [];
  run.qi = 0;
  run.pool = undefined;
  run.fallbacks = [];
  run.paceUntil = Date.now() + 60_000; // the page loading is not a stall
  await saveRun(run);
  await applyPost(config, run, { action: "progress", state: "RUNNING", message: `Shortlist done; opening page ${run.page + 1} of the search (${run.applied} sent so far)` }).catch(() => undefined);
  const active = run.active ?? run.plan.searches[Math.max(run.searchIdx, 0)];
  // Prefer the page's own address (it has the place number LinkedIn needs); a bare city name in the address is ignored by LinkedIn and gives all-India results.
  let next = `${searchUrl(run.portal, { ...active, remoteOnly: run.plan.remoteOnly, experience: run.plan.candidate.yearsOfExperience })}`;
  try {
    if (run.searchHref && /linkedin\.com\/jobs\/search/.test(run.searchHref)) {
      const u = new URL(run.searchHref);
      u.searchParams.delete("currentJobId");
      u.searchParams.set("start", String(run.page * LINKEDIN_PAGE_SIZE));
      next = u.href;
    } else next += `&start=${run.page * LINKEDIN_PAGE_SIZE}`;
  } catch {
    next += `&start=${run.page * LINKEDIN_PAGE_SIZE}`;
  }
  await chrome.tabs.update(run.tabId, { url: next });
}

/** Records how the current job ended, then goes on to the next one (or stops, if asked to, at the run's target, or at today's cap). */
/**
 * A picture of what the tab shows right after an application went through (the site's "application received" page), as
 * base64 JPEG. Capturing needs the tab to be the visible one in its window. Proof is nice to have: any failure returns nothing
 * and the application still counts.
 */
async function captureProof(tabId: number): Promise<string | undefined> {
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tabId, { active: true });
    await sleep(900); // let the page paint after coming to the front
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 60 });
    return dataUrl.replace(/^data:image\/jpeg;base64,/, "");
  } catch {
    return undefined;
  }
}

async function completeJob(config: Config, run: LinkedInApply, outcome: string, reason?: string, company?: string, pageUrl?: string, screenshot?: string) {
  const job = { ...run.queue[run.qi], company: company || run.queue[run.qi].company };
  let verdict = { stop: false, remaining: 1 };
  try {
    verdict = await applyPost<{ stop: boolean; remaining: number }>(config, run, { action: "result", job, outcome, reason, pageUrl, screenshot });
  } catch (err) {
    await endLinkedInApply(config, run, "FAILED", err instanceof Error ? err.message : "Could not record the result");
    return;
  }
  if (outcome === "APPLIED") {
    run.applied += 1;
    run.lastAppliedAt = Date.now();
  } else if (outcome === "SKIPPED") run.skipped = (run.skipped ?? 0) + 1;
  else run.failed = (run.failed ?? 0) + 1;
  run.lastOutcome = outcome;
  markBoard(run, job.id, outcome === "APPLIED" || outcome === "SKIPPED" || outcome === "NEEDS_HUMAN" ? outcome : "FAILED");
  if (verdict.stop) return endLinkedInApply(config, run, "STOPPED", `Stopped. ${run.applied} application(s) sent.`);
  if (verdict.remaining <= 0) return endLinkedInApply(config, run, "DONE", `Today's limit reached. ${run.applied} application(s) sent.`);
  if (run.applied >= (run.plan.runTarget ?? 10)) return endLinkedInApply(config, run, "DONE", `Finished: ${run.applied} application(s) sent.`);
  run.seen.push(job.id);
  run.qi += 1;
  await advanceLinkedInApply(config, run);
}

/** The job title from the candidate's auto-apply profile (the keyword of the search this run is on). */
const desiredTitleOf = (run: LinkedInApply) => run.active?.keywords ?? run.plan.searches[Math.max(run.searchIdx, 0)]?.keywords ?? run.plan.searches[0]?.keywords;

async function handleLinkedInApply(message: Record<string, unknown>, sender: chrome.runtime.MessageSender, config: Config): Promise<unknown> {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return null;
  const run = await runForTab(tabId, sender.tab?.openerTabId);
  if (!run) return null;
  if (tabId !== run.tabId && !run.extTabs.includes(tabId)) {
    run.extTabs.push(tabId);
    await saveRun(run);
  }
  await touchApply(run);

  switch (message.type) {
    case "liApplyTask":
      // `own`: the run's own job tab (it waits); any other tab was opened by the Apply button and has to carry on.
      // Google's account chooser (a window "Continue with Google" opened, or this tab sent there): the chooser script picks the candidate's account.
      // Whatever the run is doing is left as it is; the page returns to the portal when Google is done.
      const hereHost = (() => {
        try {
          return new URL(sender.tab?.url ?? "").hostname;
        } catch {
          return "";
        }
      })();
      if (hereHost === "accounts.google.com" && run.stage !== "external") {
        return { kind: "external", seq: run.seq, job: run.queue[run.qi] ?? { id: "sign-in", title: "Sign in" }, candidate: run.plan.candidate, own: false, desiredTitle: desiredTitleOf(run) };
      }
      // The run's own tab was taken off the portal onto an employer's site (a link the AI or the page followed in this tab): that page is the application now.
      if (run.stage === "job" && tabId === run.tabId && sender.tab?.url && /^https?:/i.test(sender.tab.url) && !isPortalHost(new URL(sender.tab.url).hostname)) {
        run.stage = "external";
        run.seq += 1;
        await saveRun(run);
        return { kind: "external", seq: run.seq, job: run.queue[run.qi], candidate: run.plan.candidate, own: false, desiredTitle: desiredTitleOf(run) };
      }
      if (run.stage === "external") return { kind: "external", seq: run.seq, job: run.queue[run.qi], candidate: run.plan.candidate, own: tabId === run.tabId, desiredTitle: desiredTitleOf(run) };
      if (tabId !== run.tabId) return null;
      if (run.stage === "search") return { board: run.portal === "LINKEDIN" ? run.board : undefined, kind: "search", seq: run.seq, search: run.active ?? run.plan.searches[Math.max(run.searchIdx, 0)] ?? run.plan.searches[0], remoteOnly: !!run.plan.remoteOnly, candidate: run.plan.candidate };
      return { board: run.portal === "LINKEDIN" ? run.board : undefined, kind: "job", seq: run.seq, job: run.queue[run.qi], candidate: run.plan.candidate, delayMs: run.delayMs, desiredTitle: desiredTitleOf(run) };

    case "liGetCode": {
      // A site sent the candidate a sign-in code or link. It is read from the candidate's own Gmail, already signed in in this browser.
      const win = await chrome.tabs.get(tabId).then((t) => t.windowId).catch(() => undefined);
      const mail = await chrome.tabs.create({ url: "https://mail.google.com/mail/u/0/#inbox", active: false, windowId: win });
      try {
        for (let i = 0; i < 20 && mail.id !== undefined; i++) {
          await new Promise((r) => setTimeout(r, 1_500));
          const reply = await chrome.tabs.sendMessage(mail.id, { type: "gmailReadCode", email: message.email, host: message.host, sinceMs: message.sinceMs }).catch(() => undefined);
          if (reply) return reply;
        }
        return { error: "Gmail did not open (is the candidate signed in to Gmail in this browser?)" };
      } finally {
        if (mail.id !== undefined) await chrome.tabs.remove(mail.id).catch(() => undefined);
      }
    }

    case "liReview":
      return superviseRun(config, run, Array.isArray(message.steps) ? (message.steps as unknown[]).map((s) => String(s).slice(0, 200)).slice(-50) : []);

    case "liSendEmail": {
      // An application that is sent by email: Gmail's compose window is opened in a tab (for the candidate's own account, whichever of the
      // browser's signed-in accounts that is), filled in, the resume attached and sent by gmail-sender.ts. Nothing is sent from another account.
      const win = await chrome.tabs.get(tabId).then((t) => t.windowId).catch(() => undefined);
      const wanted = String(run.plan.candidate.email ?? "").trim().toLowerCase();
      if (!wanted) return { ok: false, error: "The candidate has no email address on file" };
      const enc = encodeURIComponent;
      let last = "Gmail did not open (is the candidate signed in to Gmail in this browser?)";
      for (let account = 0; account < 4; account++) {
        const url = `https://mail.google.com/mail/u/${account}/?view=cm&fs=1&tf=1&to=${enc(String(message.to))}&su=${enc(String(message.subject))}&body=${enc(String(message.body))}`;
        const mail = await chrome.tabs.create({ url, active: true, windowId: win });
        let reply: { ok?: boolean; maybeSent?: boolean; wrongAccount?: boolean; error?: string } | undefined;
        try {
          for (let i = 0; i < (account === 0 ? 40 : 20) && mail.id !== undefined; i++) {
            await sleep(1_500);
            const here = await chrome.tabs.get(mail.id).catch(() => null);
            // Not Gmail's compose page (a sign-in or account chooser page): this account number is not signed in.
            if (here?.url && !/^https:\/\/mail\.google\.com\/mail\//.test(here.url) && i > 2) break;
            reply = await chrome.tabs.sendMessage(mail.id, { type: "gmailSendMail", candidateEmail: wanted, to: message.to, subject: message.subject, body: message.body, resume: message.resume }).catch(() => undefined);
            if (reply) break;
          }
          if (!reply) continue;
          if (reply.wrongAccount) {
            last = reply.error ?? last;
            continue;
          }
          if (reply.ok) await sleep(2_500); // let Gmail finish handing the message over before the tab goes
          return reply;
        } finally {
          if (mail.id !== undefined) await chrome.tabs.remove(mail.id).catch(() => undefined);
          await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
        }
      }
      return { ok: false, error: last.includes("not the candidate") ? `${last}. Sign in to the candidate's Gmail in this browser.` : last };
    }

    case "liApplyProgress":
      await chrome.storage.session.set({ [pausedKey(run.id)]: message.state === "PAUSED" });
      await applyPost(config, run, { action: "progress", state: message.state, message: message.message }).catch(() => undefined);
      return { ok: true };

    case "liApplyResume":
      return applyPost(config, run, { action: "resume" }).catch(() => ({ resume: null }));

    case "liApplyAnswers":
      return applyPost(config, run, { action: "answers", job: message.job, request: message.request }).catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));

    case "liApplyExternal": {
      // The job has no Easy Apply: its Apply button is about to open the company's site. Announced before the click so the new tab is recognised.
      run.stage = "external";
      run.seq += 1;
      if (typeof message.company === "string" && message.company && !run.queue[run.qi].company) run.queue[run.qi].company = message.company;
      if (typeof message.url === "string" && /^https?:/i.test(message.url)) {
        const tab = await chrome.tabs.create({ url: message.url, active: true, openerTabId: run.tabId, windowId: (await chrome.tabs.get(run.tabId).catch(() => null))?.windowId });
        if (tab.id !== undefined) run.extTabs.push(tab.id);
      }
      await saveRun(run);
      return { ok: true, seq: run.seq };
    }

    case "liApplyExtCount":
      return { count: run.extTabs.length };

    case "liApplyOpen": {
      // An address the portal's page tried to open in a new window (a pop-up the browser would have blocked): opened here instead.
      if (typeof message.url === "string" && /^https?:/i.test(message.url)) {
        const tab = await chrome.tabs.create({ url: message.url, active: true, openerTabId: run.tabId, windowId: (await chrome.tabs.get(run.tabId).catch(() => null))?.windowId });
        if (tab.id !== undefined) {
          run.extTabs.push(tab.id);
          await saveRun(run);
        }
      }
      return { ok: true };
    }

    case "liApplyResult": {
      if (message.seq !== run.seq) return { ok: true }; // a duplicate, or from a page that is no longer current
      if (typeof message.error === "string") {
        await endLinkedInApply(config, run, "FAILED", message.error);
        return { ok: true };
      }

      if (message.kind === "search") {
        const exclude = run.plan.excludeKeywords.map((k) => k.toLowerCase()).filter(Boolean);
        const done = new Set([...run.plan.appliedIds, ...run.seen]);
        const fresh = (Array.isArray(message.jobs) ? (message.jobs as JobCard[]) : []).filter((j) => !done.has(j.id) && !j.applied && !exclude.some((k) => j.title.toLowerCase().includes(k)));
        const linkedIn = run.portal === "LINKEDIN" && run.searchIdx >= 0;
        // The address of the results page as LinkedIn settled it (with the candidate's place number), so the next page keeps the same place.
        if (linkedIn && sender.tab?.url && (run.page ?? 0) === 0) run.searchHref = sender.tab.url;
        // Jobs from earlier, shorter searches of this round stay in the pool while a wider search adds more.
        const jobs = [...(run.pool ?? []), ...fresh].filter((j, i, all) => all.findIndex((o) => o.id === j.id) === i);
        // The long applications (on the company's own site) come first; Easy Apply ones after.
        jobs.sort((a, b) => Number(!!a.easy) - Number(!!b.easy));
        run.tried.push(`${run.active?.keywords ?? ""}|${run.active?.location ?? ""}|${run.active?.dateLevel ?? 0}`);
        if (Array.isArray(message.jobs) && message.jobs.length > 0) run.foundAny = true;
        // Nothing new here: loosen the search (city, then other titles, then the date filter, never a part marked "must") and read again.
        // Too few new jobs (not only none) is reason to widen: the next step is older jobs, then other places and titles.
        let next = jobs.length < MIN_NEW_JOBS && (!linkedIn || (run.page ?? 0) === 0) ? run.fallbacks.shift() : undefined;
        // A step that lands on the very same page (a portal with fewer date choices) is skipped.
        while (next && run.active && searchUrl(run.portal, { ...next, remoteOnly: run.plan.remoteOnly, experience: run.plan.candidate.yearsOfExperience }) === searchUrl(run.portal, { ...run.active, remoteOnly: run.plan.remoteOnly, experience: run.plan.candidate.yearsOfExperience })) next = run.fallbacks.shift();
        if (next) {
          run.active = next;
          run.pool = jobs;
          run.seq += 1;
          await saveRun(run);
          await applyPost(config, run, { action: "progress", state: "RUNNING", message: `Nothing found, trying "${next.keywords}"${next.location ? ` in ${next.location}` : " anywhere"}${next.dateLevel ? ", older jobs" : ""}` }).catch(() => undefined);
          await sleep(FALLBACK_PAUSE_MS); // not too fast: a pause so the portal is not hit with searches one after another
          await chrome.tabs.update(run.tabId, { url: searchUrl(run.portal, { ...next, remoteOnly: run.plan.remoteOnly, experience: run.plan.candidate.yearsOfExperience }) });
          return { ok: true };
        }
        let queue = jobs;
        if (linkedIn) {
          // LinkedIn: the AI shortlists the whole page against the candidate's saved profile; only the chosen jobs are opened.
          if (!Array.isArray(message.jobs) || message.jobs.length === 0) run.page = MAX_SEARCH_PAGES; // the results ran out
          queue = await shortlistPage(config, run, jobs);
        }
        run.seen.push(...jobs.map((j) => j.id));
        run.pool = undefined;
        run.queue = queue;
        run.qi = 0;
        await advanceLinkedInApply(config, run);
        return { ok: true };
      }

      const proof = message.outcome === "APPLIED" ? await captureProof(tabId) : undefined;
      await completeJob(config, run, String(message.outcome), typeof message.reason === "string" ? message.reason : undefined, typeof message.company === "string" ? message.company : undefined, typeof message.pageUrl === "string" ? message.pageUrl : undefined, proof);
      return { ok: true };
    }
  }
  return null;
}

/** No sign of life from a run for five minutes (and nobody being waited for): give up on its job and move on, so one page can never freeze a run. */
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== WATCHDOG) return;
  const runs = await getRuns();
  const config = await getConfig();
  if (runs.length === 0 || !config) return void chrome.alarms.clear(WATCHDOG);
  for (const run of runs) {
    const state = await chrome.storage.session.get([aliveKey(run.id), pausedKey(run.id)]);
    if (state[pausedKey(run.id)] || Date.now() - ((state[aliveKey(run.id)] as number | undefined) ?? 0) < STALL_MS) continue;
    if (run.stage === "search") await endLinkedInApply(config, run, "FAILED", "The search page did not load. Check that the portal is signed in.");
    else await completeJob(config, run, "FAILED", "Stalled: no progress for 5 minutes");
  }
});

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

async function handle(message: Record<string, unknown>, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const config = await getConfig();
  const senderOrigin = originOf(sender.tab?.url ?? sender.url);

  switch (message.type) {
    case "ping":
      return { paired: !!config && config.server === senderOrigin };

    case "pair": {
      // The server is always the page's own origin (never something the page claims), and the page already asked the
      // person to confirm. A forged page can therefore only ever pair the extension with itself.
      const host = senderOrigin ? new URL(senderOrigin) : null;
      const secure = host && (host.protocol === "https:" || host.hostname === "localhost" || host.hostname === "127.0.0.1");
      if (typeof message.token !== "string" || !secure) return { ok: false };
      await chrome.storage.local.set({ config: { server: senderOrigin, token: message.token } satisfies Config });
      return { ok: true };
    }

    case "apply": {
      if (!config || config.server !== senderOrigin) return { ok: false, error: "This page isn't the portal this extension is connected to." };
      if (typeof message.applicationId !== "string") return { ok: false, error: "Bad request" };
      return startApplication(message.applicationId);
    }

    case "portalSync": {
      if (!config || config.server !== senderOrigin) return { ok: false, error: "This page isn't the portal this extension is connected to." };
      if (message.portal !== "LINKEDIN") return { ok: false, error: "This portal can't be synced yet." };
      return startLinkedInSync(config, typeof message.candidateId === "string" ? message.candidateId : undefined);
    }

    case "portalApply": {
      if (!config || config.server !== senderOrigin) return { ok: false, error: "This page isn't the portal this extension is connected to." };
      const portal = APPLY_PORTALS.find((p) => p === message.portal);
      if (!portal) return { ok: false, error: "Auto-apply isn't available for this portal yet." };
      return startLinkedInApply(config, typeof message.candidateId === "string" ? message.candidateId : undefined, portal);
    }

    case "liTask":
    case "liResult":
      return config ? handleLinkedIn(message, sender, config) : null;

    case "liMark":
      return handleMark(message);

    case "liApplyActive":
      // Is this tab part of a run that is going? (A page that is not has nothing to keep from an earlier run.)
      return { active: sender.tab?.id !== undefined && !!(await runForTab(sender.tab.id, sender.tab.openerTabId)) };

    case "liGetCode":
    case "liReview":
    case "liSendEmail":
    case "liApplyTask":
    case "liApplyResult":
    case "liApplyProgress":
    case "liApplyAnswers":
    case "liApplyResume":
    case "liApplyExternal":
    case "liApplyExtCount":
    case "liApplyOpen":
      return config ? handleLinkedInApply(message, sender, config) : null;

    case "disconnect":
      await chrome.storage.local.remove("config");
      return { ok: true };
  }

  // Everything below belongs to a tab that is part of an application.
  const found = await sessionForTab(sender.tab?.id);
  if (!found || !config) return null;
  const { id, session } = found;
  const tabId = sender.tab!.id!;

  switch (message.type) {
    case "session":
      return { applicationId: id, candidate: session.claim.candidate, job: session.claim.job, coverLetter: session.claim.coverLetter, quickCopy: session.claim.quickCopy, filled: session.filled, resumeAttached: !!session.resumeAttached, submitted: session.submitted };

    case "resume": {
      const res = await api<Response>(config, `/api/helper/applications/${id}/resume`, { raw: true });
      return { name: session.claim.resumeFileName, base64: bytesToBase64(new Uint8Array(await res.arrayBuffer())) };
    }

    case "answers":
      return api(config, `/api/helper/applications/${id}/answers`, { body: message.body });

    case "step":
      await sendEvent(config, id, session.claim, { type: "step", step: message.step, status: message.status, message: message.message });
      return { ok: true };

    case "filled": {
      const sessions = await loadSessions();
      if (sessions[id]) sessions[id].filled = true;
      await saveSessions(sessions);
      return { ok: true };
    }

    case "resumeAttached": {
      const sessions = await loadSessions();
      if (sessions[id]) sessions[id].resumeAttached = true;
      await saveSessions(sessions);
      return { ok: true };
    }

    case "submitted": {
      if (session.submitted) return { ok: true };
      const sessions = await loadSessions();
      if (sessions[id]) sessions[id].submitted = true;
      await saveSessions(sessions);
      // A screenshot of the confirmation is the audit proof; capturing needs this tab to be the visible one.
      let screenshotBase64: string | undefined;
      try {
        const dataUrl = await chrome.tabs.captureVisibleTab(sender.tab!.windowId, { format: "png" });
        screenshotBase64 = dataUrl.split(",")[1];
      } catch {
        /* proof is nice to have; the submission still counts */
      }
      await sendEvent(config, id, session.claim, { type: "submitted", evidence: message.evidence, finalUrl: sender.tab?.url, screenshotBase64 });
      return { ok: true };
    }

    case "status":
      // Frames report to the top frame, which owns the on-page bar.
      await chrome.tabs.sendMessage(tabId, { type: "showStatus", text: message.text }, { frameId: 0 }).catch(() => undefined);
      return { ok: true };

    case "forceFill":
      await chrome.tabs.sendMessage(tabId, { type: "doFill" }).catch(() => undefined);
      return { ok: true };
  }
  return null;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handle(message, sender)
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  return true; // answered asynchronously
});

// Closing the LinkedIn tab before the sync is done ends the sync, and says so in the portal.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const sync = await getLinkedInSync();
  const config = await getConfig();
  if (!sync || sync.tabId !== tabId || !config) return;
  await setLinkedInSync(null);
  await syncPost(config, sync, { type: "error", message: "The LinkedIn tab was closed before the sync finished." }).catch(() => undefined);
});

// Closing a run's window ends that run, and says so in the portal.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const config = await getConfig();
  const run = (await getRuns()).find((r) => r.tabId === tabId);
  if (!run || !config) return;
  await dropRun(run);
  if ((await getRuns()).length === 0) await chrome.alarms.clear(WATCHDOG);
  await closeExtTabs(run);
  await applyPost(config, run, { action: "finish", state: "STOPPED", message: `A run's window was closed. ${run.applied} application(s) sent.` }).catch(() => undefined);
});

// A link on the job page that opens a new tab keeps that tab in the same application.
chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.openerTabId === undefined || tab.id === undefined) return;
  const found = await sessionForTab(tab.openerTabId);
  if (!found) return;
  const sessions = await loadSessions();
  if (sessions[found.id] && !sessions[found.id].tabs.includes(tab.id)) {
    sessions[found.id].tabs.push(tab.id);
    await saveSessions(sessions);
  }
});

// When the last tab of an application closes without a confirmation, put it back in the queue.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const found = await sessionForTab(tabId);
  if (!found) return;
  const sessions = await loadSessions();
  const session = sessions[found.id];
  if (!session) return;
  session.tabs = session.tabs.filter((t) => t !== tabId);
  if (session.tabs.length > 0) {
    await saveSessions(sessions);
    return;
  }
  delete sessions[found.id];
  await saveSessions(sessions);
  const config = await getConfig();
  if (config && !session.submitted) await sendEvent(config, found.id, session.claim, { type: "closed" });
});
