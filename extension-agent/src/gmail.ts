/**
 * Reads the newest sign-in email (a verification code or a verification link) out of the candidate's own Gmail tab.
 * The background worker opens Gmail in a background tab of the same browser (already signed in), asks this script for the code, and closes
 * the tab. It only looks at the newest few inbox rows and only hands back a code or a link: nothing is stored, forwarded, deleted or sent.
 */

interface Found {
  code?: string;
  link?: string;
  error?: string;
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 4 to 8 digits that are not part of a longer number or a year, preferring ones next to a "code" word. */
function pickCode(text: string): string | undefined {
  const near = text.match(/(?:code|otp|passcode|pin|verification)[^0-9]{0,40}(\d{4,8})\b/i) ?? text.match(/\b(\d{4,8})\b[^0-9]{0,30}(?:is your|as your)/i);
  if (near) return near[1];
  return [...text.matchAll(/(?<![\d.,$-])(\d{6})(?![\d.,%])/g)].map((m) => m[1]).find((c) => !/^(19|20)\d{4}$/.test(c));
}

const reg = (h: string) => h.split(".").slice(-2).join(".");

function pickLink(root: ParentNode, siteHost: string): string | undefined {
  const links = [...root.querySelectorAll<HTMLAnchorElement>("a[href]")].map((a) => a.href);
  const mine = links.filter((h) => {
    try {
      return reg(new URL(h).hostname) === reg(siteHost);
    } catch {
      return false;
    }
  });
  return mine.find((h) => /verify|confirm|activate|validate|token|auth|login|signin|sign-in|magic/i.test(h)) ?? mine[0];
}

const accountEmail = () => {
  const el = document.querySelector<HTMLElement>('a[aria-label*="Google Account" i], a[href*="SignOutOptions"]');
  return /[\w.+-]+@[\w.-]+\.\w+/.exec(el?.getAttribute("aria-label") ?? "")?.[0]?.toLowerCase();
};

async function read(email: string, siteHost: string, sinceMs: number, until: number, wantLink: boolean): Promise<Found> {
  const wanted = email.toLowerCase();
  const siteWord = reg(siteHost).split(".")[0];
  let wrongAccount = false;
  const opened = new Set<string>();
  while (Date.now() < until) {
    const signedIn = accountEmail();
    if (signedIn && signedIn !== wanted) {
      wrongAccount = true;
    } else {
      for (const row of [...document.querySelectorAll<HTMLElement>("tr.zA")].slice(0, 8)) {
        const when = row.querySelector<HTMLElement>("td.xW span[title], td.xW span")?.getAttribute("title");
        const time = when ? Date.parse(when) : NaN;
        if (!Number.isNaN(time) && time < sinceMs - 60_000) continue; // mail from before this attempt (the time is minute-precise)
        const preview = clean(row.innerText);
        const key = preview.slice(0, 120);
        const aboutSite = new RegExp(siteWord, "i").test(preview) || /verif|code|otp|confirm|sign|log ?in|activate|welcome/i.test(preview);
        if (!aboutSite) continue;
        const code = wantLink ? undefined : pickCode(preview);
        if (code && /verif|code|otp|confirm|security|sign|log/i.test(preview)) return { code };
        if (opened.has(key)) continue;
        opened.add(key);
        row.click();
        await sleep(2_200);
        const body = document.querySelector<HTMLElement>("div.a3s") ?? document.body;
        const text = clean(body.innerText);
        const found = wantLink ? undefined : pickCode(text);
        const link = pickLink(body, siteHost);
        history.back();
        await sleep(800);
        if (found) return { code: found };
        if (link) return { link };
      }
    }
    await sleep(3_000);
  }
  return { error: wrongAccount ? `Gmail in this browser is signed in as ${accountEmail()}, not ${email}` : "no verification email arrived in time" };
}

export function startGmailReader() {
  if (window !== window.top || location.hostname !== "mail.google.com") return;
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "agent:gmailRead") return false;
    void read(String(message.email ?? ""), String(message.host ?? ""), Number(message.sinceMs ?? Date.now() - 240_000), Date.now() + 70_000, !!message.wantLink).then(sendResponse);
    return true;
  });
}
