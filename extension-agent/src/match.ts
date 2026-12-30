/**
 * Is a job named on a page the job the agent was sent for?
 *   same       the same job, however it is written ("Fullstack Engineer" for "Full Stack Developer")
 *   close      the same job with a place or a note added
 *   maybe      one of the two says more than the other ("Java Full Stack Developer", "Software Engineer")
 *   different  another job
 */
export type Verdict = "same" | "close" | "maybe" | "different";

const PHRASES: Array<[RegExp, string]> = [
  [/(\basp)?\s?\.\s?net\b|\b(asp ?)?dot[- ]?net\b/g, " dotnet "],
  [/\bc\s?#/g, " csharp "],
  [/\bc\+\+/g, " cpp "],
  [/\bjava script\b/g, "javascript"],
  [/\b(next|express|nest)[ .]?js\b/g, "$1js"],
  [/\b(react|node|vue|angular)[ .]?js\b/g, "$1"],
  [/\bfull[- ]?stack\b/g, "fullstack"],
  [/\bfront[- ]?end\b/g, "frontend"],
  [/\bback[- ]?end\b/g, "backend"],
  [/\b(software development engineer|sde|swe)\b/g, "software developer"],
  [/\bui ?[/&-]? ?ux\b|\bux ?[/&-]? ?ui\b/g, "uiux"],
  [/\bquality assurance\b/g, "qa"],
  [/\bhuman resources?\b/g, "hr"],
  [/\bmachine learning\b/g, "ml"],
  [/\bgo(?= (developer|engineer|programmer|dev)\b)/g, "golang"],
  [/\b(full|part)[- ]time\b|\bwork from home\b|\bon[- ]?site\b|\bm\s?\/\s?f(\s?\/\s?[dx])?\b/g, " "],
];

const ROLE: Record<string, string> = { developer: "dev", engineer: "dev", programmer: "dev", dev: "dev", admin: "administrator", tester: "tester" };
for (const r of "analyst designer manager architect consultant executive specialist administrator coordinator officer recruiter writer accountant scientist technician representative nurse teacher driver operator supervisor director editor strategist".split(" ")) ROLE[r] = r;

const INTERN = new Set("intern interns internship trainee apprentice apprenticeship".split(" "));
const LEVEL: Record<string, "low" | "high" | "any"> = { jr: "low", junior: "low", fresher: "low", freshers: "low", entry: "low", sr: "high", senior: "high", lead: "high", principal: "high", staff: "high" };
for (const l of "associate mid level i ii iii iv experienced".split(" ")) LEVEL[l] = "any";

/** Words that say nothing about which job it is. */
const NOISE = new Set("a an the and or of to for job jobs post position positions opening openings vacancy role urgent urgently hiring required wanted immediate joiner joiners remote hybrid wfh wfo contract permanent new stack year years yrs exp experience no apply now here click view details detail more info know see".split(" "));
/** Too wide to tell two jobs apart. */
const GENERIC = new Set("software web application applications it".split(" "));
/** What sets one job apart from another even as a note after the title: "Software Engineer (Java)". */
const SPECIALTY = new Set(
  ("dotnet csharp cpp java javascript typescript python php ruby rails golang rust scala kotlin swift react native node nextjs vue angular expressjs nestjs django flask laravel spring wordpress shopify magento drupal salesforce sap oracle sql mysql " +
    "mern mean fullstack frontend backend mobile android ios flutter devops cloud aws azure gcp data ml ai nlp bi etl security network embedded firmware hardware qa sdet automation testing uiux ui ux graphic product project hr sales marketing seo " +
    "finance accounts accounting legal support operations blockchain game unity database platform infrastructure electrical mechanical civil").split(" ")
);

interface Parsed {
  roles: Set<string>;
  subjects: Set<string>;
  generic: Set<string>;
  /** Specialties named only in a note: "(Java)". */
  noted: Set<string>;
  notes: Set<string>;
  intern: boolean;
  level?: "low" | "high";
}

const known = (w: string) => !!ROLE[w] || INTERN.has(w) || !!LEVEL[w];
/** "Developers" is "developer". */
const single = (w: string) => (!known(w) && w.endsWith("s") && known(w.slice(0, -1)) ? w.slice(0, -1) : w);

function parse(title: string, ignore: Set<string>): Parsed {
  let t = title.toLowerCase();
  for (const [from, to] of PHRASES) t = t.replace(from, to);
  const cut = t.search(/\s[-–—:•]\s|[,|([]|\s(?:at|in|with|@)\s/);
  const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).map(single).filter((w) => w && !NOISE.has(w) && !/^\d+$/.test(w) && !ignore.has(w));
  const out: Parsed = { roles: new Set(), subjects: new Set(), generic: new Set(), noted: new Set(), notes: new Set(), intern: false };
  const put = (list: string[], isNote: boolean) => {
    for (const w of list) {
      if (INTERN.has(w)) out.intern = true;
      else if (LEVEL[w]) {
        const l = LEVEL[w];
        if (l !== "any") out.level = l;
      } else if (ROLE[w]) out.roles.add(ROLE[w]);
      else if (GENERIC.has(w)) out.generic.add(w);
      else if (!isNote) out.subjects.add(w);
      else (SPECIALTY.has(w) ? out.noted : out.notes).add(w);
    }
  };
  put(words(cut > 0 ? t.slice(0, cut) : t), false);
  put(words(cut > 0 ? t.slice(cut) : ""), true);
  // "Software Engineering Intern": the field stands for the role when no role is named.
  if (!out.roles.size) for (const w of ["engineering", "development", "programming"]) if (out.subjects.delete(w)) out.roles.add("dev");
  // "Manager - Operations": the note is what the job is about.
  if (!out.subjects.size && !out.generic.size && !out.noted.size) [out.subjects, out.notes] = [out.notes, new Set()];
  return out;
}

const minus = (a: Set<string>, ...b: Array<Set<string>>) => [...a].filter((x) => !b.some((s) => s.has(x)));
const equal = (a: Set<string>, b: Set<string>) => a.size === b.size && minus(a, b).length === 0;
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, " ").trim();

/** `ignore`: words that are the company's name or the job's place, which a site may add to a title. */
export function compareTitles(wanted: string, seen: string, ignore = ""): Verdict {
  if (plain(wanted) === plain(seen)) return "same";
  const skip = new Set(ignore.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !SPECIALTY.has(w) && !known(single(w)) && !GENERIC.has(w)));
  const w = parse(wanted, skip);
  const s = parse(seen, skip);
  const empty = (p: Parsed) => !p.roles.size && !p.subjects.size && !p.generic.size && !p.noted.size && !p.intern;
  if (empty(w) || empty(s)) return "maybe";
  if (w.intern !== s.intern) return "different";
  if (w.roles.size && s.roles.size && ![...w.roles].some((r) => s.roles.has(r))) return "different";
  const missing = minus(w.subjects, s.subjects, s.noted).length;
  const extra = minus(s.subjects, w.subjects, w.noted).length;
  if (missing && extra) return "different";
  if (missing || extra) return "maybe";
  const notedMissing = minus(w.noted, s.subjects, s.noted).length;
  const notedExtra = minus(s.noted, w.subjects, w.noted).length;
  if (notedMissing && notedExtra) return "different";
  if (notedExtra || (notedMissing && !w.subjects.size)) return "maybe";
  if (!w.subjects.size && !w.noted.size && !equal(w.generic, s.generic)) return "maybe";
  if (w.level && s.level && w.level !== s.level) return "maybe";
  if (w.notes.size && s.notes.size && ![...w.notes].some((n) => s.notes.has(n))) return "maybe";
  if (notedMissing || w.level !== s.level || !equal(w.roles, s.roles) || !equal(w.notes, s.notes)) return "close";
  return "same";
}

/** Not a title: a sentence, a slogan, a menu entry. */
const NOT_A_TITLE = /\b(jobs|openings|careers?|vacancies|teams?|services|solutions|hire|hiring manager|about|why|meet|our|your?|you|we|us|join|become|build|grow|future|looking|need|want|seeking|is|are|will|must|should|how|what|who|skills?|requirements?|responsibilit\w+|collaborate|reports?)\b|[.!?:]$/i;
const titleShaped = (t: string) => t.length > 1 && t.length <= 90 && t.split(/\s+/).length <= 10 && !NOT_A_TITLE.test(t);

/** A short text that names a role: "DotNet Intern", "Sales Executive". */
export function namesRole(text: string): boolean {
  if (!titleShaped(text)) return false;
  const p = parse(text, new Set());
  return p.intern || p.roles.size > 0;
}
/** The same, or only a field of work ("React JS", "Digital Marketing"), which counts beside an Apply button but not on its own. */
export function looksLikeJob(text: string): boolean {
  if (namesRole(text)) return true;
  if (!titleShaped(text) || text.split(/\s+/).length > 4) return false;
  const p = parse(text, new Set());
  return [...p.subjects, ...p.noted].some((x) => SPECIALTY.has(x));
}
