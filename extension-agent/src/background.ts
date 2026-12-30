import { catchBlockedTabs } from "./open";
import { MAX_PAGES, STEP_BUDGET, JOB_BUDGET_MS, type BoardRow, type JobCard, type Outcome, type View } from "./shared";
import { portalById, type SearchSpec } from "./portals";

/**
 * The agent's brain stem. One RUN works on every ticked portal at once: each portal is a LANE with its own browser window, its own
 * search, shortlist, job queue, pace and watchdog, so a slow or stuck portal never holds up another. The lanes share only the run
 * record (candidate, the shortlist board, the log, the stop flag). All AI and candidate data goes through the server's /api/agent.
 */

interface Config {
  server: string;
  token: string;
}

interface PlanEntry {
  portal: string;
  searches: SearchSpec[];
}

interface Profile {
  candidate: Record<string, unknown> & { name: string };
  searches: SearchSpec[];
  remoteOnly: boolean;
  /** The candidate's job market (a country): which regional site of Indeed / Glassdoor to search. */
  market?: string;
  excludeKeywords: string[];
  appliedIds: Record<string, string[]>;
}

interface Shared {
  runId: string;
  candidateId: string;
  profile: Profile;
  /** Applications wanted from EACH portal. */
  target: number;
  lanes: string[];
  done: string[];
  pausedLanes: string[];
  board: BoardRow[];
  log: Array<{ t: number; text: string; lane: string }>;
  stopRequested?: boolean;
  /** A person approves every application before it is sent. `target` then counts the jobs worked on, not only the ones sent. */
  supervised?: boolean;
}

interface Review {
  decision: string;
  corrected: string[];
}

interface Lane {
  portal: string;
  name: string;
  tabId: number;
  entry: PlanEntry;
  si: number;
  page: number;
  firstHref?: string;
  pageCards: number;
  stage: "search" | "job" | "ended";
  seq: number;
  queue: JobCard[];
  qi: number;
  seen: string[];
  applied: number;
  skipped: number;
  failed: number;
  /** Jobs that reached an application (sent, failed or turned down in review), not the ones skipped on sight. */
  tried?: number;
  lastOutcome?: string;
  job: { steps: number; startedAt: number; notBefore: number; history: string[]; pausedAt?: number; reopened?: boolean; /** Presses of "apply on the company's site", and the tabs that came of them. */ sentAway?: number; opened?: number; lastOpen?: { url: string; at: number }; /** The last sign of life of each tab, and what was done for a silent one. */ seen?: Record<number, number>; revived?: number[]; restarted?: boolean; lastNote?: string; review?: Review };
  activeTabId: number;
  extTabs: number[];
  paceUntil?: number;
  lastAlive: number;
}

const SHARED_KEY = "agentShared";
const LANE_PREFIX = "agentLane:";
const WATCHDOG = "agentWatchdog";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const rand = (a: number, b: number) => a + Math.random() * (b - a);

/* ── storage and locks ────────────────────────────────────────────────── */

const getConfig = async () => (await chrome.storage.local.get("config")).config as Config | undefined;
const loadShared = async () => (await chrome.storage.session.get(SHARED_KEY))[SHARED_KEY] as Shared | undefined;
const saveShared = (s: Shared) => chrome.storage.session.set({ [SHARED_KEY]: s });
const loadLane = async (portal: string) => (await chrome.storage.session.get(LANE_PREFIX + portal))[LANE_PREFIX + portal] as Lane | undefined;
const saveLane = (l: Lane) => chrome.storage.session.set({ [LANE_PREFIX + l.portal]: l });
const loadLanes = async (): Promise<Lane[]> =>
  Object.entries(await chrome.storage.session.get(null))
    .filter(([k]) => k.startsWith(LANE_PREFIX))
    .map(([, v]) => v as Lane);
const laneForTab = async (tabId: number) => (await loadLanes()).find((l) => l.tabId === tabId || l.extTabs.includes(tabId));

/** One lane's messages are handled one at a time (so two of its tabs cannot overwrite each other); different lanes run in parallel. */
const laneChains = new Map<string, Promise<unknown>>();
function lockedLane<T>(portal: string, fn: () => Promise<T>): Promise<T> {
  const prev = laneChains.get(portal) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  laneChains.set(portal, next.catch(() => undefined));
  return next;
}

/** The record the lanes share is changed in short, quick steps (no network inside). */
let sharedChain: Promise<unknown> = Promise.resolve();
function mutateShared<T>(fn: (s: Shared) => T): Promise<T | undefined> {
  const next = sharedChain.then(async () => {
    const s = await loadShared();
    if (!s) return undefined;
    const out = fn(s);
    await saveShared(s);
    return out;
  });
  sharedChain = next.catch(() => undefined);
  return next;
}

