import { deepAll, sleep, visible } from "./dom";

/**
 * CAPTCHAs are cleared automatically through 2Captcha. The page is only described (kind, site key, address) to the server, which
 * holds the key; the token that comes back is written into the page's response box and the page's own "solved" callback is run
 * (in the page's own world, by the background worker). When it cannot be done (no key, 2Captcha error, unknown widget) this
 * returns false and the caller carries on as before: waiting for a person, or letting the AI decide.
 */

type Kind = "recaptcha" | "hcaptcha" | "turnstile";
type Send = <T = unknown>(message: Record<string, unknown>) => Promise<T | null>;

const WIDGETS = 'iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="turnstile" i], iframe[title*="captcha" i], .g-recaptcha, .h-captcha, .cf-turnstile';
const BOXES: Record<Kind, string> = {
  recaptcha: '[name="g-recaptcha-response"], #g-recaptcha-response',
  hcaptcha: '[name="h-captcha-response"], [name="g-recaptcha-response"]',
  turnstile: '[name="cf-turnstile-response"]',
};
const MAX_TRIES = 3;

interface Found {
  kind: Kind;
  sitekey: string;
  invisible: boolean;
  enterprise: boolean;
}

function find(): Found | null {
  for (const el of deepAll<HTMLElement>(WIDGETS)) {
    const src = el.getAttribute("src") ?? "";
    const holder = el.closest<HTMLElement>("[data-sitekey]") ?? (el.hasAttribute("data-sitekey") ? el : null);
    const kind: Kind | null = /hcaptcha/i.test(src) || el.classList.contains("h-captcha") ? "hcaptcha" : /turnstile|challenges\.cloudflare/i.test(src) || el.classList.contains("cf-turnstile") ? "turnstile" : /recaptcha/i.test(src) || el.classList.contains("g-recaptcha") ? "recaptcha" : null;
    if (!kind || el.closest(".grecaptcha-badge")) continue;
    const invisible = /size=invisible/i.test(src) || holder?.getAttribute("data-size") === "invisible";
    // Only a challenge a visitor would see is solved, never the background badge of an invisible one.
    const box = el.getBoundingClientRect();
    if (invisible || !visible(el) || box.width < 40 || box.height < 30) continue;
    let sitekey = holder?.getAttribute("data-sitekey") ?? null;
    if (!sitekey) {
      try {
        sitekey = kind === "recaptcha" ? new URL(src, location.href).searchParams.get("k") : kind === "hcaptcha" ? src.match(/sitekey=([\w-]+)/i)?.[1] ?? null : src.match(/\/(0x[\w-]+)\//)?.[1] ?? null;
      } catch {
        sitekey = null;
      }
    }
    if (sitekey) return { kind, sitekey, invisible, enterprise: /recaptcha\/enterprise/i.test(src) };
  }
  return null;
}

/** A tick-box challenge is on screen. */
export const captchaShowing = () => find() !== null;

/** The page's response box already holds an answer. */
export const captchaAnswered = () => deepAll<HTMLTextAreaElement | HTMLInputElement>(Object.values(BOXES).join(", ")).some((b) => b.value.trim().length > 20);

/** Clears a CAPTCHA that is in the way. True when there is none, or one was solved and its answer put into the page. */
export async function clearCaptcha(send: Send, note: (text: string) => Promise<void>): Promise<boolean> {
  const found = find();
  if (!found) return true;
  if (captchaAnswered()) return true;
  const key = `cusAgentCaptcha:${location.host}${location.pathname}|${found.sitekey}`;
  const tries = Number(sessionStorage.getItem(key) ?? 0);
  if (tries >= MAX_TRIES) return false;
  sessionStorage.setItem(key, String(tries + 1));

  await note(`${location.hostname}: a CAPTCHA is in the way, solving it with 2Captcha (up to a minute)`);
  const reply = await send<{ token?: string; error?: string }>({ type: "agent:captcha", kind: found.kind, sitekey: found.sitekey, pageUrl: location.href, invisible: found.invisible, enterprise: found.enterprise });
  if (!reply?.token) {
    await note(`the CAPTCHA could not be solved automatically${reply?.error ? ` (${reply.error.slice(0, 100)})` : ""}`);
    return false;
  }
  const boxes = deepAll<HTMLTextAreaElement | HTMLInputElement>(BOXES[found.kind]);
  for (const box of boxes) {
    box.value = reply.token;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const applied = await send<{ ok?: boolean; called?: number }>({ type: "agent:captchaApply", token: reply.token, kind: found.kind });
  await sleep(800);
  await note(boxes.length || applied?.called ? "CAPTCHA solved" : "the CAPTCHA was solved but the page has no place for the answer");
  return boxes.length > 0 || !!applied?.called;
}
