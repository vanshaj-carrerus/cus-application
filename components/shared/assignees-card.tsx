"use client";

import { useEffect, useState } from "react";
import { UserPlus } from "lucide-react";
import type { AssignOption, AssignmentView } from "@/lib/services/assignmentService";
import { roleLabel } from "@/lib/auth/roles";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorLine, Initials, api } from "@/components/admin/shared";

/** Who works on a candidate; admins and super admins can change it here. */
export function AssigneesCard({ candidateId, candidateName }: { candidateId: string; candidateName: string }) {
  const [view, setView] = useState<AssignmentView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<AssignmentView>(`/api/candidates/${candidateId}/assignees`).then(
      (v) => !cancelled && setView(v),
      (err: Error) => !cancelled && setError(err.message)
    );
    return () => {
      cancelled = true;
    };
  }, [candidateId]);

  if (error) return <ErrorLine text={error} />;
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-x-5 gap-y-2 p-4">
        <span className="text-sm font-medium text-slate-900">Assigned to</span>
        {!view && <span className="text-sm text-slate-400">Loading…</span>}
        {view?.assignees.map((a) => (
          <span key={a.id} className="flex items-center gap-2 text-sm text-slate-700">
            <Initials name={a.name} muted={!a.isActive} />
            <span>
              <span className="block leading-tight">{a.name}</span>
              <span className="block text-xs text-slate-500">{a.isActive ? roleLabel(a.role) : `${roleLabel(a.role)}, deactivated`}</span>
            </span>
          </span>
        ))}
        {view?.assignees.length === 0 && <span className="text-sm text-amber-700">Nobody. Only super admins can see this candidate.</span>}
        {view?.canAssign && (
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => setOpen(true)}>
            <UserPlus /> Assign people
          </Button>
        )}
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          {view && (
            <AssignForm
              view={view}
              candidateId={candidateId}
              candidateName={candidateName}
              onClose={() => setOpen(false)}
              onSaved={(v) => {
                setView(v);
                setOpen(false);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function AssignForm({ view, candidateId, candidateName, onClose, onSaved }: { view: AssignmentView; candidateId: string; candidateName: string; onClose: () => void; onSaved: (v: AssignmentView) => void }) {
  const [picked, setPicked] = useState(() => view.assignees.map((a) => a.id));
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Assigned people the viewer can't pick (another department's, or deactivated) still show, so the list is never misleading.
  const others: AssignOption[] = view.assignees.filter((a) => !view.options.some((o) => o.id === a.id)).map((a) => ({ ...a, units: [] }));
  const q = query.trim().toLowerCase();
  const shown = [...others, ...view.options].filter((o) => !q || [o.name, roleLabel(o.role), ...o.units].some((t) => t.toLowerCase().includes(q)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSaved(await api<AssignmentView>(`/api/candidates/${candidateId}/assignees`, { method: "PUT", json: { userIds: picked } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The changes couldn't be saved.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Who works on {candidateName}?</DialogTitle>
        <DialogDescription>The people you pick can see this candidate and manage their applications. So can admins who handle those people.</DialogDescription>
      </DialogHeader>
      <Input aria-label="Search people" placeholder="Search by name, role or team" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="max-h-72 overflow-y-auto rounded-md border border-slate-200">
        {shown.map((o) => (
          <label key={o.id} className={`flex items-center gap-3 border-b border-slate-100 px-3 py-2 last:border-b-0 ${view.locked.includes(o.id) ? "opacity-60" : "cursor-pointer hover:bg-slate-50"}`}>
            <input
              type="checkbox"
              className="h-4 w-4 accent-slate-900"
              checked={picked.includes(o.id)}
              disabled={view.locked.includes(o.id)}
              onChange={() => setPicked((p) => (p.includes(o.id) ? p.filter((x) => x !== o.id) : [...p, o.id]))}
              aria-label={o.name}
            />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium text-slate-900">{o.name}</span>
              <span className="block truncate text-xs text-slate-500">{[roleLabel(o.role), ...o.units, ...(o.isActive ? [] : ["deactivated"]), ...(view.locked.includes(o.id) ? ["not in your departments"] : [])].join(" · ")}</span>
            </span>
          </label>
        ))}
        {shown.length === 0 && <p className="px-3 py-4 text-center text-sm text-slate-500">Nobody matches.</p>}
      </div>
      <ErrorLine text={error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}