async function api<T = unknown>(config: Config, path: string, body?: unknown, timeoutMs = 120_000): Promise<T> {
  const res = await fetch(`${config.server}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${config.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    // A server that never answers must not hold up a job for good.
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Server said ${res.status}`);
  return data as T;
}

const viewFor = (s: Shared, lane: Lane): View => ({
  log: s.log.filter((l) => l.lane === lane.portal).slice(-40),
  board: s.board.filter((r) => r.portal === lane.name).slice(-60),
  applied: lane.applied,
  target: s.target,
  lane: lane.name,
  supervised: s.supervised,
});

async function logLine(config: Config, lane: Lane, text: string): Promise<View | undefined> {
  const paused = await mutateShared((s) => {
    s.log.push({ t: Date.now(), text: text.slice(0, 240), lane: lane.portal });
    s.log = s.log.slice(-240);
    return s.pausedLanes.length > 0;
  });
  const shared = await loadShared();
  // Not waited for: a log line must never slow a lane. The person's Stop is picked up when a job's result is recorded.
  if (shared) void api(config, "/api/agent/run", { action: "progress", candidateId: shared.candidateId, runId: shared.runId, text: `[${lane.name}] ${text}`, state: paused ? "PAUSED" : "RUNNING" }).catch(() => undefined);
  return shared ? viewFor(shared, lane) : undefined;
}

/* ── a lane's searches ────────────────────────────────────────────────── */

function searchUrl(shared: Shared, lane: Lane): string | null {
  const cfg = portalById(lane.portal);
  const spec = lane.entry.searches[lane.si];
  if (!cfg || !spec) return null;
  if (lane.page > 0) return cfg.nextUrl && lane.firstHref ? cfg.nextUrl(lane.firstHref, lane.page) : null;
  return cfg.search(spec, { remoteOnly: shared.profile.remoteOnly, market: shared.profile.market });
}

async function openSearch(config: Config, lane: Lane): Promise<void> {
  const shared = await loadShared();
  if (!shared) return;
  for (;;) {
    const url = searchUrl(shared, lane);
    if (url) {
      lane.stage = "search";
      lane.seq += 1;
      lane.pageCards = 0;
      lane.lastAlive = Date.now();
      await saveLane(lane);
      await chrome.tabs.update(lane.tabId, { url });
      return;
    }
    if (!(await advanceSearch(config, lane, false))) return;
  }
}

/** The next page of this search, else the next search. Returns false when the lane has nothing left (it has then been ended). */
async function advanceSearch(config: Config, lane: Lane, allowPaging = true): Promise<boolean> {
  const cfg = portalById(lane.portal);
  if (allowPaging && cfg?.nextUrl && lane.firstHref && lane.pageCards > 0 && lane.page + 1 < MAX_PAGES) {
    lane.page += 1;
    return true;
  }
  lane.page = 0;
  lane.firstHref = undefined;
  lane.si += 1;
  if (lane.si >= lane.entry.searches.length) {
    await endLane(config, lane, lane.applied ? `Finished: ${lane.applied} application(s) sent.` : "Finished: no new matching jobs were found.");
    return false;
  }
  return true;
}

async function openNext(config: Config, lane: Lane): Promise<void> {
  const shared = await loadShared();
  if (!shared) return;
  if (shared.stopRequested) return endLane(config, lane, `Stopped. ${lane.applied} application(s) sent.`);
  if ((shared.supervised ? (lane.tried ?? 0) : lane.applied) >= shared.target) return endLane(config, lane, `Finished: ${lane.applied} application(s) sent.`);
  lane.qi += 1;
  if (lane.qi < lane.queue.length) return openJob(config, lane);
  if (await advanceSearch(config, lane)) await openSearch(config, lane);
}

async function openJob(config: Config, lane: Lane): Promise<void> {
  const job = lane.queue[lane.qi];
  const cfg = portalById(lane.portal)!;
  const first = lane.qi === 0 && lane.applied + lane.skipped + lane.failed === 0;
  const breakExtra = lane.applied > 0 && lane.applied % 5 === 0 && lane.lastOutcome === "APPLIED" ? rand(60_000, 120_000) : 0;
  const delay = (first ? rand(1_500, 4_000) : rand(5_000, 12_000)) + breakExtra;
  lane.stage = "job";
  lane.seq += 1;
  lane.job = { steps: 0, startedAt: Date.now() + delay, notBefore: Date.now() + delay, history: [] };
  lane.activeTabId = lane.tabId;
  lane.extTabs = [];
  lane.paceUntil = Date.now() + delay + 20_000;
  lane.lastAlive = Date.now();
  await mutateShared((s) => {
    const row = s.board.find((r) => r.key === `${lane.portal}:${job.id}`);
    if (row) row.status = "APPLYING";
  });
  await saveLane(lane);
  await logLine(config, lane, `opening ${job.title}${job.company ? ` at ${job.company}` : ""}`);
  await chrome.tabs.update(lane.tabId, { url: cfg.jobUrl(job.id, job.url, (await loadShared())?.profile.market) });
}

