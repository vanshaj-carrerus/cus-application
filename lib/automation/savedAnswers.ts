import { junkVerdict, triageQuestions } from "@/lib/automation/questionTriage";
import type { ICandidate } from "@/lib/models/Candidate";
import type { Types } from "mongoose";
import { SavedAnswer, type ISavedAnswer } from "@/lib/models/SavedAnswer";

/**
 * Question matching for the saved-answers library. Forms word the same question many ways ("Are you legally
 * authorized to work in the United States? *" / "Authorized to work in the US?"), so lookup is: exact match on a
 * normalised key first, then a close-enough word-overlap match — strict, because a wrong match would put the
 * wrong answer on a real application.
 */

// Words that carry no meaning for deciding whether two questions are the same. Negations ("not", "no") are NOT here.
const FILLER = new Set(["a", "an", "the", "of", "to", "in", "on", "for", "and", "or", "you", "your", "do", "does", "are", "is", "have", "has", "will", "would", "can", "please", "if", "any", "be", "this", "that", "with", "by", "at", "as", "it", "legally", "currently", "presently", "now", "future", "visa", "also", "ever"]);

export function normalizeQuestion(text: string): string {
  return text
    .toLowerCase()
    .replace(/\(required\)|\*/g, " ")
    .replace(/\bu\.?\s?s\.?\s?a?\b\.?|\bunited states( of america)?\b|\bamerica\b/g, " us ")
    .replace(/\bauthori[sz]ed\b|\bauthori[sz]ation\b|\beligible\b|\bpermitted\b/g, " authorized ")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function contentWords(key: string): string[] {
  return key.split(" ").filter((w) => w.length > 1 && !FILLER.has(w));
}

/** Same words, ignoring filler — "authorized work US" etc. Needs a real overlap AND no extra distinct words on either side. */
function similar(a: string, b: string): boolean {
  // A negation on one side only makes it the OPPOSITE question ("willing to relocate" vs "NOT willing to relocate").
  const NEGATION = /\b(not|no|never|without|none|neither|nor|cannot|cant|dont|wont|isnt|arent)\b/;
  const bare = (k: string) => k.replace(/n t\b/g, "nt");
  if (NEGATION.test(bare(a)) !== NEGATION.test(bare(b))) return false;
  const wa = new Set(contentWords(a));
  const wb = new Set(contentWords(b));
  if (wa.size < 2 || wb.size < 2) return false;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  const smaller = Math.min(wa.size, wb.size);
  const larger = Math.max(wa.size, wb.size);
  return shared / smaller >= 0.85 && shared / larger >= 0.6;
}

export interface AnswerLookup {
  /** Answer text for each asked question id that has one. */
  answers: Map<string, { answer: string; savedId: string }>;
}

/** Saved ANSWERED rows that match the asked questions (exact key first, then close wording). */
export async function lookupSavedAnswers(candidateId: Types.ObjectId | string, asked: Array<{ id: string; label: string }>): Promise<AnswerLookup> {
  const rows = await SavedAnswer.find({ candidateId, status: "ANSWERED", answer: { $ne: "" } }).lean();
  const answers = new Map<string, { answer: string; savedId: string }>();
  if (rows.length === 0) return { answers };

  const byKey = new Map(rows.map((r) => [r.questionKey, r]));
  for (const q of asked) {
    const key = normalizeQuestion(q.label);
    if (!key) continue;
    const hit = byKey.get(key) ?? rows.find((r) => similar(key, r.questionKey));
    if (hit) answers.set(q.id, { answer: hit.answer, savedId: String(hit._id) });
  }
  return { answers };
}

export async function markAnswersUsed(savedIds: string[]): Promise<void> {
  if (savedIds.length === 0) return;
  await SavedAnswer.updateMany({ _id: { $in: savedIds } }, { $inc: { timesUsed: 1 }, $set: { lastUsedAt: new Date() } });
}

/** An element id or field name that was read in place of the question ("radio-group-_r_1q_", "q12"): not something a person can answer. */
export function looksLikeFieldId(label: string): boolean {
  const t = label.trim();
  return !/ /.test(t) && /^[A-Za-z0-9_.:-]+$/.test(t) && /[-_0-9]/.test(t);
}

/**
 * Remember required questions the bot could not answer, so a person answers each ONCE. Never overwrites an existing
 * row (an ANSWERED one stays as it is); a NEEDED one just keeps its first-seen details.
 */
export async function recordNeededQuestions(candidateId: Types.ObjectId | string, questions: Array<{ label: string; options?: string[]; required?: boolean }>, askedOn?: string, candidate?: ICandidate): Promise<number> {
  let created = 0;
  // The queue only holds required questions with real choices: optional ones and ones whose choices were read wrongly (the
  // question text repeated as every option) that an earlier version saved are cleared, and re-saved properly if they come up again.
  await SavedAnswer.deleteMany({ candidateId, status: "NEEDED", source: "BOT", required: { $ne: true } }).catch(() => undefined);
  const broken = await SavedAnswer.find({ candidateId, status: "NEEDED", source: "BOT", "options.1": { $exists: true } }).select("options").lean().catch(() => []);
  const brokenIds = broken.filter((r) => new Set((r.options ?? []).map((o: string) => o.trim().toLowerCase())).size === 1).map((r) => r._id);
  if (brokenIds.length) await SavedAnswer.deleteMany({ _id: { $in: brokenIds } }).catch(() => undefined);
  questions = questions.filter((q) => q.required);
  // Is each one really a question for the candidate? Page noise (OTP boxes, chat, search) is dropped, what the profile answers is answered, only the rest is asked.
  const verdicts = candidate ? await triageQuestions(candidate, questions) : questions.map((q): { q: typeof q; verdict: "ignore" | "answer" | "ask"; answer?: string } => ({ q, ...junkVerdict(q.label) }));
  for (const { q, verdict, answer } of verdicts) {
    if (verdict === "ignore") continue;
    if (verdict === "answer" && answer) {
      const key = normalizeQuestion(q.label);
      if (key && !(await SavedAnswer.exists({ candidateId, questionKey: key }))) {
        try {
          await SavedAnswer.create({ candidateId, questionKey: key, question: q.label.trim().slice(0, 400), answer, status: "ANSWERED", source: "BOT", options: q.options?.length ? q.options.slice(0, 60) : undefined, askedOn, triagedAt: new Date() });
        } catch (err) {
          if ((err as { code?: number }).code !== 11000) throw err;
        }
      }
      continue;
    }
    const questionKey = normalizeQuestion(q.label);
    if (!questionKey || questionKey.length < 4 || looksLikeFieldId(q.label)) continue;
    const exists = await SavedAnswer.exists({ candidateId, questionKey });
    if (exists) {
      // Seen again as required: it is now marked required (never the other way round).
      if (q.required) await SavedAnswer.updateOne({ candidateId, questionKey, status: "NEEDED" }, { $set: { required: true } });
      continue;
    }
    // A close wording of something already answered is covered by lookup; don't ask the person twice.
    const answered = await SavedAnswer.find({ candidateId, status: "ANSWERED" }).select("questionKey").lean();
    if (answered.some((r) => similar(questionKey, r.questionKey))) continue;
    try {
      await SavedAnswer.create({ candidateId, questionKey, triagedAt: new Date(), question: q.label.trim().slice(0, 400), answer: "", status: "NEEDED", source: "BOT", options: q.options?.length ? q.options.slice(0, 60) : undefined, required: !!q.required, askedOn });
      created++;
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err; // lost a race with another run — fine
    }
  }
  return created;
}

export type { ISavedAnswer };

/**
 * Questions already waiting for the candidate that nobody has checked yet: junk is deleted, what the profile answers is
 * answered, the rest stay as questions. Runs a few at a time whenever the automation records new ones.
 */
export async function triageWaitingQuestions(candidate: ICandidate): Promise<{ removed: number; answered: number }> {
  const rows = await SavedAnswer.find({ candidateId: candidate._id, status: "NEEDED", triagedAt: { $exists: false } }).limit(30);
  if (rows.length === 0) return { removed: 0, answered: 0 };
  const verdicts = await triageQuestions(candidate, rows.map((r) => ({ label: r.question, options: r.options, required: r.required })));
  let removed = 0;
  let answered = 0;
  for (let i = 0; i < rows.length; i++) {
    const v = verdicts[i];
    if (v.verdict === "ignore") {
      await rows[i].deleteOne();
      removed++;
    } else if (v.verdict === "answer" && v.answer) {
      rows[i].answer = v.answer;
      rows[i].status = "ANSWERED";
      rows[i].triagedAt = new Date();
      await rows[i].save();
      answered++;
    } else {
      rows[i].triagedAt = new Date();
      await rows[i].save();
    }
  }
  return { removed, answered };
}
