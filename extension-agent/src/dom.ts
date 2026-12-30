/** Page toolkit for the agent: seeing the page (through shadow roots too), pressing, typing, reading labels and errors. No site-specific code here. */

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const rand = (a: number, b: number) => a + Math.random() * (b - a);
export const pause = (a: number, b: number) => sleep(rand(a, b));
export const clean = (s?: string | null) => (s ?? "").replace(/\s+/g, " ").trim();

/* ── finding elements ─────────────────────────────────────────────────── */

let rootsAt = 0;
let roots: ShadowRoot[] = [];
function shadowRoots(): ShadowRoot[] {
  if (Date.now() - rootsAt < 700) return roots;
  const found: ShadowRoot[] = [];
  const walk = (node: ParentNode) => {
    for (const el of node.querySelectorAll<HTMLElement>("*")) {
      if (el.shadowRoot) {
        found.push(el.shadowRoot);
        walk(el.shadowRoot);
      }
    }
  };
  walk(document);
  roots = found;
  rootsAt = Date.now();
  return found;
}

/** querySelectorAll that also looks inside open shadow roots. */
export function deepAll<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T[] {
  const out: T[] = [...root.querySelectorAll<T>(selector)];
  for (const sr of shadowRoots()) if (root === document || (root instanceof Element && root.contains(sr.host))) out.push(...sr.querySelectorAll<T>(selector));
  return out;
}

export function visible(el: Element | null | undefined): boolean {
  if (!el || !(el instanceof HTMLElement) || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const st = getComputedStyle(el);
  return st.visibility !== "hidden" && st.display !== "none" && st.opacity !== "0";
}

export async function waitFor<T>(find: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms: number, every = 300): Promise<T | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = await find();
    if (found) return found;
    await sleep(every);
  }
  return null;
}

/** A pop-up that is not marked as one: a layer fixed over the middle of the page, with a form in it. */
function fixedForms(): HTMLElement[] {
  const out = new Set<HTMLElement>();
  const inputs = deepAll<HTMLElement>("input, select, textarea").filter((el) => !/^(hidden|checkbox|radio|submit|button)$/.test((el as HTMLInputElement).type));
  for (const el of inputs) {
    if (!visible(el)) continue;
    let layer: HTMLElement | null = null;
    for (let up: HTMLElement | null = el; up && up !== document.body; up = up.parentElement) if (getComputedStyle(up).position === "fixed") layer = up;
    if (!layer || out.has(layer) || layer.matches("header, nav, [data-cus-agent]") || !visible(layer)) continue;
    const r = layer.getBoundingClientRect();
    const [x, y] = [innerWidth / 2, innerHeight / 2];
    const covers = r.left < x && r.right > x && r.top < y && r.bottom > y;
    // An app that lives entirely in one fixed box is a page, not a pop-up.
    const [dx, dy] = [r.width / 5, r.height / 5];
    const behind = () =>
      deepAll<HTMLElement>("h1, h2, h3, h4, p, button, img").some((o) => {
        if (layer.contains(o) || o.contains(layer) || o.closest("[data-cus-agent]") || !visible(o)) return false;
        const q = o.getBoundingClientRect();
        return q.right > r.left + dx && q.left < r.right - dx && q.bottom > r.top + dy && q.top < r.bottom - dy;
      });
    if (covers && inputs.filter((i) => layer.contains(i) && visible(i)).length >= 2 && behind()) out.add(layer);
  }
  return [...out];
}

/** The pop-up window in front of the page (an application form is often one), when there is one that is not a cookie notice. */
export function activeDialog(): HTMLElement | null {
  const all = deepAll<HTMLElement>('[role="dialog"], dialog[open], [aria-modal="true"], .artdeco-modal, [class*="modal" i][class*="open" i]').filter(visible);
  const isReal = (d: HTMLElement) => !/cookie|consent|privacy preferences|gdpr/i.test(clean(d.innerText).slice(0, 300)) || deepAll("input, select, textarea", d).filter(visible).length > 1;
  const marked = all.filter(isReal);
  const real = marked.length ? marked : fixedForms().filter(isReal);
  return real.sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0] ?? null;
}

