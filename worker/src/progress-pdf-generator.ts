// Server-side A4 Portrait Variqo-Format Daily Site Progress PDF 1.4 generator with color-coded bars & KPIs.
import {
  BOTTOM_LIMIT,
  CONTENT_W,
  drawLogoBadge,
  fillRect,
  hLine,
  MARGIN_X,
  PAGE_H,
  PAGE_W,
  strokeRect,
  textAt,
  VARIQO_DEEP_ORANGE,
  VARIQO_ORANGE,
} from "./pdf-card-draw";
import { calcProgressPct, formatCompactNum, type ProgressActivity, type ProgressReportData } from "./progress-card-svg";
import { VARIQO_LOGO_H, VARIQO_LOGO_W, variqoLogoJpgBytes } from "./variqo-logo-data";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

interface PctRgb {
  readonly solid: string;
  readonly track: string;
}

function pctRgbFor(pct: number): PctRgb {
  if (pct >= 70) return { solid: "0.082 0.502 0.239", track: "0.863 0.988 0.906" };
  if (pct >= 35) return { solid: "0.851 0.467 0.024", track: "0.996 0.953 0.780" };
  if (pct > 0) return { solid: "0.863 0.149 0.149", track: "0.996 0.886 0.886" };
  return { solid: "0.392 0.455 0.545", track: "0.945 0.961 0.976" };
}

