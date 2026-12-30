"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Page, PageHeader } from "@/components/ui/page";
import { Skeleton } from "@/components/ui/skeleton";
import { ApplicationDetailsCard } from "@/components/shared/application-details-card";
import { SavedAnswersPanel } from "@/components/shared/saved-answers-panel";

interface CandidateProfile {
  name: string;
  email?: string;
  phone?: string;
  location?: string;
  address?: { city?: string; state?: string; country?: string };
  expectedSalary?: number;
  currentSalary?: number;
  currency?: string;
  noticePeriod?: string;
  remotePreference?: "ANY" | "ONSITE" | "HYBRID" | "REMOTE";
  preferredRoles: string[];
  preferredLocations: string[];
}

function joinList(list: string[] | undefined) {
  return (list ?? []).join(", ");
}
function splitList(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function PortalProfilePage() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [candidate, setCandidate] = useState<CandidateProfile | null>(null);
  // The application-details card below edits the same address, so it is reloaded after this card saves.
  const [detailsKey, setDetailsKey] = useState(0);
  const [original, setOriginal] = useState({ city: "", state: "", country: "" });
  const [form, setForm] = useState({
    phone: "",
    city: "",
    state: "",
    country: "",
    expectedSalary: "",
    currentSalary: "",
    currency: "",
    noticePeriod: "",
    remotePreference: "ANY",
    preferredRoles: "",
    preferredLocations: "",
  });

  useEffect(() => {
    fetch("/api/portal/me")
      .then((r) => r.json())
      .then((d) => {
        const c = d.candidate as CandidateProfile;
        setCandidate(c);
        // Older records only have the one-line location ("Ahmedabad, Gujarat"): it is split into the fields until an address is saved.
        const [lineCity = "", lineState = "", lineCountry = ""] = (c.location ?? "").split(",").map((p) => p.trim());
        const city = c.address?.city ?? lineCity;
        const state = c.address?.state ?? lineState;
        const country = c.address?.country ?? lineCountry;
        setOriginal({ city: c.address?.city ?? "", state: c.address?.state ?? "", country: c.address?.country ?? "" });
        setForm({
          phone: c.phone ?? "",
          city,
          state,
          country,
          expectedSalary: c.expectedSalary != null ? String(c.expectedSalary) : "",
          currentSalary: c.currentSalary != null ? String(c.currentSalary) : "",
          currency: c.currency ?? "",
          noticePeriod: c.noticePeriod ?? "",
          remotePreference: c.remotePreference ?? "ANY",
          preferredRoles: joinList(c.preferredRoles),
          preferredLocations: joinList(c.preferredLocations),
        });
      })
      .finally(() => setLoading(false));
  }, []);

  async function save() {
    setSaving(true);
    setSaved(false);
    try {
      // Only the address parts that changed here are sent, so a newer edit in the details card is never overwritten by this form's old copy.
      const address: Record<string, string> = {};
      for (const k of ["city", "state", "country"] as const) if (form[k].trim() !== original[k]) address[k] = form[k].trim();
      const res = await fetch("/api/portal/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: form.phone || undefined,
          ...(Object.keys(address).length ? { address } : {}),
          expectedSalary: form.expectedSalary ? Number(form.expectedSalary) : undefined,
          currentSalary: form.currentSalary ? Number(form.currentSalary) : undefined,
          currency: form.currency || undefined,
          noticePeriod: form.noticePeriod || undefined,
          remotePreference: form.remotePreference,
          preferredRoles: splitList(form.preferredRoles),
          preferredLocations: splitList(form.preferredLocations),
        }),
      });
      if (res.ok) {
        setOriginal({ city: form.city.trim(), state: form.state.trim(), country: form.country.trim() });
        setDetailsKey((k) => k + 1);
        setSaved(true);
      }
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <Skeleton className="h-64 w-full max-w-2xl" />;

  const label = "mb-1 block text-xs font-medium text-slate-600";
  const select = "h-9 w-full rounded-md border border-slate-200 bg-white px-2 text-sm";
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [key]: e.target.value }));

  // Exactly what the automation will search for, worked out the same way the server does it.
  const roles = splitList(form.preferredRoles);
  const cities = splitList(form.preferredLocations);
  const home = [form.city, form.state, form.country].map((p) => p.trim()).filter(Boolean).join(", ");
  const searchPlaces = cities.length ? cities : home ? [home] : [];

  return (
    <Page width="narrow">
      <PageHeader title="My profile" description="What goes into your applications, and what we search for." />

      <Card>
        <CardHeader>
          <CardTitle>Contact</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={label}>Name</label>
              <Input value={candidate?.name ?? ""} disabled />
            </div>
            <div>
              <label className={label}>Email</label>
              <Input value={candidate?.email ?? ""} disabled />
            </div>
          </div>
          <p className="text-xs text-slate-400">Name and email are managed by your recruiter — contact them to update these.</p>
          <div>
            <label className={label}>Phone</label>
            <Input value={form.phone} onChange={set("phone")} />
          </div>

          <div className="text-xs font-medium text-slate-600">Where you live</div>
          <p className="-mt-2 text-xs text-slate-400">Forms ask for this, and it is the city jobs are searched in unless you choose other cities below.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Input placeholder="City" value={form.city} onChange={set("city")} />
            <Input placeholder="State / region" value={form.state} onChange={set("state")} />
            <Input placeholder="Country" value={form.country} onChange={set("country")} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={label}>Current Salary / CTC (per year)</label>
              <Input type="number" value={form.currentSalary} onChange={set("currentSalary")} />
            </div>
            <div>
              <label className={label}>Expected Salary</label>
              <Input type="number" value={form.expectedSalary} onChange={set("expectedSalary")} />
            </div>
            <div>
              <label className={label}>Currency</label>
              <Input value={form.currency} onChange={set("currency")} />
            </div>
          </div>
          <div>
            <label className={label}>Notice Period</label>
            <Input value={form.noticePeriod} onChange={set("noticePeriod")} placeholder="e.g. Immediate, 30 days" />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>What to apply for</CardTitle>
          <p className="text-xs text-slate-500">The automation searches job sites for exactly this, and fills it into the search bar and filters.</p>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div>
            <label className={label}>Job titles (comma-separated)</label>
            <Input value={form.preferredRoles} onChange={set("preferredRoles")} placeholder="Full Stack Developer, React Developer" />
          </div>
          <div>
            <label className={label}>Cities to search in (comma-separated)</label>
            <Input value={form.preferredLocations} onChange={set("preferredLocations")} placeholder={home ? `Leave empty to use ${home}` : "Ahmedabad, Pune"} />
          </div>
          <div>
            <label className={label}>Work mode</label>
            <select className={select} value={form.remotePreference} onChange={set("remotePreference")}>
              <option value="ANY">Any (on-site, hybrid or remote)</option>
              <option value="REMOTE">Remote only</option>
              <option value="HYBRID">Hybrid</option>
              <option value="ONSITE">On-site</option>
            </select>
          </div>
          <div className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">
            {roles.length === 0 || searchPlaces.length === 0 ? (
              <span className="text-amber-700">{roles.length === 0 ? "Add at least one job title. " : ""}{searchPlaces.length === 0 ? "Add where you live or a city to search in." : ""}</span>
            ) : (
              <>
                The automation will search <b>{roles.join(", ")}</b> in <b>{searchPlaces.join(", ")}</b>
                {form.remotePreference === "REMOTE" ? ", remote jobs only" : ""}.
              </>
            )}
          </div>

          <div className="flex items-center gap-2 pt-2">
            <Button onClick={save} disabled={saving}>
              {saving ? "Saving…" : "Save Changes"}
            </Button>
            {saved && <span className="text-xs text-emerald-600">Saved.</span>}
          </div>
        </CardContent>
      </Card>

      <ApplicationDetailsCard key={detailsKey} endpoint="/api/portal/me" audience="candidate" />

      <SavedAnswersPanel baseUrl="/api/portal/answers" audience="candidate" />
    </Page>
  );
}
