"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Eye, EyeOff } from "lucide-react";
import { PASSWORD_MIN_LENGTH, passwordProblem } from "@/lib/auth/roles";
import type { LinkInfo } from "@/lib/services/inviteService";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const DEAD_LINK: Record<Exclude<LinkInfo["state"], "valid">, { title: string; text: string }> = {
  invalid: { title: "This link doesn't work", text: "Check that you opened the whole link from the email. If it still doesn't work, ask your admin for a new one." },
  expired: { title: "This link has expired", text: "Ask your admin to send you a new one, or use Forgot password if you already have an account." },
  used: { title: "This link was already used", text: "If you've already set your password, sign in with your email and that password." },
  revoked: { title: "This link was cancelled", text: "Ask your admin for a new one, or use Forgot password if you already have an account." },
};

function Shell({ title, description, children }: { title: string; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-xl">{title}</CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </div>
  );
}

export function AcceptInviteForm({ token, info, signedInAs }: { token: string; info: LinkInfo; signedInAs: string | null }) {
  const router = useRouter();
  const [name, setName] = useState(info.name ?? "");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (info.state !== "valid") {
    const dead = DEAD_LINK[info.state];
    return (
      <Shell title={dead.title}>
        <p className="text-sm text-slate-600">{dead.text}</p>
        <Button asChild className="mt-4 w-full">
          <Link href="/login">Go to sign in</Link>
        </Button>
        <p className="mt-3 text-center text-xs">
          <Link href="/forgot-password" className="text-slate-500 underline underline-offset-2">
            Forgot password?
          </Link>
        </p>
      </Shell>
    );
  }

  const isReset = info.kind === "PASSWORD_RESET";
  const problem = password ? passwordProblem(password, info.email) : null;
  const mismatch = confirm.length > 0 && confirm !== password;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const p = passwordProblem(password, info.email);
    if (p) return setError(p);
    if (password !== confirm) return setError("The two passwords don't match.");
    setBusy(true);
    try {
      const res = await fetch("/api/auth/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, name: isReset ? undefined : name.trim() || undefined, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; redirect?: string };
      if (!res.ok) {
        setError(data.error ?? "Something went wrong. Try again.");
        setBusy(false);
        return;
      }
      router.replace(data.redirect ?? "/dashboard");
      router.refresh();
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <Shell
      title={isReset ? "Choose a new password" : "Set up your account"}
      description={
        isReset ? (
          <>For {info.email}. You&apos;ll be signed out everywhere else.</>
        ) : (
          <>
            {info.invitedByName ? `${info.invitedByName} invited you` : "You're invited"} to join as {/^[aeiou]/i.test(info.roleLabel ?? "") ? "an" : "a"} {info.roleLabel}.
          </>
        )
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-3">
        {signedInAs && signedInAs !== info.email && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            You&apos;re signed in as {signedInAs} in this browser. Continuing signs you in as {info.email} instead.
          </p>
        )}
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600" htmlFor="accept-email">
            Email
          </label>
          <Input id="accept-email" value={info.email ?? ""} readOnly disabled autoComplete="username" />
        </div>
        {!isReset && (
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600" htmlFor="accept-name">
              Your name
            </label>
            <Input id="accept-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} autoComplete="name" />
          </div>
        )}
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600" htmlFor="accept-password">
            {isReset ? "New password" : "Password"}
          </label>
          <div className="relative">
            <Input
              id="accept-password"
              type={show ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoComplete="new-password"
              className="pr-9"
              aria-describedby="password-rule"
            />
            <button
              type="button"
              onClick={() => setShow(!show)}
              className="absolute right-2 top-2 rounded p-0.5 text-slate-400 hover:text-slate-700"
              aria-label={show ? "Hide password" : "Show password"}
            >
              {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          <p id="password-rule" className={`mt-1 flex items-center gap-1 text-xs ${password && !problem ? "text-emerald-700" : problem ? "text-amber-700" : "text-slate-500"}`}>
            {password && !problem && <Check className="h-3 w-3" />}
            {password && !problem ? "Good password." : problem ?? `At least ${PASSWORD_MIN_LENGTH} characters, with letters and a number or symbol.`}
          </p>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600" htmlFor="accept-confirm">
            Type it again
          </label>
          <Input id="accept-confirm" type={show ? "text" : "password"} value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" />
          {mismatch && <p className="mt-1 text-xs text-amber-700">The two passwords don&apos;t match yet.</p>}
        </div>
        {error && (
          <p role="alert" className="text-xs text-red-600">
            {error}
          </p>
        )}
        <Button type="submit" disabled={busy} className="mt-1 w-full">
          {busy ? "Saving…" : isReset ? "Save new password" : "Create my account"}
        </Button>
        <p className="text-center text-xs text-slate-500">
          Already set up?{" "}
          <Link href="/login" className="font-medium text-slate-900 underline underline-offset-2">
            Sign in
          </Link>
        </p>
      </form>
    </Shell>
  );
}
