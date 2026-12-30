"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CircleCheck, CircleX, X } from "lucide-react";
import { Button } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./dialog";

/*
 * In-app replacements for alert() and confirm(), usable from any client code without a provider or hook:
 *   toast.success("Saved");  toast.error("Upload failed");
 *   if (!(await confirmAction({ title: "Delete this job?", action: "Delete job", destructive: true }))) return;
 * <Feedback /> in the root layout draws them.
 */

interface Toast {
  id: number;
  tone: "success" | "error";
  text: string;
}

interface ConfirmOptions {
  title: string;
  text?: string;
  /** The confirming button says what happens: "Delete job", not "OK". */
  action: string;
  destructive?: boolean;
}

type ConfirmRequest = ConfirmOptions & { resolve: (ok: boolean) => void };

interface State {
  toasts: Toast[];
  confirm: ConfirmRequest | null;
}

const EMPTY: State = { toasts: [], confirm: null };
let state = EMPTY;
let nextId = 1;
const listeners = new Set<() => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const dismiss = (id: number) => set({ toasts: state.toasts.filter((t) => t.id !== id) });
const push = (tone: Toast["tone"], text: string) => set({ toasts: [...state.toasts.slice(-2), { id: nextId++, tone, text }] });

export const toast = {
  success: (text: string) => push("success", text),
  error: (text: string) => push("error", text),
};

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  state.confirm?.resolve(false);
  return new Promise((resolve) => set({ confirm: { ...options, resolve } }));
}

export function Feedback() {
  const { toasts, confirm } = useSyncExternalStore(
    subscribe,
    () => state,
    () => EMPTY
  );

  return (
    <>
      <div role="region" aria-label="Notifications" aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-4 z-[60] flex flex-col items-center gap-2 sm:left-auto sm:right-5 sm:items-end">
        {toasts.map((t) => (
          <ToastCard key={t.id} toast={t} />
        ))}
      </div>
      <ConfirmDialog request={confirm} />
    </>
  );
}

function ToastCard({ toast: t }: { toast: Toast }) {
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => dismiss(t.id), t.tone === "error" ? 8000 : 4000);
    return () => clearTimeout(timer);
  }, [held, t]);

  return (
    <div
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      className="pointer-events-auto flex w-full max-w-sm animate-toast items-start gap-2.5 rounded-xl border border-slate-200 bg-white py-3 pl-3.5 pr-2.5 text-sm text-slate-800 shadow-lg"
    >
      {t.tone === "success" ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <CircleX className="mt-0.5 size-4 shrink-0 text-red-600" />}
      <span className="min-w-0 flex-1 break-words">{t.text}</span>
      <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss" className="rounded-md p-0.5 text-slate-400 transition-colors hover:text-slate-900">
        <X className="size-4" />
      </button>
    </div>
  );
}

function ConfirmDialog({ request }: { request: ConfirmRequest | null }) {
  // The wording stays on screen while the dialog fades out.
  const [shown, setShown] = useState(request);
  if (request && request !== shown) setShown(request);
  const cancelRef = useRef<HTMLButtonElement>(null);

  function answer(ok: boolean) {
    request?.resolve(ok);
    set({ confirm: null });
  }

  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && answer(false)}>
      <DialogContent
        role="alertdialog"
        className="max-w-md"
        {...(shown?.text ? {} : { "aria-describedby": undefined })}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{shown?.title}</DialogTitle>
          {shown?.text && <DialogDescription>{shown.text}</DialogDescription>}
        </DialogHeader>
        <DialogFooter>
          <Button ref={cancelRef} variant="outline" onClick={() => answer(false)}>
            Cancel
          </Button>
          <Button variant={shown?.destructive ? "destructive" : "default"} onClick={() => answer(true)}>
            {shown?.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
