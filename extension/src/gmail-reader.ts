/**
 * Reads the newest sign-in email (a verification code or a sign-in link) out of the candidate's own Gmail tab.
 * The background worker opens https://mail.google.com in a background tab of the candidate's browser, which is already
 * signed in, and asks this script for the code. It only reads the newest few messages in the inbox, and only returns a code
 * or a link: nothing is stored, forwarded, deleted or replied to.
 */

interface Found {
  code?: string;
  link?: string;
  error?: string;
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 4 to 8 digits that are not part of a longer number or a year, preferring ones next to a "code" word. */
export function pickCode(text: string): string | undefined {
  const near = text.match(/(?:code|otp|passcode|pin|verification)[^0-9]{0,40}(\d{4,8})\b/i) ?? text.match(/\b(\d{4,8})\b[^0-9]{0,30}(?:is your|as your)/i);
  if (near) return near[1];
  const alone = [...text.matchAll(/(?<![\d.,$-])(\d{6})(?![\d.,%])/g)].map((m) => m[1]).find((c) => !/^(19|20)\d{4}$/.test(c));
  return alone;
}

function pickLink(root: ParentNode, siteHost: string): string | undefined {
  const reg = (h: string) => h.split(".").slice(-2).join(".");
  const links = Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]")).map((a) => a.href);
  const mine = links.filter((h) => {
    try {
      return reg(new URL(h).hostname) === reg(siteHost);
    } catch {
      return false;
    }
  });
  return mine.find((h) => /verify|confirm|login|signin|sign-in|magic|token|auth|activate/i.test(h)) ?? undefined;
}

const accountEmail = () => {
  const el = document.querySelector<HTMLElement>('a[aria-label*="Google Account" i], a[href*="SignOutOptions"]');
  return /[\w.+-]+@[\w.-]+\.\w+/.exec(el?.getAttribute("aria-label") ?? "")?.[0]?.toLowerCase();
};

async function read(email: string, siteHost: string, sinceMs: number, until: number): Promise<Found> {
  const wanted = email.toLowerCase();
  let wrongAccountSeen = false;
  while (Date.now() < until) {
    const signedIn = accountEmail();
    if (signedIn && signedIn !== wanted) {
      wrongAccountSeen = true;
    } else {
      const rows = Array.from(document.querySelectorAll<HTMLElement>("tr.zA")).slice(0, 6);
      for (const row of rows) {
        const when = row.querySelector<HTMLElement>("td.xW span[title], td.xW span")?.getAttribute("title");
        const time = when ? Date.parse(when) : NaN;
        // Skip mail that arrived before this sign-in attempt (the timestamp is minute-precise, so allow a minute either way).
        if (!Number.isNaN(time) && time < sinceMs - 60_000) continue;
        const preview = clean(row.innerText);
        const code = pickCode(preview);
        if (code && /sign|log|verif|code|otp|confirm|security/i.test(preview)) return { code };
        if (/sign|log|verif|code|otp|confirm|magic|link/i.test(preview)) {
          row.click();
          await sleep(2_000);
          const body = document.querySelector<HTMLElement>("div.a3s") ?? document.body;
          const found = pickCode(clean(body.innerText)) ?? undefined;
          const link = pickLink(body, siteHost);
          history.back();
          if (found) return { code: found };
          if (link) return { link };
          await sleep(1_000);
        }
      }
    }
    await sleep(3_000);
  }
  return { error: wrongAccountSeen ? `Gmail in this browser is signed in as ${accountEmail()}, not ${email}` : "no sign-in email arrived in time" };
}

export function startGmailReader() {
  if (window !== window.top || location.hostname !== "mail.google.com") return;
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "gmailReadCode") return false;
    void read(String(message.email ?? ""), String(message.host ?? ""), Number(message.sinceMs ?? Date.now() - 240_000), Date.now() + 75_000).then(sendResponse);
    return true;
  });
}
