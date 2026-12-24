"use client";

import type { OrgDepartment, UnitIds, UnitRef } from "@/lib/services/orgService";
import type { Role } from "@/lib/models/enums";
import { cn } from "@/lib/utils";

export const NO_UNITS: UnitIds = { departmentIds: [], teamIds: [] };
export const unitIdsOf = (units: UnitRef[]): UnitIds => ({
  departmentIds: units.filter((u) => u.kind === "department").map((u) => u.id),
  teamIds: units.filter((u) => u.kind === "team").map((u) => u.id),
});
export const sameUnits = (a: UnitIds, b: UnitIds) => [...a.departmentIds, ...a.teamIds].sort().join() === [...b.departmentIds, ...b.teamIds].sort().join();

const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/**
 * Checkboxes for departments and their teams. For an admin they mean "handles", and a department covers all its teams. For
 * everyone else they mean "belongs to". `keep` lists units the viewer can't change: they stay as they are.
 */
export function UnitPicker(props: { departments: OrgDepartment[]; role: Role; value: UnitIds; onChange: (v: UnitIds) => void; keep?: UnitRef[]; disabled?: boolean }) {
  const { departments, role, value, onChange, keep = [], disabled } = props;
  const isAdmin = role === "ADMIN";

  return (
    <fieldset disabled={disabled}>
      <legend className="mb-1 text-xs font-medium text-slate-600">{isAdmin ? "Departments and teams they handle" : "Departments and teams"}</legend>
      {departments.length === 0 ? (
        <p className="rounded-md border border-slate-200 px-3 py-2 text-sm text-slate-500">No departments yet.</p>
      ) : (
        <div className="max-h-56 overflow-y-auto rounded-md border border-slate-200">
          {departments.map((d) => {
            const whole = value.departmentIds.includes(d.id);
            const covered = isAdmin && whole;
            return (
              <div key={d.id} className="border-b border-slate-100 px-3 py-2 last:border-b-0">
                {d.whole ? (
                  <Check
                    checked={whole}
                    onChange={() =>
                      onChange({
                        departmentIds: toggle(value.departmentIds, d.id),
                        // Handling the whole department already includes its teams.
                        teamIds: isAdmin && !whole ? value.teamIds.filter((t) => !d.teams.some((x) => x.id === t)) : value.teamIds,
                      })
                    }
                    label={d.name}
                    strong
                  />
                ) : (
                  <div className="py-0.5 text-sm font-medium text-slate-900">{d.name}</div>
                )}
                {d.teams.length > 0 && (
                  <div className="ml-6 mt-0.5 flex flex-wrap gap-x-5">
                    {d.teams.map((t) => (
                      <Check
                        key={t.id}
                        checked={covered || value.teamIds.includes(t.id)}
                        disabled={covered}
                        onChange={() => onChange({ ...value, teamIds: toggle(value.teamIds, t.id) })}
                        label={t.name}
                        ariaLabel={`${d.name}, ${t.name}`}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {keep.length > 0 && <p className="mt-1 text-xs text-slate-500">Also in {keep.map((u) => u.label).join(", ")}, which you don&apos;t handle. That stays as it is.</p>}
    </fieldset>
  );
}

function Check(props: { checked: boolean; disabled?: boolean; onChange: () => void; label: string; ariaLabel?: string; strong?: boolean }) {
  return (
    <label className={cn("flex items-center gap-2 py-0.5 text-sm", props.strong ? "font-medium text-slate-900" : "text-slate-700", props.disabled ? "opacity-60" : "cursor-pointer")}>
      <input type="checkbox" className="h-4 w-4 accent-slate-900" checked={props.checked} disabled={props.disabled} onChange={props.onChange} aria-label={props.ariaLabel} />
      {props.label}
    </label>
  );
}
