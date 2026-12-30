import type { ICandidate } from "@/lib/models/Candidate";

/**
 * Years of experience worked out from the dated roles, not guessed. Overlapping roles count once, a current role runs to today, and
 * a date that cannot be read leaves that role out. The result is whole years (rounded down), so it never overstates the record.
 */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NOW_WORDS = /\b(present|current|currently|now|today|till date|to date|ongoing|onwards)\b/i;

/** A date as an absolute month number (year * 12 + month, January = 0), or null when it cannot be read. */
export function monthNumber(text: string | undefined, today: Date, endOfPeriod: boolean): number | null {
  const t = (text ?? "").trim();
  if (!t) return null;
  if (NOW_WORDS.test(t)) return today.getFullYear() * 12 + today.getMonth();
  let m: RegExpMatchArray | null;
  // 2019-03, 2019/03, 2019.03
  if ((m = t.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/))) return validMonth(+m[1], +m[2] - 1);
  // 03/2019, 3-2019, 03.2019
  if ((m = t.match(/^(\d{1,2})[-/.](\d{4})$/))) return validMonth(+m[2], +m[1] - 1);
  // Jan 2019, January 2019, Sept. 2019, Jan, 2019
  if ((m = t.match(/^([A-Za-z]{3,9})\.?,?\s+(\d{4})$/))) {
    const idx = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    return idx >= 0 ? validMonth(+m[2], idx) : null;
  }
  // 2019 on its own: the start of the year for a start date, the end of it for an end date.
  if ((m = t.match(/^(\d{4})$/))) return validMonth(+m[1], endOfPeriod ? 11 : 0);
  // 2019-03-15 and similar full dates: the month they name.
  if ((m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return validMonth(+m[1], +m[2] - 1);
  return null;
}

function validMonth(year: number, monthIndex: number): number | null {
  if (year < 1950 || year > 2100 || monthIndex < 0 || monthIndex > 11) return null;
  return year * 12 + monthIndex;
}

export interface RoleDates {
  startDate?: string;
  endDate?: string;
  isCurrent?: boolean;
}

/** Whole years, and the months behind them, over the given roles. Overlapping time counts once. */
export function experienceFromRoles(roles: RoleDates[], today = new Date()): { years: number; months: number; roles: number } {
  const spans: Array<[number, number]> = [];
  for (const r of roles) {
    const start = monthNumber(r.startDate, today, false);
    if (start === null) continue;
    const endRaw = r.isCurrent ? today.getFullYear() * 12 + today.getMonth() : monthNumber(r.endDate, today, true);
    const end = endRaw ?? today.getFullYear() * 12 + today.getMonth(); // no end given: treated as running to today
    if (end < start) continue;
    spans.push([start, end + 1]); // the end month is included
  }
  spans.sort((a, b) => a[0] - b[0]);
  let months = 0;
  let cur: [number, number] | null = null;
  for (const s of spans) {
    if (!cur || s[0] > cur[1]) {
      if (cur) months += cur[1] - cur[0];
      cur = [s[0], s[1]];
    } else cur[1] = Math.max(cur[1], s[1]);
  }
  if (cur) months += cur[1] - cur[0];
  return { years: Math.floor(months / 12), months, roles: spans.length };
}

/** The candidate's total years: from the dated roles when they can be read, else the figure on the record. */
export function totalYearsOf(candidate: Pick<ICandidate, "experience" | "yearsOfExperience">, today = new Date()): number | undefined {
  const derived = experienceFromRoles((candidate.experience ?? []) as RoleDates[], today);
  if (derived.roles > 0) return derived.years;
  return candidate.yearsOfExperience ?? undefined;
}
