"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Play, Square, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PortalReliabilityCard } from "@/components/shared/portal-reliability";

/**
 * The all-portal agent: set up the extension once, pick the portals, press Start. The run happens in this browser (the agent
 * extension drives the portal pages and company sites); this panel shows what it is doing and the applications it has sent.
 */

type Reply = { type: string } & Record<string, unknown>;

function ask(message: Record<string, unknown>, replyType: string, timeoutMs: number): Promise<Reply | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      resolve(null);
    }, timeoutMs);
    function onMessage(event: MessageEvent) {
      const data = event.data as Reply & { source?: string };
      if (event.source !== window || data?.source !== "cus-agent" || data.type !== replyType) return;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(data);
    }
    window.addEventListener("message", onMessage);
    window.postMessage({ source: "cus-agent-portal", ...message }, window.location.origin);
  });
}

interface RunView {
  _id: string;
  state: "RUNNING" | "PAUSED" | "DONE" | "STOPPED" | "FAILED";
  message?: string;
  portals: string[];
  target: number;
  supervised?: boolean;
  applied: number;
  skipped: number;
  failed: number;
  startedAt: string;
  jobs: Array<{ portal: string; jobId: string; title: string; company?: string; location?: string; url?: string; outcome: string; reason?: string; at: string }>;
  log: Array<{ at: string; text: string }>;
  summary?: {
    text: string;
    nextSteps: string[];
    ai: boolean;
    at: string;
    reasons: Array<{ outcome: string; text: string; count: number }>;
  } | null;
}
interface AppView {
  id: string;
  title?: string;
  company?: string;
  portal?: string;
  location?: string;
  url?: string;
  appliedAt?: string;
  proof?: string;
}

const SUPERVISED_JOBS = 3;

const PORTALS = [
  { id: "LINKEDIN", name: "LinkedIn" },
  { id: "INDEED", name: "Indeed" },
  { id: "GLASSDOOR", name: "Glassdoor" },
  { id: "NAUKRI", name: "Naukri" },
  { id: "ZIPRECRUITER", name: "ZipRecruiter" },
];

const STATE: Record<RunView["state"], { label: string; variant: "info" | "warning" | "success" | "secondary" | "danger" }> = {
  RUNNING: { label: "Running", variant: "info" },
  PAUSED: { label: "Needs you", variant: "warning" },
  DONE: { label: "Finished", variant: "success" },
  STOPPED: { label: "Stopped", variant: "secondary" },
  FAILED: { label: "Failed", variant: "danger" },
};
const OUTCOME: Record<string, "success" | "secondary" | "danger" | "warning"> = { APPLIED: "success", SKIPPED: "secondary", FAILED: "danger", NEEDS_HUMAN: "warning" };

