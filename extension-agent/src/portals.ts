/**
 * What the agent knows about each portal: how to open a search, how to tell a job link, and the little that differs (the job page's
 * description). Everything else (forms, buttons, questions) is portal-independent and handled by the page agent and the AI. A site with no
 * entry here is still worked: its page is given as a search/careers address and the AI finds the jobs on it.
 */

export interface SearchSpec {
  keywords: string;
  location: string;
  /** Custom portal: the exact address to open. */
  url?: string;
}

export interface PortalConfig {
  id: string;
  name: string;
  hostRe: RegExp;
  search: (s: SearchSpec, o: { remoteOnly?: boolean; market?: string }) => string;
  /** The job's own number/key from a link address, or null when the link is not a job posting. */
  jobId: (href: string) => string | null;
  jobUrl: (id: string, cardUrl?: string, market?: string) => string;
  /** The address of results page `page` (0 is the first), built from the first page's address; null when the portal has no simple paging. */
  nextUrl?: (firstHref: string, page: number) => string | null;
  /** Text areas that hold the job's description on the portal's own job page. */
  description?: string[];
  /** The company and the place on a results card, where the portal marks them. */
  company?: string;
  place?: string;
}

const enc = encodeURIComponent;

/** The candidate's job market (a country) decides which regional site of a portal is searched: a search for Ahmedabad on indeed.com finds American jobs. */
const COUNTRY_CODE: Record<string, string> = { india: "in", "united kingdom": "uk", uk: "uk", canada: "ca", australia: "au", germany: "de", france: "fr", singapore: "sg", "united arab emirates": "ae", uae: "ae", netherlands: "nl", ireland: "ie", "new zealand": "nz", "south africa": "za", brazil: "br", mexico: "mx", italy: "it", spain: "es", japan: "jp", malaysia: "my", philippines: "ph", pakistan: "pk", bangladesh: "bd", nigeria: "ng", kenya: "ke", "saudi arabia": "sa", qatar: "qa" };
const cc = (market?: string) => COUNTRY_CODE[(market ?? "").trim().toLowerCase()];
const indeedHost = (market?: string) => (cc(market) ? `${cc(market)}.indeed.com` : "www.indeed.com");
const GLASSDOOR_TLD: Record<string, string> = { in: "co.in", uk: "co.uk", ca: "ca", au: "com.au", de: "de", fr: "fr", ie: "ie", nl: "nl", sg: "sg", es: "es", it: "it", mx: "com.mx", br: "com.br" };
const glassdoorHost = (market?: string) => `www.glassdoor.${GLASSDOOR_TLD[cc(market) ?? ""] ?? "com"}`;
const hash = (s: string) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36);
};
const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const naukriRole = (t: string) => t.replace(/\([^)]*\)|\[[^\]]*\]/g, " ").replace(/[_|/]+/g, " ").replace(/\b(19|20)\d{2}\b/g, " ").replace(/\s+/g, " ").trim() || t.trim();

