import { cookies } from "next/headers";
import { Types } from "mongoose";
import { env } from "@/lib/env";
import { connectDB } from "@/lib/db/mongodb";
import { User } from "@/lib/models/User";
import type { Role } from "@/lib/models/enums";
import { verifySession, type SessionPayload } from "./session";

/**
 * The signed cookie only proves who someone was when they signed in. Every request also checks the user record, so that
 * deactivating or deleting someone, changing their role, or signing them out (tokenVersion) applies at once, not when their
 * 7-day cookie runs out. Name, email and role always come from the record, never from the cookie.
 *
 * Lookups are cached for CACHE_MS per process; admin changes clear the entry in this process (forgetSessionUser), so with
 * several server processes a change reaches the others within that time.
 */

const CACHE_MS = 5_000;
const MAX_ENTRIES = 5_000;

interface LiveUser {
  name: string;
  email: string;
  role: Role;
  candidateId?: string;
  isActive: boolean;
  deleted: boolean;
  tokenVersion: number;
}

const g = globalThis as unknown as { __sessionUserCache?: Map<string, { at: number; user: LiveUser | null }> };
const cache = (g.__sessionUserCache ??= new Map());

/** Call after changing a user's role, status, name, email or token version, so this process sees it on the next request. */
export function forgetSessionUser(userId: string) {
  cache.delete(userId);
}

async function liveUser(id: string): Promise<LiveUser | null> {
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.user;

  await connectDB();
  const doc = await User.findById(id).select("name email role candidateId isActive deletedAt tokenVersion").lean();
  const user: LiveUser | null = doc
    ? {
        name: doc.name,
        email: doc.email,
        role: doc.role,
        candidateId: doc.candidateId ? String(doc.candidateId) : undefined,
        isActive: doc.isActive !== false,
        deleted: !!doc.deletedAt,
        tokenVersion: doc.tokenVersion ?? 0,
      }
    : null;

  cache.set(id, { at: Date.now(), user });
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return user;
}

/** The session behind a cookie value, or null if it's forged, expired, signed out, or the user can no longer sign in. */
export async function sessionFromToken(token: string): Promise<SessionPayload | null> {
  const claims = await verifySession(token);
  if (!claims?.sub || !Types.ObjectId.isValid(claims.sub)) return null;
  const user = await liveUser(claims.sub);
  if (!user || !user.isActive || user.deleted) return null;
  if (user.tokenVersion !== (claims.tv ?? 0)) return null;
  return { sub: claims.sub, email: user.email, role: user.role, name: user.name, candidateId: user.candidateId, tv: user.tokenVersion };
}

export async function getCurrentUser(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(env.authCookieName)?.value;
  if (!token) return null;
  return sessionFromToken(token);
}

export async function requireUser(): Promise<SessionPayload> {
  const user = await getCurrentUser();
  if (!user) {
    const err = new Error("Not authenticated");
    (err as { status?: number }).status = 401;
    throw err;
  }
  return user;
}
