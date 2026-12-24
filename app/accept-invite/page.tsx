import type { Metadata } from "next";
import { getCurrentUser } from "@/lib/auth/current-user";
import { describeLink } from "@/lib/services/inviteService";
import { AcceptInviteForm } from "@/components/auth/accept-invite-form";

// The token is in the address: keep the page out of search engines and never send the address on as a referrer.
export const metadata: Metadata = { title: "Set your password", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function AcceptInvitePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = (await searchParams).token;
  const token = typeof raw === "string" ? raw.trim() : "";
  const info = await describeLink(token);
  const current = await getCurrentUser().catch(() => null);
  return <AcceptInviteForm token={token} info={info} signedInAs={current?.email ?? null} />;
}
