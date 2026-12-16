import { deepAll, say, visible, type Send } from "./linkedin-apply";

/**
 * Solves a tick-box CAPTCHA (reCAPTCHA v2, hCaptcha, Cloudflare Turnstile) through the server, which holds the 2Captcha key.
 * The page is only described (kind, site key, address); the token that comes back is written into the page's response box.
 * Returns false whenever it cannot (no key, unknown widget, 2Captcha error), and the caller then waits for a person as before.
 */

type Kind = "recaptcha" | "hcaptcha" | "turnstile";
const WIDGETS = 'iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="turnstile" i], .g-recaptcha, .h-captcha, .cf-turnstile';
const RESPONSE_BOXES: Record<Kind, string> = {
  recaptcha: '[name="g-recaptcha-response"], #g-recaptcha-response',
  hcaptcha: '[name="h-captcha-response"], [name="g-recaptcha-response"]',
  turnstile: '[name="cf-turnstile-response"]',
};

function describe(): { kind: Kind; sitekey: string } | null {
  for (const el of deepAll<HTMLElement>(WIDGETS)) {
    if (!visible(el) && !el.closest(".g-recaptcha, .h-captcha, .cf-turnstile")) continue;
    const src = el.getAttribute("src") ?? "";
    const holder = el.closest<HTMLElement>("[data-sitekey]") ?? (el.hasAttribute("data-sitekey") ? el : null);
    const kind: Kind | null = /hcaptcha/i.test(src) || el.classList.contains("h-captcha") ? "hcaptcha" : /turnstile|challenges\.cloudflare/i.test(src) || el.classList.contains("cf-turnstile") ? "turnstile" : /recaptcha/i.test(src) || el.classList.contains("g-recaptcha") ? "recaptcha" : null;
    if (!kind) continue;
    const fromSrc = kind === "recaptcha" ? new URL(src || "http://x/", location.href).searchParams.get("k") : kind === "hcaptcha" ? (src.match(/sitekey=([\w-]+)/i)?.[1] ?? null) : (src.match(/\/(0x[\w-]+)\//)?.[1] ?? null);
    const sitekey = holder?.getAttribute("data-sitekey") ?? fromSrc;
    if (sitekey) return { kind, sitekey };
  }
  return null;
}

function inject(kind: Kind, token: string) {
  const boxes = deepAll<HTMLTextAreaElement | HTMLInputElement>(RESPONSE_BOXES[kind]);
  for (const box of boxes) {
    box.value = token;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return boxes.length > 0;
}

export const captchaSolverTried = new Set<string>();

/** True when a token was obtained and put into the page. Tries each widget once per page address, so a rejected token never loops. */
export async function solveCaptchaOnPage(send: Send, host: string): Promise<boolean> {
  const found = describe();
  if (!found) return false;
  const tag = `${location.href}|${found.sitekey}`;
  if (captchaSolverTried.has(tag)) return false;
  captchaSolverTried.add(tag);

  await say(send, `${host}: solving the CAPTCHA (this takes up to a minute)`);
  const reply = await send<{ token?: string; error?: string }>({
    type: "liApplyAnswers",
    request: { action: "captcha", kind: found.kind, sitekey: found.sitekey, pageUrl: location.href },
  });
  if (!reply?.token) {
    await say(send, `${host}: the CAPTCHA could not be solved automatically (${(reply?.error ?? "no answer").slice(0, 80)}), so it is left to the person`, true);
    return false;
  }
  if (!inject(found.kind, reply.token)) {
    await say(send, `${host}: the CAPTCHA was solved but the page has no box for the answer, so it is left to the person`, true);
    return false;
  }
  await say(send, `${host}: CAPTCHA solved`);
  return true;
}
