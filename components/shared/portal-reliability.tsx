"use client";

import { useEffect, useState } from "react";
import { Eye } from "lucide-react";
import type { PortalReliability, ReliabilityStatus } from "@/lib/agent/reliability";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

const STATUS: Record<ReliabilityStatus, { label: string; variant: "secondary" | "info" | "success" | "warning" }> = {
  UNTESTED: { label: "Not tested", variant: "secondary" },
  TESTING: { label: "Testing", variant: "info" },
  READY: { label: "Reliable", variant: "success" },
  NEEDS_WORK: { label: "Needs work", variant: "warning" },
};

/** One row per portal: how its supervised applications went, what goes wrong most, and a button to run another supervised check. */
export function PortalReliabilityCard({ portals, refreshKey, disabled, onStart }: { portals: Array<{ id: string; name: string }>; refreshKey: string; disabled: boolean; onStart: (portalId: string) => void }) {
  const [rows, setRows] = useState<PortalReliability[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetch("/api/agent/reliability")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { portals?: PortalReliability[] }) => {
        if (!live) return;
        setRows(d.portals ?? []);
        setFailed(false);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [refreshKey]);

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 py-4">
        <div>
          <div className="text-sm font-medium text-slate-900">Supervised runs</div>
          <p className="text-xs text-slate-500">
            The agent fills in up to 3 applications on one portal and stops before sending each one. You check the answers, fix anything wrong, then send it or turn it down. A portal counts as reliable after 5 supervised applications, with at least 80% of the last 10 sent unchanged.
          </p>
        </div>
        {failed && <p className="text-xs text-red-600">The portal results couldn&rsquo;t be loaded.</p>}
        <div className="relative overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1 pr-3">Portal</th>
                <th className="pr-3">Status</th>
                <th className="pr-3">Sent unchanged</th>
                <th className="pr-3">All runs, 90 days</th>
                <th className="pr-3">Most common problems</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {portals.map((p) => {
                const r = rows.find((x) => x.portal === p.id);
                const status = STATUS[r?.status ?? "UNTESTED"];
                return (
                  <tr key={p.id} className="border-t border-slate-100 align-top">
                    <td className="py-2 pr-3 font-medium text-slate-900">{p.name}</td>
                    <td className="py-2 pr-3">
                      <Badge variant={status.variant}>{status.label}</Badge>
                    </td>
                    <td className="py-2 pr-3 text-slate-600">{r?.checked ? `${r.clean} of last ${r.checked}` : "–"}</td>
                    <td className="py-2 pr-3 text-slate-600">{r ? `${r.applied} applied, ${r.notFinished} not finished` : "–"}</td>
                    <td className="py-2 pr-3 text-slate-500">
                      {r?.problems.map((x) => (
                        <div key={x.text}>
                          {x.text}
                          {x.count > 1 && ` (${x.count}×)`}
                        </div>
                      ))}
                    </td>
                    <td className="py-1.5 text-right">
                      <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onStart(p.id)}>
                        <Eye className="mr-1 h-3.5 w-3.5" /> Supervised run
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