/* ── acting ───────────────────────────────────────────────────────────── */

export function press(el: HTMLElement) {
  try {
    el.scrollIntoView({ block: "center", inline: "center" });
  } catch {
    /* not scrollable */
  }
  const opts = { bubbles: true, cancelable: true, view: window };
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) el.dispatchEvent(new MouseEvent(type, opts));
  el.click();
}

/** Types into a box the way a person's typing would be seen by the page (works with React-style controlled inputs). */
export function setNative(el: HTMLElement, value: string) {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) {
    // A rich text box (contenteditable): its text is its value.
    el.focus();
    el.textContent = value;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
    return;
  }
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  el.focus();
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
  el.dispatchEvent(new Event("blur", { bubbles: true }));
  el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
}

export const normText = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]+/g, " ").trim();

const SMALL_WORDS = new Set("a an the of in to for and or i am is are my s t".split(" "));
const NEGATIVE = /\b(no|not|non|never|none|don|doesn|cannot|without)\b/;

/**
 * The option that best matches a wanted text: the same text, then one holding the other (whole words only), then clearly the most words
 * in common. Undefined when nothing really matches: a blank is asked about again, a wrong choice is sent. "I am not a veteran" never
 * matches "I am a veteran".
 */
export function bestOption<T extends { text: string }>(options: T[], wanted: string): T | undefined {
  const w = normText(wanted);
  if (!w) return undefined;
  const all = options.map((o) => ({ o, t: normText(o.text) })).filter((x) => x.t);
  const same = all.find((x) => x.t === w);
  if (same) return same.o;
  if (w === "yes" || w === "no") return all.find((x) => x.t.startsWith(`${w} `))?.o;

  const alike = all.filter((x) => NEGATIVE.test(x.t) === NEGATIVE.test(w));
  const starts = (a: string, b: string) => `${a} `.startsWith(`${b} `);
  const holds = (a: string, b: string) => ` ${a} `.includes(` ${b} `);
  const within = alike.find((x) => starts(x.t, w)) ?? alike.find((x) => holds(x.t, w)) ?? alike.filter((x) => x.t.length > 2 && holds(w, x.t)).sort((a, b) => b.t.length - a.t.length)[0];
  if (within) return within.o;

  const words = (t: string) => [...new Set(t.split(" ").filter((x) => x && !SMALL_WORDS.has(x)))];
  const mine = words(w);
  const scored = alike
    .map((x) => {
      const theirs = words(x.t);
      const hit = theirs.filter((y) => mine.includes(y)).length;
      return { o: x.o, hit, share: hit / Math.max(1, Math.min(mine.length, theirs.length)) };
    })
    .filter((x) => x.hit > 0 && x.share >= 0.5)
    .sort((a, b) => b.hit - a.hit || b.share - a.share);
  const [first, second] = scored;
  return first && (!second || first.hit > second.hit || first.share > second.share) ? first.o : undefined;
}

/* ── reading labels and errors ────────────────────────────────────────── */

const FIELD_SELECTOR = "input, select, textarea";

export function labelOf(el: HTMLElement): string {
  const root = el.getRootNode() as Document | ShadowRoot;
  const by = el.getAttribute("aria-labelledby");
  if (by) {
    const t = clean(by.split(/\s+/).map((id) => root.getElementById?.(id)?.textContent ?? "").join(" "));
    if (t) return t.slice(0, 300);
  }
  if (el.id) {
    const l = root.querySelector<HTMLElement>(`label[for="${CSS.escape(el.id)}"]`);
    if (l && clean(l.textContent)) return clean(l.textContent).slice(0, 300);
  }
  const wrap = el.closest("label");
  if (wrap && clean(wrap.textContent)) return clean(wrap.textContent).slice(0, 300);
  const aria = clean(el.getAttribute("aria-label"));
  if (aria) return aria.slice(0, 300);
  // The nearest block that holds only this one field: its text is the question.
  let box: HTMLElement | null = el.parentElement;
  for (let up = 0; box && up < 5; up++, box = box.parentElement) {
    const inside = [...box.querySelectorAll<HTMLElement>(FIELD_SELECTOR)].filter((f) => !/hidden/.test((f as HTMLInputElement).type));
    const text = clean(box.innerText).replace(clean((el as HTMLInputElement).value ?? ""), "");
    if (inside.length <= 1 && text.length > 1 && text.length < 400) return text.slice(0, 300);
    if (inside.length > 1) break;
  }
  return clean(el.getAttribute("placeholder") || el.getAttribute("name") || el.id || "").slice(0, 200);
}

