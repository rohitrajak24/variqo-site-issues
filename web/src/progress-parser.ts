// Pure Daily Site Progress types, raw WhatsApp text parser with math-typo detector & formatter.

export interface ProgressActivity {
  readonly name: string;
  readonly unit: string;
  readonly plan_ftm: number;
  readonly ach_ftm: number;
  readonly ach_day: number;
  readonly hidden?: boolean;
}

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

export type ProgressApprovalStatus = "pending" | "approved" | "held" | "rejected";

export interface ProgressReportRow extends ProgressReportInput {
  readonly report_id: string;
  readonly financial_pct: number;
  readonly whatsapp_text: string;
  readonly card_url: string;
  readonly pdf_url?: string;
  readonly entered_by: string;
  readonly entered_utc: string;
  readonly approval_status?: ProgressApprovalStatus;
  readonly reviewed_by?: string;
  readonly reviewed_at?: string;
  readonly review_feedback?: string;
  readonly dispatched_to_ceo_at?: string;
}

export interface ParsedRawProgress {
  readonly input: ProgressReportInput;
  readonly corrections: readonly string[];
  readonly parsedCount: number;
}

export const DEFAULT_HIGHWAY_ACTIVITIES: readonly ProgressActivity[] = [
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function calcPct(ach: number, plan: number): number {
  if (!Number.isFinite(plan) || !Number.isFinite(ach) || plan <= 0) return 0;
  return Math.max(0, Math.round((ach / plan) * 100));
}

export function calcProRataPlanTillDate(planMonthCr: number, isoDate: string): number {
  if (!Number.isFinite(planMonthCr) || planMonthCr <= 0) return 0;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (m === null) return planMonthCr;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (!Number.isFinite(daysInMonth) || daysInMonth <= 0) return planMonthCr;
  const ratio = Math.min(1, Math.max(0, day / daysInMonth));
  return Math.round(planMonthCr * ratio * 100) / 100;
}

export function fmtCompact(n: number): string {
  if (!Number.isFinite(n) || Math.abs(n) < 0.005) return "0";
  if (Number.isInteger(n)) return n.toLocaleString("en-IN");
  return Number(n.toFixed(2)).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

export function fmtDateBadge(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (m === null) return iso;
  return `${m[3]} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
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

function parseHeaderLine(line: string): { site: string; date: string | null } | null {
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
  const exactPct = calcPct(achDate, planMonth);
  if (typedPct !== null && typedPct !== exactPct) {
    corrections.push(`Financial ${siteHint}: ${typedPct}% -> ${exactPct}% (${fmtCompact(achDate)} / ${fmtCompact(planMonth)})`);
  }
  return { siteHint, planMonth, planDate, achDate, achDay };
}

function checkCrLine(
  left: string,
  nums: readonly string[],
  corrections: string[],
): { siteHint: string; planMonth: number; planDate: number; achDate: number; achDay: number } | null {
  if (!/\(cr\)/i.test(left)) return null;
  return parseCrNums(splitNameUnit(left).name, nums, corrections);
}

function parseActivityNums(name: string, unit: string, parts: readonly string[], corrections: string[]): ProgressActivity {
  const planFtm = parseNumToken(parts[0]);
  const achFtm = parseNumToken(parts[1]);
  const dayVal = parseNumToken(parts[2]);
  const typedPct = parsePctToken(parts[3]);
  const exactPct = calcPct(achFtm, planFtm);
  if (typedPct !== null && typedPct !== exactPct) {
    corrections.push(`${name}: ${typedPct}% -> ${exactPct}% (${fmtCompact(achFtm)} / ${fmtCompact(planFtm)})`);
  }
  return { name, unit, plan_ftm: planFtm, ach_ftm: achFtm, ach_day: dayVal };
}

function parseActivityLine(left: string, parts: readonly string[], corrections: string[]): ProgressActivity {
  const { name, unit } = splitNameUnit(left);
  return parseActivityNums(name, unit, parts, corrections);
}

function isGreetingCandidate(line: string, actCount: number, planMonth: number): boolean {
  if (/^jai\s+/i.test(line)) return true;
  return !line.includes(":") && !line.includes("/") && !line.startsWith("*") && actCount === 0 && planMonth === 0;
}

interface ParseState {
  site: string;
  reportDate: string;
  planMonth: number;
  planDate: number;
  achDate: number;
  achDay: number;
  pending: "cr" | { readonly name: string; readonly unit: string } | null;
  readonly activities: ProgressActivity[];
  readonly corrections: string[];
  readonly notes: string[];
}

function consumePendingSlashLine(line: string, st: ParseState): boolean {
  if (st.pending === null || line.includes(":") || !line.includes("/")) return false;
  const parts = line.split("/");
  if (st.pending === "cr") {
    ({ planMonth: st.planMonth, planDate: st.planDate, achDate: st.achDate, achDay: st.achDay } = parseCrNums(st.site || "Financial", parts, st.corrections));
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
  if (isGreetingCandidate(line, st.activities.length, st.planMonth)) return;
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

export function parseRawProgressText(raw: string, fallbackDate: string): ParsedRawProgress {
  const st: ParseState = {
    site: "",
    reportDate: fallbackDate,
    planMonth: 0,
    planDate: 0,
    achDate: 0,
    achDay: 0,
    pending: null,
    activities: [],
    corrections: [],
    notes: [],
  };
  for (const line of raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "")) {
    stepProgressLine(line, st);
  }
  return {
    input: {
      site_name: st.site,
      report_date: st.reportDate,
      greeting: "",
      plan_month_cr: st.planMonth,
      plan_till_date_cr: st.planDate,
      achieved_till_date_cr: st.achDate,
      achieved_day_cr: st.achDay,
      activities: st.activities.length > 0 ? st.activities : [...DEFAULT_HIGHWAY_ACTIVITIES],
      remarks: st.notes.join(" "),
    },
    corrections: st.corrections,
    parsedCount: st.activities.length,
  };
}

function pctDot(pct: number): string {
  if (pct >= 70) return "🟢";
  if (pct >= 35) return "🟡";
  if (pct > 0) return "🔴";
  return "⚪";
}

export function formatProgressWhatsappText(input: ProgressReportInput): string {
  const finPct = calcPct(input.achieved_till_date_cr, input.plan_month_cr);
  const actLines = input.activities
    .filter((a) => a.hidden !== true)
    .map((a) => {
      const pct = calcPct(a.ach_ftm, a.plan_ftm);
      const unit = a.unit ? ` (${a.unit})` : "";
      const today = a.ach_day > 0 ? `+${fmtCompact(a.ach_day)}` : "0";
      return `${pctDot(pct)} *${a.name}${unit}:* ${fmtCompact(a.ach_ftm)} / ${fmtCompact(a.plan_ftm)} · Today: ${today} · *${pct}%*`;
    });
  return [
    `*${input.site_name || "Site"} — Daily Site Progress (${fmtDateBadge(input.report_date)})*`,
    "",
    `💰 *Financial (${finPct}%):* ₹${fmtCompact(input.achieved_till_date_cr)} / ₹${fmtCompact(input.plan_month_cr)} Cr _(Plan Till Date: ₹${fmtCompact(input.plan_till_date_cr)} Cr · Today: +₹${fmtCompact(input.achieved_day_cr)} Cr)_`,
    "",
    `📊 *Key Activities (Ach FTM / Plan · Today · %):*`,
    ...actLines,
    ...(input.remarks.trim() !== "" ? ["", `📝 *Note:* ${input.remarks.trim()}`] : []),
  ].join("\n");
}
