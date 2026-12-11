// Pure Worker parser for raw WhatsApp Daily Site Progress text + single-field quick edits.
import { calcProgressPct, formatCompactNum, type ProgressActivity } from "./progress-card-svg";
import type { ProgressReportOut } from "./site-progress";

export interface ProgressReportInput {
  readonly site_name: string;
  readonly report_date: string;
  readonly greeting: string;
  readonly plan_month_cr: number;
  readonly plan_till_date_cr: number;
  readonly achieved_till_date_cr: number;
  readonly achieved_day_cr: number;
  readonly activities: readonly ProgressActivity[];
  readonly remarks: string;
}

export interface ParsedRawProgress {
  readonly input: ProgressReportInput;
  readonly corrections: readonly string[];
  readonly parsedCount: number;
}

const DEFAULT_HIGHWAY_ACTIVITIES: readonly ProgressActivity[] = [
  { name: "Earthwork", unit: "Cum", plan_ftm: 0, ach_ftm: 0, ach_day: 0 },
  { name: "Pond Ash", unit: "Cum", plan_ftm: 0, ach_ftm: 0, ach_day: 0 },
  { name: "CTSB", unit: "Cum", plan_ftm: 0, ach_ftm: 0, ach_day: 0 },
  { name: "WMM", unit: "Cum", plan_ftm: 0, ach_ftm: 0, ach_day: 0 },
  { name: "DBM", unit: "Cum", plan_ftm: 0, ach_ftm: 0, ach_day: 0 },
  { name: "BC", unit: "Cum", plan_ftm: 0, ach_ftm: 0, ach_day: 0 },
  { name: "Segment Casting", unit: "Nos", plan_ftm: 0, ach_ftm: 0, ach_day: 0 },
  { name: "Segment Erection", unit: "Nos", plan_ftm: 0, ach_ftm: 0, ach_day: 0 },
  { name: "Continuity Slab & Slab", unit: "Nos", plan_ftm: 0, ach_ftm: 0, ach_day: 0 },
  { name: "Re-wall Erection", unit: "Sqm", plan_ftm: 0, ach_ftm: 0, ach_day: 0 },
  { name: "RCC Drain", unit: "KM", plan_ftm: 0, ach_ftm: 0, ach_day: 0 },
];

export function calcProRataPlanTillDate(planMonthCr: number, isoDate: string): number {
  if (!Number.isFinite(planMonthCr) || planMonthCr <= 0) return 0;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (m === null) return planMonthCr;
  const daysInMonth = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  if (!Number.isFinite(daysInMonth) || daysInMonth <= 0) return planMonthCr;
  const ratio = Math.min(1, Math.max(0, Number(m[3]) / daysInMonth));
  return Math.round(planMonthCr * ratio * 100) / 100;
}

function parseNumToken(raw: string | undefined): number {
  if (!raw) return 0;
  const clean = raw.replaceAll(/[^\d.-]/g, "");
  const n = Number(clean);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function parsePctToken(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = /(\d+(?:\.\d+)?)\s*%/.exec(raw);
  return m ? Math.round(Number(m[1])) : null;
}

function normalizeDateToken(raw: string): string | null {
  const dmy = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(raw.trim());
  if (dmy !== null) {
    return `${dmy[3]}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}`;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  return iso !== null ? iso[0] : null;
}

function parseHeaderLine(line: string): { readonly site: string; readonly date: string | null } | null {
  const m = /^([A-Za-z0-9 _-]{2,32}?)\s+site\s+progress\b(.*)$/i.exec(line);
  if (m === null) return null;
  const dateMatch = /(\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}-\d{2}-\d{2})/.exec(m[2] ?? "");
  return { site: m[1]!.trim(), date: dateMatch ? normalizeDateToken(dateMatch[1]!) : null };
}

function splitNameUnit(left: string): { readonly name: string; readonly unit: string } {
  const clean = left.trim();
  const m = /^(.+?)\s*(?:-\s*)?\(([^)]+)\)\s*$/.exec(clean);
  if (m !== null) return { name: m[1]!.trim(), unit: m[2]!.trim() };
  return { name: clean, unit: "" };
}

function parseCrNums(siteHint: string, nums: readonly string[], corrections: string[]) {
  const planMonth = parseNumToken(nums[0]);
  const planDate = parseNumToken(nums[1]);
  const achDate = parseNumToken(nums[2]);
  const achDay = parseNumToken(nums[3]);
  const typedPct = parsePctToken(nums[4]);
  const exactPct = calcProgressPct(achDate, planMonth);
  if (typedPct !== null && typedPct !== exactPct) {
    corrections.push(`Financial ${siteHint}: ${typedPct}% -> ${exactPct}%`);
  }
  return { siteHint, planMonth, planDate, achDate, achDay };
}