export function errorNear(el: HTMLElement): string {
  const invalid = el.getAttribute("aria-invalid") === "true";
  const by = el.getAttribute("aria-errormessage") || el.getAttribute("aria-describedby");
  if (by && invalid) {
    const root = el.getRootNode() as Document | ShadowRoot;
    const t = clean(by.split(/\s+/).map((id) => root.getElementById?.(id)?.textContent ?? "").join(" "));
    if (t) return t.slice(0, 160);
  }
  const ERROR = '[role="alert"], [class*="error" i], [class*="invalid" i], [class*="feedback" i], [id*="error" i]';
  const textOf = (e: HTMLElement) => {
    const t = clean(e.textContent);
    return visible(e) && !e.contains(el) && t.length > 0 && t.length < 160 && !/^\*?required$/i.test(t) ? t : "";
  };
  const name = (el as HTMLInputElement).name;
  const isOther = (f: Element) => f !== el && !el.contains(f) && (f as HTMLInputElement).type !== "hidden" && !(name && (f as HTMLInputElement).name === name);
  let branch: HTMLElement = el;
  for (let up = 0; branch.parentElement && up < 4; up++, branch = branch.parentElement) {
    const box: HTMLElement = branch.parentElement;
    if ([...box.querySelectorAll(FIELD_SELECTOR)].some(isOther)) {
      // This block holds other fields too: only an error between this field and the next one is this field's.
      for (let next = branch.nextElementSibling as HTMLElement | null; next && !next.matches(FIELD_SELECTOR) && !next.querySelector(FIELD_SELECTOR); next = next.nextElementSibling as HTMLElement | null) {
        for (const e of [next, ...next.querySelectorAll<HTMLElement>(ERROR)]) if (e.matches(ERROR) && textOf(e)) return textOf(e);
      }
      break;
    }
    for (const e of box.querySelectorAll<HTMLElement>(ERROR)) if (textOf(e)) return textOf(e);
  }
  // A plain red "... is required" right after the field, on a site that gives it no telling name.
  for (let at: HTMLElement | null = el, up = 0; at?.parentElement && up < 3; at = at.parentElement, up++) {
    for (let next = at.nextElementSibling as HTMLElement | null; next && !next.matches(FIELD_SELECTOR) && !next.querySelector(FIELD_SELECTOR); next = next.nextElementSibling as HTMLElement | null) {
      const t = clean(next.innerText);
      const [r, g, b] = (getComputedStyle(next).color.match(/\d+/g) ?? []).map(Number);
      if (visible(next) && t.length < 120 && !/\b(fields|marked)\b|\*/i.test(t) && /\b(is|are) required\b|^please (enter|select|provide|fill)|\binvalid\b|\bnot valid\b/i.test(t) && r > 150 && g < 110 && b < 110) return t;
    }
    if ([...at.parentElement.querySelectorAll(FIELD_SELECTOR)].some(isOther)) break;
  }
  return invalid ? "invalid" : "";
}

/* ── the page as the AI sees it ───────────────────────────────────────── */

export interface SnapEl {
  i: number;
  tag: string;
  type?: string;
  role?: string;
  text?: string;
  label?: string;
  value?: string;
  placeholder?: string;
  options?: string[];
  checked?: boolean;
  disabled?: boolean;
  required?: boolean;
  error?: string;
  href?: string;
}

const INTERACTIVE = 'a[href], button, input, select, textarea, summary, [contenteditable="true"], [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="combobox"], [role="tab"], [role="option"], [role="menuitem"], [role="switch"]';

