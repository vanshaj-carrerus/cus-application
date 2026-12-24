/**
 * Sends one application email from the candidate's own Gmail. The background worker opens Gmail's compose window in a tab
 * (https://mail.google.com/mail/u/N/?view=cm&to=...&su=...&body=...) and asks this script to finish it:
 *   1. check the tab is signed in as the candidate (never send from anyone else's account),
 *   2. check To, Subject and the message are what was asked for (fill whatever Gmail did not),
 *   3. attach the candidate's resume and wait until Gmail shows it,
 *   4. press Send and wait for Gmail's "Message sent".
 * It answers { ok } only when Gmail confirmed the send; { maybeSent } when Send was pressed but nothing confirmed it, so that nobody
 * sends a second copy by retrying.
 */

interface SendRequest {
  type: "agent:gmailSend";
  candidateEmail: string;
  to: string;
  subject: string;
  body: string;
  resume: { name: string; mime: string; base64: string };
}

interface SendReply {
  ok?: boolean;
  maybeSent?: boolean;
  wrongAccount?: boolean;
  error?: string;
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";

async function waitFor<T>(find: () => T | null | undefined | false, ms: number): Promise<T | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = find();
    if (found) return found;
    await sleep(400);
  }
  return null;
}

/** The Gmail account of this tab: from the account button, else from the tab title ("Inbox (3) - name@gmail.com - Gmail"). */
function accountEmail(): string | undefined {
  const button = document.querySelector<HTMLElement>('a[aria-label*="Google Account" i], a[href*="SignOutOptions"]');
  const fromButton = /[\w.+-]+@[\w.-]+\.\w+/.exec(button?.getAttribute("aria-label") ?? "")?.[0];
  return (fromButton ?? /[\w.+-]+@[\w.-]+\.\w+/.exec(document.title)?.[0])?.toLowerCase();
}

/** A real click: Gmail's own buttons listen for mouse events, not only "click". */
function press(el: HTMLElement) {
  const init = { bubbles: true, cancelable: true, composed: true, view: window };
  for (const type of ["mousedown", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, init));
}

const composeBody = () => document.querySelector<HTMLElement>('div[aria-label="Message Body"][contenteditable="true"], div[role="textbox"][aria-label*="Message Body" i], div[g_editable="true"][role="textbox"]');
const subjectBox = () => document.querySelector<HTMLInputElement>('input[name="subjectbox"], input[aria-label="Subject"]');
const recipientsText = () => clean([...document.querySelectorAll<HTMLElement>("[email], input[name='to'], textarea[name='to']")].map((el) => `${el.getAttribute("email") ?? ""} ${(el as HTMLInputElement).value ?? ""} ${el.textContent ?? ""}`).join(" ")).toLowerCase();
const sendButton = () =>
  [...document.querySelectorAll<HTMLElement>('div[role="button"][aria-label^="Send" i], div[role="button"][data-tooltip^="Send" i], button[aria-label^="Send" i]')].find((b) => visible(b) && !/schedule|more send/i.test(`${b.getAttribute("aria-label")} ${b.getAttribute("data-tooltip")}`));

async function typeInto(el: HTMLElement, text: string) {
  el.focus();
  document.execCommand("selectAll", false);
  document.execCommand("insertText", false, text);
  await sleep(300);
}

function fileFrom(resume: SendRequest["resume"]): File {
  return new File([Uint8Array.from(atob(resume.base64), (c) => c.charCodeAt(0))], resume.name, { type: resume.mime });
}

async function sendMail(req: SendRequest): Promise<SendReply> {
  const wanted = req.candidateEmail.trim().toLowerCase();

  // 1. Whose Gmail is this?
  const who = await waitFor(accountEmail, 25_000);
  if (!who) return { error: "Could not tell which Gmail account this tab is signed in to, so nothing was sent" };
  if (who !== wanted) return { wrongAccount: true, error: `Gmail in this tab is ${who}, not the candidate's ${wanted}` };

  // 2. The compose window, with To / Subject / message as asked.
  const body = await waitFor(composeBody, 30_000);
  if (!body) return { error: "Gmail's compose window did not open" };
  await sleep(1_200);
  const subject = subjectBox();
  if (subject && clean(subject.value) !== clean(req.subject)) {
    subject.focus();
    subject.value = req.subject;
    subject.dispatchEvent(new Event("input", { bubbles: true }));
    subject.dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (clean(body.innerText).length < 40) await typeInto(body, req.body);
  if (!recipientsText().includes(req.to.toLowerCase())) {
    const to = document.querySelector<HTMLInputElement>('input[aria-label*="To" i][role="combobox"], input[name="to"], textarea[name="to"], input[aria-label*="Recipients" i]');
    if (!to) return { error: "Could not find the To box in Gmail" };
    to.focus();
    document.execCommand("insertText", false, req.to);
    to.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
    await sleep(800);
    if (!recipientsText().includes(req.to.toLowerCase())) return { error: `Could not put ${req.to} in the To box` };
  }
  // The message must really be in the window before anything is sent.
  const firstWords = clean(req.body).slice(0, 25).toLowerCase();
  if (!clean(body.innerText).toLowerCase().includes(firstWords)) return { error: "The message text is not in Gmail's compose window, so nothing was sent" };

  // 3. The resume.
  const input = await waitFor(() => document.querySelector<HTMLInputElement>('input[type="file"][name="Filedata"], input[type="file"]'), 15_000);
  if (!input) return { error: "Could not find Gmail's attach control, so nothing was sent" };
  const transfer = new DataTransfer();
  transfer.items.add(fileFrom(req.resume));
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  const stem = req.resume.name.replace(/\.[a-z0-9]+$/i, "").toLowerCase();
  const attached = await waitFor(() => {
    const text = clean(document.body.innerText).toLowerCase();
    return text.includes(stem) && !/uploading|attaching/.test(text.slice(text.indexOf(stem) - 60, text.indexOf(stem) + 80));
  }, 60_000);
  if (!attached) return { error: "The resume did not finish attaching in Gmail, so nothing was sent" };
  await sleep(2_000);

  // 4. Send, and wait for Gmail to say so.
  const button = await waitFor(sendButton, 10_000);
  if (!button) return { error: "Could not find Gmail's Send button, so nothing was sent" };
  press(button);
  const confirmed = () => {
    const text = clean(document.body.innerText);
    return /message sent|your message has been sent/i.test(text) || (!composeBody() && !subjectBox());
  };
  if (await waitFor(confirmed, 20_000)) return { ok: true };
  // Not confirmed: Ctrl+Enter is Gmail's own shortcut for Send, if the button press was ignored and the message is still there.
  if (composeBody() && !/message sent/i.test(document.body.innerText)) {
    body.focus();
    body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, ctrlKey: true, bubbles: true }));
    if (await waitFor(confirmed, 15_000)) return { ok: true };
  }
  return { maybeSent: true, error: "Send was pressed but Gmail did not confirm that the message was sent" };
}

export function startGmailSender() {
  if (window !== window.top || location.hostname !== "mail.google.com") return;
  chrome.runtime.onMessage.addListener((message: SendRequest, _sender, sendResponse) => {
    if (message?.type !== "agent:gmailSend") return false;
    void sendMail(message).then(sendResponse, (err) => sendResponse({ error: err instanceof Error ? err.message : "Could not send" }));
    return true;
  });
}
