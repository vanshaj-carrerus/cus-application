import { AGENT_VERSION, type BoardRow, type View } from "./shared";

/** The agent's two panels on every page of the run: the log (bottom left) and the shortlist of jobs (right). Both sit in the browser's top layer, above pop-ups. */

let logBox: HTMLElement | null = null;
let boardBox: HTMLElement | null = null;

export function panelHost(css: string, boxCss: string, name = "panel"): HTMLElement {
  const h = document.createElement("div");
  h.setAttribute("data-cus-agent", name);
  h.setAttribute("popover", "manual");
  h.style.cssText = `all:initial;position:fixed;margin:0;padding:0;border:0;background:transparent;overflow:visible;z-index:2147483647;${css}`;
  const box = document.createElement("div");
  box.style.cssText = `box-sizing:border-box;background:#0f172a;color:#fff;font:12px/1.45 system-ui,sans-serif;border-radius:8px;overflow-y:auto;overflow-x:hidden;box-shadow:0 4px 16px rgba(0,0,0,.35);${boxCss}`;
  h.attachShadow({ mode: "closed" }).append(box);
  // Outside an open modal <dialog> nothing can be clicked, so the panel goes inside it.
  (document.querySelector("dialog:modal") ?? document.documentElement).append(h);
  return box;
}

export function raise(box: HTMLElement) {
  const h = (box.getRootNode() as ShadowRoot).host as HTMLElement;
  try {
    if (h.matches(":popover-open")) h.hidePopover();
    h.showPopover();
  } catch {
    /* an older browser: the panel stays an ordinary fixed element */
  }
}

const hhmmss = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false });

const LOOK: Record<BoardRow["status"], [string, string]> = {
  WAITING: ["waiting", "#94a3b8"],
  APPLYING: ["applying now", "#38bdf8"],
  APPLIED: ["applied", "#4ade80"],
  SKIPPED: ["skipped", "#fbbf24"],
  FAILED: ["not finished", "#f87171"],
  NEEDS_HUMAN: ["needs you", "#fb923c"],
};

export function drawOverlay(view: View) {
  // The log
  if (!logBox || !logBox.isConnected) logBox = panelHost("inset:auto auto 16px 16px", "width:460px;max-height:min(420px,calc(100vh - 32px));padding:8px 12px");
  raise(logBox);
  const follow = logBox.scrollHeight - logBox.scrollTop - logBox.clientHeight < 40;
  logBox.replaceChildren();
  const head = document.createElement("div");
  head.style.cssText = "position:sticky;top:-8px;margin:-8px -12px 4px;padding:8px 12px 4px;background:#0f172a;font-weight:600;color:#94a3b8";
  head.textContent = `CUS Agent v${AGENT_VERSION}${view.lane ? ` · ${view.lane}` : ""}${view.supervised ? " · supervised" : ""} · ${view.applied}/${view.target} applied`;
  logBox.append(head);
  view.log.slice(-40).forEach((line, i, all) => {
    const row = document.createElement("div");
    row.style.cssText = `display:flex;gap:6px;${i === all.length - 1 ? "color:#fff;font-weight:600" : "color:#cbd5e1"}`;
    const time = document.createElement("span");
    time.style.cssText = "flex:none;color:#64748b;font-variant-numeric:tabular-nums";
    time.textContent = hhmmss(line.t);
    const text = document.createElement("span");
    text.style.cssText = "min-width:0;overflow-wrap:anywhere";
    text.textContent = line.text;
    row.append(time, text);
    logBox!.append(row);
  });
  if (follow) logBox.scrollTop = logBox.scrollHeight;

  // The shortlist
  if (view.board.length === 0) return;
  if (!boardBox || !boardBox.isConnected) boardBox = panelHost("inset:72px 16px auto auto", "width:340px;max-height:calc(100vh - 100px)");
  raise(boardBox);
  const collapsed = sessionStorage.getItem("cusAgentBoardCollapsed") === "1";
  const chosen = view.board.filter((r) => r.verdict === "SELECTED");
  const rejected = view.board.filter((r) => r.verdict === "REJECTED");
  const keep = boardBox.scrollTop;
  boardBox.replaceChildren();
  const bh = document.createElement("div");
  bh.style.cssText = "position:sticky;top:0;padding:8px 12px;background:#0f172a;font-weight:600;color:#cbd5e1;display:flex;justify-content:space-between;gap:8px;cursor:pointer;border-bottom:1px solid #1e293b";
  bh.textContent = `AI shortlist · ${chosen.length} chosen · ${rejected.length} rejected  ${collapsed ? "▾" : "▴"}`;
  bh.addEventListener("click", () => {
    sessionStorage.setItem("cusAgentBoardCollapsed", collapsed ? "0" : "1");
    drawOverlay(view);
  });
  boardBox.append(bh);
  if (collapsed) return;
  const order: Record<BoardRow["status"], number> = { APPLYING: 0, WAITING: 1, NEEDS_HUMAN: 2, FAILED: 3, SKIPPED: 3, APPLIED: 4 };
  const section = (label: string, rows: BoardRow[], dim: boolean) => {
    if (!rows.length) return;
    const h = document.createElement("div");
    h.style.cssText = "padding:8px 12px 2px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:.04em;font-size:10px";
    h.textContent = `${label} (${rows.length})`;
    boardBox!.append(h);
    for (const r of rows) {
      const row = document.createElement("div");
      row.style.cssText = `padding:6px 12px;border-top:1px solid #1e293b;${dim ? "opacity:.6;" : ""}${r.status === "APPLYING" ? "background:#0c4a6e55" : ""}`;
      const top = document.createElement("div");
      top.style.cssText = "display:flex;justify-content:space-between;gap:8px;font-weight:600";
      const name = document.createElement("span");
      name.style.cssText = "min-width:0;overflow-wrap:anywhere";
      name.textContent = r.title;
      const tag = document.createElement("span");
      const [text, color] = dim ? [typeof r.score === "number" ? String(r.score) : "no", "#f87171"] : LOOK[r.status];
      tag.style.cssText = `flex:none;font-size:11px;color:${color}`;
      tag.textContent = !dim && r.status === "WAITING" && typeof r.score === "number" ? `${r.score} · ${text}` : text;
      top.append(name, tag);
      const sub = document.createElement("div");
      sub.style.cssText = "color:#94a3b8";
      sub.textContent = [r.company, r.location, r.portal].filter(Boolean).join(" · ");
      row.append(top, sub);
      if (r.reason) {
        const why = document.createElement("div");
        why.style.cssText = "color:#64748b;font-size:11px;overflow-wrap:anywhere";
        why.textContent = r.reason;
        row.append(why);
      }
      boardBox!.append(row);
    }
  };
  section("Chosen for this candidate", [...chosen].sort((a, b) => order[a.status] - order[b.status]), false);
  section("Rejected by the AI", rejected, true);
  boardBox.scrollTop = keep;
}

export function removeOverlay() {
  for (const box of [logBox, boardBox]) ((box?.getRootNode() as ShadowRoot | undefined)?.host as HTMLElement | undefined)?.remove();
  logBox = boardBox = null;
}