/** A tab opened for the job becomes the one that works. */
function addTab(lane: Lane, id: number) {
  if (!lane.extTabs.includes(id)) {
    lane.extTabs.push(id);
    lane.job.opened = (lane.job.opened ?? 0) + 1;
  }
  lane.activeTabId = id;
  lane.lastAlive = Date.now();
  lane.job.seen = { ...lane.job.seen, [id]: Date.now() };
}

/** The working tab has gone silent (a page the agent never started on, an error page): the agent is started on it, and if that does not help the tab is closed. */
async function reviveActiveTab(config: Config, lane: Lane) {
  const id = lane.activeTabId;
  if (lane.stage !== "job" || id === lane.tabId) return;
  const silent = Date.now() - (lane.job.seen?.[id] ?? 0);
  if (silent > 100_000) {
    await logLine(config, lane, "the company's page never answered; closing it and trying again");
    lane.extTabs = lane.extTabs.filter((t) => t !== id);
    lane.activeTabId = lane.extTabs.at(-1) ?? lane.tabId;
    lane.lastAlive = Date.now();
    await saveLane(lane);
    await chrome.tabs.remove(id).catch(() => undefined);
  } else if (silent > 30_000 && !lane.job.revived?.includes(id)) {
    lane.job.revived = [...(lane.job.revived ?? []), id];
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ["content.js"] }).catch(() => undefined);
  }
}

async function endLane(config: Config, lane: Lane, message: string) {
  lane.stage = "ended";
  await saveLane(lane);
  const view = await logLine(config, lane, message);
  chrome.tabs.sendMessage(lane.tabId, { type: "agent:ended", view }).catch(() => undefined);
  const allDone = await mutateShared((s) => {
    s.pausedLanes = s.pausedLanes.filter((p) => p !== lane.portal);
    if (!s.done.includes(lane.portal)) s.done.push(lane.portal);
    return s.done.length >= s.lanes.length;
  });
  if (allDone) await finishRun(config);
}

async function finishRun(config: Config) {
  const shared = await loadShared();
  if (!shared) return;
  const lanes = await loadLanes();
  const applied = lanes.reduce((n, l) => n + l.applied, 0);
  const parts = lanes.map((l) => `${portalById(l.portal)?.name ?? l.portal} ${l.applied}`).join(", ");
  const state = shared.stopRequested ? "STOPPED" : "DONE";
  await api(config, "/api/agent/run", { action: "finish", candidateId: shared.candidateId, runId: shared.runId, state, message: `${shared.stopRequested ? "Stopped" : "Finished"}: ${applied} application(s) sent (${parts}).` }).catch(() => undefined);
  await chrome.storage.session.remove([SHARED_KEY, ...lanes.map((l) => LANE_PREFIX + l.portal)]);
  await chrome.alarms.clear(WATCHDOG);
}

async function closeExtTabs(lane: Lane) {
  for (const id of lane.extTabs) await chrome.tabs.remove(id).catch(() => undefined);
  lane.extTabs = [];
  lane.activeTabId = lane.tabId;
}

async function captureProof(tabId: number): Promise<string | undefined> {
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tabId, { active: true });
    await sleep(900);
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 60 });
    return dataUrl.replace(/^data:image\/jpeg;base64,/, "");
  } catch {
    return undefined;
  }
}

async function jobDone(config: Config, lane: Lane, outcome: Outcome, reason: string | undefined, pageUrl: string | undefined, company: string | undefined, proofTab?: number) {
  const shared = await loadShared();
  const job = lane.queue[lane.qi];
  if (!shared || !job) return;
  const proof = outcome === "APPLIED" && proofTab !== undefined ? await captureProof(proofTab) : undefined;
  let stop = false;
  try {
    const r = await api<{ stop?: boolean }>(config, "/api/agent/result", { candidateId: shared.candidateId, runId: shared.runId, portal: lane.portal, job: { id: job.id, title: job.title, company: company || job.company, location: job.location, url: job.url }, outcome, reason, pageUrl, screenshot: proof, review: lane.job.review });
    stop = !!r.stop;
  } catch (err) {
    await logLine(config, lane, `could not record the result: ${err instanceof Error ? err.message : "error"}`);
  }
  if (outcome === "APPLIED") lane.applied += 1;
  else if (outcome === "SKIPPED") lane.skipped += 1;
  else lane.failed += 1;
  if (outcome !== "SKIPPED" || lane.job.review) lane.tried = (lane.tried ?? 0) + 1;
  lane.lastOutcome = outcome;
  await mutateShared((s) => {
    const row = s.board.find((r) => r.key === `${lane.portal}:${job.id}`);
    if (row) row.status = outcome;
    s.pausedLanes = s.pausedLanes.filter((p) => p !== lane.portal);
    if (stop) s.stopRequested = true;
  });
  await closeExtTabs(lane);
  await logLine(config, lane, `${job.title}: ${outcome}${reason ? ` (${reason.slice(0, 120)})` : ""}`);
  await openNext(config, lane);
}

