import type { ICandidate } from "@/lib/models/Candidate";
import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { getDossier, type Dossier } from "@/lib/automation/dossier";
import { totalYearsOf } from "@/lib/automation/experienceYears";
import type { FormQuestion, JobInfo, ModelAnswer } from "@/lib/automation/formEngine";

/**
 * The AI half of form answering (server only): turns a candidate's recorded profile into answers for the
 * questions on an application form. The accuracy rules are in the prompt and in formQuestions.ts, which validates
 * every answer before anything is typed into a page.
 */

export function buildFacts(candidate: ICandidate, dossier: Dossier | null) {
  const current = candidate.experience?.find((e) => e.isCurrent) ?? candidate.experience?.[0];
  const education = candidate.education?.[0];
  const a = candidate.address;
  // Blank (or whitespace-only) means "not specified" — it must reach the model as absent, not as an empty answer.
  const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
  const hasAddress = !!a && [a.line1, a.line2, a.city, a.state, a.postalCode, a.country].some((v) => text(v));
  return {
    fullName: candidate.name,
    email: candidate.email,
    phone: candidate.phone,
    location: candidate.location,
    address: hasAddress ? { line1: text(a?.line1), line2: text(a?.line2), city: text(a?.city), state: text(a?.state), postalCode: text(a?.postalCode), country: text(a?.country) } : undefined,
    currentOrLastEmployer: current?.company,
    currentOrLastTitle: current?.title,
    // Worked out from the dated roles when they can be read; the figure on the record (or the AI's guess) only when they cannot.
    totalYearsOfExperience: totalYearsOf(candidate) ?? candidate.aiProfile?.yearsOfExperience,
    careerLevel: candidate.careerLevel,
    education: education ? { institution: education.institution, degree: education.degree, field: education.field } : undefined,
    skills: [...new Set([...(candidate.technicalSkills ?? []), ...(candidate.skills ?? [])])].slice(0, 40),
    experienceSummary: (candidate.experience ?? []).slice(0, 6).map((e) => ({ title: e.title, company: e.company, from: e.startDate, to: e.isCurrent ? "present" : e.endDate, about: e.description?.slice(0, 220) })),
    noticePeriod: text(candidate.noticePeriod),
    expectedSalary: candidate.expectedSalary ? `${candidate.expectedSalary}${candidate.currency ? " " + candidate.currency : ""}` : undefined,
    currentSalary: candidate.currentSalary ? `${candidate.currentSalary}${candidate.currency ? " " + candidate.currency : ""} per year` : undefined,
    servingNoticePeriod: bool(candidate.servingNoticePeriod),
    lastWorkingDay: text(candidate.lastWorkingDay),
    reasonForChange: text(candidate.reasonForChange),
    willingToTravel: bool(candidate.willingToTravel),
    dateOfBirth: text(candidate.dateOfBirth),
    gender: text(candidate.gender),
    nationality: text(candidate.nationality),
    maritalStatus: text(candidate.maritalStatus),
    workAuthorization: text(candidate.workAuthorization),
    requiresVisaSponsorship: bool(candidate.requiresSponsorship),
    willingToRelocate: bool(candidate.willingToRelocate),
    linkedinUrl: text(candidate.linkedinUrl),
    portfolioUrl: text(candidate.portfolioUrl),
    githubUrl: text(candidate.githubUrl),
    professionalSummary: candidate.aiProfile?.overview ?? candidate.aiProfile?.headline,
    // The AI's own reading of the whole record (worked-out years per skill, degree, standing answers...).
    // A cached dossier may hold an older count: the years worked out from the roles always win.
    dossier: dossier ? { ...dossier, totalYearsExperience: totalYearsOf(candidate) ?? dossier.totalYearsExperience } : undefined,
  };
}

