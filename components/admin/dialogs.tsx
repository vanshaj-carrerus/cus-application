"use client";

import { useState } from "react";
import { Check, Copy, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorLine, type SharedLink } from "./shared";

/**
 * Asks before doing something. `onConfirm` runs the action; if it throws, the dialog stays open and shows the error,
 * so nothing ever fails silently.
 */
export function ConfirmDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
  children?: React.ReactNode;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-w-md">
        <ConfirmBody {...props} />
      </DialogContent>
    </Dialog>
  );
}

function ConfirmBody(props: Parameters<typeof ConfirmDialog>[0]) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      await props.onConfirm();
      props.onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{props.title}</DialogTitle>
        <DialogDescription asChild>
          <div className="space-y-2">{props.description}</div>
        </DialogDescription>
      </DialogHeader>
      {props.children}
      <ErrorLine text={error} />
      <DialogFooter>
        <Button variant="outline" onClick={() => props.onOpenChange(false)} disabled={busy}>
          Cancel
        </Button>
        <Button variant={props.destructive ? "destructive" : "default"} onClick={run} disabled={busy}>
          {busy ? "Working…" : props.confirmLabel}
        </Button>
      </DialogFooter>
    </>
  );
}

/** Shows a one-time invite or reset link for the admin to pass on. It can't be shown again later. */
export function ShareLinkDialog({ shared, onClose }: { shared: SharedLink | null; onClose: () => void }) {
  return (
    <Dialog open={!!shared} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">{shared && <ShareLinkBody shared={shared} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function ShareLinkBody({ shared, onClose }: { shared: SharedLink; onClose: () => void }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(shared.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access needs HTTPS or localhost; selecting the text still lets the person copy it by hand.
      (document.getElementById("shared-link") as HTMLInputElement | null)?.select();
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{shared.title}</DialogTitle>
        <DialogDescription>
          Send this link to <span className="font-medium text-slate-700">{shared.email}</span>. It works once and is valid for {shared.validFor}.
        </DialogDescription>
      </DialogHeader>
      {shared.emailError && (
        <p className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{shared.emailError}</span>
        </p>
      )}
      <div className="flex gap-2">
        <Input id="shared-link" readOnly value={shared.link} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
        <Button onClick={copy} variant="secondary" className="shrink-0">
          {copied ? <Check /> : <Copy />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <p className="text-xs text-slate-500">
        Anyone who has this link can set the password for this account, so send it only to them. You won&apos;t be able to see it again; make a new one if
        it&apos;s lost.
      </p>
      <DialogFooter>
        <Button onClick={onClose}>Done</Button>
      </DialogFooter>
    </>
  );
}
