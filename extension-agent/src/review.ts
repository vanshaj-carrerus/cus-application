import { collectFields } from "./forms";
import { panelHost, raise } from "./overlay";

/**
 * Supervised runs: before anything that could send an application, the agent stops and shows what it filled in. The person checks the page
 * (and may correct it), then submits or turns the job down. What they changed is recorded per portal, which is how a portal earns trust.
 */

export type Decision = "APPROVED" | "WRONG_ANSWERS" | "WRONG_JOB" | "PAGE_PROBLEM";
export interface Review {
  decision: Decision;
  /** Questions whose answer the person changed before submitting (labels only, never the answers). */
  corrected: string[];
}

/** Buttons that open an application rather than send one. Any other "apply" may send at once (one-click apply), so it counts as sending. */
const ONLY_OPENS = /easy apply|continue application|externally|company|employer|save (and|&) continue/i;
const SENDS = /\b(submit|send|apply|finish|complete|confirm)\b|i'?m interested/i;
const NOT_AN_APPLICATION = /verif|\bcode\b|sign ?(in|up)|log ?in|register|account|filter|search|coupon|cookie/i;
export const mightSend = (label: string) => SENDS.test(label) && !ONLY_OPENS.test(label) && !NOT_AN_APPLICATION.test(label);

/** Every answer now on the form, by question. Two questions with the same words are told apart by their order. */
export function answersNow(root: ParentNode, inDialog: boolean): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of collectFields(root, inDialog)) {
    if (f.kind === "file") continue;
    const label = f.q.label.replace(/\s*\*\s*$/, "").slice(0, 120) || "(no label)";
    let key = label;
    for (let n = 2; out.has(key); n++) key = `${label} (${n})`;
    out.set(key, f.q.current ?? "");
  }
  return out;
}

/** The questions answered differently after the person looked, including ones that only appeared then. */
export const correctedLabels = (before: Map<string, string>, after: Map<string, string>) => [...after].filter(([label, value]) => (before.get(label) ?? "") !== value).map(([label]) => label);

export interface Prompt {
  heading: string;
  detail: string;
  items: Array<[string, string]>;
  approveLabel: string;
}

/** Shows the panel. `stop` is polled while it waits: anything it returns ends the wait. */
export async function askPerson<T>(prompt: Prompt, stop: () => Promise<T | null>, timeoutMs: number): Promise<{ decision: Decision } | { stopped: T } | { timedOut: true }> {
  // On the right edge, over the shortlist: the middle of the screen is where the form is.
  const box = panelHost("inset:16px 16px auto auto", "width:min(340px,calc(100vw - 32px));max-height:calc(100vh - 32px);padding:14px 16px;border:2px solid #fbbf24;font-size:13px", "review");
  const line = (text: string, css: string) => {
    const el = document.createElement("div");
    el.style.cssText = css;
    el.textContent = text;
    return el;
  };
  const list = document.createElement("div");
  list.style.cssText = "max-height:45vh;overflow-y:auto;border-top:1px solid #1e293b";
  const toggle = line("Hide the answers ▴", "cursor:pointer;color:#94a3b8;margin-bottom:6px");
  toggle.addEventListener("click", () => {
    list.hidden = !list.hidden;
    list.style.display = list.hidden ? "none" : "";
    toggle.textContent = list.hidden ? "Show the answers ▾" : "Hide the answers ▴";
  });
  box.append(line(prompt.heading, "font-weight:700;font-size:15px"), line(prompt.detail, "color:#cbd5e1;margin:2px 0 8px"));
  for (const [label, value] of prompt.items.slice(0, 40)) {
    const row = document.createElement("div");
    row.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:4px 0;border-bottom:1px solid #1e293b;overflow-wrap:anywhere";
    row.append(line(label, "color:#94a3b8"), line(value || "(empty)", value ? "white-space:pre-line" : "color:#fbbf24"));
    list.append(row);
  }
  if (prompt.items.length) box.append(toggle, list);

  let decided: Decision | undefined;
  const buttons = document.createElement("div");
  buttons.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;position:sticky;bottom:-14px;padding:8px 0;background:#0f172a";
  const choice = (label: string, decision: Decision, css: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.dataset.decision = decision;
    b.style.cssText = `all:unset;cursor:pointer;padding:7px 12px;border-radius:6px;font-weight:600;${css}`;
    // Only a real click counts: the page's own scripts can't approve an application.
    b.addEventListener("click", (e) => {
      if (e.isTrusted) decided = decision;
    });
    buttons.append(b);
  };
  choice(prompt.approveLabel, "APPROVED", "background:#16a34a;color:#fff");
  choice("Wrong answers, don't send", "WRONG_ANSWERS", "background:#334155;color:#fff");
  choice("Wrong job for them", "WRONG_JOB", "background:#334155;color:#fff");
  choice("Page is broken", "PAGE_PROBLEM", "background:#334155;color:#fff");
  box.append(buttons);
  raise(box);

  const host = (box.getRootNode() as ShadowRoot).host;
  try {
    const end = Date.now() + timeoutMs;
    for (let i = 1; Date.now() < end; i++) {
      await new Promise((r) => setTimeout(r, 150));
      if (decided) return { decision: decided };
      if (!host.isConnected) {
        // The page redrew itself and took the panel with it.
        (document.querySelector("dialog:modal") ?? document.documentElement).append(host);
        raise(box);
      }
      if (i % 10 === 0) {
        const stopped = await stop();
        if (stopped !== null) return { stopped };
      }
    }
    return { timedOut: true };
  } finally {
    host.remove();
  }
}
