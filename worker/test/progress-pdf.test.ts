// Daily Progress PDF: plain-English verdict, activity table and empty state.
import { describe, expect, it } from "vitest";
import type { ProgressReportData } from "../src/progress-card-svg";
import { buildProgressPdfBytes, expectedShare, financialPace } from "../src/progress-pdf-generator";

const BASE: ProgressReportData = {
  report_id: "PRG-T-1",
  site_name: "SLB",
  report_date: "2026-12-07",
  greeting: "",
  plan_month_cr: 42.5,
  plan_till_date_cr: 12.1,
  achieved_till_date_cr: 9.8,
  achieved_day_cr: 1.15,
  activities: [{ name: "Segment casting", unit: "Nos", plan_ftm: 155, ach_ftm: 122, ach_day: 6 }],
  remarks: "Evening shift segment erection on track",
  entered_by: "site@variqo.in",
  entered_utc: "2026-12-07T06:00:00Z",
};

const text = (r: readonly ProgressReportData[]): string => new TextDecoder("latin1").decode(buildProgressPdfBytes(r, "2026-12-07"));

describe("Daily Progress PDF", () => {
  it("calls the pace against the plan up to today", () => {
    expect(financialPace(BASE).label).toBe("BEHIND PLAN");
    expect(financialPace({ ...BASE, achieved_till_date_cr: 11 }).label).toBe("SLIGHTLY BEHIND");
    expect(financialPace({ ...BASE, achieved_till_date_cr: 12.2 }).label).toBe("ON TRACK");
    expect(financialPace({ ...BASE, achieved_till_date_cr: 13 }).label).toBe("AHEAD OF PLAN");
    expect(financialPace({ ...BASE, plan_till_date_cr: 0 }).label).toBe("NO PLAN SET");
    expect(expectedShare({ ...BASE, plan_month_cr: 0 })).toBeNull();
  });

  it("draws the money panel and activity table, without verdict box or site note", () => {
    const pdf = text([BASE]);
    expect(pdf).toContain("(Daily Progress)");
    expect(pdf).toContain("(Work value this month)");
    expect(pdf).toContain("(Plan up to 7 Dec)");
    expect(pdf).toContain("(Added on 7 Dec)");
    expect(pdf).not.toContain("BEHIND PLAN");
    expect(pdf).toContain("(Work done by activity)");
    expect(pdf).toContain("(Segment casting)");
    expect(pdf).not.toContain("site team says");
    expect(pdf).not.toContain("Evening shift");
    expect(pdf).toContain("(Monday, 7 December 2026)");
    expect(pdf).not.toContain("2026-12-07");
  });

  it("shows an empty state when no site has reported", () => {
    expect(text([])).toContain("(No progress reports yet)");
  });
});
