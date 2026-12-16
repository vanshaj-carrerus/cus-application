import { setFieldValue, type AssistCandidate, type JobInfo } from "../../lib/automation/formEngine";
import { loadAgentState, rescue, saveAgentState } from "./ai-agent";
import { clean, deepAll, press, say, sleep, visible, waitFor, type Send } from "./linkedin-apply";
import type { JobCard } from "./linkedin-shared";

/**
 * The candidate's city (and job title) on LinkedIn's job search, set and CHECKED.
 *
 * The search address carries the title and a location, but LinkedIn only honours a location it recognises and otherwise falls
 * back to the account's own (often just "India"). So after the page loads:
 *   1. read what the page really shows for the location (the location box, or the chip beside the result count),
 *   2. if it is not the candidate's city, set it the way a person would: open the location control, type the city, pick the
 *      suggestion, confirm,
 *   3. if that does not stick either, hand the page to the AI, which sees the controls and finishes the job,
 *   4. whatever happens, results from other places are not used (see keepInPlace).
 * Quick scripted steps first; the AI is only asked when they fail, so a normal search costs no AI call at all.
 */

export interface LinkedInSearchSpec {
  keywords: string;
  location: string;
  dateLevel?: number;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const cityOf = (spec: LinkedInSearchSpec) => norm(spec.location.split(",")[0] ?? "");
const stateOf = (spec: LinkedInSearchSpec) => norm(spec.location.split(",")[1] ?? "");

const hint = (i: HTMLInputElement) => `${i.getAttribute("aria-label") ?? ""} ${i.placeholder} ${i.id} ${i.name}`.toLowerCase();
/** The page's top search bar (jobs / people search): never the location box, even when LinkedIn re-draws it. */
const inGlobalSearch = (i: HTMLElement) => !!i.closest('header, #global-nav, .global-nav, [role="search"], form[role="search"]') || /keyword|search by title|jobs-search-box/.test(`${(i as HTMLInputElement).id} ${i.getAttribute("aria-label") ?? ""}`.toLowerCase());
/** A box with a "Location" heading above it, in the pop-up the place chip opens. */
const hasLocationHeading = (i: HTMLElement) => {
  for (let box: HTMLElement | null = i.parentElement, up = 0; box && up < 6; up++, box = box.parentElement) {
    if (deepAll<HTMLElement>("*", box).some((el) => el.children.length === 0 && /^location$/i.test(clean(el.textContent)))) return true;
  }
  return false;
};
const locationInput = () =>
  deepAll<HTMLInputElement>("input").find((i) => visible(i) && !i.disabled && /^(text|search|)$/.test(i.type) && !inGlobalSearch(i) && (/city|state|zip|location/.test(hint(i)) || hasLocationHeading(i)));
const titleInput = () => deepAll<HTMLInputElement>("input").find((i) => visible(i) && !i.disabled && /search by title|title, skill|keyword|search jobs/.test(hint(i)));

/** The control beside "99+ results" that shows the place ("India ▾") and opens the location picker. */
function locationChip(): HTMLElement | undefined {
  const count = deepAll<HTMLElement>("span, div, p").find((el) => el.children.length === 0 && visible(el) && /^\d[\d,]*\+?\s+results?$/i.test(clean(el.textContent)));
  const scope = count?.parentElement?.parentElement ?? count?.parentElement;
  return scope ? deepAll<HTMLElement>('button, [role="button"], a, [aria-haspopup]', scope).find((b) => visible(b) && !/results?$/i.test(clean(b.textContent)) && clean(b.textContent).length > 1) : undefined;
}

/** What the page says the location is right now. */
const shownLocation = () => clean([locationInput()?.value, locationChip()?.textContent].filter(Boolean).join(" "));

const sameTitle = (shown: string, wanted: string) => {
  const stem = (s: string) => norm(s).replace(/\b(developer|engineer|programmer)s?\b/g, "dev").split(" ").filter(Boolean);
  const w = stem(wanted);
  const have = new Set(stem(shown));
  return w.length > 0 && w.filter((x) => have.has(x)).length / w.length >= 0.6;
};

/** Puts text in a box the way typing would. A page that refuses the direct way (the "illegal invocation" a re-drawn box can raise) gets it typed through the browser's own edit command. */
async function typeText(box: HTMLInputElement, value: string) {
  box.focus();
  try {
    box.select();
    setFieldValue(box, value);
  } catch {
    try {
      box.select();
      if (!document.execCommand("insertText", false, value)) {
        box.value = value;
        box.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } catch {
      /* the box refused every way: the check below and the caller deal with it */
    }
  }
  await sleep(250);
  if (box.value !== value) {
    try {
      box.select();
      document.execCommand("insertText", false, value);
    } catch {
      /* same */
    }
  }
}

const pressKey = (el: Element | undefined, k: string) => {
  for (const t of ["keydown", "keypress", "keyup"]) el?.dispatchEvent(new KeyboardEvent(t, { key: k, code: k, keyCode: k === "Enter" ? 13 : 40, bubbles: true }));
};

/** Every plain text box showing now, so the one a click opens can be told from the ones that were already there. */
const textBoxes = () => deepAll<HTMLInputElement>("input").filter((i) => visible(i) && !i.disabled && /^(text|search|)$/.test(i.type));

/** The location box: already on the page, or opened by the "India ▾" chip (a pop-up with the box, "Recent" and "Try searching for"). */
async function openLocationBox(send: Send): Promise<HTMLInputElement | undefined> {
  const known = locationInput();
  if (known) return known;
  const chip = locationChip();
  if (!chip) return undefined;
  await say(send, `LinkedIn: opening the location picker (shows "${clean(chip.textContent)}")`, true);
  press(chip);
  // Only a box with a "Location" heading counts. A box that merely appeared (LinkedIn re-draws its top search bar) is not the one.
  const box = await waitFor(locationInput, 3_000);
  if (!box) await say(send, "LinkedIn: the location picker did not open a Location box", true);
  return box ?? undefined;
}

const HEADING = /^(location|recent|recent searches|try searching for|suggested|suggestions|popular)$/i;

/** The suggestions under the box: the short lines of text in the pop-up that holds it, each with the thing to press. */
function suggestionsFor(input: HTMLInputElement): Array<{ text: string; target: HTMLElement }> {
  let box: HTMLElement | null = input.parentElement;
  for (let up = 0; box && up < 7; up++, box = box.parentElement) {
    const found = new Map<HTMLElement, string>();
    for (const el of deepAll<HTMLElement>("*", box)) {
      if (el === input || el.children.length > 0 || !visible(el)) continue;
      const text = clean(el.textContent);
      if (text.length < 2 || text.length > 80 || HEADING.test(text)) continue;
      const target = el.closest<HTMLElement>('[role="option"], li, button, a, [role="button"]') ?? el;
      if (target.contains(input)) continue;
      found.set(target, text);
    }
    if (found.size >= 2) return [...found].map(([target, text]) => ({ text, target }));
  }
  return [];
}

/**
 * Types the candidate's place (city, state, country from their profile) into the location box and takes the right suggestion.
 * The obvious match ("Ahmedabad, Gujarat, India" exactly) is taken straight away; when the choice is not obvious (Greater
 * Ahmedabad Area? a recent search? another Ahmedabad?) the AI picks from the list.
 */
async function typeLocation(spec: LinkedInSearchSpec, send: Send): Promise<void> {
  const city = cityOf(spec);
  const input = await openLocationBox(send);
  if (!input) return;
  await say(send, `LinkedIn: found the Location box (holds "${input.value}")`, true);
  await say(send, `LinkedIn: setting the location to ${spec.location}`);

  for (const query of [...new Set([spec.location, spec.location.split(",")[0]])]) {
    await typeText(input, query);
    const listed = await waitFor(() => {
      const all = suggestionsFor(input).filter((s) => norm(s.text).includes(city));
      return all.length > 0 ? all : null;
    }, 4_000);
    if (!listed) {
      await say(send, `LinkedIn: no suggestions for "${query}"`, true);
      continue;
    }
    await say(send, `LinkedIn: suggestions: ${listed.map((s) => s.text).join(" | ")}`, true);

    let pick = listed.find((s) => norm(s.text) === norm(spec.location));
    if (!pick && listed.length > 0) {
      const reply = await send<{ index?: number | null }>({
        type: "liApplyAnswers",
        job: { title: spec.keywords, company: "" },
        request: { action: "choose", question: `Choose the suggestion that is the candidate's own place: ${spec.location}`, options: listed.map((s) => s.text) },
      });
      pick = typeof reply?.index === "number" ? listed[reply.index] : listed.find((s) => norm(s.text).includes(stateOf(spec) || city));
    }
    if (pick) {
      await say(send, `LinkedIn: choosing "${pick.text}"`, true);
      press(pick.target);
      break;
    }
  }
  await sleep(700);
  // A pop-up applies the place with its own button, when it has one.
  const confirm = deepAll<HTMLElement>("button").find((b) => visible(b) && /^(show \d*.*results?|apply|done|search|update)$/i.test(clean(b.textContent)) && !!b.closest('[role="dialog"], [class*="artdeco-dropdown" i], [class*="popover" i], form'));
  if (confirm) press(confirm);
}

/** Jobs from the candidate's place only: the city, its state, or remote. Whatever LinkedIn put in from another city is dropped. */
export function keepInPlace(jobs: JobCard[], spec: LinkedInSearchSpec): JobCard[] {
  const city = cityOf(spec);
  const state = stateOf(spec);
  if (!city) return jobs;
  return jobs.filter((j) => {
    const place = norm(j.location ?? "");
    return !place || place.includes(city) || (!!state && place.includes(state)) || /remote/.test(place) || /^india$/.test(place);
  });
}

export interface LinkedInSearchResult {
  confirmed: boolean;
  shown: string;
}

/**
 * LinkedIn only honours a place in the address when it is given as its place number (geoId). Its own place search says which
 * number a city has, so the search is reopened with it: no location picker to drive. Once per search per ten minutes; any
 * trouble returns false and the picker route below takes over.
 */
async function openWithPlace(spec: LinkedInSearchSpec, send: Send): Promise<boolean> {
  const guard = `cusLiGeo:${norm(spec.keywords)}|${cityOf(spec)}`;
  if (Date.now() - Number(sessionStorage.getItem(guard) ?? 0) < 10 * 60_000) return false;
  sessionStorage.setItem(guard, String(Date.now()));
  try {
    await say(send, `LinkedIn: looking up the place number for ${spec.location}`, true);
    const city = spec.location.split(",")[0].trim();
    const res = await fetch(`/jobs-guest/api/typeaheadHits?typeaheadType=GEO&query=${encodeURIComponent(city)}`, { credentials: "include" });
    if (!res.ok) return false;
    const hits = (await res.json()) as Array<{ id?: string | number; displayName?: string }>;
    const place = (Array.isArray(hits) ? hits : []).filter((h) => h.id && h.displayName && norm(h.displayName).includes(cityOf(spec)));
    const best = place.find((h) => norm(h.displayName ?? "") === norm(spec.location)) ?? place.find((h) => !!stateOf(spec) && norm(h.displayName ?? "").includes(stateOf(spec))) ?? place[0];
    if (!best) return false;
    const url = new URL(location.href);
    if (url.searchParams.get("geoId") === String(best.id)) return false;
    url.searchParams.set("geoId", String(best.id));
    url.searchParams.set("location", best.displayName ?? spec.location);
    await say(send, `LinkedIn: reopening the search in "${best.displayName}"`, true);
    location.assign(url.href);
    return true;
  } catch {
    return false;
  }
}

export async function applyLinkedInSearch(spec: LinkedInSearchSpec | undefined, send: Send, candidate: AssistCandidate | undefined): Promise<LinkedInSearchResult> {
  if (!spec) return { confirmed: true, shown: "" };
  const city = cityOf(spec);
  const confirmed = () => !city || norm(shownLocation()).includes(city);
  // The page may still be drawing: give the location control a moment to appear before judging it.
  await waitFor(() => locationInput() ?? locationChip(), 8_000);

  // Title: the address carries it, so this only repairs a page that shows something else.
  const title = titleInput();
  if (title && spec.keywords && title.value && !sameTitle(title.value, spec.keywords)) {
    await say(send, `LinkedIn: setting the search to "${spec.keywords}"`, true);
    await typeText(title, spec.keywords);
    pressKey(title, "Enter");
    await sleep(2_500);
  }

  // The quick way: ask LinkedIn which place the city is and open the search with that place already in the address.
  if (!confirmed() && (await openWithPlace(spec, send))) return new Promise<LinkedInSearchResult>(() => undefined); // the new page picks the task up again

  // Scripted attempts, at most two per search (the count survives the page reloading and is forgotten after ten minutes).
  const guard = `cusLiSearch:${norm(spec.keywords)}|${city}`;
  const [seen, seenAt] = (sessionStorage.getItem(guard) ?? "0|0").split("|").map(Number);
  for (let attempt = Date.now() - seenAt > 10 * 60_000 ? 0 : seen; attempt < 2 && !confirmed(); attempt++) {
    sessionStorage.setItem(guard, `${attempt + 1}|${Date.now()}`);
    const before = location.href;
    await typeLocation(spec, send);
    await waitFor(() => confirmed() || location.href !== before, 6_000);
    await sleep(1_500);
  }
  if (confirmed()) return { confirmed: true, shown: shownLocation() };

  // The scripted way did not stick: the AI looks at the page and finishes the job (once or twice per search).
  if (candidate) {
    const info: JobInfo = { title: spec.keywords, company: "" };
    const jobId = `search:${norm(spec.keywords)}|${city}`;
    const state = loadAgentState(jobId);
    if (state.rescues < 2) {
      state.rescues += 1;
      saveAgentState(jobId, state);
      await rescue(send, candidate, info, state, jobId, `The LinkedIn job search must show the location "${spec.location}" but it shows "${shownLocation() || "India (the account's default)"}". Set the location filter to ${spec.location}: open the location control, fill it with SEARCH_LOCATION, choose the matching suggestion and confirm. Do not apply to any job.`, {
        SEARCH_LOCATION: spec.location,
        SEARCH_TITLE: spec.keywords,
      });
      await sleep(2_000);
    }
  }
  return { confirmed: confirmed(), shown: shownLocation() };
}
