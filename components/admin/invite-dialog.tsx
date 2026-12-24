"use client";

import { useEffect, useState } from "react";
import { Mail, Link2, Search, UserRound } from "lucide-react";
import type { Role } from "@/lib/models/enums";
import { ROLE_INFO, invitableRoles, roleLabel } from "@/lib/auth/roles";
import type { OrgView } from "@/lib/services/orgService";
import type { CandidateOption } from "@/lib/services/userAdminService";
import type { DeliveryResult, InviteRow } from "@/lib/services/inviteService";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { ErrorLine, FieldLabel, api, useDebounced, type Me } from "./shared";
import { NO_UNITS, UnitPicker } from "./unit-picker";

export type InviteResult = DeliveryResult & { invite: InviteRow };

export function InviteDialog(props: {
  org: OrgView | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  me: Me;
  mailConfigured: boolean;
  onInvited: (result: InviteResult) => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-w-lg">
        <InviteForm org={props.org} me={props.me} mailConfigured={props.mailConfigured} onCancel={() => props.onOpenChange(false)} onDone={props.onInvited} />
      </DialogContent>
    </Dialog>
  );
}

function InviteForm({ org, me, mailConfigured, onCancel, onDone }: { org: OrgView | null; me: Me; mailConfigured: boolean; onCancel: () => void; onDone: (r: InviteResult) => void }) {
  const roles = invitableRoles(me.role);
  const [role, setRole] = useState<Role | undefined>(roles.includes("RECRUITER") ? "RECRUITER" : roles[0]);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [delivery, setDelivery] = useState<"email" | "link">(mailConfigured ? "email" : "link");
  const [candidate, setCandidate] = useState<CandidateOption | null>(null);
  const [units, setUnits] = useState(NO_UNITS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isCandidate = role === "CANDIDATE";
  const placed = !isCandidate && role !== "SUPER_ADMIN";
  /** Admins place whoever they invite in something they handle; super admins may do it later. */
  const mustPlace = placed && me.role !== "SUPER_ADMIN";
  const noArea = mustPlace && org?.departments.length === 0;

  if (!role) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Invite someone</DialogTitle>
          <DialogDescription>Your role can&apos;t invite people. Ask an admin.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onCancel}>Close</Button>
        </DialogFooter>
      </>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (isCandidate && !candidate) return setError("Pick the candidate this login is for.");
    if (isCandidate && !email.trim() && !candidate?.email) return setError("This candidate has no email on file. Enter the address to send the invite to.");
    if (mustPlace && !units.departmentIds.length && !units.teamIds.length) return setError("Pick at least one department or team.");
    setBusy(true);
    try {
      const result = await api<InviteResult>("/api/invites", {
        json: {
          role,
          email: email.trim() || undefined,
          name: isCandidate ? undefined : name.trim() || undefined,
          candidateId: isCandidate ? candidate?.id : undefined,
          units: placed ? units : undefined,
          message: delivery === "email" ? message.trim() || undefined : undefined,
          delivery,
        },
      });
      onDone(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The invite couldn't be created.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Invite someone</DialogTitle>
        <DialogDescription>They get a link to set their own password. Until they use it, no account exists.</DialogDescription>
      </DialogHeader>

      <div>
        <FieldLabel htmlFor="invite-role">Role</FieldLabel>
        <NativeSelect
          id="invite-role"
          className="w-full"
          value={role}
          onChange={(e) => {
            setRole(e.target.value as Role);
            setCandidate(null);
            setError(null);
          }}
        >
          {roles.map((r) => (
            <option key={r} value={r}>
              {roleLabel(r)}
            </option>
          ))}
        </NativeSelect>
        <p className="mt-1 text-xs text-slate-500">{ROLE_INFO[role].description}</p>
      </div>

      {isCandidate && (
        <div>
          <FieldLabel htmlFor="invite-candidate">Candidate</FieldLabel>
          <CandidatePicker value={candidate} onChange={setCandidate} />
        </div>
      )}

      <div>
        <FieldLabel htmlFor="invite-email" hint={isCandidate ? "Leave empty to use the candidate's email" : undefined}>
          Email
        </FieldLabel>
        <Input
          id="invite-email"
          type="email"
          autoComplete="off"
          required={!isCandidate}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={isCandidate ? candidate?.email || "candidate@example.com" : "name@company.com"}
        />
      </div>

      {!isCandidate && (
        <div>
          <FieldLabel htmlFor="invite-name" hint="Optional: they can enter it themselves">
            Name
          </FieldLabel>
          <Input id="invite-name" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
        </div>
      )}

      {placed && org && !noArea && (org.departments.length > 0) && <UnitPicker departments={org.departments} role={role} value={units} onChange={setUnits} />}
      {noArea && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">You don&apos;t handle any department or team yet, so you can only invite candidates. Ask a super admin to give you one.</p>}

      <fieldset>
        <legend className="mb-1 text-xs font-medium text-slate-600">How to send it</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <DeliveryOption
            checked={delivery === "email"}
            disabled={!mailConfigured}
            onSelect={() => setDelivery("email")}
            icon={<Mail />}
            title="Email the invite"
            detail={mailConfigured ? "We send the link to their inbox." : "Email isn't set up on the server yet."}
          />
          <DeliveryOption
            checked={delivery === "link"}
            onSelect={() => setDelivery("link")}
            icon={<Link2 />}
            title="Give me the link"
            detail="Copy it and send it yourself."
          />
        </div>
      </fieldset>

      {delivery === "email" && (
        <div>
          <FieldLabel htmlFor="invite-message" hint="Optional">
            Personal note in the email
          </FieldLabel>
          <Textarea id="invite-message" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={1000} rows={3} />
        </div>
      )}

      <ErrorLine text={error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || noArea}>
          {busy ? "Inviting…" : delivery === "email" ? "Send invite" : "Create invite link"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function DeliveryOption(props: { checked: boolean; disabled?: boolean; onSelect: () => void; icon: React.ReactNode; title: string; detail: string }) {
  return (
    <label
      className={cn(
        "flex cursor-pointer gap-2.5 rounded-lg border p-3 text-sm transition-colors [&_svg]:mt-0.5 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0",
        props.checked ? "border-slate-900 bg-slate-50" : "border-slate-200 hover:border-slate-300",
        props.disabled && "cursor-not-allowed opacity-50 hover:border-slate-200"
      )}
    >
      <input type="radio" name="delivery" className="sr-only" checked={props.checked} disabled={props.disabled} onChange={props.onSelect} />
      {props.icon}
      <span>
        <span className="block font-medium text-slate-900">{props.title}</span>
        <span className="block text-xs text-slate-500">{props.detail}</span>
      </span>
    </label>
  );
}

function CandidatePicker({ value, onChange }: { value: CandidateOption | null; onChange: (c: CandidateOption | null) => void }) {
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim(), 250);
  const [result, setResult] = useState<{ q: string; options?: CandidateOption[]; error?: string } | null>(null);

  useEffect(() => {
    if (value) return;
    let cancelled = false;
    api<{ candidates: CandidateOption[] }>(`/api/users/candidate-options?q=${encodeURIComponent(q)}`).then(
      (d) => !cancelled && setResult({ q, options: d.candidates }),
      (err: Error) => !cancelled && setResult({ q, error: err.message })
    );
    return () => {
      cancelled = true;
    };
  }, [q, value]);

  if (value) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <UserRound className="h-4 w-4 shrink-0 text-slate-400" />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-slate-900">{value.name}</div>
            <div className="truncate text-xs text-slate-500">{value.email || "No email on file"}</div>
          </div>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
          Change
        </Button>
      </div>
    );
  }

  const loading = result?.q !== q;
  const options = result?.q === q ? result.options ?? [] : [];
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
        <Input id="invite-candidate" className="pl-8" placeholder="Search candidates by name or email" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
      </div>
      <div className="mt-2 max-h-52 overflow-y-auto rounded-md border border-slate-200" role="listbox" aria-label="Candidates">
        {loading && <p className="px-3 py-2 text-sm text-slate-400">Searching…</p>}
        {!loading && result?.error && <p className="px-3 py-2 text-sm text-red-600">{result.error}</p>}
        {!loading && !result?.error && options.length === 0 && <p className="px-3 py-2 text-sm text-slate-500">No candidates match.</p>}
        {!loading &&
          options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="option"
              aria-selected={false}
              disabled={!!o.login}
              onClick={() => onChange(o)}
              className="flex w-full items-center justify-between gap-3 border-b border-slate-100 px-3 py-2 text-left last:border-b-0 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-slate-900">{o.name}</span>
                <span className="block truncate text-xs text-slate-500">{o.email || "No email on file"}</span>
              </span>
              {o.login ? (
                <span className="shrink-0 text-xs text-slate-500">Has a login</span>
              ) : o.invitePending ? (
                <span className="shrink-0 text-xs text-amber-700" title="A new invite replaces the open one">
                  Invite open
                </span>
              ) : null}
            </button>
          ))}
      </div>
    </div>
  );
}