export const PORTALS: PortalConfig[] = [
  {
    id: "LINKEDIN",
    name: "LinkedIn",
    hostRe: /(^|\.)linkedin\.com$/,
    search: (s, o) => `https://www.linkedin.com/jobs/search/?keywords=${enc(s.keywords)}${s.location ? `&location=${enc(s.location)}` : ""}&f_TPR=r604800${o.remoteOnly ? "&f_WT=2" : ""}&sortBy=DD`,
    jobId: (href) => href.match(/jobs\/view\/(?:[^/?]*-)?(\d{6,})/)?.[1] ?? href.match(/currentJobId=(\d{6,})/)?.[1] ?? null,
    jobUrl: (id) => `https://www.linkedin.com/jobs/view/${id}/`,
    nextUrl: (first, page) => {
      try {
        const u = new URL(first);
        u.searchParams.delete("currentJobId");
        u.searchParams.set("start", String(page * 25));
        return u.href;
      } catch {
        return null;
      }
    },
    description: [".jobs-description", ".jobs-box__html-content", "#job-details", "[class*='description' i]"],
  },
  {
    id: "INDEED",
    name: "Indeed",
    hostRe: /(^|\.)indeed\.[a-z.]+$/,
    search: (s, o) => `https://${indeedHost(o.market)}/jobs?q=${enc(s.keywords)}${s.location ? `&l=${enc(s.location)}` : ""}&fromage=7&sort=date`,
    jobId: (href) => href.match(/[?&]jk=([a-f0-9]{8,})/i)?.[1] ?? href.match(/[?&]vjk=([a-f0-9]{8,})/i)?.[1] ?? null,
    jobUrl: (id, card, market) => (card && /^https?:/i.test(card) ? card : `https://${indeedHost(market)}/viewjob?jk=${id}`),
    nextUrl: (first, page) => {
      try {
        const u = new URL(first);
        u.searchParams.set("start", String(page * 10));
        return u.href;
      } catch {
        return null;
      }
    },
    description: ["#jobDescriptionText", "[class*='jobsearch-JobComponent-description']"],
  },
  {
    id: "GLASSDOOR",
    name: "Glassdoor",
    hostRe: /(^|\.)glassdoor\.[a-z.]+$/,
    search: (s, o) => `https://${glassdoorHost(o.market)}/Job/jobs.htm?sc.keyword=${enc(s.keywords)}${s.location ? `&locKeyword=${enc(s.location)}&locT=C` : ""}&fromAge=7&sortBy=date_desc`,
    jobId: (href) => href.match(/jobListingId=(\d+)/)?.[1] ?? href.match(/[?&]jl=(\d+)/)?.[1] ?? href.match(/JV_IC\d+_KO[\d,]+_KE[\d,]+\.htm\?jl=(\d+)/)?.[1] ?? null,
    jobUrl: (id, card, market) => (card && /^https?:/i.test(card) ? card : `https://${glassdoorHost(market)}/job-listing/j.htm?jl=${id}`),
    description: ["[class*='JobDetails_jobDescription' i]", "[data-test='jobDescriptionContent']", "[class*='jobDescription' i]"],
  },
  {
    id: "NAUKRI",
    name: "Naukri",
    hostRe: /(^|\.)naukri\.com$/,
    search: (s) => {
      const role = naukriRole(s.keywords);
      const city = s.location.split(",")[0].trim();
      return `https://www.naukri.com/${slug(role)}-jobs${city ? `-in-${slug(city)}` : ""}?k=${enc(role)}${city ? `&l=${enc(city)}` : ""}&jobAge=7`;
    },
    jobId: (href) => href.match(/job-listings-[^?#]*?-(\d{8,})/)?.[1] ?? href.match(/-(\d{10,})(?:[?#]|$)/)?.[1] ?? null,
    jobUrl: (id, card) => (card && /^https?:/i.test(card) ? card : `https://www.naukri.com/job-listings-${id}`),
    nextUrl: (first, page) => {
      try {
        const u = new URL(first);
        u.pathname = u.pathname.replace(/-\d+$/, "") + (page > 0 ? `-${page + 1}` : "");
        return u.href;
      } catch {
        return null;
      }
    },
    company: "a.comp-name, [class*='comp-name' i]",
    place: ".locWdth, [class*='loc-wrap' i]",
    description: [".styles_JDC__dang-inner-html__h0K4t", "[class*='job-desc' i]", "[class*='JDC' i]"],
  },
  {
    id: "ZIPRECRUITER",
    name: "ZipRecruiter",
    hostRe: /(^|\.)ziprecruiter\.[a-z.]+$/,
    search: (s) => `https://www.ziprecruiter.com/jobs-search?search=${enc(s.keywords)}${s.location ? `&location=${enc(s.location)}` : ""}&days=5`,
    jobId: (href) => href.match(/[?&]lvk=([\w-]+)/)?.[1] ?? href.match(/\/(?:c|jobs)\/[^/]+\/Job\/[^?]*?[?&]jid=([\w]+)/)?.[1] ?? href.match(/\/jobs\/[^/]+\/([a-f0-9]{16,})/)?.[1] ?? null,
    jobUrl: (id, card) => (card && /^https?:/i.test(card) ? card : `https://www.ziprecruiter.com/jobs-search?lvk=${id}`),
    nextUrl: (first, page) => {
      try {
        const u = new URL(first);
        u.searchParams.set("page", String(page + 1));
        return u.href;
      } catch {
        return null;
      }
    },
  },
  {
    // Any other site: the address the person gives is opened and the AI finds the jobs on it.
    id: "WEB",
    name: "Other site",
    hostRe: /.*/,
    search: (s) => s.url ?? "about:blank",
    jobId: (href) => {
      try {
        const u = new URL(href);
        return hash(u.hostname + u.pathname + (u.searchParams.get("id") ?? u.searchParams.get("jobId") ?? u.searchParams.get("gh_jid") ?? ""));
      } catch {
        return null;
      }
    },
    jobUrl: (_id, card) => card ?? "about:blank",
  },
];

export const portalById = (id: string) => PORTALS.find((p) => p.id === id);
export const portalForHost = (host: string) => PORTALS.find((p) => p.id !== "WEB" && p.hostRe.test(host));
export const isPortalHost = (host: string) => !!portalForHost(host);
