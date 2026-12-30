import { bestOption, clean, deepAll, errorNear, labelOf, normText, press, setNative, sleep, visible, waitFor } from "./dom";

/**
 * Forms, any form. Every field on the page (or in the open pop-up) is read with its question, options, current value and error. The
 * obvious ones (name, email, phone...) are typed from the candidate's details; everything else is a question for the AI, whose answers
 * are put into the right kind of control: box, list, round button, tick box, search-as-you-type list or file chooser.
 */

export interface Candidate {
  name: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  city?: string;
  state?: string;
  country?: string;
  postalCode?: string;
  linkedinUrl?: string;
  githubUrl?: string;
  portfolioUrl?: string;
}

export interface Question {
  id: string;
  label: string;
  type: string;
  options?: string[];
  required?: boolean;
  current?: string;
  error?: string;
  hint?: { pattern?: string; inputMode?: string; maxLength?: number; min?: string; max?: string; placeholder?: string };
}
export interface Answer {
  id: string;
  value?: string;
  checked?: boolean;
  missing?: boolean;
}

type Kind = "text" | "select" | "radio" | "checkbox" | "combobox" | "file";
export interface Field {
  id: string;
  kind: Kind;
  el: HTMLElement;
  /** The choices: real round buttons, or plain elements with role="radio". */
  radios?: Array<{ input: HTMLElement; text: string }>;
  q: Question;
  /** True when this field needs an answer now (empty, unchosen or showing an error). */
  needs: boolean;
}

const NUMERIC = /how many|number of|years?\b|months?\b|\bdays?\b|\bctc\b|\blpa\b|salary|compensation|notice period|\bage\b|percentage|\bgpa\b|\bcgpa\b/i;
const PLACEHOLDER = /^[\s\-–—.]*((select|choose|pick|please)\b.*)?$/i;
/** "Select an option", "--": an entry that means nothing is chosen yet. */
const isPlaceholder = (o?: HTMLOptionElement | null) => !o || o.value === "" || PLACEHOLDER.test(clean(o.text));

