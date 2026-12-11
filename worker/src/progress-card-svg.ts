// Crisp 1080px Visual Site Progress Scorecard SVG & WhatsApp formatter (zero manual % errors).
import { VARIQO_LOGO_JPG_B64 } from "./variqo-logo-data";
import { sanitizeParam } from "./whatsapp-dispatch";

export interface ProgressActivity {
  readonly name: string;
  readonly unit: string;
  readonly plan_ftm: number;
  readonly ach_ftm: number;
  readonly ach_day: number;
  readonly hidden?: boolean;
}

export interface ProgressReportData {
  readonly report_id: string;
  readonly site_name: string;
  readonly report_date: string;
  readonly greeting: string;
  readonly plan_month_cr: number;
  readonly plan_till_date_cr: number;
  readonly achieved_till_date_cr: number;
  readonly achieved_day_cr: number;
  readonly activities: readonly ProgressActivity[];
  readonly remarks: string;
  readonly entered_by: string;
  readonly entered_utc: string;
  readonly approval_status?: "pending" | "approved" | "held" | "rejected";
  readonly reviewed_by?: string;
  readonly reviewed_at?: string;
  readonly review_feedback?: string;
  readonly dispatched_to_ceo_at?: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function calcProgressPct(ach: number, plan: number): number {
  if (!Number.isFinite(plan) || !Number.isFinite(ach) || plan <= 0) return 0;
  return Math.max(0, Math.round((ach / plan) * 100));
}

export function formatCompactNum(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (Math.abs(n) < 0.005) return "0";
  if (Number.isInteger(n)) return n.toLocaleString("en-IN");
  return Number(n.toFixed(2)).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function formatDisplayDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (m === null) return iso;
  const mon = MONTHS[Number(m[2]) - 1] ?? m[2];
  return `${m[3]} ${mon} ${m[1]}`;
}

function escXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function svgSafeAscii(raw: string, maxLen: number): string {
  return raw.replaceAll(/[^\x20-\x7E]/g, "").replaceAll(/\s{2,}/g, " ").trim().slice(0, maxLen);
}

interface PctTheme {
  readonly solid: string;
  readonly soft: string;
  readonly text: string;
}

function pctTheme(pct: number): PctTheme {
  if (pct >= 70) return { solid: "#15803D", soft: "#DCFCE7", text: "#FFFFFF" };
  if (pct >= 35) return { solid: "#D97706", soft: "#FEF3C7", text: "#FFFFFF" };
  if (pct > 0) return { solid: "#DC2626", soft: "#FEE2E2", text: "#FFFFFF" };
  return { solid: "#64748B", soft: "#F1F5F9", text: "#FFFFFF" };
}

function renderProgressHeader(report: ProgressReportData): string {
  const siteTitle = svgSafeAscii(`${report.site_name.toUpperCase()} - DAILY SITE PROGRESS`, 36);
  const subText = svgSafeAscii(report.remarks || "Daily Site Progress Scorecard", 50) || "Daily Site Progress Scorecard";
  const dateBadge = formatDisplayDate(report.report_date);
  return [
    `<rect x="0" y="0" width="1080" height="114" fill="#FF5F04"/>`,
    `<rect x="28" y="18" width="198" height="78" rx="12" fill="#FFFFFF"/>`,
    `<image x="38" y="24" width="178" height="66" preserveAspectRatio="xMidYMid meet" href="data:image/jpeg;base64,${VARIQO_LOGO_JPG_B64}"/>`,
    `<text x="246" y="48" font-family="Poppins" font-size="25" font-weight="700" fill="#FFFFFF">${escXml(siteTitle)}</text>`,
    `<text x="246" y="84" font-family="Poppins" font-size="18" font-weight="400" fill="#FFF7ED">${escXml(subText)}</text>`,
    `<rect x="854" y="34" width="190" height="46" rx="12" fill="#C2410C"/>`,
    `<text x="949" y="64" text-anchor="middle" font-family="Poppins" font-size="20" font-weight="700" fill="#FFFFFF">${escXml(dateBadge)}</text>`,
  ].join("");
}

function renderFinancialHero(report: ProgressReportData): string {
  const finPct = calcProgressPct(report.achieved_till_date_cr, report.plan_month_cr);
  const theme = pctTheme(finPct);
  const barW = Math.round((Math.min(finPct, 100) / 100) * 960);
  const balance = Math.max(0, Number((report.plan_month_cr - report.achieved_till_date_cr).toFixed(2)));
  const tiles = [
    ["PLAN TILL DATE", `Rs.${formatCompactNum(report.plan_till_date_cr)} Cr`, "#0F172A"],
    ["ACHIEVED TODAY", `+Rs.${formatCompactNum(report.achieved_day_cr)} Cr`, report.achieved_day_cr > 0 ? "#15803D" : "#475569"],
    ["BALANCE FTM", `Rs.${formatCompactNum(balance)} Cr`, "#334155"],
  ] as const;
  const tileSvg = tiles
    .map(([lbl, val, fg], idx) => {
      const tx = 60 + idx * 326;
      return [
        `<rect x="${tx}" y="250" width="308" height="68" rx="10" fill="#F8FAFC" stroke="#E2E8F0" stroke-width="1.5"/>`,
        `<text x="${tx + 16}" y="274" font-family="Poppins" font-size="13" font-weight="700" fill="#64748B">${lbl}</text>`,
        `<text x="${tx + 16}" y="305" font-family="Poppins" font-size="22" font-weight="700" fill="${fg}">${escXml(val)}</text>`,
      ].join("");
    })
    .join("");
  return [
    `<rect x="36" y="132" width="1008" height="202" rx="16" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2"/>`,
    `<text x="60" y="164" font-family="Poppins" font-size="15" font-weight="700" fill="#64748B">FINANCIAL PROGRESS (RS. CR)</text>`,
    `<text x="60" y="206" font-family="Poppins" font-size="34" font-weight="700" fill="#0F172A">Rs.${escXml(formatCompactNum(report.achieved_till_date_cr))} Cr <tspan font-size="22" font-weight="400" fill="#64748B">/ Rs.${escXml(formatCompactNum(report.plan_month_cr))} Cr</tspan></text>`,
    `<rect x="902" y="158" width="118" height="48" rx="24" fill="${theme.solid}"/>`,
    `<text x="961" y="191" text-anchor="middle" font-family="Poppins" font-size="24" font-weight="700" fill="#FFFFFF">${finPct}%</text>`,
    `<rect x="60" y="222" width="960" height="14" rx="7" fill="#E2E8F0"/>`,
    barW > 0 ? `<rect x="60" y="222" width="${Math.max(14, barW)}" height="14" rx="7" fill="${theme.solid}"/>` : "",
    tileSvg,
  ].join("");
}

function renderActivityRow(act: ProgressActivity, y: number): string {
  const pct = calcProgressPct(act.ach_ftm, act.plan_ftm);
  const theme = pctTheme(pct);
  const barW = Math.round((Math.min(pct, 100) / 100) * 290);
  const label = svgSafeAscii(act.unit ? `${act.name} (${act.unit})` : act.name, 30);
  const dayTxt = act.ach_day > 0 ? `+${formatCompactNum(act.ach_day)}` : "0";
  const dayColor = act.ach_day > 0 ? "#15803D" : "#64748B";
  return [
    `<rect x="36" y="${y}" width="1008" height="66" rx="12" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="1.5"/>`,
    `<rect x="36" y="${y}" width="10" height="66" rx="4" fill="${theme.solid}"/>`,
    `<text x="62" y="${y + 30}" font-family="Poppins" font-size="19" font-weight="700" fill="#0F172A">${escXml(label)}</text>`,
    `<rect x="62" y="${y + 42}" width="290" height="8" rx="4" fill="#E2E8F0"/>`,
    barW > 0 ? `<rect x="62" y="${y + 42}" width="${Math.max(8, barW)}" height="8" rx="4" fill="${theme.solid}"/>` : "",
    `<text x="530" y="${y + 40}" text-anchor="end" font-family="Poppins" font-size="20" font-weight="700" fill="#334155">${escXml(formatCompactNum(act.plan_ftm))}</text>`,
    `<text x="690" y="${y + 40}" text-anchor="end" font-family="Poppins" font-size="20" font-weight="700" fill="#0F172A">${escXml(formatCompactNum(act.ach_ftm))}</text>`,
    `<text x="835" y="${y + 40}" text-anchor="end" font-family="Poppins" font-size="20" font-weight="700" fill="${dayColor}">${escXml(dayTxt)}</text>`,
    `<rect x="916" y="${y + 16}" width="104" height="34" rx="17" fill="${theme.solid}"/>`,
    `<text x="968" y="${y + 40}" text-anchor="middle" font-family="Poppins" font-size="18" font-weight="700" fill="#FFFFFF">${pct}%</text>`,
  ].join("");
}

export function buildProgressCardSvg(report: ProgressReportData): string {
  const rows = report.activities.filter((a) => a.hidden !== true).slice(0, 20);
  const tableHeadY = 352;
  const rowsStartY = 408;
  const rowCount = Math.max(rows.length, 1);
  const totalH = rowsStartY + rowCount * 76 + 84;
  const tableHead = [
    `<rect x="36" y="${tableHeadY}" width="1008" height="44" rx="10" fill="#0F172A"/>`,
    `<text x="62" y="${tableHeadY + 28}" font-family="Poppins" font-size="14" font-weight="700" fill="#F8FAFC">ACTIVITY</text>`,
    `<text x="530" y="${tableHeadY + 28}" text-anchor="end" font-family="Poppins" font-size="14" font-weight="700" fill="#F8FAFC">PLAN FTM</text>`,
    `<text x="690" y="${tableHeadY + 28}" text-anchor="end" font-family="Poppins" font-size="14" font-weight="700" fill="#F8FAFC">ACH FTM</text>`,
    `<text x="835" y="${tableHeadY + 28}" text-anchor="end" font-family="Poppins" font-size="14" font-weight="700" fill="#F8FAFC">TODAY</text>`,
    `<text x="968" y="${tableHeadY + 28}" text-anchor="middle" font-family="Poppins" font-size="14" font-weight="700" fill="#F8FAFC">% ACHIEVED</text>`,
  ].join("");
  const rowsSvg =
    rows.length > 0
      ? rows.map((act, idx) => renderActivityRow(act, rowsStartY + idx * 76)).join("")
      : `<rect x="36" y="${rowsStartY}" width="1008" height="66" rx="12" fill="#FFFFFF" stroke="#E2E8F0"/><text x="540" y="${rowsStartY + 40}" text-anchor="middle" font-family="Poppins" font-size="19" fill="#64748B">No activities recorded yet</text>`;
  const footerY = totalH - 68;
  const footer = [
    `<rect x="0" y="${footerY}" width="1080" height="68" fill="#0F172A"/>`,
    `<text x="540" y="${footerY + 41}" text-anchor="middle" font-family="Poppins" font-size="18" font-weight="700" fill="#FFFFFF">Auto-calculated by Variqo  •  Zero manual % errors  •  Daily Site Progress</text>`,
  ].join("");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${totalH}" viewBox="0 0 1080 ${totalH}">`,
    `<rect x="0" y="0" width="1080" height="${totalH}" fill="#F1F5F9"/>`,
    renderProgressHeader(report),
    renderFinancialHero(report),
    tableHead,
    rowsSvg,
    footer,
    `</svg>`,
  ].join("");
}

