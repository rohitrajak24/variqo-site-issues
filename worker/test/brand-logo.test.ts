// Verifies official Variqo logo embedding in server PDFs and resvg PNG scorecards.
import { describe, expect, it } from "vitest";
import { buildVariqoIssuesPdfBytes } from "../src/pdf-generator";
import { renderProgressCardPng } from "../src/progress-card-png";
import type { ProgressReportData } from "../src/progress-card-svg";
import { buildProgressPdfBytes } from "../src/progress-pdf-generator";
import { renderSummaryCardPng } from "../src/summary-card-png";

const SAMPLE_REPORT: ProgressReportData = {
  report_id: "PRG-LOGO-1",
  site_name: "SLB",
  report_date: "2026-12-07",
  greeting: "",
  plan_month_cr: 42.5,
  plan_till_date_cr: 12.1,
  achieved_till_date_cr: 9.8,
  achieved_day_cr: 1.15,
  activities: [
    { name: "EW", unit: "Cum Lacs", plan_ftm: 1.76, ach_ftm: 1.07, ach_day: 0.08 },
    { name: "Segment casting", unit: "Nos", plan_ftm: 155, ach_ftm: 122, ach_day: 6 },
  ],
  remarks: "Evening shift segment erection on track",
  entered_by: "site@variqo.in",
  entered_utc: "2026-12-07T06:00:00Z",
};

describe("Variqo logo integration (worker)", () => {
  it("embeds /Im1 JPEG XObject in Escalations and Daily Progress PDFs without any greeting", () => {
    const issuesPdf = buildVariqoIssuesPdfBytes({
      scopeLabel: "SLB",
      asOn: "2026-12-07",
      showCeoCol: true,
      rows: [],
    });
    const issuesAscii = new TextDecoder("latin1").decode(issuesPdf);
    expect(issuesAscii.startsWith("%PDF-1.4")).toBe(true);
    expect(issuesAscii).toContain("/Subtype /Image");
    expect(issuesAscii).toContain("/Filter /DCTDecode");
    expect(issuesAscii).toContain("/Im1 Do");
    expect(issuesAscii.trimEnd().endsWith("%%EOF")).toBe(true);

    const progressPdf = buildProgressPdfBytes([SAMPLE_REPORT], "2026-12-07");
    const progressAscii = new TextDecoder("latin1").decode(progressPdf);
    expect(progressAscii.startsWith("%PDF-1.4")).toBe(true);
    expect(progressAscii).toContain("/Subtype /Image");
    expect(progressAscii).toContain("/Filter /DCTDecode");
    expect(progressAscii).toContain("/Im1 Do");
    expect(progressAscii).not.toContain("Jai Suraksha");
    expect(progressAscii.trimEnd().endsWith("%%EOF")).toBe(true);
  });

  it("renders valid PNG scorecards containing the embedded Variqo logo badge", async () => {
    const progPng = await renderProgressCardPng(SAMPLE_REPORT);
    expect(progPng[0]).toBe(0x89);
    expect(progPng[1]).toBe(0x50);
    expect(progPng[2]).toBe(0x4e);
    expect(progPng[3]).toBe(0x47);
    expect(progPng.length).toBeGreaterThan(15000);

    const sumPng = await renderSummaryCardPng({
      recipientName: "Partner Sir",
      scopeLabel: "All Sites",
      asOn: "2026-12-07",
      rows: [],
    });
    expect(sumPng[0]).toBe(0x89);
    expect(sumPng[1]).toBe(0x50);
    expect(sumPng[2]).toBe(0x4e);
    expect(sumPng[3]).toBe(0x47);
    expect(sumPng.length).toBeGreaterThan(15000);
  });
});
