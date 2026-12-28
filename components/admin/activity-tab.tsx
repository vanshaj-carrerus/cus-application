"use client";

import { useEffect, useState } from "react";
import { Ban, Building2, KeyRound, LogOut, MailPlus, Pencil, ShieldCheck, Trash2, UserCheck, UserPlus, Users, UserX, type LucideIcon } from "lucide-react";
import type { ActivityItem } from "@/lib/services/auditService";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorLine, When, api } from "./shared";

const ICONS: Record<string, LucideIcon> = {
  USER_INVITED: MailPlus,
  INVITE_RESENT: MailPlus,
  INVITE_REVOKED: Ban,
  INVITE_ACCEPTED: UserPlus,
  USER_UPDATED: Pencil,
  USER_ROLE_CHANGED: ShieldCheck,
  USER_DEACTIVATED: UserX,
  USER_REACTIVATED: UserCheck,
  USER_DELETED: Trash2,
  USER_SIGNED_OUT: LogOut,
  PASSWORD_RESET_SENT: KeyRound,
  PASSWORD_RESET_COMPLETED: KeyRound,
  PASSWORD_CODE_SENT: KeyRound,
  PASSWORD_CODE_VERIFIED: KeyRound,
  PORTAL_LOGIN_SET: KeyRound,
  PERMISSIONS_CHANGED: ShieldCheck,
  USER_UNITS_CHANGED: Building2,
  ORG_CHANGED: Building2,
  CANDIDATE_ASSIGNED: Users,
};

interface Page {
  items: ActivityItem[];
  nextBefore: string | null;
}

export function ActivityTab({ version }: { version: number }) {
  const key = String(version);
  const [result, setResult] = useState<{ key: string; page?: Page; error?: string } | null>(null);
  const [more, setMore] = useState<{ items: ActivityItem[]; nextBefore: string | null; key: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<Page>("/api/audit?limit=50").then(
      (page) => !cancelled && setResult({ key, page }),
      (err: Error) => !cancelled && setResult({ key, error: err.message })
    );
    return () => {
      cancelled = true;
    };
  }, [key]);

  if (result?.error && !result.page) return <ErrorLine text={result.error} />;
  if (!result?.page) return <Skeleton className="h-64 w-full" />;

  const extra = more?.key === key ? more : null;
  const items = [...result.page.items, ...(extra?.items ?? [])];
  const nextBefore = extra ? extra.nextBefore : result.page.nextBefore;

  async function loadMore() {
    if (!nextBefore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await api<Page>(`/api/audit?limit=50&before=${encodeURIComponent(nextBefore)}`);
      setMore({ key, items: [...(extra?.items ?? []), ...page.items], nextBefore: page.nextBefore });
    } catch (err) {
      setMoreError(err instanceof Error ? err.message : "Couldn't load more.");
    } finally {
      setLoadingMore(false);
    }
  }

  if (!items.length) {
    return <p className="rounded-xl border border-slate-200 bg-white px-4 py-10 text-center text-sm text-slate-500">Nothing yet. Invites, role changes and permission changes will show up here.</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <ol className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
        {items.map((item) => {
          const Icon = ICONS[item.action] ?? Pencil;
          return (
            <li key={item.id} className="flex gap-3 px-4 py-3">
              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500">
                <Icon className="h-3.5 w-3.5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm text-slate-800">{item.summary}</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {item.actor ? item.actor.name : "System"} · <When at={item.createdAt} />
                  {item.ip && <span className="text-slate-400"> · {item.ip}</span>}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
      <ErrorLine text={moreError} />
      {nextBefore && (
        <Button variant="outline" className="self-center" onClick={loadMore} disabled={loadingMore}>
          {loadingMore ? "Loading…" : "Load older activity"}
        </Button>
      )}
    </div>
  );
}
