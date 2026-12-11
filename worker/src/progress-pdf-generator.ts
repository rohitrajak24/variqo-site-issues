// Daily Progress PDF for CEOs and GM Planning (A4 portrait, one site per section).
// Opens with the money picture as a ring against the month plan, then each activity as a bar against the month plan with a marker for where the site should be by today.
import { assemblePdf, BOTTOM, C, CW, drawFooters, drawRunningHeader, fit, longDate, M, monthName, Page, textWidth, TONES, type Tone } from "./pdf-kit";
import { calcProgressPct, formatCompactNum, type ProgressActivity, type ProgressReportData } from "./progress-card-svg";

interface Pace {
  readonly tone: Tone;
  readonly label: string;
}

/** Share of the month plan that should be done by the report date, from the financial plan; null when unknown. */
export function expectedShare(r: ProgressReportData): number | null {
  if (!(r.plan_month_cr > 0) || !(r.plan_till_date_cr >= 0)) return null;
  return Math.min(1, r.plan_till_date_cr / r.plan_month_cr);
}

export function financialPace(r: ProgressReportData): Pace {
  if (!(r.plan_till_date_cr > 0)) return { tone: TONES.slate, label: "NO PLAN SET" };
  const ratio = r.achieved_till_date_cr / r.plan_till_date_cr;
  if (ratio >= 1.05) return { tone: TONES.green, label: "AHEAD OF PLAN" };
  if (ratio >= 1) return { tone: TONES.green, label: "ON TRACK" };
  if (ratio >= 0.85) return { tone: TONES.amber, label: "SLIGHTLY BEHIND" };
  return { tone: TONES.coral, label: "BEHIND PLAN" };
}

function activityTone(pct: number, expected: number | null, plan: number): Tone {
  if (!(plan > 0)) return TONES.slate;
  if (expected === null || expected <= 0) return pct >= 70 ? TONES.green : pct >= 35 ? TONES.amber : pct > 0 ? TONES.coral : TONES.slate;
  const ratio = pct / (expected * 100);
  return ratio >= 1 ? TONES.green : ratio >= 0.85 ? TONES.amber : TONES.coral;
}

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function shortReportDay(iso: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (m === null) return "report date";
  return `${Number(m[2])} ${SHORT_MONTHS[Number(m[1]) - 1] ?? m[1]}`;
}

const cr = (v: number): string => `Rs. ${formatCompactNum(v)} Cr`;

function drawCover(p: Page, r: ProgressReportData): number {
  p.logo(M, 30, 30);
  p.text("R", 9, M + CW, 40, C.muted, "Progress report for", "right");
  p.text("B", 9, M + CW, 53, C.ink, longDate(r.report_date), "right");
  p.rect(M, 72, CW, 2.2, C.orange);
  p.text("B", 24, M, 108, C.ink, "Daily Progress");
  p.text("R", 12, M, 127, C.muted, fit(`${r.site_name}  |  ${monthName(r.report_date)} plan`, "R", 12, CW));
  return 152;
}

function drawMoneyPanel(p: Page, top: number, r: ProgressReportData): number {
  const h = 150;
  p.round(M, top, CW, h, 10, { fill: C.white, stroke: C.line, width: 0.75 });
  p.text("B", 11, M + 16, top + 24, C.ink, "Work value this month");
  const pace = financialPace(r);
  const pct = calcProgressPct(r.achieved_till_date_cr, r.plan_month_cr);
  const cx = M + 82;
  const cy = top + 84;
  p.arc(cx, cy, 40, 0, 359.9, C.track, 11);
  p.arc(cx, cy, 40, 0, Math.min(100, pct) * 3.6, pace.tone.solid, 11);
  const exp = expectedShare(r);
  if (exp !== null && exp > 0) {
    const a = (exp * 360 * Math.PI) / 180;
    p.line(cx + 30 * Math.sin(a), cy - 30 * Math.cos(a), cx + 51 * Math.sin(a), cy - 51 * Math.cos(a), C.ink, 2);
  }
  p.text("B", 20, cx, cy + 4, C.ink, `${pct}%`, "center");
  p.text("R", 7.5, cx, cy + 16, C.muted, "of month plan", "center");

  const x1 = M + 176;
  const x2 = M + CW - 18;
  const gap = Number((r.achieved_till_date_cr - r.plan_till_date_cr).toFixed(2));
  const balance = Math.max(0, Number((r.plan_month_cr - r.achieved_till_date_cr).toFixed(2)));
  const dayTag = shortReportDay(r.report_date);
  const rows: ReadonlyArray<readonly [string, string, string]> = [
    ["Plan for the month", cr(r.plan_month_cr), C.ink],
    [`Plan up to ${dayTag}`, cr(r.plan_till_date_cr), C.ink],
    [`Done up to ${dayTag}`, cr(r.achieved_till_date_cr), pace.tone.ink],
    [gap >= 0 ? "Ahead of plan by" : "Behind plan by", cr(Math.abs(gap)), gap >= 0 ? C.greenInk : C.coralInk],
    [`Added on ${dayTag}`, r.achieved_day_cr > 0 ? `+ ${cr(r.achieved_day_cr)}` : cr(0), r.achieved_day_cr > 0 ? C.greenInk : C.muted],
    ["Still to do this month", cr(balance), C.ink2],
  ];
  rows.forEach(([label, value, rgb], i) => {
    const y = top + 26 + i * 19.5;
    p.text("R", 9.5, x1, y + 14, C.ink2, label);
    p.text("B", 10, x2, y + 14, rgb, value, "right");
    if (i < rows.length - 1) p.line(x1, y + 19.5, x2, y + 19.5, C.track, 0.6);
  });
  p.round(M + 24, top + h - 15, 8, 3, 1.5, { fill: pace.tone.solid });
  p.text("R", 7.5, M + 36, top + h - 11.5, C.muted, "Done");
  p.line(M + 66, top + h - 17, M + 66, top + h - 9, C.ink, 1.6);
  p.text("R", 7.5, M + 71, top + h - 11.5, C.muted, `Plan up to ${dayTag}`);
  return top + h + 18;
}

