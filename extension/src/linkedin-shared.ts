/** Types and pure helpers shared by the background worker and the LinkedIn content script. */

export interface ApplyPlanData {
  /** Each search carries the looser searches to try, in order, when it finds nothing. */
  searches: Array<{ keywords: string; location: string; dateLevel?: number; fallbacks?: Array<{ keywords: string; location: string; dateLevel?: number }> }>;
  remaining: number;
  remoteOnly?: boolean;
  excludeKeywords: string[];
  candidate: { name: string; email?: string; phone?: string; location?: string; linkedinUrl?: string; portfolioUrl?: string; githubUrl?: string; yearsOfExperience?: number };
  appliedIds: string[];
  /** Applications one run sends before it finishes. */
  runTarget?: number;
  /** Applications started but not finished earlier; done before any new search. */
  retryJobs?: JobCard[];
}

export interface JobCard {
  id: string;
  title: string;
  company?: string;
  location?: string;
  url?: string;
  /** The search card says "Easy Apply" (the short kind). The long ones, on the company's own site, are done first. */
  easy?: boolean;
  /** LinkedIn: the card's own text (place, pay, "Remote"...) for the AI shortlist, and whether the card says it was already applied to. */
  card?: string;
  applied?: boolean;
}

export type ApplyOutcome = "APPLIED" | "SKIPPED" | "FAILED" | "NEEDS_HUMAN";

/** The job portals a Start run can work on. */
export type ApplyPortal = "LINKEDIN" | "GLASSDOOR" | "INDEED" | "ZIPRECRUITER" | "NAUKRI";
export const APPLY_PORTALS: ApplyPortal[] = ["LINKEDIN", "GLASSDOOR", "INDEED", "ZIPRECRUITER", "NAUKRI"];

/** The portal's own pages (as opposed to an employer's site the Apply button leads to). */
export const isPortalHost = (hostname: string) => /(^|\.)(linkedin\.com|glassdoor\.[a-z.]+|indeed\.[a-z.]+|ziprecruiter\.[a-z.]+|naukri\.com)$/i.test(hostname);
export const isLinkedInHost = (hostname: string) => /(^|\.)linkedin\.com$/i.test(hostname);
export const isIndeedHost = (hostname: string) => /(^|\.)indeed\.[a-z.]+$/i.test(hostname);
export const isZipRecruiterHost = (hostname: string) => /(^|\.)ziprecruiter\.[a-z.]+$/i.test(hostname);
export const isNaukriHost = (hostname: string) => /(^|\.)naukri\.com$/i.test(hostname);
export const isGlassdoorHost = (hostname: string) => /(^|\.)glassdoor\.[a-z.]+$/i.test(hostname);

/** Pause between one application and the next. */
/**
 * The pace of a run, meant to look like a person working through a list: a pause before the first job, a longer and uneven pause between
 * jobs (about 15 to 35 seconds after an application, shorter after a job that was only read and skipped), and a few minutes' break after
 * every five applications. All of it is randomised, so it never runs like a clock.
 */
export const PACE_MS = { first: 8_000, gap: 22_000, afterSkip: 9_000, breakEvery: 5, breakMin: 120_000, breakMax: 240_000 };
export const MAX_JOBS_PER_SEARCH = 25;

/** Shown in the on-page status box and the portal card so you can tell which build of the extension is running (also the version at chrome://extensions). */
export const ASSIST_VERSION = "1.33.0";

/** LinkedIn only: the pages of search results one search may go through, and how many cards the shortlist sidebar keeps. */
export const MAX_SEARCH_PAGES = 4;
export const LINKEDIN_PAGE_SIZE = 25;
export const MAX_BOARD_ROWS = 120;

/** One row of the shortlist sidebar: a job from the search page, what the AI decided about it, and how it went. */
export interface BoardRow {
  id: string;
  title: string;
  company?: string;
  location?: string;
  verdict: "SELECTED" | "REJECTED";
  score?: number;
  reason?: string;
  /** Where the job is now: waiting, being applied to, or how it ended. */
  status: "WAITING" | "APPLYING" | "APPLIED" | "SKIPPED" | "FAILED" | "NEEDS_HUMAN";
}
