"use client";

import { useEffect, useState } from "react";
import { Ban, Link2, MailPlus, MoreHorizontal, Send, TriangleAlert } from "lucide-react";
import { invitableRoles, outranks, type InviteStatus } from "@/lib/auth/roles";
import type { DeliveryResult, InviteRow } from "@/lib/services/inviteService";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "./dialogs";
import { ErrorLine, RoleBadge, When, api, type Me, type Notify, type SharedLink } from "./shared";

const STATUS_STYLE: Record<InviteStatus, { label: string; className: string }> = {
  PENDING: { label: "Waiting", className: "bg-brand-50 text-brand-700 border-brand-200" },
  EXPIRED: { label: "Expired", className: "bg-amber-50 text-amber-700 border-amber-200" },
  ACCEPTED: { label: "Accepted", className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  REVOKED: { label: "Cancelled", className: "bg-slate-100 text-slate-600 border-slate-200" },
};

export function InvitesTab(props: {
  me: Me;
  version: number;
  mailConfigured: boolean;
  onChanged: () => void;
  notify: Notify;
  showLink: (link: SharedLink) => void;
  onInvite: () => void;
}) {
  const { me, version, mailConfigured, onChanged, notify, showLink } = props;
  const [scope, setScope] = useState<"open" | "all">("open");
  const [cancelling, setCancelling] = useState<InviteRow | null>(null);
  const key = `${scope}#${version}`;
  const [result, setResult] = useState<{ key: string; invites?: InviteRow[]; error?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ invites: InviteRow[] }>(`/api/invites${scope === "all" ? "?status=all" : ""}`).then(
      (d) => !cancelled && setResult({ key, invites: d.invites }),
      (err: Error) => !cancelled && setResult({ key, error: err.message })
    );
    return () => {
      cancelled = true;
    };
  }, [key, scope]);

  const loading = result?.key !== key;
  const invites = result?.invites;
  const canInvite = invitableRoles(me.role).length > 0;

  async function resend(invite: InviteRow, delivery: "email" | "link") {
    try {
      const r = await api<DeliveryResult>(`/api/invites/${invite.id}/resend`, { json: { delivery } });
      if (r.link) showLink({ title: `New invite link for ${invite.email}`, email: invite.email, link: r.link, emailError: r.emailError, validFor: "7 days" });
      else notify({ tone: "success", text: `Sent the invite to ${invite.email} again.` });
      onChanged();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Couldn't resend the invite." });
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <NativeSelect aria-label="Which invites" value={scope} onChange={(e) => setScope(e.target.value as "open" | "all")}>
          <option value="open">Open invites</option>
          <option value="all">All invites, including accepted and cancelled</option>
        </NativeSelect>
        {canInvite && (
          <Button onClick={props.onInvite}>
            <MailPlus /> Invite someone
          </Button>
        )}
      </div>

      {result?.error && result.key === key && <ErrorLine text={result.error} />}

      <div className="relative overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full min-w-180 text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500">
              <th className="px-4 py-2.5 font-medium">Invited</th>
              <th className="px-3 py-2.5 font-medium">Role</th>
              <th className="px-3 py-2.5 font-medium">Status</th>
              <th className="px-3 py-2.5 font-medium">Sent</th>
              <th className="px-3 py-2.5 font-medium">Expires</th>
              <th className="w-12 px-3 py-2.5">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {loading && !invites
              ? Array.from({ length: 3 }, (_, i) => (
                  <tr key={i} className="border-b border-slate-100 last:border-0">
                    <td colSpan={6} className="px-4 py-3">
                      <Skeleton className="h-8 w-full" />
                    </td>
                  </tr>
                ))
              : invites?.map((inv) => {
                  const open = inv.status === "PENDING" || inv.status === "EXPIRED";
                  const mayResend = open && invitableRoles(me.role).includes(inv.role);
                  const mayCancel = open && outranks(me.role, inv.role);
                  return (
                    <tr key={inv.id} className={`border-b border-slate-100 last:border-0 ${loading ? "opacity-60" : ""}`}>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{inv.email}</div>
                        {(inv.name || inv.candidate) && <div className="text-xs text-slate-500">{inv.candidate ? `Candidate profile: ${inv.candidate.name}` : inv.name}</div>}
                        {open && inv.lastSendError && (
                          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-amber-700" title={inv.lastSendError}>
                            <TriangleAlert className="h-3 w-3" /> Email not delivered: {inv.lastSendError}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <RoleBadge role={inv.role} />
                        {inv.units.length > 0 && <div className="mt-0.5 text-[11px] text-slate-500">{inv.units.map((u) => u.label).join(", ")}</div>}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[inv.status].className}`}>{STATUS_STYLE[inv.status].label}</span>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-600">
                        {inv.lastSentAt ? <When at={inv.lastSentAt} /> : <span className="text-slate-400">Link only</span>}
                        {inv.invitedBy && <div className="text-[11px] text-slate-400">by {inv.invitedBy.name}</div>}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-600">
                        {inv.status === "ACCEPTED" ? <When at={inv.acceptedAt} prefix="Accepted " /> : inv.status === "REVOKED" ? <When at={inv.revokedAt} prefix="Cancelled " /> : <When at={inv.expiresAt} />}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {(mayResend || mayCancel) && (
                          <DropdownMenu modal={false}>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Actions for the invite to ${inv.email}`}>
                                <MoreHorizontal />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {mayResend && mailConfigured && (
                                <DropdownMenuItem onSelect={() => resend(inv, "email")}>
                                  <Send /> Resend email
                                </DropdownMenuItem>
                              )}
                              {mayResend && (
                                <DropdownMenuItem onSelect={() => resend(inv, "link")}>
                                  <Link2 /> Get a new link
                                </DropdownMenuItem>
                              )}
                              {mayCancel && (
                                <DropdownMenuItem destructive onSelect={() => setCancelling(inv)}>
                                  <Ban /> Cancel invite
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </td>
                    </tr>
                  );
                })}
            {!loading && invites?.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">
                  {scope === "open" ? "No open invites." : "No invites yet."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">Invites are valid for 7 days. Resending makes a new link and the old one stops working.</p>

      <ConfirmDialog
        open={!!cancelling}
        onOpenChange={(open) => !open && setCancelling(null)}
        title={`Cancel the invite for ${cancelling?.email ?? ""}?`}
        description={<p>The link stops working straight away. You can invite them again later.</p>}
        confirmLabel="Cancel invite"
        destructive
        onConfirm={async () => {
          if (!cancelling) return;
          await api(`/api/invites/${cancelling.id}`, { method: "DELETE" });
          notify({ tone: "success", text: `Cancelled the invite for ${cancelling.email}.` });
          onChanged();
        }}
      />
    </div>
  );
}
