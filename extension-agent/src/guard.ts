import { activeDialog, clean, deepAll, labelOf, visible } from "./dom";
import { compareTitles, looksLikeJob, namesRole, type Verdict } from "./match";

/**
 * Keeps the agent on the job it was sent for. A company's careers page lists many jobs, each with its own "Apply": which job a button or
 * a form belongs to is read from the page, and a button or form of another job is never pressed, filled in or sent.
 */

export interface Wanted {
  title: string;
  company?: string;
  location?: string;
  /** The title this site uses for the job, once the AI has matched the two. */
  also?: string;
}
export interface Judged {
  title: string;
  verdict: Verdict;
}

const BUTTONS = 'button, input[type="submit"], input[type="button"], a[role="button"], a[href], [role="button"]';
const HEADINGS = 'h1, h2, h3, h4, h5, h6, [role="heading"], [class*="title" i], strong, b, th';
const LEAVES = "a, span, p, div, li, dt, dd, td, label, em";

/** A button's words, without the arrows and icons around them. */
export const wordsOn = (el: HTMLElement) => clean((el as HTMLInputElement).value || el.getAttribute("aria-label") || el.innerText).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}!)]+$/gu, "").slice(0, 80);
/** Words that start an application. */
export const STARTS = /(^|\s)(easy apply|apply now|apply on (the )?(company|employer)|apply for (this )?job|apply to this job|apply with .+|quick apply|1-?click apply|i'?m interested|apply externally|apply)(\s|$)/i;
export const isApplyButton = (el: HTMLElement) => STARTS.test(wordsOn(el)) && !/\bapplied\b|filter|coupon|\bcode\b/i.test(wordsOn(el));

const compare = (w: Wanted, title: string): Judged => ({ title, verdict: w.also && clean(w.also).toLowerCase() === clean(title).toLowerCase() ? "same" : compareTitles(w.title, title, `${w.company ?? ""} ${w.location ?? ""}`) });
const fits = (j: Judged | null | undefined) => j?.verdict === "same" || j?.verdict === "close";
const isCompany = (w: Wanted, text: string) => !!w.company && (w.company.toLowerCase().includes(text.toLowerCase()) || text.toLowerCase().includes(w.company.toLowerCase()));

/** "Apply for DotNet Intern", "Application for the position of ...": the job a sentence names. "Apply to Oracle" names a company, not a job. */
function namedIn(text: string, w: Wanted): string | null {
  const m = clean(text).match(/^(?:easy |quick )?(?:apply(?:ing)?|application|job application)(?: now)?( for| to| as|:| -)(?: (?:the )?(?:position|role|post|job)(?: of|:)?)?(?: an?| the)? (.+)$/i);
  const title = m?.[2].replace(/\s+(position|role|job)$/i, "").trim();
  if (!title || isCompany(w, title)) return null;
  return (m![1].trim() === "to" ? namesRole(title) : looksLikeJob(title)) ? title : null;
}

const ownText = (el: HTMLElement) => clean([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" "));

/** The job titles shown in a block: named by its headings, else by its plain texts, else only a field of work. */
function titlesIn(box: HTMLElement, el: HTMLElement | null, w: Wanted): { named: Judged[]; weak: Judged[] } {
  const outside = (h: HTMLElement) => !el || (!h.contains(el) && !el.contains(h));
  const read = (selector: string, text: (h: HTMLElement) => string) =>
    deepAll<HTMLElement>(selector, box)
      .filter((h) => outside(h) && !h.closest("[data-cus-agent]"))
      .map((h) => ({ h, t: text(h) }))
      .map(({ h, t }) => ({ h, t: namedIn(t, w) ?? t }))
      .filter(({ h, t }) => looksLikeJob(t) && !isCompany(w, t) && visible(h))
      .map(({ t }) => t);
  const heads = read(HEADINGS, (h) => clean(h.innerText));
  const named = heads.filter(namesRole);
  const list = named.length ? named : read(LEAVES, ownText).filter(namesRole);
  return { named: list.map((t) => compare(w, t)), weak: heads.map((t) => compare(w, t)) };
}

const anotherApply = (box: HTMLElement, el: HTMLElement) => deepAll<HTMLElement>(BUTTONS, box).some((b) => b !== el && !b.contains(el) && !el.contains(b) && isApplyButton(b) && visible(b));

/** The job named closest to a button: inside its own card, never past the next card's Apply button. */
function jobNear(el: HTMLElement, w: Wanted, wholeCard: boolean): Judged | null {
  const own = namedIn(wordsOn(el), w);
  if (own) return compare(w, own);
  // A card that is one big link holds its own title.
  const inside = titlesIn(el, null, w).named;
  if (inside.length) return inside.find(fits) ?? inside[0];
  let found: Judged | null = null;
  let weak: Judged | null = null;
  for (let box = el.parentElement; box && box !== document.documentElement; box = box.parentElement) {
    if (anotherApply(box, el)) break;
    const here = titlesIn(box, el, w);
    const good = here.named.find(fits);
    if (good) return good;
    found ??= here.named[0] ?? null;
    if (found && !wholeCard) return found;
    weak ??= here.weak.find(fits) ?? here.weak[0] ?? null;
  }
  return found ?? weak;
}

/** The page is about the wanted job: its main heading or its browser title says so. */
export function pageIsOurs(w: Wanted): boolean {
  const heads = deepAll<HTMLElement>("h1").filter(visible).map((h) => clean(h.innerText));
  const title = clean(document.title.split(/[|–—·]|\s-\s/)[0]);
  return [...heads, title].some((t) => namesRole(t) && fits(compare(w, namedIn(t, w) ?? t)));
}

export interface Listing {
  /** The job's own Apply button, when the page lists several jobs and this is one of them. */
  match: HTMLElement | null;
  /** Other jobs that have an Apply button here. */
  others: string[];
  /** Whether one of them is certainly another job. */
  differs: boolean;
  /** Titles that could be the job, for the AI to decide between. */
  maybes: string[];
}

/** The jobs with an Apply button on this page. */
export function readListing(root: ParentNode, w: Wanted): Listing {
  const buttons = deepAll<HTMLElement>(BUTTONS, root).filter((b) => visible(b) && isApplyButton(b) && !b.closest("header, nav, footer")).slice(0, 150);
  const jobs = buttons.map((el) => ({ el, job: jobNear(el, w, false) })).filter((x): x is { el: HTMLElement; job: Judged } => !!x.job);
  const city = (w.location ?? "").split(",")[0].trim().toLowerCase();
  const rank = (x: { el: HTMLElement; job: Judged }) => {
    let card = x.el.parentElement;
    while (card?.parentElement && !anotherApply(card.parentElement, x.el)) card = card.parentElement;
    return (x.job.verdict === "same" ? 2 : 0) + (city && clean(card?.innerText).slice(0, 1500).toLowerCase().includes(city) ? 1 : 0);
  };
  const mine = jobs.filter((x) => fits(x.job) && !(x.el as HTMLButtonElement).disabled).map((x) => ({ ...x, rank: rank(x) })).sort((a, b) => b.rank - a.rank);
  // Two different titles that fit equally well ("Junior ..." and "Senior ..."): not a choice to make by order on the page.
  const tie = mine.filter((x) => x.rank === mine[0].rank && x.job.title.toLowerCase() !== mine[0].job.title.toLowerCase());
  const unsure = tie.length ? [mine[0], ...tie] : [];
  const others = [...new Set([...jobs.filter((x) => !fits(x.job)), ...unsure].map((x) => x.job.title))];
  return {
    match: unsure.length ? null : (mine[0]?.el ?? null),
    others,
    differs: jobs.some((x) => x.job.verdict === "different"),
    maybes: [...new Set([...unsure, ...jobs.filter((x) => x.job.verdict === "maybe")].map((x) => x.job.title))],
  };
}

/**
 * The other job a button belongs to, or null when it may be pressed. `onPortal`: a portal's own page for this job, where the Apply button
 * may be far from the title and may sit beside headings that are not jobs; only a list of other jobs counts there.
 */
export function otherJobOf(el: HTMLElement, w: Wanted, onPortal: boolean, listing?: Listing): string | null {
  const dialog = activeDialog();
  if (dialog?.contains(el)) return onPortal ? null : isApplyButton(el) ? otherJobOnForm(dialog, true, w) : null;
  if (isApplyButton(el)) {
    const job = jobNear(el, w, onPortal);
    if (fits(job)) return null;
    const { others } = listing ?? readListing(document, w);
    if (onPortal) return job && others.length > 1 ? job.title : null;
    if (others.length < 2 && pageIsOurs(w)) return null;
    // A page about one job may word its title differently; in a list, "nearly the same" is another job.
    if (job) return job.verdict === "different" || others.length > 1 ? job.title : null;
    // An Apply button that names no job, on a page that lists only other jobs.
    return others.length > 0 && !pageIsOurs(w) ? others[0] : null;
  }
  if (onPortal || el.closest("form")) return null;
  // A link that is another job's title, or a card's "View details".
  const label = wordsOn(el);
  const titles = titlesIn(el, null, w).named;
  const own = titles.length ? (titles.find(fits) ?? titles[0]) : namesRole(label) ? compare(w, label) : null;
  if (own) return fits(own) ? null : own.title;
  if (/^(view|see|read|know|more|open)\b.*\b(details?|more|job|info|description|position|opening)\b/i.test(label)) {
    const job = jobNear(el, w, false);
    return job?.verdict === "different" ? job.title : null;
  }
  return null;
}

/** A box for the position applied for. "Job title" on its own is the candidate's own past job on most forms. */
const POSITION = /\b(applying|applied|apply) for\b|\bselect (a |the |your )?(designation|position|job|role|opening|vacancy)\b|^(position|designation|vacancy|opening|job opening|post|job role|job profile)\b/i;
export const asksPosition = (label: string) => label.length < 80 && POSITION.test(label) && !/current|previous|present|last|recent|past/i.test(label);

/** The job the open form says it is for, when that is another job: from its heading, or from its (often locked) position box. */
export function otherJobOnForm(root: ParentNode, isDialog: boolean, w: Wanted): string | null {
  const heads = deepAll<HTMLElement>('h1, h2, h3, h4, h5, h6, legend, [role="heading"], [class*="title" i], [class*="heading" i]', root).filter((h) => visible(h) && !h.closest("[data-cus-agent]"));
  const named = heads.map((h) => namedIn(clean(h.innerText), w)).filter((t): t is string => !!t);
  if (!named.length) named.push(...(isDialog ? heads.slice(0, 1) : pageIsOurs(w) ? [] : heads.filter((h) => h.tagName === "H1")).map((h) => clean(h.innerText)).filter((t) => namesRole(t) && !isCompany(w, t)));
  const judged = named.map((t) => compare(w, t));
  if (judged.length && judged.every((j) => j.verdict === "different")) return judged[0].title;
  for (const el of deepAll<HTMLElement>('select, input, [role="combobox"]', root)) {
    if (!visible(el) || /^(checkbox|radio|file|submit|button|hidden)$/.test((el as HTMLInputElement).type ?? "") || !asksPosition(labelOf(el))) continue;
    const value = clean(el instanceof HTMLSelectElement ? el.selectedOptions[0]?.text : el instanceof HTMLInputElement ? el.value : el.innerText);
    if (value && namesRole(value) && compare(w, value).verdict === "different") return value;
  }
  return null;
}

/** The option of a "position applied for" list that is the wanted job. */
export const positionOption = (options: string[], w: Wanted): string | null => options.find((o) => compare(w, o).verdict === "same") ?? options.find((o) => fits(compare(w, o))) ?? null;

const ENQUIRY = /contact us|enquir|inquir|get in touch|feedback|newsletter|subscribe|write to us|reach (out|us)|request a (quote|call)|let'?s talk/i;
/** A field of the site's general contact or newsletter form: writing there is not applying. */
export function inEnquiryForm(el: HTMLElement): boolean {
  const form = el.closest("form");
  if (!form || form.querySelector('input[type="file"]')) return false;
  const text = clean(form.innerText).slice(0, 1500);
  if (/resume|\bcv\b|cover letter|apply|application|candidate/i.test(text)) return false;
  return ENQUIRY.test(text) || ENQUIRY.test(clean((form.previousElementSibling as HTMLElement | null)?.innerText).slice(0, 200)) || (/\bsubject\b/i.test(text) && !!form.querySelector("textarea"));
}

/** Whether an "Apply" button sends the form that holds these fields (not a job card elsewhere on the page). */
export function sendsForm(button: HTMLElement, fields: HTMLElement[]): boolean {
  const form = button.closest("form");
  if (form) return fields.some((f) => form.contains(f));
  for (let box = button.parentElement; box; box = box.parentElement) {
    if (anotherApply(box, button)) return false;
    if (fields.some((f) => box.contains(f))) return true;
  }
  return false;
}
