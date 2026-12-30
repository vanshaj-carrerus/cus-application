import { Candidate } from "@/lib/models/Candidate";
import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { buildFacts } from "@/lib/automation/answerModel";
import { getDossier } from "@/lib/automation/dossier";
import { loadResumeText } from "@/lib/services/portalApplyService";

/**
 * The agent's form answerer. The page's questions go to the AI together with the candidate's WHOLE record (profile, dossier, resume
 * text), and it writes the answer to each. There is no list of known questions: any question on any form is answered from the data,
 * in the shape its box wants (a plain number for a figure, one of the listed options for a choice).
 */

export interface FormQuestion {
  id: string;
  label: string;
  /** text | number | textarea | select | radio | checkbox | date | combobox | file */
  type: string;
  options?: string[];
  required?: boolean;
  current?: string;
  error?: string;
  hint?: { pattern?: string; inputMode?: string; maxLength?: number; min?: string; max?: string; placeholder?: string };
}

export interface FormAnswer {
  id: string;
  value?: string;
  checked?: boolean;
  /** The data has no value for this and it cannot be worked out: a person must add it to the profile. */
  missing?: boolean;
}

export async function answerForm(candidateId: string, questions: FormQuestion[], job: { title?: string; company?: string; description?: string; url?: string }): Promise<FormAnswer[]> {
  const list = questions.slice(0, 40).map((q) => ({ ...q, label: q.label.slice(0, 300), options: q.options?.slice(0, 60).map((o) => o.slice(0, 120)) }));
  if (list.length === 0) return [];
  const candidate = await Candidate.findById(candidateId);
  if (!candidate) throw Object.assign(new Error("Candidate not found"), { status: 404 });
  const [dossier, resume] = await Promise.all([getDossier(candidate).catch(() => null), loadResumeText(candidateId).catch(() => "")]);

  const prompt = `You are filling in a job application form for a candidate. Write the answer to EVERY question below, using the candidate's own data. The answers are typed into the form and submitted, so each must be in exactly the shape its box accepts.

You have the candidate's full permission to use anything in CANDIDATE FACTS and RESUME. The goal is a COMPLETED application: answer every question, never leave one empty. For an obvious question (name, email, phone, city, "are you authorised to work", "do you agree") answer straight away. For a question the data does not state outright, work it out from the resume (years with a technology from the dated roles, seniority from the titles, whether a degree is held) or give the most reasonable honest answer for this candidate; never invent employers, degrees, certificates or dates that are not in the data.

SHAPE RULES
- type "number", a box whose question asks "how many ... / years / months / days / CTC / salary / notice period", or hint inputMode numeric/decimal, or a digits-only pattern: ONLY a plain number. No words, units, currency, commas or ranges ("500000", not "500000 INR"; "30", not "30 days"; "3", not "3 years"). A salary in a box that names LPA is in lakhs (6.5); otherwise the full yearly amount. Notice period in days; "immediate" is 0 and a notice already being served is the days left. Experience in a skill the candidate has used is the dated years from the roles (round to a whole number, at least 1); a skill never used is 0.
- type "select" / "radio" / "combobox": "value" MUST be exactly one of the listed options, copied character for character. Pick the option that is true for the candidate; for yes/no questions about the candidate's own situation use the facts (work authorisation, sponsorship, relocation, notice, travel); when a role asks if the candidate is comfortable with its place or schedule and nothing says otherwise, answer in favour of applying. Never choose a "Select an option" placeholder.
- type "checkbox": {"checked": true|false}. Tick consent, terms, privacy and "I certify the information is true"; leave marketing / newsletter / job-alert / "follow the company" boxes unticked.
- type "textarea" or long text (cover letter, "why do you want this job", "describe your experience"): 2 to 5 honest sentences in the first person, specific to the job and the resume, no filler. Respect hint.maxLength.
- type "date": the format the hint or placeholder shows, else YYYY-MM-DD. A start date is the candidate's notice period from today.
- Equal-opportunity / self-identification questions (gender, race, veteran, disability): the candidate's recorded value when there is one, otherwise the "prefer not to say / decline to self-identify" option.
- A box that shows an "error" was rejected: read the error and fix the value.
- Fields with a "current" value that is already right: return that same value.
- NEVER INVENT A PERSONAL FIGURE. Current salary / current CTC, the candidate's own previous pay, a date of birth, an ID or passport number, a certificate number: when the data does not hold it and it cannot be worked out from the resume, answer {"id":"...","missing":true} for that question instead of guessing (an expected salary is not a current salary; do not copy one into the other). A fresher with no job history has a current CTC of 0.

JOB
${JSON.stringify({ title: job.title, company: job.company, url: job.url })}
${job.description ? `JOB DESCRIPTION (excerpt)\n${job.description.slice(0, 2500)}` : ""}

CANDIDATE FACTS
${JSON.stringify(buildFacts(candidate, dossier))}

RESUME
${resume.slice(0, 12000) || "(no resume text on file)"}

QUESTIONS
${JSON.stringify(list)}

Return JSON only: {"answers":[{"id":"<the question id>","value":"<text>"} or {"id":"...","checked":true|false} or {"id":"...","missing":true}]}, one entry per question.`;

  const ask = () => runJsonPrompt<{ answers?: Array<{ id?: string | number; value?: unknown; checked?: unknown; missing?: unknown }> }>(prompt);
  const { data } = await ask().catch(() => ask());
  const raw = Array.isArray(data?.answers) ? data.answers : Array.isArray(data) ? (data as never[]) : [];
  return raw
    .filter((a) => a && a.id !== undefined)
    .map((a) => ({
      id: String(a.id),
      value: a.value === undefined || a.value === null ? undefined : String(a.value).slice(0, 4000),
      checked: typeof a.checked === "boolean" ? a.checked : undefined,
      missing: a.missing === true ? true : undefined,
    }));
}
