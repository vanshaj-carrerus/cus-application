import type { ICandidate } from "@/lib/models/Candidate";
import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { buildFacts } from "@/lib/automation/answerModel";
import { getDossier } from "@/lib/automation/dossier";

/**
 * A form box rejected what was typed ("Invalid input", "Enter a whole number"). The extension reads the box's own rules (type, pattern,
 * input mode, length, range, placeholder) and the error, and the AI works out what the box expects and writes the value in that shape,
 * from the candidate's record only.
 */

export interface RejectedField {
  label: string;
  value: string;
  error?: string;
  type?: string;
  inputMode?: string;
  pattern?: string;
  maxLength?: number;
  min?: string;
  max?: string;
  placeholder?: string;
}

export async function fixRejectedField(field: RejectedField, candidate: ICandidate): Promise<string | null> {
  const dossier = await getDossier(candidate).catch(() => null);
  const prompt = `A job-application form box rejected the value that was typed into it. Work out what the box expects and give the corrected value.

THE BOX
${JSON.stringify({ question: field.label.slice(0, 300), typedValue: field.value.slice(0, 200), errorShown: field.error?.slice(0, 200), inputType: field.type, inputMode: field.inputMode, pattern: field.pattern, maxLength: field.maxLength, min: field.min, max: field.max, placeholder: field.placeholder })}

RULES
- Read the box's rules: inputType "number", inputMode "numeric" / "decimal", a digits-only pattern, a short maxLength, or a question that asks "how many ..." / a number of years / months / days / a salary figure all mean: ONLY a plain number, no words, no units, no ranges, no symbols (3, not "3 years" and not "3 to 6").
- When the typed value is a range or has words, keep what it said: a range becomes its lower number, "15 Days" becomes 15 (for a box that asks in days; convert months x30, weeks x7 when the question names days).
- For a salary / CTC box the unit is the one in the question (LPA = lakhs per year; for INR: yearly amount / 100000).
- A pattern or an error message that names a format (a date, a URL, a phone number, a postal code) means that format.
- Use ONLY the candidate facts below for any figure; never invent one. If the facts cannot give a value, keep the typed value's own number.
- Answer null only when no value could satisfy the box.

CANDIDATE FACTS
${JSON.stringify(buildFacts(candidate, dossier))}

Return JSON only: {"value": "the corrected text" | null}`;
  const { data } = await runJsonPrompt<{ value?: unknown }>(prompt);
  return typeof data?.value === "string" && data.value.trim() ? data.value.trim().slice(0, field.maxLength || 200) : typeof data?.value === "number" ? String(data.value) : null;
}
