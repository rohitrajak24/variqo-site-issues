// Low-level A4 Portrait PDF 1.4 primitives, color themes, KPI strip, and Mobile-First Executive Card renderer.
import type { SiteIssueRow } from "./site-issues";
import { VARIQO_LOGO_H, VARIQO_LOGO_W } from "./variqo-logo-data";

export const PAGE_W = 595.28;
export const PAGE_H = 841.89;
export const MARGIN_X = 28;
export const CONTENT_W = 539.28;
export const BOTTOM_LIMIT = 790;
export const VARIQO_ORANGE = "1 0.373 0.016";
export const VARIQO_DEEP_ORANGE = "0.761 0.255 0.047";

export interface PdfLinkBox {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly uri: string;
}

export interface PageBuild {
  readonly ops: string[];
  readonly links: PdfLinkBox[];
}

export interface CardLayout {
  readonly cardH: number;
  readonly issueLines: readonly string[];
  readonly impactLines: readonly string[];
  readonly statusLines: readonly string[];
  readonly actionLines: readonly string[];
  readonly metaLines: readonly string[];
  readonly hasFile: boolean;
  readonly fileLabel: string;
}

interface CardTheme {
  readonly stripe: string;
  readonly cardBg: string;
  readonly headBg: string;
  readonly border: string;
  readonly pillBg: string;
  readonly pillText: string;
  readonly siteRgb: string;
}

const CHAR_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  ["₹", "Rs."],
  ["—", "-"],
  ["–", "-"],
  ["•", "-"],
  ["·", "|"],
  ["“", '"'],
  ["”", '"'],
  ["‘", "'"],
  ["’", "'"],
  ["…", "..."],
  ["→", "->"],
];

export function sanitizePdfText(raw: string): string {
  let s = raw;
  for (const [src, dst] of CHAR_REPLACEMENTS) {
    s = s.replaceAll(src, dst);
  }
  s = s.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/\s{2,}/g, " ").trim();
  let ascii = "";
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code >= 32 && code <= 126) ascii += s[i];
  }
  return ascii.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

export function sanitizePdfUri(raw: string): string {
  return raw.replaceAll(/[\r\n\t ]+/g, "").replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function formatShortDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (m === null) return iso;
  const mon = SHORT_MONTHS[Number(m[2]) - 1] ?? m[2];
  return `${m[3]} ${mon}'${m[1]!.slice(2)}`;
}

export function wrapText(raw: string, maxChars: number): string[] {
  const clean = raw.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/\s{2,}/g, " ").trim();
  if (clean === "") return ["-"];
  const lines: string[] = [];
  let cur = "";
  for (const word of clean.split(" ")) {
    if (word.length > maxChars) {
      if (cur !== "") {
        lines.push(cur);
        cur = "";
      }
      for (let i = 0; i < word.length; i += maxChars) lines.push(word.slice(i, i + maxChars));
      continue;
    }
    const cand = cur === "" ? word : `${cur} ${word}`;
    if (cand.length <= maxChars) cur = cand;
    else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur !== "") lines.push(cur);
  return lines.length > 0 ? lines : ["-"];
}