function checkCrLine(
  left: string,
  nums: readonly string[],
  corrections: string[],
): { readonly siteHint: string; readonly planMonth: number; readonly planDate: number; readonly achDate: number; readonly achDay: number } | null {
  if (!/\(cr\)/i.test(left)) return null;
  return parseCrNums(splitNameUnit(left).name, nums, corrections);
}

function parseActivityNums(name: string, unit: string, parts: readonly string[], corrections: string[]): ProgressActivity {
  const planFtm = parseNumToken(parts[0]);
  const achFtm = parseNumToken(parts[1]);
  const dayVal = parseNumToken(parts[2]);
  const typedPct = parsePctToken(parts[3]);
  const exactPct = calcProgressPct(achFtm, planFtm);
  if (typedPct !== null && typedPct !== exactPct) {
    corrections.push(`${name}: ${typedPct}% -> ${exactPct}% (${formatCompactNum(achFtm)} / ${formatCompactNum(planFtm)})`);
  }
  return { name, unit, plan_ftm: planFtm, ach_ftm: achFtm, ach_day: dayVal };
}

function parseActivityLine(left: string, parts: readonly string[], corrections: string[]): ProgressActivity {
  const { name, unit } = splitNameUnit(left);
  return parseActivityNums(name, unit, parts, corrections);
}

export function looksLikeProgressText(raw: string): boolean {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  if (lines.length < 2) return false;
  if (lines.some((l) => /\(cr\)\s*:/i.test(l) || /\bsite\s+progress\b/i.test(l))) return true;
  const slashRows = lines.filter((l) => l.split("/").length >= 3);
  return slashRows.length >= 2;
}

interface ParseState {
  site: string;
  reportDate: string;
  planMonth: number;
  planDate: number;
  achDate: number;
  achDay: number;
  pending: "cr" | { readonly name: string; readonly unit: string } | null;
  readonly fallbackSite: string;
  readonly activities: ProgressActivity[];
  readonly corrections: string[];
  readonly notes: string[];
}

function consumePendingSlashLine(line: string, st: ParseState): boolean {
  if (st.pending === null || line.includes(":") || !line.includes("/")) return false;
  const parts = line.split("/");
  if (st.pending === "cr") {
    ({ planMonth: st.planMonth, planDate: st.planDate, achDate: st.achDate, achDay: st.achDay } = parseCrNums(st.site || st.fallbackSite || "Financial", parts, st.corrections));
  } else if (parts.length >= 2) {
    st.activities.push(parseActivityNums(st.pending.name, st.pending.unit, parts, st.corrections));
  }
  st.pending = null;
  return true;
}

function stepProgressLine(line: string, st: ParseState): void {
  const hdr = parseHeaderLine(line);
  if (hdr !== null) { st.site = hdr.site; st.reportDate = hdr.date ?? st.reportDate; st.pending = null; return; }
  if (line.startsWith("*")) { const note = line.replace(/^\*+\s*/, "").trim(); if (note !== "") st.notes.push(note); st.pending = null; return; }
  if (/^plan\s*(?:ftm|for\s+the\s+month)\s*\/\s*plan\s+till\s+date/i.test(line) && !line.includes(":")) { st.pending = "cr"; return; }
  if (/^(?:activity|plan\s+ftm)\s*\//i.test(line)) { st.pending = null; return; }
  if (consumePendingSlashLine(line, st)) return;
  const colon = line.indexOf(":");
  if (colon <= 0) return;
  const left = line.slice(0, colon).trim();
  const right = line.slice(colon + 1).trim();
  if (right === "") { st.pending = splitNameUnit(left); return; }
  st.pending = null;
  const parts = right.split("/");
  const cr = checkCrLine(left, parts, st.corrections);
  if (cr !== null) { st.site = st.site || cr.siteHint; ({ planMonth: st.planMonth, planDate: st.planDate, achDate: st.achDate, achDay: st.achDay } = cr); return; }
  if (parts.length >= 2) st.activities.push(parseActivityLine(left, parts, st.corrections));
}

export function parseRawProgressText(raw: string, fallbackSite: string, fallbackDate: string): ParsedRawProgress {
  const st: ParseState = {
    site: "",
    reportDate: fallbackDate,
    planMonth: 0,
    planDate: 0,
    achDate: 0,
    achDay: 0,
    pending: null,
    fallbackSite,
    activities: [],
    corrections: [],
    notes: [],
  };
  for (const line of raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "")) {
    stepProgressLine(line, st);
  }
  return {
    input: {
      site_name: st.site || fallbackSite,
      report_date: st.reportDate,
      greeting: "",
      plan_month_cr: st.planMonth,
      plan_till_date_cr: st.planDate > 0 ? st.planDate : calcProRataPlanTillDate(st.planMonth, st.reportDate),
      achieved_till_date_cr: st.achDate,
      achieved_day_cr: st.achDay,
      activities: st.activities.length > 0 ? st.activities : [...DEFAULT_HIGHWAY_ACTIVITIES],
      remarks: st.notes.join(" "),
    },
    corrections: st.corrections,
    parsedCount: st.activities.length,
  };
}

