"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const RESEND_SECONDS = 60;

async function post(url: string, body: unknown): Promise<{ error?: string; token?: string }> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as { error?: string; token?: string };
    return res.ok ? data : { error: data.error ?? "Something went wrong. Try again." };
  } catch {
    return { error: "Couldn't reach the server. Check your connection and try again." };
  }
}

/** Email, then the emailed code. A right code opens the "choose a new password" page. */
export function ForgotPasswordForm() {
  const router = useRouter();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  async function sendCode(e?: React.FormEvent) {
    e?.preventDefault();
    setError(null);
    setBusy(true);
    const r = await post("/api/auth/forgot", { email: email.trim() });
    setBusy(false);
    if (r.error) return setError(r.error);
    setCode("");
    setStep("code");
    setWait(RESEND_SECONDS);
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const r = await post("/api/auth/forgot/verify", { email: email.trim(), code });
    if (r.token) return router.replace(`/accept-invite?token=${encodeURIComponent(r.token)}`);
    setBusy(false);
    setError(r.error ?? "Something went wrong. Try again.");
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-xl">{step === "email" ? "Forgot your password?" : "Check your email"}</CardTitle>
          <CardDescription>
            {step === "email" ? "Enter the email you sign in with. We'll send a code to check it's yours." : <>If {email.trim()} has an account, a 6-digit code is on its way. It works for 10 minutes.</>}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={step === "email" ? sendCode : verify} className="flex flex-col gap-3">
            {step === "email" ? (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600" htmlFor="forgot-email">
                  Email
                </label>
                <Input id="forgot-email" type="email" required autoFocus autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
              </div>
            ) : (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600" htmlFor="forgot-code">
                  Code from the email
                </label>
                <Input
                  id="forgot-code"
                  required
                  autoFocus
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="123456"
                  className="tracking-[0.3em]"
                />
              </div>
            )}
            {error && (
              <p role="alert" className="text-xs text-red-600">
                {error}
              </p>
            )}
            <Button type="submit" disabled={busy || (step === "code" && code.length !== 6)} className="mt-1 w-full">
              {step === "email" ? (busy ? "Sending…" : "Send code") : busy ? "Checking…" : "Continue"}
            </Button>
            {step === "code" && (
              <div className="flex justify-between text-xs">
                <button type="button" disabled={busy || wait > 0} onClick={() => void sendCode()} className="font-medium text-slate-900 underline underline-offset-2 disabled:text-slate-400 disabled:no-underline">
                  {wait > 0 ? `Send a new code in ${wait}s` : "Send a new code"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setStep("email");
                    setError(null);
                  }}
                  className="text-slate-500 underline underline-offset-2"
                >
                  Use another email
                </button>
              </div>
            )}
            <p className="text-center text-xs text-slate-500">
              <Link href="/login" className="font-medium text-slate-900 underline underline-offset-2">
                Back to sign in
              </Link>
            </p>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