export function fillRect(ops: string[], x: number, topY: number, w: number, h: number, rgb: string): void {
  const y = PAGE_H - topY - h;
  ops.push(`${rgb} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
}

export function strokeRect(ops: string[], x: number, topY: number, w: number, h: number, rgb: string, lw = 0.8): void {
  const y = PAGE_H - topY - h;
  ops.push(`${rgb} RG ${lw.toFixed(2)} w ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
}

export function hLine(ops: string[], x1: number, x2: number, topY: number, rgb: string, lw = 0.7): void {
  const y = PAGE_H - topY;
  ops.push(`${rgb} RG ${lw.toFixed(2)} w ${x1.toFixed(2)} ${y.toFixed(2)} m ${x2.toFixed(2)} ${y.toFixed(2)} l S`);
}

export function textAt(ops: string[], font: "F1" | "F2", size: number, x: number, topBaseline: number, rgb: string, txt: string): void {
  const y = PAGE_H - topBaseline;
  ops.push(`BT /${font} ${size} Tf ${rgb} rg ${x.toFixed(2)} ${y.toFixed(2)} Td (${sanitizePdfText(txt)}) Tj ET`);
}

export function drawLogoBadge(ops: string[], x: number, topY: number, badgeW: number, badgeH: number): void {
  fillRect(ops, x, topY, badgeW, badgeH, "1 1 1");
  strokeRect(ops, x, topY, badgeW, badgeH, "1 0.85 0.75", 0.5);
  const scale = Math.min((badgeW - 10) / VARIQO_LOGO_W, (badgeH - 7) / VARIQO_LOGO_H);
  const imgW = VARIQO_LOGO_W * scale;
  const imgH = VARIQO_LOGO_H * scale;
  const imgX = x + (badgeW - imgW) / 2;
  const imgTopY = topY + (badgeH - imgH) / 2;
  const imgY = PAGE_H - imgTopY - imgH;
  ops.push(`q ${imgW.toFixed(2)} 0 0 ${imgH.toFixed(2)} ${imgX.toFixed(2)} ${imgY.toFixed(2)} cm /Im1 Do Q`);
}

export function drawTopBanner(ops: string[], scopeLabel: string, asOn: string): number {
  fillRect(ops, MARGIN_X, 24, CONTENT_W, 58, VARIQO_ORANGE);
  drawLogoBadge(ops, MARGIN_X + 10, 31, 104, 44);
  textAt(ops, "F2", 15, MARGIN_X + 126, 48, "1 1 1", "VARIQO CONSULTING LLP");
  textAt(ops, "F1", 9.8, MARGIN_X + 126, 66, "1 0.94 0.88", `Site Issue Sheet  |  ${scopeLabel}`.slice(0, 62));
  fillRect(ops, MARGIN_X + CONTENT_W - 96, 36, 84, 24, VARIQO_DEEP_ORANGE);
  textAt(ops, "F2", 9.8, MARGIN_X + CONTENT_W - 78, 51, "1 1 1", formatShortDate(asOn));
  return 92;
}

export function drawContHeader(ops: string[], scopeLabel: string, asOn: string): number {
  fillRect(ops, MARGIN_X, 24, CONTENT_W, 28, VARIQO_ORANGE);
  textAt(ops, "F2", 10.5, MARGIN_X + 12, 42, "1 1 1", `SITE ISSUE SHEET (Cont.)  |  ${scopeLabel}`);
  textAt(ops, "F2", 9.5, MARGIN_X + CONTENT_W - 76, 42, "1 1 1", formatShortDate(asOn));
  return 62;
}

export function drawKpiStrip(
  ops: string[],
  topY: number,
  counts: { readonly active: number; readonly high: number; readonly aged: number; readonly closed: number },
): number {
  const gap = 8;
  const w = (CONTENT_W - gap * 3) / 4;
  const boxes = [
    { label: "ACTIVE ISSUES", val: String(counts.active), bg: "0.953 0.965 0.980", border: "0.796 0.835 0.882", fg: "0.118 0.161 0.231" },
    { label: "HIGH PRIORITY", val: String(counts.high), bg: "0.996 0.945 0.945", border: "0.961 0.725 0.725", fg: "0.784 0.118 0.118" },
    { label: "AGED 14D+", val: String(counts.aged), bg: "0.996 0.973 0.902", border: "0.988 0.827 0.498", fg: "0.706 0.325 0.035" },
    { label: "CLOSED RECENTLY", val: String(counts.closed), bg: "0.941 0.992 0.957", border: "0.525 0.937 0.675", fg: "0.082 0.502 0.239" },
  ];
  boxes.forEach((b, idx) => {
    const x = MARGIN_X + idx * (w + gap);
    fillRect(ops, x, topY, w, 48, b.bg);
    strokeRect(ops, x, topY, w, 48, b.border, 0.8);
    textAt(ops, "F2", 18, x + 11, topY + 25, b.fg, b.val);
    textAt(ops, "F2", 7.8, x + 11, topY + 40, b.fg, b.label);
  });
  return topY + 60;
}

export function drawSectionHeader(ops: string[], topY: number, title: string, isGreen: boolean): number {
  const accent = isGreen ? "0.082 0.502 0.239" : VARIQO_ORANGE;
  const bg = isGreen ? "0.922 0.984 0.941" : "1 0.969 0.945";
  const fg = isGreen ? "0.059 0.380 0.184" : "0.118 0.161 0.231";
  fillRect(ops, MARGIN_X, topY, CONTENT_W, 22, bg);
  fillRect(ops, MARGIN_X, topY, 5, 22, accent);
  textAt(ops, "F2", 10, MARGIN_X + 12, topY + 15, fg, title);
  return topY + 30;
}

function cardThemeFor(row: SiteIssueRow): CardTheme {
  if (row.resolved === 1) {
    return { stripe: "0.082 0.502 0.239", cardBg: "0.941 0.992 0.957", headBg: "0.863 0.988 0.906", border: "0.525 0.937 0.675", pillBg: "0.082 0.502 0.239", pillText: "CLOSED / RESOLVED", siteRgb: "0.059 0.380 0.184" };
  }
  if (row.criticality === "High") {
    return { stripe: "0.784 0.118 0.118", cardBg: "1 1 1", headBg: "0.996 0.937 0.937", border: "0.961 0.725 0.725", pillBg: "0.784 0.118 0.118", pillText: "HIGH PRIORITY", siteRgb: "0.600 0.106 0.106" };
  }
  if (row.criticality === "Medium") {
    return { stripe: "0.851 0.467 0.024", cardBg: "1 1 1", headBg: "0.996 0.969 0.890", border: "0.988 0.827 0.498", pillBg: "0.851 0.467 0.024", pillText: "MEDIUM PRIORITY", siteRgb: "0.573 0.251 0.055" };
  }
  return { stripe: "0.278 0.333 0.412", cardBg: "1 1 1", headBg: "0.945 0.961 0.976", border: "0.796 0.835 0.882", pillBg: "0.278 0.333 0.412", pillText: row.criticality === "Low" ? "LOW PRIORITY" : "OPEN", siteRgb: "0.180 0.220 0.280" };
}

export function measureCardLayout(row: SiteIssueRow): CardLayout {
  const issueLines = wrapText(row.issue, 62);
  const impactStr = row.impact.trim() || "-";
  const impactLines = wrapText(`Impact: ${impactStr}`, 74);
  const statusStr = row.current_status.trim() || (row.resolved === 1 ? "Resolved and closed" : "Pending update");
  const statusLines = wrapText(`Current Status: ${statusStr}`, 74);
  const actionStr = (row.action_required ?? "").trim();
  const actionLines = actionStr !== "" ? wrapText(`Action Required: ${actionStr}`, 74) : [];
  const startDate = formatShortDate(row.opened_on || row.timeline || "-");
  const metaParts = [`Responsibility: ${row.responsibility || "-"}`, `Start Date: ${startDate}`];
  const metaLines = wrapText(metaParts.join("  |  "), 80);
  const hasFile = row.photo_key !== "";
  const fileLabel = `Open Attachment: ${row.attachment_name || "Site File"} ->`;
  const bodyH = issueLines.length * 17 + impactLines.length * 14.5 + statusLines.length * 14.5 + actionLines.length * 14.5 + metaLines.length * 13 + (hasFile ? 28 : 0);
  const gaps = 5 + 12;
  return { cardH: Math.round(34 + 16 + bodyH + gaps), issueLines, impactLines, statusLines, actionLines, metaLines, hasFile, fileLabel };
}

function drawLines(ops: string[], lines: readonly string[], x: number, y: number, opts: { readonly font: "F1" | "F2"; readonly size: number; readonly lh: number; readonly rgb: string }): number {
  let curY = y;
  for (const ln of lines) {
    textAt(ops, opts.font, opts.size, x, curY, opts.rgb, ln);
    curY += opts.lh;
  }
  return curY;
}

export function drawIssueCard(page: PageBuild, row: SiteIssueRow, index: number, topY: number, layout: CardLayout, fileUrl: string): void {
  const ops = page.ops;
  const theme = cardThemeFor(row);
  fillRect(ops, MARGIN_X, topY, CONTENT_W, layout.cardH, theme.cardBg);
  fillRect(ops, MARGIN_X, topY, CONTENT_W, 32, theme.headBg);
  fillRect(ops, MARGIN_X, topY, 6, layout.cardH, theme.stripe);
  strokeRect(ops, MARGIN_X, topY, CONTENT_W, layout.cardH, theme.border, 0.85);
  hLine(ops, MARGIN_X + 6, MARGIN_X + CONTENT_W, topY + 32, theme.border, 0.6);

  textAt(ops, "F2", 13, MARGIN_X + 14, topY + 21, theme.siteRgb, `#${index + 1}  ${row.site_name}`);
  fillRect(ops, MARGIN_X + CONTENT_W - 204, topY + 6, 124, 20, theme.pillBg);
  textAt(ops, "F2", 9, MARGIN_X + CONTENT_W - 196, topY + 19, "1 1 1", theme.pillText);
  const ageTxt = row.resolved === 1 ? "Closed" : `${row.aging_days}d open`;
  const ageRgb = row.resolved === 1 ? "0.082 0.502 0.239" : row.aging_days >= 14 ? "0.784 0.118 0.118" : "0.278 0.333 0.412";
  textAt(ops, "F2", 10, MARGIN_X + CONTENT_W - 70, topY + 20, ageRgb, ageTxt);

  const bx = MARGIN_X + 14;
  let curY = drawLines(ops, layout.issueLines, bx, topY + 52, { font: "F2", size: 13, lh: 17, rgb: "0.08 0.08 0.08" });
  if (layout.impactLines.length > 0) {
    curY = drawLines(ops, layout.impactLines, bx, curY + 2, { font: "F1", size: 10.8, lh: 14.5, rgb: "0.22 0.25 0.30" });
  }
  curY = drawLines(ops, layout.statusLines, bx, curY + 2, { font: "F1", size: 10.8, lh: 14.5, rgb: "0.14 0.16 0.20" });
  if (layout.actionLines.length > 0) {
    curY = drawLines(ops, layout.actionLines, bx, curY + 2, { font: "F1", size: 10.8, lh: 14.5, rgb: "0.14 0.16 0.20" });
  }
  curY = drawLines(ops, layout.metaLines, bx, curY + 3, { font: "F1", size: 9.5, lh: 13, rgb: "0.35 0.39 0.45" });

  if (layout.hasFile) {
    const btnY = curY - 4;
    fillRect(ops, bx, btnY, 270, 20, "1 0.953 0.918");
    strokeRect(ops, bx, btnY, 270, 20, VARIQO_ORANGE, 0.7);
    textAt(ops, "F2", 9, bx + 8, btnY + 13.5, VARIQO_DEEP_ORANGE, layout.fileLabel.slice(0, 48));
    if (fileUrl !== "") {
      page.links.push({ x1: bx, y1: PAGE_H - (btnY + 20), x2: bx + 270, y2: PAGE_H - btnY, uri: fileUrl });
    }
  }
}
