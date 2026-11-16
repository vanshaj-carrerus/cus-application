import { randomBytes, randomInt } from "node:crypto";
import type { Types } from "mongoose";
import { SiteAccount } from "@/lib/models/SiteAccount";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";

/** "careers.bcg.com" and "experiencedtalent.bcg.com" are one account: "bcg.com". (Two-part suffixes like co.uk are kept whole.) */
export function registrableDomain(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  const twoPart = /^(co|com|org|net|gov|ac)$/.test(parts[parts.length - 2] ?? "") && parts[parts.length - 1].length === 2;
  return parts.slice(twoPart ? -3 : -2).join(".");
}

/** 16 characters with upper, lower, digit and symbol, so it passes the usual password rules. */
function generatePassword(): string {
  const pick = (set: string) => set[randomInt(set.length)];
  const all = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*?";
  const chars = [pick("ABCDEFGHJKLMNPQRSTUVWXYZ"), pick("abcdefghijkmnopqrstuvwxyz"), pick("23456789"), pick("!@#$%&*?")];
  const bytes = randomBytes(12);
  for (const b of bytes) chars.push(all[b % all.length]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/** The saved account for a site, or null (never creates one). */
export async function findAccount(candidateId: Types.ObjectId | string, host: string): Promise<{ email: string; password: string } | null> {
  const row = await SiteAccount.findOne({ candidateId, site: registrableDomain(host) }).select("+encryptedPassword");
  return row ? { email: row.email, password: decryptSecret(row.encryptedPassword) } : null;
}

/** The candidate's saved account on a site, creating (and saving, before it is ever typed anywhere) a new password if there is none. */
export async function accountFor(candidateId: Types.ObjectId | string, host: string, email: string): Promise<{ email: string; password: string; created: boolean }> {
  const site = registrableDomain(host);
  const existing = await SiteAccount.findOne({ candidateId, site }).select("+encryptedPassword");
  if (existing) return { email: existing.email, password: decryptSecret(existing.encryptedPassword), created: false };
  const password = generatePassword();
  await SiteAccount.create({ candidateId, site, email, encryptedPassword: encryptSecret(password) });
  return { email, password, created: true };
}
