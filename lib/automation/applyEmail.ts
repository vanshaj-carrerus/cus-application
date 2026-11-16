import type { ICandidate } from "@/lib/models/Candidate";
import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { buildFacts } from "@/lib/automation/answerModel";
import { getDossier } from "@/lib/automation/dossier";

/**
 * "Apply by email" jobs: the posting says to send a resume to an address. The AI writes the email the candidate would write: polite,
 * specific to the role, truthful (only what the resume and profile say), with the resume attached by the extension. The posting's own
 * instructions (a subject line to use, what to include) are followed.
 */

export interface ApplicationEmail {
  subject: string;
  body: string;
}

export interface EmailJob {
  title: string;
  company: string;
  description?: string;
  location?: string;
}

const PLACEHOLDER = /\[[^\]]{2,40}\]|\{\{|<[a-z ]{2,30}>|lorem ipsum|your name here|insert /i;

export async function composeApplicationEmail(candidate: ICandidate, resumeText: string, job: EmailJob, to: string): Promise<ApplicationEmail> {
  const dossier = await getDossier(candidate).catch(() => null);
  const facts = buildFacts(candidate, dossier);
  const prompt = `Write the email a job candidate sends to apply for a job by email. The candidate's resume is attached to it by the sender (do not paste the resume into the email).

THE EMAIL
- First person, in the candidate's own voice. Warm, polite and professional; confident but humble. Natural, not a template and not gushing.
- Greeting: "Dear Hiring Team," (use "Dear <Company> Hiring Team," when the company name is known; use a person's name only if the posting names the recipient).
- Body, 110 to 170 words, short paragraphs: (1) say which role they are applying for and where they saw it (the posting / job portal) in one sentence; (2) two or three of the candidate's REAL strengths that match this posting's requirements most closely (skills, years, relevant work), taken from the resume and facts; (3) one line on availability when the facts give a notice period or immediate joining, and the city they are in; (4) say the resume is attached, thank them for their time and say they would welcome a chance to talk.
- Close with "Kind regards," then the candidate's full name, phone, email, and LinkedIn when the facts have them (one per line, only those that exist).
- Subject: "Application for <Job Title> - <Candidate Name>". If the posting tells applicants what to put in the subject line (a reference number, a fixed phrase), use exactly that instead.
- If the posting asks for specific details in the email (current CTC, expected CTC, notice period, location, total experience), include each one that the facts give, in one short line. Leave out any the facts do not give; never invent a number or a fact.
- Plain text only: no markdown, no bullet symbols other than "-", no placeholders in brackets, no emoji.

JOB
${JSON.stringify({ title: job.title, company: job.company, place: job.location, sendingTo: to })}
${job.description ? `POSTING\n${job.description.slice(0, 5000)}` : "(the posting text was not readable)"}

CANDIDATE RESUME
${resumeText.slice(0, 6000) || "(no resume text on file)"}

CANDIDATE FACTS
${JSON.stringify(facts)}

Return JSON only: {"subject":"...","body":"..."} where body uses \\n for line breaks.`;

  const fallbackName = candidate.name?.trim() || "Candidate";
  const { data } = await runJsonPrompt<{ subject?: string; body?: string }>(prompt);
  const subject = String(data?.subject ?? "").replace(/\s+/g, " ").trim().slice(0, 150) || `Application for ${job.title} - ${fallbackName}`;
  const body = String(data?.body ?? "").replace(/\r/g, "").trim();

  // A message the AI left unfinished (placeholders, far too short) is never sent: a plain honest one is used instead.
  if (body.length < 120 || PLACEHOLDER.test(body) || PLACEHOLDER.test(subject)) return plainEmail(candidate, job);
  return { subject: PLACEHOLDER.test(subject) ? `Application for ${job.title} - ${fallbackName}` : subject, body: body.slice(0, 3500) };
}

/** The fallback: short, polite, true. */
function plainEmail(candidate: ICandidate, job: EmailJob): ApplicationEmail {
  const name = candidate.name?.trim() || "Candidate";
  const lines = [
    job.company ? `Dear ${job.company} Hiring Team,` : "Dear Hiring Team,",
    "",
    `I would like to apply for the ${job.title} position${job.company ? ` at ${job.company}` : ""}. I have attached my resume, which sets out my experience and skills for your review.`,
    "",
    "I would welcome the opportunity to discuss how I can contribute to your team. Thank you for your time and consideration.",
    "",
    "Kind regards,",
    name,
    ...[candidate.phone, candidate.email, candidate.linkedinUrl].filter((v): v is string => !!v && !!v.trim()),
  ];
  return { subject: `Application for ${job.title} - ${name}`, body: lines.join("\n") };
}