export async function askModel(questions: FormQuestion[], candidate: ICandidate, job: JobInfo, coverLetter?: string): Promise<ModelAnswer[]> {
  const dossier = await getDossier(candidate).catch(() => null);
  const prompt = `You are completing a job application form on behalf of a candidate. The answers will be submitted to the employer exactly as you write them, so accuracy matters more than completeness.

You have the candidate's full permission to use ANY information in the CANDIDATE FACTS (profile, resume-derived dossier, email, address, skills, history) to complete this application. The goal is a COMPLETED application, so be resourceful.

RULES
1. Use ONLY the CANDIDATE FACTS below (and the job details / cover letter for free-text answers). Never invent a personal fact. Reasonable inference from the facts is expected: work out years from dates, derive city / state / country from the address or location, split the name, pick the closest option to what the facts say.
2. For a REQUIRED question (required: true) always give the best answer the facts support: the closest option, a sensible number, a short truthful text. Answer null for a required question only when it would need a personal fact that is not in the record at all (a salary figure when none is recorded, a visa status, an ID number). Optional questions the facts do not settle: null. Demographic / EEO / disability / veteran questions: choose the "prefer not to say / decline to answer" option when there is one, else null.
3. For select/radio questions the answer must be copied exactly from that question's "options". For checkboxgroup, answer an array of options. For a single checkbox answer true or false. Everything else is a string.
4a. A question that asks "how many ..." / a number of years, months or days, or any box with inputType number, is answered with ONE plain number: no words, no units, no ranges ("3", never "3 years" or "3 to 6"). Pick one number.
4. Respect "maxLength" when present, and "inputType" (number -> digits only; date -> YYYY-MM-DD; url -> a full URL taken from the facts).
5. Years of experience with a specific skill or area: use the dossier's skillYears or what the experience entries show. When the exact skill is not recorded, use the CLOSEST related skill the record does show (another SQL database for MySQL / PostgreSQL, another JavaScript framework for a framework, "system design" / architecture from the years in senior or lead roles, a cloud for another cloud), never more than the total years of experience. If nothing related is recorded either: for a REQUIRED question answer the smallest honest value ("0", or "No" for a Yes/No form), for an optional one null. A Yes/No question phrased as "Years of experience in X?" is answered "Yes" when the record shows X (or a related skill) and "No" otherwise.
6. Yes/no eligibility questions (work authorization, visa sponsorship, relocation, notice period): answer only from the matching fact; null if the fact is absent.
7. Open-ended text (motivation, "why this role/company", strengths, additional information, cover letter) is NOT a fact lookup — always write it: 2-4 truthful sentences that connect the candidate's real experience and skills to the job details, claiming nothing the facts don't support. If a cover letter is provided and the field asks for a cover letter, use it verbatim.
8. "How did you hear about this role": for free text answer "Online job posting"; when there are options, choose the closest one (job board / online job posting / website / internet search), and "Other" only if none fits.
10. A question whose "kind" is "combobox" and that has NO "options" is a search box: answer with the short text to search for — a country name, or "City, State" / "City, Country" for a location (taken from the candidate's address, else their location).
11. If the question text itself says which option to choose in some case (for example 'select "Other" if your school is not listed'), follow it. For a school/university question, use the candidate's education institution when it is among the options, otherwise the option the question says to use.
16. A required dropdown / choice that asks which position, role, designation or job the candidate is applying for is answered with the option that matches the JOB (its title), else the candidate's preferred roles, current title or the role their resume shows; never left empty and never "Other" when a real match is listed.
15. Any question about experience with a specific language, framework, library, database or tool is ALWAYS answered, never null: Yes/No options -> "Yes" when the skill or a close relative is in the skills, experience or resume, otherwise "No"; a years box -> the recorded years, else a small honest number, else 0.
9. Salary questions: "current salary / current CTC / CCTC / present compensation" use currentSalary; "expected CTC / ECTC" use expectedSalary; "expected salary / expected CTC" use expectedSalary; null if the matching fact is absent. Both are yearly amounts: when the question asks for a unit (LPA = lakhs per annum, monthly, thousands) convert from the yearly figure (for INR: LPA = yearly / 100000, monthly = yearly / 12) and write a plain number when the field is numeric. Never use one of them for the other.
14. Location questions ("currently based in / out of <city>", "do you live in <city>", "are you located in <country>") are answered by comparing that place with the candidate's address / location: Yes when it matches (same city, or the city is inside the area named), otherwise No.
13. Willingness and comfort questions about the role's conditions ("comfortable commuting to this location", "comfortable working onsite / hybrid / in shifts", "able to start immediately", "okay with the salary range", "agree to a background check") are answered "Yes" unless the facts contradict it (remotePreference REMOTE contradicts onsite, willingToRelocate false contradicts relocation, willingToTravel false contradicts travel). They are about fit, not secrets, and a candidate applying for the job has said yes to its conditions.
12. Notice questions ("are you serving notice", "last working day", "can you join immediately"): use servingNoticePeriod, lastWorkingDay and noticePeriod (an empty or "Immediate" notice period means they can join immediately). "Reason for leaving / for change": use reasonForChange. "Willing to travel": use willingToTravel. Date of birth, gender, nationality, marital status: use the matching fact when it is recorded (the field's own date format applies); when it is not recorded answer null, except that demographic questions keep the "prefer not to say" rule above.

CANDIDATE FACTS
${JSON.stringify(buildFacts(candidate, dossier), null, 1)}

JOB
${JSON.stringify({ title: job.title, company: job.company, description: job.description?.slice(0, 1500) })}
${coverLetter ? `\nCOVER LETTER (tailored for this job)\n${coverLetter.slice(0, 3000)}\n` : ""}
QUESTIONS (JSON)
${JSON.stringify(questions.map((q) => ({ id: q.id, question: q.label, kind: q.kind, inputType: q.inputType, required: q.required, options: q.options, maxLength: q.maxLength, placeholder: q.placeholder })), null, 1)}

Respond with ONLY this JSON, one entry per question id:
{"answers":[{"id":"q0","answer":<string | boolean | string[] | null>}]}`;

  const { data } = await runJsonPrompt<{ answers?: ModelAnswer[] }>(prompt);
  return completeRoleAnswers(questions, completeSkillAnswers(questions, Array.isArray(data.answers) ? data.answers : [], candidate, dossier), candidate, dossier, job);
}