const PHONE = /phone|mobile|contact (number|no\b)|telephone|whats ?app|\bcell\b/i;
const digitsOf = (s: string) => s.replace(/\D/g, "");
/** A phone box that shows only its country's code ("+91") is still empty. */
const onlyDialCode = (value: string, type: string, label: string) => (type === "tel" || PHONE.test(label)) && /^\s*\(?\+/.test(value) && digitsOf(value).length <= 4;
/** A drop-down built by the page itself (no box to type in): it is opened to see and pick its choices. */
export const isCustomList = (f: Field) => f.kind === "combobox" && !(f.el instanceof HTMLInputElement) && !f.el.querySelector("input:not([type=hidden])");
/** "Years of experience" that starts at 0 has not been answered: 0 is what the site put there. */
const untouchedZero = (el: HTMLElement, value: string, label: string) => /experience/i.test(label) && /^0(\s*(years?|yrs?))?$/i.test(value.trim()) && !el.dataset.cusAnswered;

const isOn = (el: HTMLElement) => (el instanceof HTMLInputElement ? el.checked : el.getAttribute("aria-checked") === "true");

/** A box placed outside the page and out of the keyboard's reach: it is there to catch bots, no person sees or fills it. */
function outOfReach(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  return (r.right + scrollX < 0 || r.bottom + scrollY < 0) && (el.tabIndex === -1 || !!el.closest('[aria-hidden="true"]'));
}

const radioText = (r: HTMLInputElement): string => {
  const root = r.getRootNode() as Document | ShadowRoot;
  const byFor = r.id ? root.querySelector<HTMLElement>(`label[for="${CSS.escape(r.id)}"]`) : null;
  return clean(byFor?.textContent || r.closest("label")?.textContent || r.getAttribute("aria-label") || r.value || r.nextSibling?.textContent);
};

const isNoise = (el: HTMLElement, inDialog: boolean) => !inDialog && !!el.closest('header, nav, [role="search"], [role="banner"], footer');

/** Every field in `root` with its question. */
export function collectFields(root: ParentNode, inDialog: boolean): Field[] {
  const out: Field[] = [];
  const groups = new Set<string>();
  let n = 0;
  for (const el of deepAll<HTMLElement>("input, select, textarea, [role='combobox']:not(input), [role='radiogroup'], [contenteditable='true']", root)) {
    const input = el as HTMLInputElement;
    const type = (input.type || "").toLowerCase();
    if (/^(hidden|submit|button|image|reset|password)$/.test(type) || input.disabled || el.getAttribute("aria-disabled") === "true" || (input as HTMLInputElement).readOnly) continue;
    if (type !== "file" && !visible(el)) {
      // Round buttons and tick boxes are often hidden under a styled label: judge them by that label.
      const styled = (type === "radio" || type === "checkbox") && visible(el.closest("label") ?? el.parentElement);
      if (!styled) continue;
    }
    if (isNoise(el, inDialog)) continue;
    if (type !== "file" && type !== "radio" && type !== "checkbox" && outOfReach(el)) continue;
    const group = el.getAttribute("role") === "radiogroup";
    const choices = group ? [...el.querySelectorAll<HTMLElement>('[role="radio"]')].filter(visible) : [];
    // A group of real round buttons is read from the buttons themselves.
    if (group && (choices.length === 0 || el.querySelector('input[type="radio"]'))) continue;
    const id = `f${++n}`;
    const required = input.required || el.getAttribute("aria-required") === "true";
    const hint = { pattern: input.pattern || undefined, inputMode: input.inputMode || undefined, maxLength: input.maxLength > 0 ? input.maxLength : undefined, min: input.min || undefined, max: input.max || undefined, placeholder: input.placeholder || undefined };

    if (group) {
      const opts = choices.map((r) => ({ input: r, text: clean(r.getAttribute("aria-label") || r.innerText) }));
      const err = errorNear(el);
      out.push({ id, kind: "radio", el, radios: opts, q: { id, label: labelOf(el), type: "radio", options: opts.map((o) => o.text), required, error: err || undefined, current: opts.find((o) => isOn(o.input))?.text }, needs: !opts.some((o) => isOn(o.input)) || !!err });
      continue;
    }
    if (type === "radio") {
      const name = input.name || labelOf(el);
      const key = `${name}|${input.form?.id ?? ""}`;
      if (groups.has(key)) {
        n--;
        continue;
      }
      groups.add(key);
      const radios = deepAll<HTMLInputElement>('input[type="radio"]', root).filter((r) => (r.name || labelOf(r)) === name && (visible(r) || visible(r.closest("label") ?? r.parentElement)));
      const group = el.closest('fieldset, [role="radiogroup"], [role="group"]') as HTMLElement | null;
      const label = clean(group?.querySelector("legend")?.textContent) || clean(group?.getAttribute("aria-label")) || labelOf(group ?? el).replace(radios.map(radioText).join(" "), "").slice(0, 300) || name;
      const opts = radios.map((r) => ({ input: r, text: radioText(r) }));
      const err = errorNear(group ?? el);
      out.push({ id, kind: "radio", el, radios: opts, q: { id, label, type: "radio", options: opts.map((o) => o.text), required, error: err || undefined, current: opts.find((o) => o.input.checked)?.text }, needs: !opts.some((o) => o.input.checked) || !!err });
      continue;
    }
    if (type === "checkbox") {
      const label = labelOf(el).slice(0, 300);
      const err = errorNear(el);
      out.push({ id, kind: "checkbox", el, q: { id, label, type: "checkbox", required, current: input.checked ? "checked" : "", error: err || undefined }, needs: false });
      continue;
    }
    if (type === "file") {
      out.push({ id, kind: "file", el, q: { id, label: labelOf(el) || input.accept || "file", type: "file", required, hint: { placeholder: input.accept || undefined } }, needs: (input.files?.length ?? 0) === 0 });
      continue;
    }
    if (el instanceof HTMLSelectElement) {
      const options = [...el.options].filter((o) => !isPlaceholder(o)).map((o) => clean(o.text));
      const chosen = el.selectedOptions[0];
      const unset = isPlaceholder(chosen);
      const err = errorNear(el);
      const label = labelOf(el);
      out.push({ id, kind: "select", el, q: { id, label, type: "select", options, required, current: unset ? "" : clean(chosen.text), error: err || undefined }, needs: unset || !!err || (options.length > 1 && untouchedZero(el, clean(chosen?.text), label)) });
      continue;
    }
    const combo = el.getAttribute("role") === "combobox" || input.getAttribute("aria-autocomplete") === "list" || !!input.list || input.getAttribute("aria-haspopup") === "listbox";
    const err = errorNear(el);
    const typed = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
    const shown = typed ? el.value : clean(el.innerText).replace(/^\u200b$/, "");
    // "Select your experience" in a drop-down means nothing is chosen yet.
    const value = !typed && !el.isContentEditable && PLACEHOLDER.test(shown) ? "" : shown;
    const label = labelOf(el);
    const q: Question = { id, label, type: combo ? "combobox" : el instanceof HTMLTextAreaElement || el.isContentEditable ? "textarea" : type === "number" ? "number" : type === "date" ? "date" : "text", required, current: value, error: err || undefined, hint };
    if (input.list) q.options = [...input.list.options].map((o) => o.value).slice(0, 40);
    out.push({ id, kind: combo ? "combobox" : "text", el, q, needs: !clean(value) || !!err || onlyDialCode(value, type, label) || untouchedZero(el, value, label) });
  }
  return out;
}

/* ── obvious answers, typed from the candidate's details with no AI ───── */

export function quickAnswer(f: Field, c: Candidate, hasCountryCode: boolean): string | null {
  const typed = ((f.el as HTMLInputElement).type || "").toLowerCase();
  const dialCode = onlyDialCode(f.q.current ?? "", typed, f.q.label) ? digitsOf(f.q.current ?? "") : "";
  if (f.kind !== "text" || f.q.type === "textarea" || (f.q.error && !dialCode)) return null;
  const l = f.q.label.toLowerCase();
  // Someone else's details, or a question that only mentions one of these words.
  if (/reference|referr|referee|manager|supervisor|emergency|guardian|parent|spouse|next of kin|\bext(ension)?\b|birth|relocat|\bhear\b|\bheard\b|\b(company|employer|school|college|university)('s)? (name|phone|e-?mail)/.test(l)) return null;
  if (/(company|employer|job|school|college)/.test(l) && !/e-?mail|phone|name/.test(l)) return null;
  if (/first name|given name|forename/.test(l)) return c.firstName ?? null;
  if (/last name|surname|family name/.test(l)) return c.lastName ?? null;
  if (typed === "email" || /e-?mail/.test(l)) return c.email ?? null;
  if (typed === "tel" || PHONE.test(l)) {
    if (!c.phone) return null;
    const digits = digitsOf(c.phone);
    // The box already holds a country's code: the number goes after it, unless the candidate's number has its own.
    if (dialCode) return c.phone.trim().startsWith("+") || (digits.length > 10 && digits.startsWith(dialCode)) ? `+${digits}` : `+${dialCode}${digits.replace(/^0+/, "")}`;
    const max = f.q.hint?.maxLength;
    if (max && max < digits.length) return digits.slice(-max);
    return hasCountryCode && digits.length > 10 ? digits.slice(-10) : c.phone;
  }
  if (/^(full |legal |your )?name\b|^name$/.test(l.trim())) return c.name;
  if (/\bcity\b|town/.test(l) && !/state/.test(l)) return c.city ?? null;
  if (/\bstate\b|province/.test(l) && !/united|\bstate (your|the|any|if|why|how|what|whether|briefly)\b/.test(l)) return c.state ?? null;
  if (/postal|zip|pin ?code/.test(l)) return c.postalCode ?? null;
  if (/linkedin/.test(l)) return c.linkedinUrl ?? null;
  if (/github/.test(l)) return c.githubUrl ?? null;
  if (/portfolio|website|personal (site|page)/.test(l)) return c.portfolioUrl ?? c.githubUrl ?? c.linkedinUrl ?? null;
  return null;
}

/** Tick boxes whose answer never depends on the candidate. */
export function quickCheckbox(f: Field): boolean | null {
  const l = f.q.label.toLowerCase();
  const checked = (f.el as HTMLInputElement).checked;
  if (/follow .*(company|stay up to date|updates)|newsletter|marketing|job alerts?|similar jobs|receive .*(e-?mail|sms|text|messages|calls|offers)|keep me (informed|updated)/.test(l)) return checked ? false : null;
  // A statement about the person, or one that refuses: a question for the AI, never ticked by its wording.
  if (/disabilit|veteran|gender|\brace\b|ethnic|\b(do|does|did|am|is|are|will|would|have|has) not\b|n'?t\b|decline/.test(l)) return null;
  if (!checked && /(agree|consent|terms|privacy|certif|acknowledge|i confirm|i understand|accurate|true and)/.test(l)) return true;
  return null;
}

/* ── putting answers into controls ────────────────────────────────────── */

const plain = (value: string, around: string): string | null => {
  const m = value.replace(/(\d),(?=\d)/g, "$1").match(/(\d+(?:\.\d+)?)\s*(days?|weeks?|months?|years?|yrs?|lpa|lakhs?)?/i);
  if (!m) return null;
  let v = Number(m[1]);
  const unit = (m[2] ?? "").toLowerCase();
  if (/\bdays?\b/i.test(around) && /^months?$/.test(unit)) v *= 30;
  else if (/\bdays?\b/i.test(around) && /^weeks?$/.test(unit)) v *= 7;
  return String(v);
};

/** A box that asks for a figure gets the plain number, whatever words or units came with it. */
export const figureFor = (f: Field, value: string): string => {
  const typed = ((f.el as HTMLInputElement).type || "").toLowerCase();
  const wantsNumber = typed === "number" || /numeric|decimal/.test((f.el as HTMLInputElement).inputMode ?? "") || (NUMERIC.test(f.q.label) && f.kind === "text" && f.q.type !== "textarea");
  if (!wantsNumber || /^\d+(\.\d+)?$/.test(value.trim())) return value;
  if (value.trim().split(/\s+/).length > 4) return value;
  // "Java 8" is not a figure; "₹ 5,00,000", "about 3 years" and "at least 2" are.
  if (typed !== "number" && !/^((approx\w*|about|around|over|more than|less than|at least|~|rs\.?|inr|usd|eur|gbp|[$₹€£])\s*)*\d/i.test(value.trim())) return value;
  return plain(value, f.q.label) ?? value;
};

const LIST_OPTIONS = '[role="option"], [role="menuitemradio"]';
async function openList(el: HTMLElement): Promise<HTMLElement[]> {
  const seen = new Set(deepAll<HTMLElement>(LIST_OPTIONS).filter(visible));
  press(el);
  return (await waitFor(() => {
    const now = deepAll<HTMLElement>(LIST_OPTIONS).filter((o) => visible(o) && !seen.has(o));
    return now.length ? now : null;
  }, 2_000, 150)) ?? [];
}
function closeList(el: HTMLElement) {
  for (const at of new Set([document.activeElement ?? el, el])) at.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
}
/** Opens the page's own drop-downs once to read their choices, so the AI picks from what is really there. */
export async function readLists(fields: Field[]) {
  for (const f of fields) {
    if (!isCustomList(f) || f.q.options?.length) continue;
    const texts = (await openList(f.el)).map((o) => clean(o.innerText)).filter((t) => !PLACEHOLDER.test(t));
    closeList(f.el);
    await sleep(350);
    if (texts.length) f.q.options = texts.slice(0, 60);
  }
}

/** Types into a search-as-you-type box and picks the suggestion that matches. False when none does: an unrelated one is never picked. */
async function fillCombobox(el: HTMLElement, value: string): Promise<boolean> {
  const input = (el instanceof HTMLInputElement ? el : el.querySelector<HTMLInputElement>("input")) ?? null;
  if (!input) {
    const options = await openList(el);
    const choice = bestOption(options.map((o) => ({ o, text: clean(o.innerText) })).filter((o) => !PLACEHOLDER.test(o.text)), value);
    if (choice) press(choice.o);
    else closeList(el);
    await sleep(350);
    return !!choice;
  }
  press(input);
  setNative(input, value);
  const list = await waitFor(() => {
    const options = deepAll<HTMLElement>('[role="option"], [role="listbox"] li, ul[role="listbox"] > *, .pac-item, [class*="suggestion" i], [class*="option" i]').filter(visible);
    return options.length ? options : null;
  }, 2_500, 200);
  if (!list) {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
    return true;
  }
  const choice = bestOption(list.map((o) => ({ o, text: clean(o.textContent) })), value);
  if (!choice) return false;
  press(choice.o);
  await sleep(250);
  return true;
}

let resumeFile: File | null | undefined;
export async function loadResume(fetchResume: () => Promise<{ name: string; mime: string; base64: string } | null>): Promise<File | null> {
  if (resumeFile !== undefined) return resumeFile;
  const r = await fetchResume();
  if (!r) return (resumeFile = null);
  const bytes = Uint8Array.from(atob(r.base64), (ch) => ch.charCodeAt(0));
  return (resumeFile = new File([bytes], r.name, { type: r.mime }));
}

export function attachFile(input: HTMLInputElement, file: File): boolean {
  try {
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return (input.files?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Puts the answers into their controls. Returns the questions that were changed (for the log). */
export async function applyAnswers(fields: Field[], answers: Answer[], resume: File | null): Promise<string[]> {
  const changed: string[] = [];
  const byId = new Map(answers.map((a) => [a.id, a]));
  for (const f of fields) {
    const a = byId.get(f.id);
    if (!a) continue;
    try {
      if (f.kind === "file") {
        if (resume && /resume|cv|curriculum|upload|attach|document|file/i.test(`${f.q.label} ${f.q.hint?.placeholder ?? ""}`) && !/cover/i.test(f.q.label) && attachFile(f.el as HTMLInputElement, resume)) changed.push(`${f.q.label.slice(0, 40)}: resume attached`);
      } else if (f.kind === "checkbox") {
        const want = a.checked ?? /^(yes|true|checked)$/i.test(a.value ?? "");
        if ((f.el as HTMLInputElement).checked !== want) {
          press((f.el.closest("label") as HTMLElement | null) ?? f.el);
          changed.push(`${f.q.label.slice(0, 40)}: ${want ? "ticked" : "unticked"}`);
        }
      } else if (a.value !== undefined && a.value !== "") {
        if (f.kind === "select") {
          const sel = f.el as HTMLSelectElement;
          const opt = bestOption([...sel.options].filter((o) => !isPlaceholder(o)).map((o) => ({ o, text: clean(o.text) })), a.value);
          if (opt) {
            setNative(sel, opt.o.value);
            changed.push(`${f.q.label.slice(0, 40)}: ${opt.text}`);
          }
        } else if (f.kind === "radio") {
          const opt = bestOption(f.radios ?? [], a.value);
          if (opt && !isOn(opt.input)) {
            press(opt.input.closest("label") ?? (visible(opt.input) ? opt.input : (opt.input.parentElement as HTMLElement)));
            if (!isOn(opt.input)) opt.input.click();
            changed.push(`${f.q.label.slice(0, 40)}: ${opt.text}`);
          }
        } else if (f.kind === "combobox") {
          if (await fillCombobox(f.el, a.value)) changed.push(`${f.q.label.slice(0, 40)}: ${a.value.slice(0, 30)}`);
        } else {
          const value = figureFor(f, a.value);
          setNative(f.el, f.q.hint?.maxLength ? value.slice(0, f.q.hint.maxLength) : value);
          // A date or number box silently drops a value in the wrong shape.
          if (clean((f.el as HTMLInputElement).value ?? f.el.textContent)) changed.push(`${f.q.label.slice(0, 40)}: ${value.slice(0, 30)}`);
        }
        if (f.kind !== "combobox" || changed.at(-1)?.startsWith(f.q.label.slice(0, 40))) f.el.dataset.cusAnswered = "1";
      }
    } catch {
      /* one stubborn control does not stop the rest */
    }
    await sleep(120);
  }
  return changed;
}

export const hasCountryCodeSelect = (root: ParentNode) => deepAll<HTMLSelectElement>("select", root).some((s) => /country code|dial|phone country/i.test(labelOf(s)));
export { normText };
