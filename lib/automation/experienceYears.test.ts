import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { experienceFromRoles, monthNumber } from "./experienceYears";

const TODAY = new Date(2026, 11, 30); // 30 Dec 2026

describe("reading role dates", () => {
  it("reads the common date shapes a resume uses", () => {
    const jan2019 = 2019 * 12;
    assert.equal(monthNumber("Jan 2019", TODAY, false), jan2019);
    assert.equal(monthNumber("January 2019", TODAY, false), jan2019);
    assert.equal(monthNumber("Sept. 2019", TODAY, false), 2019 * 12 + 8);
    assert.equal(monthNumber("2019-01", TODAY, false), jan2019);
    assert.equal(monthNumber("01/2019", TODAY, false), jan2019);
    assert.equal(monthNumber("2019", TODAY, false), jan2019);
    assert.equal(monthNumber("2019", TODAY, true), 2019 * 12 + 11);
    assert.equal(monthNumber("Present", TODAY, true), 2026 * 12 + 11);
  });

  it("leaves out a date it cannot read instead of guessing it", () => {
    assert.equal(monthNumber("sometime in 2019", TODAY, false), null);
    assert.equal(monthNumber("", TODAY, false), null);
    assert.equal(monthNumber("13/2019", TODAY, false), null);
  });
});

describe("years of experience from the roles", () => {
  it("adds up the dated roles, a current role running to today", () => {
    const r = experienceFromRoles([
      { startDate: "Jan 2019", endDate: "Dec 2020" },
      { startDate: "Jan 2021", isCurrent: true },
    ], TODAY);
    assert.equal(r.years, 8); // 2019 to today, inclusive: 96 months
  });

  it("counts overlapping time once", () => {
    const r = experienceFromRoles([
      { startDate: "Jan 2020", endDate: "Dec 2021" },
      { startDate: "Jul 2021", endDate: "Jun 2022" },
    ], TODAY);
    assert.equal(r.months, 30); // Jan 2020 to Jun 2022
    assert.equal(r.years, 2);
  });

  it("rounds down to whole years, so it never overstates", () => {
    const r = experienceFromRoles([{ startDate: "Feb 2020", endDate: "Dec 2024" }], TODAY); // 59 months
    assert.equal(r.years, 4);
  });

  it("ignores a role whose dates are unreadable or reversed", () => {
    const r = experienceFromRoles([{ startDate: "??", endDate: "2020" }, { startDate: "2022", endDate: "2019" }], TODAY);
    assert.equal(r.roles, 0);
    assert.equal(r.years, 0);
  });
});
