import { press } from "./dom";

/**
 * Buttons that open another tab ("Apply on company site"). The browser's pop-up blocker stops every tab that is not opened by a person's own
 * click, so nothing would open and the job would seem to lead nowhere. Whatever the page wants to open is caught here and opened by the
 * extension itself, which is never blocked and always knows that the tab belongs to the run.
 */

type Send = <T = unknown>(message: Record<string, unknown>) => Promise<T | null>;

/** A sign-in window needs its real link to the page that opened it: those are left to the browser. */
const SIGN_IN = /^https?:\/\/(accounts\.google\.|appleid\.apple\.|[^/]*facebook\.com\/|[^/]*linkedin\.com\/oauth|login\.microsoftonline\.)/i;
const ELSEWHERE = (target: string | null | undefined) => !!target && !/^_(self|top|parent)$/i.test(target);

let listening = false;
let pressedAt = 0;

/** Presses something that may open a tab. */
export async function pressLink(send: Send, el: HTMLElement) {
  if (!listening) {
    listening = true;
    const open = (url: string) => {
      if (Date.now() - pressedAt < 30_000 && /^https?:/i.test(url) && !SIGN_IN.test(url)) void send({ type: "agent:open", url });
    };
    window.addEventListener("message", (e) => {
      const data = e.data as { source?: string; url?: unknown } | null;
      if (e.source === window && data?.source === "cus-agent-open" && typeof data.url === "string") open(data.url);
    });
    // Last in line, so a page that handles the click itself has already said so.
    window.addEventListener("click", (e) => {
      if (e.isTrusted || e.defaultPrevented) return;
      const a = e.composedPath().find((n): n is HTMLAnchorElement => n instanceof HTMLAnchorElement && !!n.href);
      if (!a || !ELSEWHERE(a.target || document.querySelector<HTMLBaseElement>("base[target]")?.target) || !/^https?:/i.test(a.href) || SIGN_IN.test(a.href)) return;
      e.preventDefault();
      open(a.href);
    });
    window.addEventListener("submit", (e) => {
      if (Date.now() - pressedAt < 30_000 && e.target instanceof HTMLFormElement && ELSEWHERE(e.target.target)) e.target.target = "_self";
    }, true);
  }
  await send({ type: "agent:arm" });
  pressedAt = Date.now();
  press(el);
}

/** Runs in the page's own world: a tab the browser refused to open is announced, and the page gets a stand-in it can still give an address to. */
export function catchBlockedTabs() {
  const w = window as Window & { __cusOpen?: boolean };
  if (w.__cusOpen) return;
  Object.defineProperty(w, "__cusOpen", { value: true });
  const tell = (url: unknown) => {
    try {
      const u = new URL(String(url), document.baseURI);
      if (/^https?:$/.test(u.protocol)) window.postMessage({ source: "cus-agent-open", url: u.href }, location.origin);
    } catch {
      /* not an address */
    }
  };
  const native = w.open;
  w.open = function (url?: string | URL, target?: string, features?: string) {
    if (target && /^_(self|top|parent)$/i.test(target)) return native.call(w, url, target, features);
    // "noopener" makes an opened tab look the same as a refused one, so it is applied afterwards.
    const wants = String(features ?? "").split(",");
    const cut = wants.filter((f) => !/^\s*no(opener|referrer)\b/i.test(f));
    const got = native.call(w, url, target, cut.join(","));
    if (got) {
      if (cut.length === wants.length) return got;
      got.opener = null;
      return null;
    }
    if (url) tell(url);
    const place = { assign: tell, replace: tell, get href() { return "about:blank"; }, set href(v: string) { tell(v); } };
    const standIn = { closed: false, opener: null, focus() {}, blur() {}, close() {}, postMessage() {}, document: { write() {}, open() {}, close() {} } };
    Object.defineProperty(standIn, "location", { get: () => place, set: tell });
    return standIn as unknown as Window;
  };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    // A link made in code and never put on the page.
    if (!this.isConnected && this.target && !/^_(self|top|parent)$/i.test(this.target) && this.href) return tell(this.href);
    return click.call(this);
  };
}