const COL = { name: M + 14, barW: 196, plan: M + 318, done: M + 392, today: M + 452, pctRight: M + CW - 14 } as const;

function drawActivityHead(p: Page, top: number, r: ProgressReportData): number {
  p.text("B", 14, M, top + 14, C.ink, "Work done by activity");
  p.round(M, top + 22, 28, 3, 1.5, { fill: C.orange });
  const dayTag = shortReportDay(r.report_date);
  const hasExp = (expectedShare(r) ?? 0) > 0;
  const legend = hasExp ? `Bar: done so far against the month plan. Black line: where it should be by ${dayTag}.` : "Bar: done so far against the month plan.";
  p.text("R", 8.5, M + CW, top + 13, C.muted, fit(legend, "R", 8.5, CW - 180), "right");
  const y = top + 46;
  p.text("B", 8, COL.name, y, C.muted, "Activity");
  p.text("B", 8, COL.plan, y, C.muted, "Month plan", "right");
  p.text("B", 8, COL.done, y, C.muted, "Done so far", "right");
  p.text("B", 8, COL.today, y, C.muted, dayTag, "right");
  p.text("B", 8, COL.pctRight, y, C.muted, "% of plan", "right");
  p.line(M, y + 8, M + CW, y + 8, C.line, 0.75);
  return y + 10;
}

function drawActivityRow(p: Page, top: number, act: ProgressActivity, expected: number | null): number {
  const h = 36;
  const pct = calcProgressPct(act.ach_ftm, act.plan_ftm);
  const tone = activityTone(pct, expected, act.plan_ftm);
  const nameW = textWidth(fit(act.name, "B", 10, COL.barW - 50), "B", 10);
  p.text("B", 10, COL.name, top + 14, C.ink, fit(act.name, "B", 10, COL.barW - 50));
  if (act.unit.trim() !== "") p.text("R", 8.5, COL.name + nameW + 5, top + 14, C.muted, fit(act.unit, "R", 8.5, COL.barW - nameW - 5));
  p.round(COL.name, top + 20, COL.barW, 7, 3.5, { fill: C.track });
  const fillW = (Math.min(100, pct) / 100) * COL.barW;
  if (fillW > 0) p.round(COL.name, top + 20, Math.max(7, fillW), 7, 3.5, { fill: tone.solid });
  if (expected !== null && expected > 0) {
    const mx = COL.name + expected * COL.barW;
    p.line(mx, top + 17, mx, top + 30, C.ink, 1.4);
  }
  p.text("R", 10, COL.plan, top + 21, C.ink2, formatCompactNum(act.plan_ftm), "right");
  p.text("B", 10, COL.done, top + 21, C.ink, formatCompactNum(act.ach_ftm), "right");
  p.text("B", 10, COL.today, top + 21, act.ach_day > 0 ? C.greenInk : C.muted, act.ach_day > 0 ? `+${formatCompactNum(act.ach_day)}` : "0", "right");
  const label = `${pct}%`;
  const pw = Math.max(44, textWidth(label, "B", 9.5) + 16);
  p.round(COL.pctRight - pw, top + 9, pw, 18, 9, { fill: tone.soft, stroke: tone.line, width: 0.6 });
  p.text("B", 9.5, COL.pctRight - pw / 2, top + 21.5, tone.ink, label, "center");
  p.line(M, top + h, M + CW, top + h, C.track, 0.6);
  return top + h;
}

function renderReport(pages: Page[], r: ProgressReportData): void {
  let p = new Page();
  pages.push(p);
  const cont = (): number => {
    p = new Page();
    pages.push(p);
    return drawRunningHeader(p, "Daily Progress", r.site_name, longDate(r.report_date));
  };
  let y = drawCover(p, r);
  y = drawMoneyPanel(p, y + 168 > BOTTOM ? cont() : y, r);
  const expected = expectedShare(r);
  const visibleActs = r.activities.filter((a) => a.hidden !== true);
  if (visibleActs.length === 0) return;
  if (y + 110 > BOTTOM) y = cont();
  y = drawActivityHead(p, y, r);
  for (const act of visibleActs) {
    if (y + 36 > BOTTOM) y = drawActivityHead(p, cont(), r);
    y = drawActivityRow(p, y, act, expected);
  }
}

export function buildProgressPdfBytes(reports: readonly ProgressReportData[], asOn: string): Uint8Array {
  const pages: Page[] = [];
  if (reports.length === 0) {
    const p = new Page();
    pages.push(p);
    const y = drawRunningHeader(p, "Daily Progress", "All sites", longDate(asOn));
    p.round(M, y, CW, 64, 10, { fill: C.soft });
    p.text("B", 13, M + 20, y + 28, C.ink, "No progress reports yet");
    p.text("R", 10.5, M + 20, y + 46, C.ink2, "Reports appear here once a site team sends today's progress and it is approved.");
  }
  for (const r of reports) renderReport(pages, r);
  const sites = [...new Set(reports.map((r) => r.site_name))];
  drawFooters(pages, `Daily Progress  |  ${sites.length === 1 ? sites[0] : sites.length > 1 ? `${sites.length} sites` : "All sites"}`);
  return assemblePdf(pages);
}