function pctDot(pct: number): string {
  if (pct >= 70) return "🟢";
  if (pct >= 35) return "🟡";
  if (pct > 0) return "🔴";
  return "⚪";
}

function buildHighlightsParam(activities: readonly ProgressActivity[]): string {
  const ranked = [...activities].map((a) => ({ name: a.name, pct: calcProgressPct(a.ach_ftm, a.plan_ftm) })).sort((a, b) => b.pct - a.pct);
  const top = ranked.slice(0, 2).map((x) => `${x.name} ${x.pct}%`).join(", ");
  const low = ranked.filter((x) => x.pct < 35).slice(-2).map((x) => `${x.name} ${x.pct}%`).join(", ");
  if (top && low) return `Top: ${top} | Watch: ${low}`;
  return top ? `Top: ${top}` : "All key activities tracked cleanly.";
}

export function formatProgressWhatsappMessage(report: ProgressReportData): {
  readonly messageText: string;
  readonly templateParams: readonly string[];
} {
  const dateLabel = formatDisplayDate(report.report_date);
  const finPct = calcProgressPct(report.achieved_till_date_cr, report.plan_month_cr);
  const visibleActs = report.activities.filter((a) => a.hidden !== true);
  const actLines = visibleActs.map((a) => {
    const pct = calcProgressPct(a.ach_ftm, a.plan_ftm);
    const unit = a.unit ? ` (${a.unit})` : "";
    const today = a.ach_day > 0 ? `+${formatCompactNum(a.ach_day)}` : "0";
    return `${pctDot(pct)} *${a.name}${unit}:* ${formatCompactNum(a.ach_ftm)} / ${formatCompactNum(a.plan_ftm)} · Today: ${today} · *${pct}%*`;
  });
  const lines = [
    `*${report.site_name} — Daily Site Progress (${dateLabel})*`,
    "",
    `💰 *Financial (${finPct}%):* ₹${formatCompactNum(report.achieved_till_date_cr)} / ₹${formatCompactNum(report.plan_month_cr)} Cr _(Plan Till Date: ₹${formatCompactNum(report.plan_till_date_cr)} Cr · Today: +₹${formatCompactNum(report.achieved_day_cr)} Cr)_`,
    "",
    `📊 *Key Activities (Ach FTM / Plan · Today · %):*`,
    ...actLines,
    ...(report.remarks.trim() !== "" ? ["", `📝 *Note:* ${report.remarks.trim()}`] : []),
  ];
  const templateParams = [
    sanitizeParam(`${report.site_name} — Daily Site Progress (${dateLabel})`, 140),
    sanitizeParam(`Financial: Rs.${formatCompactNum(report.achieved_till_date_cr)} / ${formatCompactNum(report.plan_month_cr)} Cr (${finPct}%) | Plan Till Date: ${formatCompactNum(report.plan_till_date_cr)} Cr | Today: +${formatCompactNum(report.achieved_day_cr)} Cr`, 220),
    sanitizeParam(buildHighlightsParam(visibleActs), 220),
    sanitizeParam("Full colour-coded Visual Scorecard attached above. Auto-calculated by Variqo.", 220),
  ];
  return { messageText: lines.join("\n"), templateParams };
}
