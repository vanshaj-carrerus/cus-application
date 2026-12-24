import { clean, deepAll, press, sleep, visible } from "./dom";

/**
 * The provider half of "Continue with Google" / "Sign in with LinkedIn". The site's button leads (same tab or a pop-up) to the provider's own
 * page in the candidate's browser, where they are already signed in. This picks the candidate's account (matched by email) and presses
 * Continue / Allow on the plain "share your name and email" screen.
 *
 * It never types a password or a 2-step code, and it never approves a screen that asks for access to more than the basic profile (Drive,
 * Gmail, contacts, calendar, "see, edit, create, delete"): those stay with the person.
 */

const BROAD_ACCESS = /drive|gmail|calendar|contacts|google photos|youtube|see, edit|create, and delete|delete your|manage your|full access/i;

export type OAuthResult = "acted" | "blocked" | null;

/** One step on a provider page. result null: this page is not a provider sign-in page. */
export async function oauthStep(email: string | undefined, note: (text: string) => Promise<void>): Promise<{ result: OAuthResult; why?: string }> {
  const wanted = email?.trim().toLowerCase();
  const host = location.hostname;
  const page = clean(document.body?.innerText).toLowerCase();

  if (host === "accounts.google.com") {
    // The account chooser: one row per signed-in account.
    const rows = deepAll<HTMLElement>("[data-identifier], [data-email]").filter(visible);
    if (rows.length > 0) {
      const row = wanted ? rows.find((r) => (r.getAttribute("data-identifier") ?? r.getAttribute("data-email") ?? "").toLowerCase() === wanted) : undefined;
      if (row) {
        await note(`Google: choosing ${wanted}`);
        press((row.closest('li, [role="link"], [role="button"], div[jsname]') as HTMLElement | null) ?? row);
        await sleep(2_500);
        return { result: "acted" };
      }
      return { result: "blocked", why: `${wanted ?? "The candidate"} is not one of the Google accounts signed in to this browser. Choose the account yourself` };
    }
    // Not signed in: a password / sign-in box is the candidate's to type.
    if (deepAll('input[type="password"], input[type="email"]').some(visible)) return { result: "blocked", why: "This browser is not signed in to the candidate's Google account. Sign in once and the run continues" };
    // The consent screen: "<site> wants to access your Google Account" for name, email and picture only.
    if (/wants to access your google account|sign in to|continue to|you.?re signing back in|choose what .* can access/.test(page)) {
      if (BROAD_ACCESS.test(page)) return { result: "blocked", why: "Google is asking for more than basic profile access. Review and approve it yourself" };
      const go = deepAll<HTMLElement>('button, [role="button"]').find((b) => visible(b) && (/^(continue|allow|confirm|yes, continue|next)$/.test(clean(b.textContent).toLowerCase()) || (/^continue as /.test(clean(b.textContent).toLowerCase()) && (!wanted || page.includes(wanted)))));
      if (go) {
        await note("Google: approving the basic sign-in (name and email)");
        press(go);
        await sleep(2_500);
        return { result: "acted" };
      }
    }
    return { result: null };
  }

  // LinkedIn's "Sign in with LinkedIn": the candidate is signed in already, so it is one "Allow".
  if (/(^|\.)linkedin\.com$/.test(host) && /\/oauth\//.test(location.pathname)) {
    const allow = deepAll<HTMLElement>('button, input[type="submit"]').find((b) => visible(b) && /^allow$/i.test(clean((b as HTMLInputElement).value || b.textContent)));
    if (allow) {
      await note("LinkedIn: allowing the sign-in");
      press(allow);
      await sleep(2_500);
      return { result: "acted" };
    }
    if (deepAll('input[type="password"]').some(visible)) return { result: "blocked", why: "This browser is not signed in to LinkedIn. Sign in once and the run continues" };
  }
  return { result: null };
}