/* ── the shortlist ────────────────────────────────────────────────────── */

type Verdict = { id: string; apply: boolean; score: number; reason: string };

async function shortlist(config: Config, lane: Lane, shared: Shared, cards: JobCard[]): Promise<JobCard[]> {
  const exclude = shared.profile.excludeKeywords.map((k) => k.toLowerCase()).filter(Boolean);
  const applied = new Set(shared.profile.appliedIds[lane.portal] ?? []);
  const seen = new Set(lane.seen);
  const fresh = cards.filter((c) => !seen.has(c.id) && !applied.has(c.id) && !c.applied && !exclude.some((k) => c.title.toLowerCase().includes(k)));
  for (const c of fresh) lane.seen.push(c.id);
  if (fresh.length === 0) return [];
  const reply = await api<{ verdicts?: Verdict[]; error?: string }>(config, "/api/agent/triage", { candidateId: shared.candidateId, cards: fresh.map((c) => ({ id: c.id, title: c.title, company: c.company, location: c.location, card: c.card, easy: c.easy })) }).catch((err) => ({ error: err instanceof Error ? err.message : "failed" }) as { verdicts?: undefined; error: string });
  const verdicts = new Map((reply.verdicts ?? []).map((v) => [v.id, v]));
  // A page where the AI turned down every card is suspicious (thin cards, a strict mood): its best few are still tried, the full check on the job's own page decides.
  const rescued = new Set<string>();
  if (reply.verdicts && fresh.length >= 3 && !fresh.some((c) => verdicts.get(c.id)?.apply ?? true)) {
    for (const c of [...fresh].sort((a, b) => (verdicts.get(b.id)?.score ?? 0) - (verdicts.get(a.id)?.score ?? 0)).slice(0, 3)) if ((verdicts.get(c.id)?.score ?? 0) >= 30) rescued.add(c.id);
    const why = fresh.slice(0, 3).map((c) => `"${c.title.slice(0, 40)}" (${verdicts.get(c.id)?.score ?? "?"}): ${(verdicts.get(c.id)?.reason ?? "").slice(0, 90)}`).join(" | ");
    await logLine(config, lane, `the AI turned down every job on this page. For example ${why}${rescued.size ? `. Trying the best ${rescued.size} anyway` : ""}`);
  }
  const keep = (c: JobCard) => !reply.verdicts || (verdicts.get(c.id)?.apply ?? true) || rescued.has(c.id);
  const rows: BoardRow[] = fresh.map((c) => {
    const v = verdicts.get(c.id);
    return { key: `${lane.portal}:${c.id}`, portal: lane.name, title: c.title, company: c.company, location: c.location, verdict: keep(c) ? "SELECTED" : "REJECTED", score: v?.score, reason: v?.reason ?? (reply.verdicts ? undefined : "The AI could not be reached; kept for the full check"), status: "WAITING" };
  });
  await mutateShared((s) => {
    s.board = [...s.board.filter((r) => !rows.some((x) => x.key === r.key)), ...rows].slice(-300);
  });
  const chosen = fresh.filter(keep).sort((a, b) => (verdicts.get(b.id)?.score ?? 0) - (verdicts.get(a.id)?.score ?? 0));
  await logLine(config, lane, `shortlisted ${chosen.length} of ${fresh.length} jobs${reply.verdicts ? "" : " (the AI could not be reached, so all were kept)"}`);
  return chosen;
}

/* ── starting ─────────────────────────────────────────────────────────── */

let starting = false;