export function AgentPanel({ candidateId, applicationsHref }: { candidateId: string; applicationsHref: string }) {
  const [ext, setExt] = useState<{ installed: boolean; paired: boolean; running: boolean; supervises: boolean } | null>(null);
  const [run, setRun] = useState<RunView | null>(null);
  const [apps, setApps] = useState<AppView[]>([]);
  const [picked, setPicked] = useState<string[]>(["LINKEDIN", "INDEED", "NAUKRI"]);
  const [otherOn, setOtherOn] = useState(false);
  const [otherUrl, setOtherUrl] = useState("");
  const [target, setTarget] = useState(10);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const alive = useRef(true);

  const ping = useCallback(async () => {
    const r = await ask({ type: "PING" }, "PONG", 1_200);
    setExt({ installed: !!r, paired: !!r?.paired, running: !!r?.running, supervises: !!r?.supervises });
  }, []);

  const [summarizing, setSummarizing] = useState(false);
  const load = useCallback(async () => {
    const res = await fetch(`/api/agent/status?candidateId=${encodeURIComponent(candidateId)}`);
    const data = await res.json().catch(() => ({}));
    if (!alive.current) return;
    setRun(data.run ?? null);
    setApps(data.applications ?? []);
  }, [candidateId]);

  async function summarize() {
    setSummarizing(true);
    await fetch("/api/agent/status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ candidateId, action: "summarize" }) }).catch(() => null);
    setSummarizing(false);
    void load();
  }

  useEffect(() => {
    alive.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of the extension state and the run
    void ping();
    void load();
    const timer = setInterval(() => {
      void load();
      void ping();
    }, 3_000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [ping, load]);

  async function connect() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/agent/pair", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!data.token) return setMessage("Could not create a connection. Please try again.");
      const r = await ask({ type: "PAIR", token: data.token }, "PAIR_RESULT", 30_000);
      setMessage(r?.ok ? null : "Not connected. Make sure the extension is installed and reload this page.");
      await ping();
    } finally {
      setBusy(false);
    }
  }

  /** `supervisedPortal`: a supervised run on that one portal instead of an automatic run on the ticked ones. */
  async function start(supervisedPortal?: string) {
    setBusy(true);
    setMessage(null);
    try {
      // An older extension doesn't know supervised runs and would send the applications without asking.
      if (supervisedPortal && !ext?.supervises) return setMessage("Supervised runs need the newest agent extension: download it above, replace the old one and reload this page.");
      const portals = supervisedPortal ? [{ id: supervisedPortal }] : [...picked.map((id) => ({ id })), ...(otherOn && otherUrl.trim() ? [{ id: "WEB", url: otherUrl.trim() }] : [])];
      if (portals.length === 0) return setMessage("Pick at least one portal.");
      const r = await ask({ type: "START", candidateId, portals, target: supervisedPortal ? SUPERVISED_JOBS : target, supervised: !!supervisedPortal }, "START_RESULT", 60_000);
      if (!r?.ok) setMessage(String(r?.error ?? "The extension did not respond. Reload this page and try again."));
      await load();
      await ping();
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    setBusy(true);
    try {
      await fetch("/api/agent/status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ candidateId, action: "stop" }) });
      await ask({ type: "STOP" }, "STOP_RESULT", 5_000);
      await load();
    } finally {
      setBusy(false);
    }
  }

  const active = run?.state === "RUNNING" || run?.state === "PAUSED";
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardContent className="flex flex-col gap-3 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-medium text-slate-900">
              Auto-apply agent extension{" "}
              {ext?.paired ? <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-normal text-emerald-700">connected</span> : <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-normal text-amber-700">{ext?.installed ? "installed, not connected" : "not installed in this browser"}</span>}
            </div>
            <div className="flex items-center gap-2">
              <Button asChild size="sm" variant="secondary">
                <a href="/api/agent/download">
                  <Download className="mr-1 h-3.5 w-3.5" /> Download agent extension
                </a>
              </Button>
              <Button size="sm" disabled={busy || !ext?.installed} onClick={connect}>
                {ext?.paired ? "Reconnect" : "Connect extension"}
              </Button>
            </div>
          </div>
          {!ext?.installed && (
            <p className="text-xs text-slate-500">
              Unzip the download, open <code className="rounded bg-slate-100 px-1">chrome://extensions</code>, turn on Developer mode, click Load unpacked and pick the unzipped folder, then reload this page. It runs next to the older CUS Assist extension without touching it.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="flex flex-col gap-3 py-4">
          <div className="text-sm font-medium text-slate-900">Where should it apply?</div>
          <div className="flex flex-wrap gap-3 text-sm">
            {PORTALS.map((p) => (
              <label key={p.id} className="flex items-center gap-1.5">
                <input type="checkbox" checked={picked.includes(p.id)} onChange={() => toggle(p.id)} disabled={active} /> {p.name}
              </label>
            ))}
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={otherOn} onChange={() => setOtherOn((v) => !v)} disabled={active} /> Another site
            </label>
          </div>
          {otherOn && <input className="h-9 w-full rounded-md border border-slate-200 px-3 text-sm" placeholder="Paste the job search or careers page address of the site" value={otherUrl} onChange={(e) => setOtherUrl(e.target.value)} disabled={active} />}
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              Applications per portal
              <input type="number" min={1} max={200} className="h-9 w-20 rounded-md border border-slate-200 px-2" value={target} onChange={(e) => setTarget(Number(e.target.value) || 10)} disabled={active} />
            </label>
            {active ? (
              <Button size="sm" variant="secondary" disabled={busy} onClick={stop}>
                <Square className="mr-1 h-3.5 w-3.5" /> Stop after this job
              </Button>
            ) : (
              <Button size="sm" disabled={busy || !ext?.paired} onClick={() => start()}>
                <Play className="mr-1 h-3.5 w-3.5" /> Start
              </Button>
            )}
            {message && <span className="text-xs text-red-600">{message}</span>}
          </div>
          <p className="text-xs text-slate-500">Every ticked portal opens in its own window and works at the same time. It uses the candidate&rsquo;s profile for what to search and the portals&rsquo; sign-ins already open in this browser. A CAPTCHA or sign-in the agent cannot pass pauses the run for you.</p>
        </CardContent>
      </Card>

      <PortalReliabilityCard portals={PORTALS} refreshKey={`${run?._id}:${run?.jobs.length ?? 0}`} disabled={busy || !ext?.paired || active} onStart={(id) => void start(id)} />

      {run && (
        <Card>
          <CardContent className="flex flex-col gap-3 py-4">
            <div className="flex flex-wrap items-center gap-3">
              <Badge variant={STATE[run.state].variant}>{STATE[run.state].label}</Badge>
              {run.supervised && <Badge variant="secondary">Supervised</Badge>}
              <span className="text-sm text-slate-700">
                <b className="text-emerald-700">{run.applied}</b> applied · {run.skipped} skipped · {run.failed} not finished · {run.supervised ? `up to ${run.target} to check` : `target ${run.target} in all`}
              </span>
              <span className="text-xs text-slate-500">{run.message}</span>
              <Button size="sm" variant="outline" className="ml-auto" disabled={summarizing} onClick={() => void summarize()}>
                {summarizing ? "Summarizing…" : "Summarize"}
              </Button>
            </div>
            {run.summary && (
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
                <div className="mb-1 text-xs text-slate-500">
                  Summary{run.summary.ai ? "" : " (counts only: the AI could not write it this time)"}
                </div>
                <p className="text-slate-800">{run.summary.text}</p>
                {run.summary.reasons.length > 0 && (
                  <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-slate-600">
                    {run.summary.reasons.slice(0, 5).map((r, i) => (
                      <li key={i}>
                        {r.count} × {r.text}
                      </li>
                    ))}
                  </ul>
                )}
                {run.summary.nextSteps.length > 0 && (
                  <>
                    <div className="mt-2 text-xs font-medium text-slate-700">Next steps</div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-slate-700">
                      {run.summary.nextSteps.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
            {run.log.length > 0 && (
              <div className="max-h-40 overflow-y-auto rounded-md bg-slate-900 p-2 font-mono text-[11px] leading-5 text-slate-200">
                {run.log.slice(-25).map((l, i) => (
                  <div key={i}>
                    <span className="text-slate-500">{new Date(l.at).toLocaleTimeString([], { hour12: false })}</span> {l.text}
                  </div>
                ))}
              </div>
            )}
            {run.jobs.length > 0 && (
              <div className="relative overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-slate-500">
                    <tr>
                      <th className="py-1 pr-3">Job</th>
                      <th className="pr-3">Portal</th>
                      <th className="pr-3">Result</th>
                      <th>Why</th>
                    </tr>
                  </thead>
                  <tbody>
                    {run.jobs.slice(0, 40).map((j, i) => (
                      <tr key={i} className="border-t border-slate-100 align-top">
                        <td className="py-1 pr-3">
                          {j.url ? (
                            <a href={j.url} target="_blank" rel="noreferrer" className="font-medium text-brand-600 underline-offset-2 hover:underline">
                              {j.title}
                            </a>
                          ) : (
                            <span className="font-medium text-slate-900">{j.title}</span>
                          )}
                          <div className="text-slate-500">{[j.company, j.location].filter(Boolean).join(" · ")}</div>
                        </td>
                        <td className="pr-3 text-slate-600">{j.portal}</td>
                        <td className="pr-3">
                          <Badge variant={OUTCOME[j.outcome] ?? "secondary"}>{j.outcome === "NEEDS_HUMAN" ? "needs you" : j.outcome.toLowerCase()}</Badge>
                        </td>
                        <td className="text-slate-500">{j.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="flex flex-col gap-2 py-4">
          <div className="flex items-center justify-between">
            <div className="text-sm font-medium text-slate-900">Applications sent ({apps.length})</div>
            <Link href={applicationsHref} className="text-xs text-slate-500 underline">
              Open the Applications page
            </Link>
          </div>
          {apps.length === 0 ? (
            <p className="text-sm text-slate-500">Nothing sent yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {apps.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <div>
                    <span className="font-medium text-slate-900">{a.title}</span> <span className="text-slate-500">at {a.company}</span>
                    <div className="text-xs text-slate-500">
                      {[a.portal, a.location, a.appliedAt ? new Date(a.appliedAt).toLocaleString() : undefined].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    {a.proof && (
                      <a href={a.proof} target="_blank" rel="noreferrer" className="text-slate-600 underline">
                        proof
                      </a>
                    )}
                    {a.url && (
                      <a href={a.url} target="_blank" rel="noreferrer" className="text-slate-600 underline">
                        job
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