/* ── "which position" dropdowns are always answered ─────────────────── */

/** Words that mean the same job, and the spellings of the common ones, so "Full-Stack Developer" and "Fullstack Dev" are one thing. */
const roleTokens = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .replace(/full[\s-]?stack/g, "fullstack")
      .replace(/front[\s-]?end/g, "frontend")
      .replace(/back[\s-]?end/g, "backend")
      .replace(/(node|react|next|vue|angular)\.?js/g, "$1js")
      .replace(/\b(developer|engineer|programmer|dev)s?\b/g, "dev")
      .replace(/\b(sr|senior)\b/g, "senior")
      .replace(/\b(jr|junior)\b/g, "junior")
      .split(/[^a-z0-9+#]+/)
      .filter((t) => t.length > 1 && !["the", "and", "for", "of", "in", "at", "a"].includes(t))
  );

const POSITION_QUESTION = /\b(position|role|designation|vacancy|opening|job title|job profile|post applied|applying for|apply for|applied for|desired (job|role|position)|select (a )?job)\b/i;
const NOT_A_POSITION_QUESTION = /years|experience|notice|salary|ctc|location|city|current|previous|last|reason|source|hear about|how did/i;
const PLACEHOLDER_OPTION = /^\s*(select|choose|--|—|please|pick|none)\b|^\s*$/i;

/**
 * A required dropdown / radio that asks for the position ("Job position", "Role applying for", "Designation") is answered with the option
 * that fits: first the job being applied for, then the candidate's preferred roles, their current title and the roles in their resume.
 * Without this such a question stays empty and the form never submits.
 */
function completeRoleAnswers(questions: FormQuestion[], answers: ModelAnswer[], candidate: ICandidate, dossier: Dossier | null, job: JobInfo): ModelAnswer[] {
  const byId = new Map(answers.map((a) => [a.id, a]));
  const current = candidate.experience?.find((e) => e.isCurrent) ?? candidate.experience?.[0];
  // Most specific reference first: the job itself, then what the candidate is looking for, then who they are.
  const references = [job.title, ...(candidate.preferredRoles ?? []), ...(dossier?.targetRoles ?? []), dossier?.currentTitle, current?.title, candidate.careerLevel ? `${candidate.careerLevel} developer` : undefined].filter((r): r is string => !!r && !!r.trim());
  for (const q of questions) {
    const options = (q.options ?? []).filter((o) => !PLACEHOLDER_OPTION.test(o));
    if (options.length === 0 || !POSITION_QUESTION.test(q.label) || NOT_A_POSITION_QUESTION.test(q.label)) continue;
    const given = byId.get(q.id)?.answer;
    const valid = typeof given === "string" && options.some((o) => o.trim().toLowerCase() === given.trim().toLowerCase());
    if (valid) continue;
    let best: { option: string; score: number } | null = null;
    references.forEach((ref, rank) => {
      const want = roleTokens(ref);
      if (want.size === 0) return;
      for (const option of options) {
        const have = roleTokens(option);
        if (have.size === 0) continue;
        const shared = [...have].filter((t) => want.has(t)).length;
        // How much of the option the reference covers, and how much of the reference the option covers; earlier references weigh more.
        const score = (shared / have.size + shared / want.size) / 2 + (shared > 0 ? Math.max(0, 0.15 - rank * 0.02) : 0);
        if (shared > 0 && (!best || score > best.score)) best = { option, score };
      }
    });
    if (best) byId.set(q.id, { id: q.id, answer: (best as { option: string }).option });
  }
  return questions.map((q) => byId.get(q.id) ?? { id: q.id, answer: null });
}

/* ── skill questions never stay open ──────────────────────────────────── */

const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]/g, "");
/** Skills that count for one another when the exact one is not recorded (someone who knows PostgreSQL knows SQL databases). */
const FAMILIES: string[][] = [
  ["sql", "mysql", "postgres", "postgresql", "mariadb", "sqlserver", "mssql", "oracle", "sqlite", "plsql"],
  ["mongodb", "mongo", "dynamodb", "cassandra", "redis", "firebase", "firestore", "nosql"],
  ["react", "reactjs", "nextjs", "next", "redux", "angular", "vue", "vuejs", "nuxt", "svelte"],
  ["node", "nodejs", "express", "expressjs", "nestjs", "nest"],
  ["aws", "azure", "gcp", "cloud", "ec2", "lambda"],
  ["docker", "kubernetes", "k8s", "devops", "cicd", "jenkins"],
  ["typescript", "javascript", "js", "ts", "es6"],
];