async function startRun(config: Config, candidateId: string, portals: Array<{ id: string; url?: string }>, target: number, supervised: boolean): Promise<{ ok: boolean; error?: string }> {
  if (starting || (await loadShared())) return { ok: false, error: "A run is already going in this browser. Stop it first." };
  starting = true;
  try {
    let profile: Profile;
    try {
      profile = await api<Profile>(config, `/api/agent/profile?candidateId=${encodeURIComponent(candidateId)}`);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Could not load the candidate" };
    }
    const entries: PlanEntry[] = portals
      .filter((p, i, all) => portalById(p.id) && (p.id === "WEB" || all.findIndex((q) => q.id === p.id) === i))
      .map((p) => (p.id === "WEB" ? { portal: "WEB", searches: p.url ? [{ keywords: "", location: "", url: p.url }] : [] } : { portal: p.id, searches: profile.searches }))
      .filter((e) => e.searches.length > 0);
    if (entries.length === 0) return { ok: false, error: "Pick at least one portal." };

    const { runId } = await api<{ runId: string }>(config, "/api/agent/run", { action: "start", candidateId, portals: entries.map((e) => e.portal), target, supervised });
    const shared: Shared = { runId, candidateId, profile, target, supervised, lanes: [], done: [], pausedLanes: [], board: [], log: [{ t: Date.now(), text: `starting for ${profile.candidate.name} on ${entries.length} portal${entries.length === 1 ? "" : "s"} at once`, lane: "" }] };
    const lanes: Lane[] = [];

    // One window per portal, staggered so every one stays partly in view (a fully hidden window is slowed down by the browser).
    for (const [i, entry] of entries.entries()) {
      const cfg = portalById(entry.portal)!;
      const url = cfg.search(entry.searches[0], { remoteOnly: profile.remoteOnly, market: profile.market });
      // The browser refuses a window that would be mostly off a small screen: then it chooses the place and size itself.
      const win = await chrome.windows.create({ url, focused: i === 0, left: 30 + i * 60, top: 30 + i * 45, width: 1280, height: 860 }).catch(() => chrome.windows.create({ url, focused: i === 0 }).catch(() => undefined));
      const tabId = win?.tabs?.[0]?.id;
      if (tabId === undefined) continue;
      lanes.push({ portal: entry.portal, name: cfg.name, tabId, entry, si: 0, page: 0, pageCards: 0, stage: "search", seq: 1, queue: [], qi: -1, seen: [], applied: 0, skipped: 0, failed: 0, job: { steps: 0, startedAt: 0, notBefore: 0, history: [] }, activeTabId: tabId, extTabs: [], lastAlive: Date.now() });
      shared.lanes.push(entry.portal);
    }
    if (lanes.length === 0) return { ok: false, error: "Could not open the browser windows." };
    await saveShared(shared);
    for (const l of lanes) await saveLane(l);
    await chrome.alarms.create(WATCHDOG, { periodInMinutes: 1 });
    return { ok: true };
  } finally {
    starting = false;
  }
}

/* ── messages ─────────────────────────────────────────────────────────── */

const originOf = (url?: string) => {
  try {
    return url ? new URL(url).origin : undefined;
  } catch {
    return undefined;
  }
};

