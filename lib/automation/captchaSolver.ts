/**
 * Solves CAPTCHAs through 2Captcha (https://2captcha.com/api-docs). The key (CAPTCHA_API_KEY) stays on the server: the
 * extension only sends what it sees on the page (kind, site key, page address) and gets a token back to put in the page.
 * Without a key, or on any failure, the caller falls back to waiting for the person to tick the box.
 */

export type CaptchaKind = "recaptcha" | "hcaptcha" | "turnstile";
export interface CaptchaRequest {
  kind: CaptchaKind;
  sitekey: string;
  pageUrl: string;
  /** reCAPTCHA v3 / enterprise extras, when the page shows them. */
  action?: string;
  invisible?: boolean;
  enterprise?: boolean;
}

const BASE = "https://2captcha.com";
const POLL_EVERY_MS = 5_000;
const GIVE_UP_MS = 110_000;
const METHOD: Record<CaptchaKind, string> = { recaptcha: "userrecaptcha", hcaptcha: "hcaptcha", turnstile: "turnstile" };
const KEY_PARAM: Record<CaptchaKind, string> = { recaptcha: "googlekey", hcaptcha: "sitekey", turnstile: "sitekey" };

export const captchaSolverConfigured = () => !!process.env.CAPTCHA_API_KEY?.trim();

type TwoCaptchaReply = { status: number; request: string; error_text?: string };

async function call(path: string, params: Record<string, string>): Promise<TwoCaptchaReply> {
  const res = await fetch(`${BASE}/${path}?${new URLSearchParams({ ...params, json: "1" })}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`2Captcha answered ${res.status}`);
  return (await res.json()) as TwoCaptchaReply;
}

export async function solveCaptcha(req: CaptchaRequest): Promise<string> {
  const key = process.env.CAPTCHA_API_KEY?.trim();
  if (!key) throw new Error("CAPTCHA_API_KEY is not set on the server");
  if (!METHOD[req.kind] || !req.sitekey || !req.pageUrl) throw new Error("The CAPTCHA could not be described (kind, site key or page address missing)");

  const submit: Record<string, string> = { key, method: METHOD[req.kind], [KEY_PARAM[req.kind]]: req.sitekey, pageurl: req.pageUrl };
  if (req.kind === "recaptcha") {
    if (req.invisible) submit.invisible = "1";
    if (req.enterprise) submit.enterprise = "1";
    if (req.action) {
      submit.version = "v3";
      submit.action = req.action;
      submit.min_score = "0.7";
    }
  }
  if (req.kind === "turnstile" && req.action) submit.action = req.action;

  const sent = await call("in.php", submit);
  if (sent.status !== 1) throw new Error(`2Captcha refused the task: ${sent.error_text ?? sent.request}`);

  const id = sent.request;
  const end = Date.now() + GIVE_UP_MS;
  await new Promise((r) => setTimeout(r, POLL_EVERY_MS));
  while (Date.now() < end) {
    const reply = await call("res.php", { key, action: "get", id });
    if (reply.status === 1) return reply.request;
    if (reply.request !== "CAPCHA_NOT_READY") throw new Error(`2Captcha could not solve it: ${reply.error_text ?? reply.request}`);
    await new Promise((r) => setTimeout(r, POLL_EVERY_MS));
  }
  throw new Error("2Captcha took too long");
}