function parseNumsList(raw: string): number[] | null {
  const parts = raw.split(/[\s/,]+/).map((p) => p.trim()).filter((p) => p !== "");
  if (parts.length === 0) return null;
  const nums: number[] = [];
  for (const p of parts) {
    const n = Number(p.replaceAll(/[^\d.-]/g, ""));
    if (!Number.isFinite(n) || n < 0) return null;
    nums.push(Math.round(n * 10_000) / 10_000);
  }
  return nums;
}

function baseInputFromReport(r: ProgressReportOut): ProgressReportInput {
  return {
    site_name: r.site_name,
    report_date: r.report_date,
    greeting: r.greeting,
    plan_month_cr: r.plan_month_cr,
    plan_till_date_cr: r.plan_till_date_cr,
    achieved_till_date_cr: r.achieved_till_date_cr,
    achieved_day_cr: r.achieved_day_cr,
    activities: r.activities,
    remarks: r.remarks,
  };
}

function applyFinancialEdit(base: ProgressReportInput, valueText: string): { readonly updated: ProgressReportInput; readonly summary: string } | { readonly error: string } {
  const nums = parseNumsList(valueText);
  if (nums === null) return { error: "Send a number like '0.85' (today) or '25 / 6.5 / 0.85' (plan / achieved / today)." };
  if (nums.length === 1) {
    const newDay = nums[0]!;
    const delta = newDay - base.achieved_day_cr;
    const newAch = Math.max(0, Math.round((base.achieved_till_date_cr + delta) * 100) / 100);
    return {
      updated: { ...base, achieved_day_cr: newDay, achieved_till_date_cr: newAch },
      summary: `Financial updated: Rs.${formatCompactNum(newAch)}/${formatCompactNum(base.plan_month_cr)} Cr`,
    };
  }
  const planMonth = nums[0]!;
  const achTill = nums[1]!;
  const achDay = nums[2] ?? base.achieved_day_cr;
  return {
    updated: { ...base, plan_month_cr: planMonth, plan_till_date_cr: calcProRataPlanTillDate(planMonth, base.report_date), achieved_till_date_cr: achTill, achieved_day_cr: achDay },
    summary: `Financial updated: Rs.${formatCompactNum(achTill)}/${formatCompactNum(planMonth)} Cr`,
  };
}

function applyActivityEdit(base: ProgressReportInput, idx: number, valueText: string): { readonly updated: ProgressReportInput; readonly summary: string } | { readonly error: string } {
  const act = base.activities[idx];
  if (act === undefined) return { error: "Activity not found in this report." };
  const nums = parseNumsList(valueText);
  if (nums === null) return { error: `Send a number for ${act.name} (today) or 'plan / ach / today'.` };
  let nextAct: ProgressActivity;
  if (nums.length === 1) {
    const newDay = nums[0]!;
    const newAch = Math.max(0, Math.round((act.ach_ftm + (newDay - act.ach_day)) * 100) / 100);
    nextAct = { ...act, ach_day: newDay, ach_ftm: newAch };
  } else {
    nextAct = { ...act, plan_ftm: nums[0]!, ach_ftm: nums[1]!, ach_day: nums[2] ?? act.ach_day };
  }
  const activities = base.activities.map((a, i) => (i === idx ? nextAct : a));
  return {
    updated: { ...base, activities },
    summary: `${act.name}: ${formatCompactNum(nextAct.ach_ftm)}/${formatCompactNum(nextAct.plan_ftm)} (today +${formatCompactNum(nextAct.ach_day)})`,
  };
}

export function applyQuickProgressEdit(
  report: ProgressReportOut,
  fieldKey: string,
  valueText: string,
): { readonly updated: ProgressReportInput; readonly summary: string } | { readonly error: string } {
  const base = baseInputFromReport(report);
  if (fieldKey === "remarks") {
    const clean = valueText.trim().slice(0, 300);
    return { updated: { ...base, remarks: clean }, summary: `Remarks updated` };
  }
  if (fieldKey === "financial") return applyFinancialEdit(base, valueText);
  if (fieldKey.startsWith("act:")) {
    const idx = Number(fieldKey.slice(4));
    if (Number.isInteger(idx) && idx >= 0) return applyActivityEdit(base, idx, valueText);
  }
  return { error: "Unsupported field selected." };
}