async function handle(message: Record<string, unknown>, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const config = await getConfig();
  const tabId = sender.tab?.id;
  const origin = originOf(sender.tab?.url);
  const type = String(message.type);

  // From the CUS web app.
  if (type.startsWith("bridge:")) {
    switch (type) {
      case "bridge:PING":
        return { installed: true, supervises: true, paired: !!config && config.server === origin, running: !!(await loadShared()) };
      case "bridge:PAIR": {
        const host = origin ? new URL(origin) : null;
        const secure = host && (host.protocol === "https:" || host.hostname === "localhost" || host.hostname === "127.0.0.1");
        if (typeof message.token !== "string" || !secure || !origin) return { ok: false };
        await chrome.storage.local.set({ config: { server: origin, token: message.token } satisfies Config });
        return { ok: true };
      }
      case "bridge:START":
        if (!config || config.server !== origin) return { ok: false, error: "This page is not the portal the extension is connected to." };
        return startRun(config, String(message.candidateId ?? ""), Array.isArray(message.portals) ? (message.portals as Array<{ id: string; url?: string }>) : [], Math.max(1, Math.min(200, Number(message.target) || 10)), message.supervised === true);
      case "bridge:STOP":
        await mutateShared((s) => {
          s.stopRequested = true;
        });
        return { ok: true };
    }
    return { ok: false };
  }

  if (!config || tabId === undefined) return null;
  const lane0 = await laneForTab(tabId);
  if (!lane0) return null;

  // The candidate's login for a site (created and saved on the server before it is typed) and the code / link from their inbox.
  if (type === "agent:account" || type === "agent:getcode") {
    const shared = await loadShared();
    if (!shared) return null;
    try {
      if (type === "agent:account") return await api(config, "/api/agent/account", { candidateId: shared.candidateId, host: message.host });
      const email = String(message.email ?? "");
      const win = await chrome.tabs.get(tabId).then((t) => t.windowId).catch(() => undefined);
      const mail = await chrome.tabs.create({ url: "https://mail.google.com/mail/u/0/#inbox", active: false, windowId: win });
      try {
        for (let i = 0; i < 24 && mail.id !== undefined; i++) {
          await sleep(1_500);
          const reply = await chrome.tabs.sendMessage(mail.id, { type: "agent:gmailRead", email, host: message.host, sinceMs: message.sinceMs, wantLink: !!message.wantLink }).catch(() => undefined);
          if (reply) return reply;
        }
        return { error: "Gmail did not open (is the candidate signed in to Gmail in this browser?)" };
      } finally {
        if (mail.id !== undefined) await chrome.tabs.remove(mail.id).catch(() => undefined);
      }
    } catch (err) {
      return { error: err instanceof Error ? err.message : "failed" };
    }
  }

  // The application email: written by the server's AI, sent from the candidate's own Gmail (never from another account).
  if (type === "agent:composeEmail") {
    const shared = await loadShared();
    if (!shared) return null;
    return api(config, "/api/agent/email", { candidateId: shared.candidateId, to: message.to, job: message.job }).catch((err) => ({ error: err instanceof Error ? err.message : "failed" }));
  }
  if (type === "agent:sendmail") {
    const shared = await loadShared();
    if (!shared) return null;
    const wanted = String(shared.profile?.candidate?.email ?? "").trim().toLowerCase();
    if (!wanted) return { ok: false, error: "The candidate has no email address on file" };
    // One email per job and recipient for 30 days: a send that was started and never confirmed is never repeated.
    const markKey = `agentMail:${shared.candidateId}:${String(message.to).toLowerCase()}:${String(message.key).slice(0, 80)}`;
    const old = (await chrome.storage.local.get(markKey))[markKey] as { v: string; at: number } | undefined;
    if (old && Date.now() - old.at < 30 * 86_400_000) return old.v === "sent" ? { ok: true, already: true } : { ok: false, unfinished: true };
    await chrome.storage.local.set({ [markKey]: { v: "sending", at: Date.now() } });
    const win = await chrome.tabs.get(tabId).then((t) => t.windowId).catch(() => undefined);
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
          if (here?.url && !/^https:\/\/mail\.google\.com\/mail\//.test(here.url) && i > 2) break; // a sign-in page: this account number is not signed in
          reply = await chrome.tabs.sendMessage(mail.id, { type: "agent:gmailSend", candidateEmail: wanted, to: message.to, subject: message.subject, body: message.body, resume: message.resume }).catch(() => undefined);
          if (reply) break;
        }
        if (!reply) continue;
        if (reply.wrongAccount) {
          last = reply.error ?? last;
          continue;
        }
        if (reply.ok) {
          await sleep(2_500); // let Gmail finish handing the message over before the tab goes
          await chrome.storage.local.set({ [markKey]: { v: "sent", at: Date.now() } });
        } else if (!reply.maybeSent) {
          await chrome.storage.local.remove(markKey); // a definite failure: nothing was sent, a later try may send
        }
        return reply;
      } finally {
        if (mail.id !== undefined) await chrome.tabs.remove(mail.id).catch(() => undefined);
        await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
      }
    }
    await chrome.storage.local.remove(markKey);
    return { ok: false, error: last.includes("not the candidate") ? `${last}. Sign in to the candidate's Gmail in this browser.` : last };
  }

  // Tabs the page opens are caught before the browser's pop-up blocker drops them.
  if (type === "agent:arm") {
    await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: catchBlockedTabs }).catch(() => undefined);
    return { ok: true };
  }

  // A CAPTCHA to solve (the server holds the 2Captcha key), and the page's own "it was solved" callback, which only runs in the page's world.
  if (type === "agent:captcha") {
    const shared = await loadShared();
    if (!shared) return null;
    try {
      return await api(config, "/api/agent/captcha", { candidateId: shared.candidateId, kind: message.kind, sitekey: message.sitekey, pageUrl: message.pageUrl, action: message.action, invisible: message.invisible, enterprise: message.enterprise }, 240_000);
    } catch (err) {
      return { error: err instanceof Error ? err.message : "failed" };
    }
  }
  if (type === "agent:captchaApply") {
    if (!tabId) return { ok: false };
    try {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        args: [String(message.token ?? ""), String(message.kind ?? "")],
        func: (token: string, kind: string) => {
          let called = 0;
          const run = (fn: unknown) => {
            if (typeof fn === "function") {
              try {
                (fn as (t: string) => void)(token);
                called++;
              } catch {
                /* a callback that throws is skipped */
              }
            }
          };
          // The callback named on the widget (data-callback="onSolved").
          document.querySelectorAll<HTMLElement>(".g-recaptcha[data-callback], .h-captcha[data-callback], .cf-turnstile[data-callback]").forEach((el) => run((window as unknown as Record<string, unknown>)[el.getAttribute("data-callback") ?? ""]));
          // reCAPTCHA keeps the callbacks it was given in code inside its client list.
          const clients = (window as unknown as { ___grecaptcha_cfg?: { clients?: Record<string, unknown> } }).___grecaptcha_cfg?.clients;
          if (kind === "recaptcha" && clients) {
            const seen = new Set<unknown>();
            const walk = (o: unknown, depth: number) => {
              if (!o || typeof o !== "object" || depth > 6 || seen.has(o)) return;
              seen.add(o);
              for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
                if (k === "callback" && typeof v === "function") run(v);
                else walk(v, depth + 1);
              }
            };
            walk(clients, 0);
          }
          return called;
        },
      });
      return { ok: true, called: (res?.result as number | undefined) ?? 0 };
    } catch {
      return { ok: false };
    }
  }

  // The AI and the candidate's data: no bookkeeping, so lanes never wait on each other here.
  if (type === "agent:answer" || type === "agent:decide" || type === "agent:verdict" || type === "agent:pick" || type === "agent:fit" || type === "agent:extract" || type === "agent:resume") {
    const shared = await loadShared();
    if (!shared) return null;
    try {
      if (type === "agent:answer") return await api(config, "/api/agent/answer", { candidateId: shared.candidateId, questions: message.questions, job: message.job });
      if (type === "agent:decide") return await api(config, "/api/agent/decide", { candidateId: shared.candidateId, mode: "step", snapshot: message.snapshot, job: message.job, portal: message.portal, history: message.history, hint: message.hint });
      if (type === "agent:verdict") return await api(config, "/api/agent/decide", { candidateId: shared.candidateId, mode: "verdict", snapshot: message.snapshot, claim: message.claim, reason: message.reason, job: message.job, history: message.history });
      if (type === "agent:pick") return await api(config, "/api/agent/decide", { candidateId: shared.candidateId, mode: "pick", job: message.job, titles: message.titles });
      if (type === "agent:fit") return await api(config, "/api/agent/decide", { candidateId: shared.candidateId, mode: "fit", job: message.job });
      if (type === "agent:extract") return await api(config, "/api/agent/decide", { candidateId: shared.candidateId, mode: "extract", links: message.links });
      return await api(config, `/api/agent/resume?candidateId=${encodeURIComponent(shared.candidateId)}`);
    } catch (err) {
      return { error: err instanceof Error ? err.message : "failed" };
    }
  }

  return lockedLane(lane0.portal, async () => {
    const lane = await loadLane(lane0.portal);
    const shared = await loadShared();
    if (!lane || !shared || lane.stage === "ended") return null;
    lane.job.seen = { ...lane.job.seen, [tabId]: Date.now() };
    if (type === "agent:alive") {
      await saveLane(lane);
      return null;
    }
    // Only the tab whose turn it is counts as progress: a waiting tab must not hide that the working one is stuck.
    if (tabId === lane.activeTabId) lane.lastAlive = Date.now();

    switch (type) {
      case "agent:task": {
        await saveLane(lane);
        const view = viewFor(shared, lane);
        if (lane.stage === "search" && tabId === lane.tabId) return { kind: "search", seq: lane.seq, portal: lane.portal, spec: lane.entry.searches[lane.si], page: lane.page, view };
        if (lane.stage === "job") return { kind: "job", seq: lane.seq, portal: lane.portal, job: lane.queue[lane.qi], candidate: shared.profile.candidate, notBefore: lane.job.notBefore, history: lane.job.history, supervised: !!shared.supervised, view };
        return null;
      }

      case "agent:note": {
        const text = String(message.text ?? "");
        lane.job.lastNote = text.slice(0, 120);
        if (message.step) {
          lane.job.steps += 1;
          lane.job.history = [...lane.job.history, text.slice(0, 100)].slice(-30);
        }
        await saveLane(lane);
        return { view: await logLine(config, lane, text) };
      }

      case "agent:sentAway":
        lane.job.sentAway = (lane.job.sentAway ?? 0) + 1;
        await saveLane(lane);
        return { ok: true };

      // The page wanted to open a tab: the extension opens it, and it takes over from the page that asked.
      case "agent:open": {
        const url = String(message.url ?? "");
        const last = lane.job.lastOpen;
        if (lane.stage !== "job" || tabId !== lane.activeTabId || !/^https?:/i.test(url) || (last?.url === url && Date.now() - last.at < 5_000)) return { ok: false };
        const tab = await chrome.tabs.create({ url, active: true, openerTabId: tabId, windowId: sender.tab?.windowId }).catch(() => undefined);
        if (tab?.id === undefined) return { ok: false };
        lane.job.lastOpen = { url, at: Date.now() };
        addTab(lane, tab.id);
        await saveLane(lane);
        return { ok: true };
      }

      // The job's own page is opened again at most once per job, whichever tab or page asks.
      case "agent:reopen": {
        const first = !lane.job.reopened;
        lane.job.reopened = true;
        await saveLane(lane);
        return { first };
      }

      case "agent:steps":
        return { steps: lane.job.steps };

      case "agent:tick": {
        if (tabId !== lane.activeTabId) await reviveActiveTab(config, lane);
        await saveLane(lane);
        const fresh = await loadShared();
        const over = lane.job.steps >= STEP_BUDGET || (lane.job.startedAt > 0 && Date.now() - lane.job.startedAt > JOB_BUDGET_MS);
        return { active: tabId === lane.activeTabId, over, stop: !!fresh?.stopRequested, sentAway: lane.job.sentAway ?? 0, opened: lane.job.opened ?? 0 };
      }

      case "agent:state": {
        const paused = message.state === "PAUSED";
        // Time spent waiting for a person doesn't use up the job's time.
        if (paused) lane.job.pausedAt ??= Date.now();
        else if (lane.job.pausedAt) {
          lane.job.startedAt += Date.now() - lane.job.pausedAt;
          lane.job.pausedAt = undefined;
        }
        if (paused && shared.supervised) {
          const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
          if (tab) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
        }
        await mutateShared((s) => {
          s.pausedLanes = paused ? [...new Set([...s.pausedLanes, lane.portal])] : s.pausedLanes.filter((p) => p !== lane.portal);
        });
        if (typeof message.text === "string") await logLine(config, lane, message.text);
        await saveLane(lane);
        return { ok: true };
      }

      case "agent:review": {
        // One application can be checked more than once (the site refused it, or it has two sending steps): corrections add up, the last word counts.
        const corrected = Array.isArray(message.corrected) ? message.corrected.map(String) : [];
        lane.job.review = { decision: String(message.decision), corrected: [...new Set([...(lane.job.review?.corrected ?? []), ...corrected])].slice(0, 20) };
        await saveLane(lane);
        return { ok: true };
      }

      case "agent:cards": {
        if (message.seq !== lane.seq || lane.stage !== "search" || tabId !== lane.tabId) return { ok: true };
        const cards = (Array.isArray(message.cards) ? message.cards : []) as JobCard[];
        lane.pageCards = cards.length;
        if (lane.page === 0 && typeof message.href === "string") lane.firstHref = message.href;
        lane.queue = await shortlist(config, lane, shared, cards);
        lane.qi = -1;
        await saveLane(lane);
        await openNext(config, lane);
        return { ok: true };
      }

      case "agent:jobDone": {
        if (message.seq !== lane.seq || lane.stage !== "job") return { ok: true };
        lane.stage = "search"; // nothing else may report for this job
        await saveLane(lane);
        await jobDone(config, lane, message.outcome as Outcome, typeof message.reason === "string" ? message.reason : undefined, typeof message.pageUrl === "string" ? message.pageUrl : undefined, typeof message.company === "string" ? message.company : undefined, tabId);
        return { ok: true };
      }
    }
    return null;
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handle(message as Record<string, unknown>, sender)
    .then(sendResponse)
    .catch((err) => sendResponse({ error: err instanceof Error ? err.message : "error" }));
  return true;
});

