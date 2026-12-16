import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";

/** A results page the extension has no built-in reader for: the AI picks the links that are job postings and reads their title, company and place. */
export interface PageLink {
  text: string;
  href: string;
  context?: string;
}

export async function extractJobs(links: PageLink[]): Promise<Array<{ href: string; title: string; company?: string; location?: string }>> {
  const list = links.slice(0, 120).map((l, n) => ({ n, text: l.text.slice(0, 140), href: l.href.slice(0, 200), context: (l.context ?? "").slice(0, 240) }));
  if (list.length === 0) return [];
  const prompt = `These are the links on a job-search results page, each with the text around it. Pick the links that open ONE job posting (not filters, sign-in, company pages, pagination, ads or footer links) and read each posting's title, company and place from its text.

LINKS
${JSON.stringify(list)}

Return JSON only: {"jobs":[{"n":<link number>,"title":"...","company":"...","location":"..."}]}`;
  const { data } = await runJsonPrompt<{ jobs?: Array<{ n?: number; title?: string; company?: string; location?: string }> }>(prompt);
  const out: Array<{ href: string; title: string; company?: string; location?: string }> = [];
  for (const j of Array.isArray(data?.jobs) ? data.jobs : []) {
    const link = list[Number(j.n)];
    if (link && j.title) out.push({ href: links[link.n].href, title: String(j.title).slice(0, 200), company: j.company ? String(j.company).slice(0, 120) : undefined, location: j.location ? String(j.location).slice(0, 120) : undefined });
  }
  return out;
}
