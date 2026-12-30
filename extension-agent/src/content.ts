import { runJob, runSearch, send, showView, type JobTask, type SearchTask } from "./agent";
import { startGmailReader } from "./gmail";
import { startGmailSender } from "./gmail-send";
import type { View } from "./shared";

/**
 * The page side. Two jobs:
 *   1. On the CUS web app: relay "connect", "start" and "stop" from the page to the background worker (window messages).
 *   2. On every other page: ask the background whether this tab is part of a run, and if so do its task (read a search page, or work on a job).
 */

const BRIDGE_TYPES = ["PING", "PAIR", "START", "STOP"];
window.addEventListener("message", async (event) => {
  const data = event.data as { source?: string; type?: string } & Record<string, unknown>;
  if (event.source !== window || data?.source !== "cus-agent-portal" || !data.type || !BRIDGE_TYPES.includes(data.type)) return;
  const reply = await send<Record<string, unknown>>({ ...data, type: `bridge:${data.type}` });
  window.postMessage({ source: "cus-agent", type: data.type === "PING" ? "PONG" : `${data.type}_RESULT`, ...(reply ?? { ok: false, error: "The extension did not respond" }) }, window.location.origin);
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "agent:ended" && window === window.top) showView(message.view as View);
});

startGmailReader();
startGmailSender();

(async () => {
  if (window !== window.top) return;
  // The background may start the agent on a page where it seems missing: never twice on the same page.
  const w = window as Window & { __cusAgent?: boolean };
  if (w.__cusAgent) return;
  w.__cusAgent = true;
  if (location.hostname === "mail.google.com") return; // the inbox tab is only read, never driven
  const task = await send<{ kind: "search" | "job"; view?: View } & Record<string, unknown>>({ type: "agent:task" });
  if (!task?.kind) return;
  showView(task.view);
  if (task.kind === "search") await runSearch(task as unknown as SearchTask);
  else if (task.kind === "job") {
    const alive = setInterval(() => void send({ type: "agent:alive" }), 10_000);
    await runJob(task as unknown as JobTask).finally(() => clearInterval(alive));
  }
})();