/** A page a lane's tab opened (an Apply button that opens the company's site) becomes that lane's active tab until it closes. */
chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.id === undefined || tab.openerTabId === undefined) return;
  const lane0 = await laneForTab(tab.openerTabId);
  if (!lane0) return;
  await lockedLane(lane0.portal, async () => {
    const lane = await loadLane(lane0.portal);
    if (!lane || lane.stage !== "job" || tab.id === undefined) return;
    addTab(lane, tab.id);
    await saveLane(lane);
  });
});

chrome.tabs.onRemoved.addListener(async (id) => {
  const lane0 = await laneForTab(id);
  if (!lane0) return;
  const config = await getConfig();
  await lockedLane(lane0.portal, async () => {
    const lane = await loadLane(lane0.portal);
    if (!lane) return;
    if (lane.extTabs.includes(id)) {
      lane.extTabs = lane.extTabs.filter((t) => t !== id);
      if (lane.activeTabId === id) lane.activeTabId = lane.extTabs.at(-1) ?? lane.tabId;
      await saveLane(lane);
    } else if (id === lane.tabId && lane.stage !== "ended" && config) {
      await endLane(config, lane, "This portal's window was closed");
    }
  });
});

/** A lane with no sign of life for five minutes (a person's wait and the deliberate pauses not counted) gives up on its job or search and goes on. */
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== WATCHDOG) return;
  const config = await getConfig();
  const shared = await loadShared();
  if (!config || !shared) return void chrome.alarms.clear(WATCHDOG);
  for (const l of await loadLanes()) {
    void lockedLane(l.portal, async () => {
      const lane = await loadLane(l.portal);
      const s = await loadShared();
      if (!lane || !s || lane.stage === "ended") return;
      await reviveActiveTab(config, lane);
      await saveLane(lane);
      if (s.pausedLanes.includes(lane.portal) && Date.now() - lane.lastAlive < 12 * 60_000) return;
      if (Date.now() < (lane.paceUntil ?? 0) || Date.now() - lane.lastAlive < 5 * 60_000) return;
      if (lane.stage === "job" && !lane.job.restarted) {
        // The page is loaded afresh once before the job is given up.
        lane.job.restarted = true;
        lane.lastAlive = Date.now();
        await saveLane(lane);
        await logLine(config, lane, "no progress for 5 minutes; loading the page again");
        await chrome.tabs.reload(lane.activeTabId).catch(() => undefined);
      } else if (lane.stage === "job") await jobDone(config, lane, "FAILED", `Stalled twice, last at: ${lane.job.lastNote ?? "opening the page"}`, undefined, undefined);
      else {
        await logLine(config, lane, "the search page did not respond; moving on");
        if (await advanceSearch(config, lane)) await openSearch(config, lane);
      }
    });
  }
});
