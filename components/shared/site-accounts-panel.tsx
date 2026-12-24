"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Eye, EyeOff, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

interface SiteAccountRow {
  _id: string;
  site: string;
  email: string;
  createdAt: string;
}

/** The logins the automation made for this candidate on employers' careers sites (BCG, Workday tenants...). Passwords stay hidden until asked for. */
export function SiteAccountsPanel({ candidateId }: { candidateId?: string }) {
  const [rows, setRows] = useState<SiteAccountRow[]>([]);
  const [shown, setShown] = useState<Record<string, string>>({});
  const query = candidateId ? `candidateId=${candidateId}` : "";

  const load = useCallback(async () => {
    const res = await fetch(`/api/portals/site-accounts?${query}`);
    if (res.ok) setRows(((await res.json()) as { accounts: SiteAccountRow[] }).accounts);
  }, [query]);
  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(id: string) {
    if (shown[id]) return setShown(({ [id]: _gone, ...rest }) => rest);
    const res = await fetch(`/api/portals/site-accounts?${query}&reveal=${id}`);
    const body = res.ok ? ((await res.json().catch(() => null)) as { password?: string } | null) : null;
    if (body?.password) setShown((s) => ({ ...s, [id]: body.password as string }));
  }

  async function remove(id: string) {
    await fetch(`/api/portals/site-accounts?${query}&id=${id}`, { method: "DELETE" });
    void load();
  }

  if (rows.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Company site logins</CardTitle>
        <p className="text-xs text-slate-500">Accounts the automation created on employers&apos; careers sites so the same login works next time.</p>
      </CardHeader>
      <CardContent className="space-y-2">
        {rows.map((r) => (
          <div key={r._id} className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm">
            <span className="font-medium">{r.site}</span>
            <span className="text-slate-600">{r.email}</span>
            <span className="font-mono text-xs text-slate-700">{shown[r._id] ?? "••••••••••••"}</span>
            <div className="ml-auto flex items-center gap-1">
              <Button size="sm" variant="ghost" onClick={() => toggle(r._id)} aria-label={shown[r._id] ? "Hide password" : "Show password"}>
                {shown[r._id] ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </Button>
              {shown[r._id] && (
                <Button size="sm" variant="ghost" onClick={() => navigator.clipboard.writeText(shown[r._id])} aria-label="Copy password">
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => remove(r._id)} aria-label="Forget this login">
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