export function snapshotPage(): { url: string; title: string; text: string; elements: SnapEl[]; dialog: boolean } {
  const dialog = activeDialog();
  const root: ParentNode = dialog ?? document;
  for (const old of document.querySelectorAll("[data-cus-i]")) old.removeAttribute("data-cus-i");
  const elements: SnapEl[] = [];
  let n = 0;
  // On a very long page the menus must not push the page's own Apply button out of the list.
  const all = deepAll<HTMLElement>(INTERACTIVE, root);
  const first = all.length > 200 ? new Set(all.filter((el) => /\bapply\b|submit|continue|interested/i.test(clean(el.innerText).slice(0, 80))).slice(0, 40)) : null;
  for (const el of first ? [...first, ...all.filter((x) => !first.has(x))] : all) {
    if (elements.length >= 200) break;
    const isFile = el instanceof HTMLInputElement && el.type === "file";
    if (!isFile && !visible(el)) continue;
    if (el instanceof HTMLInputElement && el.type === "hidden") continue;
    if (!dialog && el.closest("footer")) continue;
    const tag = el.tagName.toLowerCase();
    const info: SnapEl = { i: ++n, tag };
    const type = (el as HTMLInputElement).type;
    if (type && tag === "input") info.type = type;
    const role = el.getAttribute("role");
    if (role) info.role = role;
    const text = clean(el.innerText || el.getAttribute("aria-label") || (el as HTMLInputElement).value || el.getAttribute("title"));
    if (text && tag !== "input" && tag !== "textarea" && tag !== "select") info.text = text.slice(0, 100);
    if (tag === "input" || tag === "textarea" || tag === "select" || role === "combobox" || el.isContentEditable) {
      info.label = labelOf(el).slice(0, 160);
      const value = tag === "select" ? clean((el as HTMLSelectElement).selectedOptions[0]?.text) : (el as HTMLInputElement).value;
      if (value && type !== "password") info.value = value.slice(0, 80);
      if ((el as HTMLInputElement).placeholder) info.placeholder = (el as HTMLInputElement).placeholder.slice(0, 60);
      if (tag === "select") info.options = [...(el as HTMLSelectElement).options].map((o) => clean(o.text)).filter(Boolean).slice(0, 40);
      if (type === "checkbox" || type === "radio") info.checked = (el as HTMLInputElement).checked;
      if ((el as HTMLInputElement).required || el.getAttribute("aria-required") === "true") info.required = true;
      const err = errorNear(el);
      if (err) info.error = err;
    }
    if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") info.disabled = true;
    if (tag === "a") {
      try {
        const u = new URL((el as HTMLAnchorElement).href);
        info.href = `${u.hostname}${u.pathname}`.slice(0, 120);
      } catch {
        /* no usable address */
      }
    }
    el.setAttribute("data-cus-i", String(info.i));
    elements.push(info);
  }
  const text = clean((dialog ?? document.body)?.innerText ?? "");
  return { url: location.href, title: document.title, text, elements, dialog: !!dialog };
}

export const byIndex = (i: number) => deepAll<HTMLElement>(`[data-cus-i="${i}"]`)[0];

/** A short fingerprint of what the page shows, to tell whether a click moved anything. */
export function signature(): string {
  const dialog = activeDialog();
  const root: ParentNode = dialog ?? document;
  const heads = deepAll<HTMLElement>("h1, h2, h3, legend, label", root).filter(visible).slice(0, 14).map((h) => clean(h.textContent).slice(0, 40)).join("|");
  const fields = deepAll<HTMLInputElement>(FIELD_SELECTOR, root).filter(visible).length;
  const buttons = deepAll<HTMLElement>("button", root).filter(visible).slice(0, 8).map((b) => clean(b.textContent).slice(0, 20)).join("|");
  return `${location.href.split("#")[0]}#${dialog ? "d" : "p"}#${fields}#${heads}#${buttons}`;
}

export async function waitChange(before: string, ms: number): Promise<boolean> {
  return !!(await waitFor(() => signature() !== before, ms, 250));
}
