import { User } from "@/lib/models/User";
import { canAccessCandidate } from "@/lib/auth/scope";
import type { HelperUser } from "@/lib/api/helperAuth";

/**
 * Which candidate a helper request is about. A candidate's token is always pinned to its own candidate; staff name one
 * they may work on. Returns null when there is no usable candidate.
 */
export async function resolveHelperCandidate(user: HelperUser, requested: unknown): Promise<string | null> {
  if (user.role === "CANDIDATE") {
    const login = await User.findById(user.sub).select("candidateId");
    return login?.candidateId ? String(login.candidateId) : null;
  }
  const id = typeof requested === "string" ? requested : undefined;
  return id && (await canAccessCandidate({ sub: user.sub, role: user.role }, id)) ? id : null;
}