/** The technology a question is about ("Years of experience in Next Js?" -> "Next Js"), or null when it is not a skill question. */
function skillAsked(label: string): string | null {
  if (!/experience|years?|familiar|proficien|exposure|knowledge|expertise|skilled|worked|comfortable with/i.test(label)) return null;
  const m = label.match(/\b(?:in|with|on|using)\s+([A-Za-z0-9.+#/& ,-]{2,50}?)\s*[?*:.]*\s*$/i);
  return m ? m[1].trim() : null;
}

/**
 * A question about experience with a language, framework or tool is always answered, from the record and never left to the person:
 * a Yes/No box gets Yes when the skill (or a close relative) is in the record and No when it is not; a years box gets the recorded years,
 * else a small honest number, else 0. A Yes/No box the AI answered with a number or a sentence gets the matching Yes or No.
 */
function completeSkillAnswers(questions: FormQuestion[], answers: ModelAnswer[], candidate: ICandidate, dossier: Dossier | null): ModelAnswer[] {
  const haystack = compact(
    [
      ...(candidate.skills ?? []),
      ...(candidate.technicalSkills ?? []),
      ...(candidate.certifications ?? []),
      ...(candidate.projects ?? []).map((p) => `${p.name} ${p.description ?? ""}`),
      ...(candidate.experience ?? []).map((e) => `${e.title} ${e.description ?? ""}`),
      candidate.resumeText ?? "",
      Object.keys(dossier?.skillYears ?? {}).join(" "),
    ].join(" ")
  );
  const known = (skill: string): "exact" | "related" | null => {
    const tokens = skill.split(/,|\/|&|\band\b|\bor\b/i).map(compact).filter((t) => t.length >= 2);
    if (tokens.some((t) => haystack.includes(t))) return "exact";
    return tokens.some((t) => FAMILIES.some((f) => f.includes(t) && f.some((other) => other !== t && other.length >= 2 && haystack.includes(other)))) ? "related" : null;
  };
  const total = Number(totalYearsOf(candidate) ?? dossier?.totalYearsExperience ?? 0) || 0;
  const yearsOf = (skill: string): number | null => {
    const hit = Object.entries(dossier?.skillYears ?? {}).find(([name]) => skill.split(/,|\/|&|\band\b/i).some((t) => compact(t) && compact(name) === compact(t)));
    return hit ? Number(hit[1]) : null;
  };

  const byId = new Map(answers.map((a) => [a.id, a]));
  for (const q of questions) {
    const options = q.options ?? [];
    const yes = options.find((o) => /^yes\b/i.test(o.trim()));
    const no = options.find((o) => /^no\b/i.test(o.trim()));
    const yesNo = !!yes && !!no && (q.kind === "radio" || q.kind === "select");
    const given = byId.get(q.id)?.answer;
    const empty = given === null || given === undefined || given === "" || (Array.isArray(given) && given.length === 0);

    // An answer in the wrong shape for a Yes/No box: a number is "years" (more than none is Yes), a sentence starting yes / no is that.
    if (yesNo && !empty && !options.some((o) => o.trim().toLowerCase() === String(given).trim().toLowerCase())) {
      const text = String(given).trim();
      const pick = /^(yes|true)\b/i.test(text) ? yes : /^(no|false)\b/i.test(text) ? no : /^\d+(\.\d+)?\b/.test(text) ? (Number(text.match(/^\d+(\.\d+)?/)![0]) > 0 ? yes : no) : undefined;
      if (pick) byId.set(q.id, { id: q.id, answer: pick });
      continue;
    }
    if (!empty || !q.required) continue;

    const skill = skillAsked(q.label);
    if (!skill) continue;
    const level = known(skill);
    if (yesNo) {
      byId.set(q.id, { id: q.id, answer: level ? yes! : no! });
    } else if (!options.length && (q.kind === "text" || q.inputType === "number")) {
      const years = yearsOf(skill);
      byId.set(q.id, { id: q.id, answer: String(level ? (years ?? Math.max(1, Math.min(total || 1, 2))) : 0) });
    }
  }
  return questions.map((q) => byId.get(q.id) ?? { id: q.id, answer: null });
}
