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
  radios?: Array<{ input: HTMLInputElement; text: string }>;
  q: Question;
  /** True when this field needs an answer now (empty, unchosen or showing an error). */
  needs: boolean;
}

const NUMERIC = /how many|number of|years?\b|months?\b|\bdays?\b|\bctc\b|\blpa\b|salary|compensation|notice period|\bage\b|percentage|\bgpa\b|\bcgpa\b/i;
const PLACEHOLDER = /^(select|choose|pick|please|--|—|none)\b|^$/i;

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
  for (const el of deepAll<HTMLElement>("input, select, textarea, [role='combobox']:not(input), [role='radiogroup']", root)) {
    const input = el as HTMLInputElement;
    const type = (input.type || "").toLowerCase();
    if (/^(hidden|submit|button|image|reset|password)$/.test(type) || input.disabled || (input as HTMLInputElement).readOnly) continue;
    if (type !== "file" && !visible(el)) {
      // Round buttons and tick boxes are often hidden under a styled label: judge them by that label.
      const styled = (type === "radio" || type === "checkbox") && visible(el.closest("label") ?? el.parentElement);
      if (!styled) continue;
    }
    if (isNoise(el, inDialog)) continue;
    const id = `f${++n}`;
    const required = input.required || el.getAttribute("aria-required") === "true";
    const hint = { pattern: input.pattern || undefined, inputMode: input.inputMode || undefined, maxLength: input.maxLength > 0 ? input.maxLength : undefined, min: input.min || undefined, max: input.max || undefined, placeholder: input.placeholder || undefined };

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
      const options = [...el.options].map((o) => clean(o.text)).filter((t) => t && !PLACEHOLDER.test(t));
      const selected = clean(el.selectedOptions[0]?.text);
      const err = errorNear(el);
      out.push({ id, kind: "select", el, q: { id, label: labelOf(el), type: "select", options, required, current: PLACEHOLDER.test(selected) ? "" : selected, error: err || undefined }, needs: PLACEHOLDER.test(selected) || !!err });
      continue;
    }
    const combo = el.getAttribute("role") === "combobox" || input.getAttribute("aria-autocomplete") === "list" || !!input.list || input.getAttribute("aria-haspopup") === "listbox";
    const err = errorNear(el);
    const value = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : clean(el.textContent);
    const label = labelOf(el);
    const q: Question = { id, label, type: combo ? "combobox" : el instanceof HTMLTextAreaElement ? "textarea" : type === "number" ? "number" : type === "date" ? "date" : "text", required, current: value, error: err || undefined, hint };
    if (input.list) q.options = [...input.list.options].map((o) => o.value).slice(0, 40);
    out.push({ id, kind: combo ? "combobox" : "text", el, q, needs: !clean(value) || !!err });
  }
  return out;
}

/* ── obvious answers, typed from the candidate's details with no AI ───── */

export function quickAnswer(f: Field, c: Candidate, hasCountryCode: boolean): string | null {
  if (f.kind !== "text" || f.q.type === "textarea" || f.q.error) return null;
  const l = f.q.label.toLowerCase();
  const typed = ((f.el as HTMLInputElement).type || "").toLowerCase();
  if (/(company|employer|job|school|college|reference|manager|emergency)/.test(l) && !/e-?mail|phone|name/.test(l)) return null;
  if (/first name|given name|forename/.test(l)) return c.firstName ?? null;
  if (/last name|surname|family name/.test(l)) return c.lastName ?? null;
  if (typed === "email" || /e-?mail/.test(l)) return c.email ?? null;
  if (typed === "tel" || /phone|mobile|contact number|telephone/.test(l)) {
    if (!c.phone) return null;
    const digits = c.phone.replace(/\D/g, "");
    const max = f.q.hint?.maxLength;
    if (max && max < digits.length) return digits.slice(-max);
    return hasCountryCode && digits.length > 10 ? digits.slice(-10) : c.phone;
  }
  if (/^(full |legal |your )?name\b|^name$/.test(l.trim())) return c.name;
  if (/\bcity\b|town/.test(l) && !/state/.test(l)) return c.city ?? null;
  if (/\bstate\b|province/.test(l) && !/united/.test(l)) return c.state ?? null;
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
  if (/follow .*(company|stay up to date|updates)|newsletter|marketing|job alerts?|similar jobs|receive .*(email|sms|offers)|keep me (informed|updated)/.test(l)) return checked ? false : null;
  if (!checked && /(agree|consent|terms|privacy|certif|acknowledge|i confirm|i understand|accurate|true and)/.test(l)) return true;
  return null;
}

/* ── putting answers into controls ────────────────────────────────────── */

const plain = (value: string, around: string): string | null => {
  const m = value.match(/(\d+(?:\.\d+)?)\s*(days?|weeks?|months?|years?|yrs?|lpa|lakhs?)?/i);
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
  return plain(value, f.q.label) ?? value;
};

async function fillCombobox(el: HTMLElement, value: string): Promise<boolean> {
  const input = (el instanceof HTMLInputElement ? el : el.querySelector<HTMLInputElement>("input")) ?? null;
  if (!input) return false;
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
  press((choice?.o ?? list[0]) as HTMLElement);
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
          const opt = bestOption([...sel.options].map((o) => ({ o, text: clean(o.text) })), a.value);
          if (opt) {
            setNative(sel, opt.o.value);
            changed.push(`${f.q.label.slice(0, 40)}: ${opt.text}`);
          }
        } else if (f.kind === "radio") {
          const opt = bestOption(f.radios ?? [], a.value);
          if (opt && !opt.input.checked) {
            press(opt.input.closest("label") ?? (visible(opt.input) ? opt.input : (opt.input.parentElement as HTMLElement)));
            if (!opt.input.checked) opt.input.click();
            changed.push(`${f.q.label.slice(0, 40)}: ${opt.text}`);
          }
        } else if (f.kind === "combobox") {
          if (await fillCombobox(f.el, a.value)) changed.push(`${f.q.label.slice(0, 40)}: ${a.value.slice(0, 30)}`);
        } else {
          const value = figureFor(f, a.value);
          setNative(f.el as HTMLInputElement, f.q.hint?.maxLength ? value.slice(0, f.q.hint.maxLength) : value);
          changed.push(`${f.q.label.slice(0, 40)}: ${value.slice(0, 30)}`);
        }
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
