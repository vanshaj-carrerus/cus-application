import { clean, deepAll, press, say, sleep, visible, type Send } from "./linkedin-apply";
import type { ExternalTask } from "./external-apply";

/**
 * The Google half of "Continue with Google". A site's button opens Google's account chooser (a popup or a redirect) in
 * the candidate's own browser, where they are already signed in. This picks the candidate's account (matched by email),
 * and presses Continue on the plain "share your name and email" consent screen.
 *
 * It never types a password or a 2-step code, and it never approves a screen that asks for access to more than the
 * basic profile (Drive, Gmail, contacts, calendar, or "see, edit, create, delete"): those stay with the person.
 */

const BROAD_ACCESS = /drive|gmail|calendar|contacts|google photos|youtube|see, edit|create, and delete|delete your|manage your|full access/i;

export async function runGoogleChooserIfAsked(send: Send, task: ExternalTask) {
  const wanted = task.candidate.email?.trim().toLowerCase();
  let said = "";
  const note = async (text: string, quiet = false) => {
    if (said !== text) {
      said = text;
      await say(send, text, quiet);
    }
  };

  for (let i = 0; i < 40; i++) {
    await sleep(1_500);
    const page = clean(document.body?.innerText).toLowerCase();

    // The account chooser: one row per signed-in account.
    const rows = deepAll<HTMLElement>("[data-identifier], [data-email]").filter(visible);
    if (rows.length > 0) {
      const row = wanted ? rows.find((r) => (r.getAttribute("data-identifier") ?? r.getAttribute("data-email") ?? "").toLowerCase() === wanted) : undefined;
      if (row) {
        await note(`Google: choosing ${wanted}`);
        press((row.closest('li, [role="link"], [role="button"], div[jsname]') as HTMLElement | null) ?? row);
        await sleep(3_000);
        continue;
      }
      await note(`Google: ${wanted ?? "the candidate"} is not one of the signed-in accounts here. Choose the account yourself.`, true);
      continue;
    }

    // Not signed in: a password / sign-in box. That is the candidate's to type.
    if (deepAll('input[type="password"], input[type="email"]').some(visible)) {
      await note("Google: this browser is not signed in to the candidate's Google account. Sign in once and the run continues.", true);
      continue;
    }

    // The consent screen: "<site> wants to access your Google Account" for name, email and picture only.
    if (/wants to access your google account|sign in to|continue to|you.?re signing back in|choose what .* can access/.test(page)) {
      if (BROAD_ACCESS.test(page)) {
        await note("Google: this screen asks for more than basic profile access. Review and approve it yourself.", true);
        continue;
      }
      const go = deepAll<HTMLElement>('button, [role="button"]').find((b) => visible(b) && /^(continue|allow|confirm|yes, continue|next)$/.test(clean(b.textContent).toLowerCase()) || (/^continue as /.test(clean(b.textContent).toLowerCase()) && (!wanted || page.includes(wanted))));
      if (go) {
        await note("Google: approving basic sign-in (name and email)");
        press(go);
        await sleep(3_000);
      }
    }
  }
}