function fmtDateLabel(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (m === null) return iso;
  return `${m[3]} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

function drawProgressBanner(ops: string[], report: ProgressReportData, cont = false): number {
  const h = cont ? 30 : 58;
  fillRect(ops, MARGIN_X, 24, CONTENT_W, h, VARIQO_ORANGE);
  const dateTxt = fmtDateLabel(report.report_date);
  if (cont) {
    textAt(ops, "F2", 10.5, MARGIN_X + 12, 42, "1 1 1", `${report.site_name.toUpperCase()} - DAILY PROGRESS (Cont.)`);
    textAt(ops, "F2", 9.5, MARGIN_X + CONTENT_W - 84, 42, "1 1 1", dateTxt);
    return 64;
  }
  drawLogoBadge(ops, MARGIN_X + 10, 31, 104, 44);
  const title = `${report.site_name.toUpperCase()} - DAILY SITE PROGRESS`.slice(0, 38);
  textAt(ops, "F2", 13.5, MARGIN_X + 126, 48, "1 1 1", title);
  textAt(ops, "F1", 9.5, MARGIN_X + 126, 66, "1 0.94 0.88", "Variqo Consulting LLP  |  Daily Site Progress");
  fillRect(ops, MARGIN_X + CONTENT_W - 102, 34, 88, 24, VARIQO_DEEP_ORANGE);
  textAt(ops, "F2", 10, MARGIN_X + CONTENT_W - 92, 49, "1 1 1", dateTxt);
  return 92;
}

function drawFinancialCard(ops: string[], topY: number, report: ProgressReportData): number {
  const finPct = calcProgressPct(report.achieved_till_date_cr, report.plan_month_cr);
  const theme = pctRgbFor(finPct);
  fillRect(ops, MARGIN_X, topY, CONTENT_W, 102, "1 1 1");
  strokeRect(ops, MARGIN_X, topY, CONTENT_W, 102, "0.796 0.835 0.882", 0.9);
  textAt(ops, "F2", 8.5, MARGIN_X + 14, topY + 17, "0.392 0.455 0.545", "FINANCIAL PROGRESS (RS. CR)");
  const crLine = `Rs.${formatCompactNum(report.achieved_till_date_cr)} Cr  /  Rs.${formatCompactNum(report.plan_month_cr)} Cr Monthly Plan`;
  textAt(ops, "F2", 15, MARGIN_X + 14, topY + 38, "0.059 0.090 0.165", crLine);

  const pillX = MARGIN_X + CONTENT_W - 76;
  fillRect(ops, pillX, topY + 15, 62, 24, theme.solid);
  textAt(ops, "F2", 12, pillX + (finPct >= 100 ? 15 : finPct >= 10 ? 19 : 23), topY + 31, "1 1 1", `${finPct}%`);

  const barW = CONTENT_W - 28;
  fillRect(ops, MARGIN_X + 14, topY + 48, barW, 8, "0.886 0.910 0.941");
  if (finPct > 0) {
    fillRect(ops, MARGIN_X + 14, topY + 48, Math.max(8, (Math.min(finPct, 100) / 100) * barW), 8, theme.solid);
  }

  const balance = Math.max(0, Number((report.plan_month_cr - report.achieved_till_date_cr).toFixed(2)));
  const tileGap = 8;
  const tileW = (barW - tileGap * 2) / 3;
  const tiles = [
    ["PLAN TILL DATE", `Rs.${formatCompactNum(report.plan_till_date_cr)} Cr`, "0.059 0.090 0.165"],
    ["ACHIEVED TODAY", `+Rs.${formatCompactNum(report.achieved_day_cr)} Cr`, report.achieved_day_cr > 0 ? "0.082 0.502 0.239" : "0.278 0.337 0.412"],
    ["BALANCE FTM", `Rs.${formatCompactNum(balance)} Cr`, "0.200 0.255 0.333"],
  ] as const;
  tiles.forEach(([lbl, val, fg], i) => {
    const tx = MARGIN_X + 14 + i * (tileW + tileGap);
    fillRect(ops, tx, topY + 63, tileW, 31, "0.973 0.980 0.988");
    strokeRect(ops, tx, topY + 63, tileW, 31, "0.886 0.910 0.941", 0.6);
    textAt(ops, "F2", 7.2, tx + 8, topY + 74, "0.392 0.455 0.545", lbl);
    textAt(ops, "F2", 11, tx + 8, topY + 88, fg, val);
  });
  return topY + 112;
}

function drawTableHead(ops: string[], topY: number): number {
  fillRect(ops, MARGIN_X, topY, CONTENT_W, 24, "0.059 0.090 0.165");
  textAt(ops, "F2", 8.5, MARGIN_X + 14, topY + 15, "1 1 1", "ACTIVITY");
  textAt(ops, "F2", 8.5, MARGIN_X + 228, topY + 15, "1 1 1", "PLAN FTM");
  textAt(ops, "F2", 8.5, MARGIN_X + 308, topY + 15, "1 1 1", "ACH FTM");
  textAt(ops, "F2", 8.5, MARGIN_X + 388, topY + 15, "1 1 1", "TODAY");
  textAt(ops, "F2", 8.5, MARGIN_X + 462, topY + 15, "1 1 1", "% ACHIEVED");
  return topY + 30;
}

function drawActivityRow(ops: string[], topY: number, act: ProgressActivity): number {
  const pct = calcProgressPct(act.ach_ftm, act.plan_ftm);
  const theme = pctRgbFor(pct);
  const h = 40;
  fillRect(ops, MARGIN_X, topY, CONTENT_W, h, "1 1 1");
  strokeRect(ops, MARGIN_X, topY, CONTENT_W, h, "0.847 0.875 0.910", 0.7);
  fillRect(ops, MARGIN_X, topY, 4.5, h, theme.solid);

  const label = (act.unit ? `${act.name} (${act.unit})` : act.name).slice(0, 32);
  textAt(ops, "F2", 10.5, MARGIN_X + 13, topY + 16, "0.059 0.090 0.165", label);
  fillRect(ops, MARGIN_X + 13, topY + 25, 175, 5, "0.886 0.910 0.941");
  if (pct > 0) {
    fillRect(ops, MARGIN_X + 13, topY + 25, Math.max(5, (Math.min(pct, 100) / 100) * 175), 5, theme.solid);
  }

  textAt(ops, "F2", 10.5, MARGIN_X + 228, topY + 24, "0.200 0.255 0.333", formatCompactNum(act.plan_ftm));
  textAt(ops, "F2", 10.5, MARGIN_X + 308, topY + 24, "0.059 0.090 0.165", formatCompactNum(act.ach_ftm));
  const todayTxt = act.ach_day > 0 ? `+${formatCompactNum(act.ach_day)}` : "0";
  const todayFg = act.ach_day > 0 ? "0.082 0.502 0.239" : "0.392 0.455 0.545";
  textAt(ops, "F2", 10.5, MARGIN_X + 388, topY + 24, todayFg, todayTxt);

  const pillX = MARGIN_X + 462;
  fillRect(ops, pillX, topY + 9, 58, 22, theme.solid);
  textAt(ops, "F2", 10, pillX + (pct >= 100 ? 15 : pct >= 10 ? 19 : 23), topY + 23, "1 1 1", `${pct}%`);
  return topY + h + 6;
}

function assembleSimplePdf(streams: readonly string[], asOn: string): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0];
  let bytePos = 0;
  let nextId = 6;
  const pushRaw = (b: Uint8Array): void => {
    parts.push(b);
    bytePos += b.length;
  };
  const pushStr = (s: string): void => {
    pushRaw(enc.encode(s));
  };
  const pushObj = (id: number, body: string): void => {
    offsets[id] = bytePos;
    pushStr(`${id} 0 obj\n${body}\nendobj\n`);
  };
  const pushBinObj = (id: number, dict: string, rawBytes: Uint8Array): void => {
    offsets[id] = bytePos;
    pushStr(`${id} 0 obj\n${dict}\nstream\n`);
    pushRaw(rawBytes);
    pushStr("\nendstream\nendobj\n");
  };
  const pageMeta = streams.map((raw, idx) => {
    const ops = [raw];
    hLine(ops, MARGIN_X, MARGIN_X + CONTENT_W, 804, VARIQO_ORANGE, 0.85);
    textAt(ops, "F2", 8.5, MARGIN_X, 819, VARIQO_ORANGE, "Variqo Consulting LLP");
    textAt(ops, "F1", 8.5, MARGIN_X + 104, 819, "0.35 0.35 0.35", "- Daily Site Progress (Auto-Calculated %)");
    textAt(ops, "F2", 8.5, MARGIN_X + CONTENT_W - 118, 819, VARIQO_DEEP_ORANGE, `Page ${idx + 1} of ${streams.length}  |  ${asOn}`);
    return { stream: ops.join("\n"), streamId: nextId++, pageId: nextId++ };
  });
  const logoBytes = variqoLogoJpgBytes();
  pushStr("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  pushObj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  pushObj(2, `<< /Type /Pages /Kids [${pageMeta.map((m) => `${m.pageId} 0 R`).join(" ")}] /Count ${pageMeta.length} >>`);
  pushObj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  pushObj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  pushBinObj(
    5,
    `<< /Type /XObject /Subtype /Image /Width ${VARIQO_LOGO_W} /Height ${VARIQO_LOGO_H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logoBytes.length} >>`,
    logoBytes,
  );
  for (const m of pageMeta) {
    pushObj(m.streamId, `<< /Length ${enc.encode(m.stream).length} >>\nstream\n${m.stream}\nendstream`);
    pushObj(
      m.pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Im1 5 0 R >> >> /Contents ${m.streamId} 0 R >>`,
    );
  }
  const xref = bytePos;
  pushStr(`xref\n0 ${nextId}\n0000000000 65535 f \n`);
  for (let id = 1; id < nextId; id += 1) pushStr(`${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`);
  pushStr(`trailer\n<< /Size ${nextId} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(bytePos);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

export function buildProgressPdfBytes(reports: readonly ProgressReportData[], asOn: string): Uint8Array {
  const streams: string[] = [];
  if (reports.length === 0) {
    const ops: string[] = [];
    fillRect(ops, MARGIN_X, 24, CONTENT_W, 58, VARIQO_ORANGE);
    drawLogoBadge(ops, MARGIN_X + 10, 31, 104, 44);
    textAt(ops, "F2", 14, MARGIN_X + 126, 48, "1 1 1", "DAILY SITE PROGRESS");
    textAt(ops, "F1", 9.8, MARGIN_X + 126, 66, "1 0.94 0.88", "Variqo Consulting LLP");
    textAt(ops, "F1", 11, MARGIN_X + 14, 114, "0.278 0.337 0.412", "No daily site progress reports logged yet.");
    streams.push(ops.join("\n"));
    return assembleSimplePdf(streams, asOn);
  }
  for (const report of reports) {
    let ops: string[] = [];
    let y = drawProgressBanner(ops, report, false);
    y = drawFinancialCard(ops, y, report);
    y = drawTableHead(ops, y);
    for (const act of report.activities) {
      if (y + 46 > BOTTOM_LIMIT) {
        streams.push(ops.join("\n"));
        ops = [];
        y = drawProgressBanner(ops, report, true);
        y = drawTableHead(ops, y);
      }
      y = drawActivityRow(ops, y, act);
    }
    if (report.remarks.trim() !== "" && y + 36 <= BOTTOM_LIMIT) {
      fillRect(ops, MARGIN_X, y + 4, CONTENT_W, 28, "0.973 0.980 0.988");
      strokeRect(ops, MARGIN_X, y + 4, CONTENT_W, 28, "0.796 0.835 0.882", 0.7);
      textAt(ops, "F2", 9.5, MARGIN_X + 12, y + 21, "0.200 0.255 0.333", `Note: ${report.remarks.trim().slice(0, 84)}`);
    }
    streams.push(ops.join("\n"));
  }
  return assembleSimplePdf(streams, asOn);
}
