export interface JobCard {
  id: string;
  title: string;
  company?: string;
  location?: string;
  url?: string;
  /** The card's own text (place, pay, "Remote"...), for the AI shortlist. */
  card?: string;
  easy?: boolean;
  applied?: boolean;
}

export type Outcome = "APPLIED" | "SKIPPED" | "FAILED" | "NEEDS_HUMAN";

export interface BoardRow {
  key: string;
  portal: string;
  title: string;
  company?: string;
  location?: string;
  verdict: "SELECTED" | "REJECTED";
  score?: number;
  reason?: string;
  status: "WAITING" | "APPLYING" | "APPLIED" | "SKIPPED" | "FAILED" | "NEEDS_HUMAN";
}

/** What the on-page panel shows: the run's log and the shortlist. */
export interface View {
  log: Array<{ t: number; text: string }>;
  board: BoardRow[];
  applied: number;
  target: number;
  /** Which portal's lane this panel belongs to. */
  lane?: string;
  total?: number;
  /** A person approves every application before it is sent. */
  supervised?: boolean;
}

export const AGENT_VERSION = "2.7.0";
export const MAX_PAGES = 3;
export const STEP_BUDGET = 70;
export const JOB_BUDGET_MS = 14 * 60_000;
