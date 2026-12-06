// Server-side A4 Landscape Variqo-Format Executive PDF 1.4 generator with clickable attachment links.
import type { SiteIssueRow } from "./site-issues";

export interface VariqoPdfOptions {
  readonly scopeLabel: string;
  readonly asOn: string;
  readonly rows: readonly SiteIssueRow[];
  readonly showCeoCol: boolean;
  readonly attachmentUrls?: ReadonlyMap<string, string>;
}

interface PdfCol {
  readonly label: string;
  readonly w: number;
}

interface PdfLinkBox {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly uri: string;
}

interface PageBuild {
  readonly ops: string[];
  readonly links: PdfLinkBox[];
}

const PAGE_W = 841.89;
const PAGE_H = 595.28;
const MARGIN_X = 28;
const TABLE_W = 785;
const BOTTOM_LIMIT = 548;
const LINE_H = 11.5;
const TABLE_TOP = 28;
const VARIQO_ORANGE = "1 0.373 0.016";
const VARIQO_DEEP_ORANGE = "0.761 0.255 0.047";
const VARIQO_ZEBRA = "1 0.976 0.961";
const VARIQO_BORDER = "0.851 0.851 0.851";

const COLS: readonly PdfCol[] = [
  { label: "#", w: 24 },
  { label: "Site", w: 72 },
  { label: "Issue & Impact", w: 195 },
  { label: "Priority", w: 56 },
  { label: "Aging", w: 50 },
  { label: "Timeline", w: 64 },
  { label: "Responsibility", w: 86 },
  { label: "Current Status", w: 148 },
  { label: "CEO / GM", w: 90 },
];

const COL_X: readonly number[] = COLS.reduce<number[]>((acc, _, idx) => {
  acc.push(idx === 0 ? MARGIN_X : (acc[idx - 1] ?? MARGIN_X) + (COLS[idx - 1]?.w ?? 0));
  return acc;
}, []);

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

function sanitizePdfText(raw: string): string {
  let s = raw;
  for (const [src, dst] of CHAR_REPLACEMENTS) {
    s = s.replaceAll(src, dst);
  }
  s = s.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/\s{2,}/g, " ").trim();
  let ascii = "";
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      ascii += s[i];
    }
  }
  return ascii.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function sanitizePdfUri(raw: string): string {
  return raw.replaceAll(/[\r\n\t ]+/g, "").replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function wrapText(raw: string, maxChars: number): string[] {
  const clean = raw.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/\s{2,}/g, " ").trim();
  if (clean === "") return ["-"];
  const words = clean.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    if (word.length > maxChars) {
      if (cur !== "") {
        lines.push(cur);
        cur = "";
      }
      for (let i = 0; i < word.length; i += maxChars) {
        lines.push(word.slice(i, i + maxChars));
      }
      continue;
    }
    const candidate = cur === "" ? word : `${cur} ${word}`;
    if (candidate.length <= maxChars) {
      cur = candidate;
    } else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur !== "") lines.push(cur);
  return lines.length > 0 ? lines : ["-"];
}

function fillRect(ops: string[], x: number, topY: number, w: number, h: number, rgb: string): void {
  const y = PAGE_H - topY - h;
  ops.push(`${rgb} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
}

function hLine(ops: string[], x1: number, x2: number, topY: number, rgb: string, lw = 0.6): void {
  const y = PAGE_H - topY;
  ops.push(`${rgb} RG ${lw.toFixed(2)} w ${x1.toFixed(2)} ${y.toFixed(2)} m ${x2.toFixed(2)} ${y.toFixed(2)} l S`);
}

function textAt(ops: string[], font: "F1" | "F2", size: number, x: number, topBaseline: number, rgb: string, txt: string): void {
  const y = PAGE_H - topBaseline;
  ops.push(`BT /${font} ${size} Tf ${rgb} rg ${x.toFixed(2)} ${y.toFixed(2)} Td (${sanitizePdfText(txt)}) Tj ET`);
}

function colX(idx: number): number {
  return COL_X[idx] ?? MARGIN_X;
}

function drawTableHeader(ops: string[], topY: number, showCeoCol: boolean): number {
  fillRect(ops, MARGIN_X, topY, TABLE_W, 22, VARIQO_ORANGE);
  let x = MARGIN_X;
  COLS.forEach((col, idx) => {
    const title = idx === 8 && !showCeoCol ? "Planning GM" : col.label;
    textAt(ops, "F2", 8, x + 5, topY + 14, "1 1 1", title);
    x += col.w;
  });
  return topY + 22;
}

function drawPriorityPill(ops: string[], x: number, topY: number, crit: string): void {
  const isHigh = crit === "High";
  const isMed = crit === "Medium";
  const bg = isHigh ? "0.996 0.886 0.886" : isMed ? "0.996 0.953 0.780" : "0.945 0.961 0.976";
  const fg = isHigh ? "0.600 0.106 0.106" : isMed ? "0.573 0.251 0.055" : "0.278 0.333 0.412";
  fillRect(ops, x + 4, topY + 5, 48, 13, bg);
  textAt(ops, "F2", 7.5, x + 9, topY + 14, fg, (crit || "OPEN").toUpperCase());
}

function drawCellLines(ops: string[], lines: readonly string[], x: number, topY: number, font: "F1" | "F2", rgb: string): void {
  lines.forEach((ln, idx) => {
    textAt(ops, font, 8.2, x + 5, topY + 14 + idx * LINE_H, rgb, ln);
  });
}

function attachmentBadgeText(row: SiteIssueRow): string {
  if (row.photo_key === "") return "";
  return row.attachment_name !== "" ? `[File: ${row.attachment_name}]` : "[Attachment]";
}

function measureRowLayout(row: SiteIssueRow, showCeoCol: boolean) {
  const siteLines = wrapText(row.site_name, 14);
  const issueBase = row.impact !== "" ? `${row.issue} (Impact: ${row.impact})` : row.issue;
  const badge = attachmentBadgeText(row);
  const issueLines = wrapText(issueBase, 40);
  const fileLines = badge !== "" ? wrapText(badge, 40) : [];
  const respLines = wrapText(row.responsibility || "-", 17);
  const statusStr = row.resolved === 1 ? `[Resolved] ${row.current_status}`.trim() : row.current_status || "Pending update";
  const statusLines = wrapText(statusStr, 30);
  const execText = showCeoCol ? `${row.ceo_name || "-"} / ${row.gm_planning || "-"}` : row.gm_planning || "Mr. Rakesh More";
  const execLines = wrapText(execText, 18);
  const maxLines = Math.max(siteLines.length, issueLines.length + fileLines.length, respLines.length, statusLines.length, execLines.length, 1);
  return { rowH: Math.max(24, 12 + maxLines * LINE_H), siteLines, issueLines, fileLines, respLines, statusLines, execLines };
}

function drawTableRow(
  page: PageBuild,
  row: SiteIssueRow,
  index: number,
  topY: number,
  layout: ReturnType<typeof measureRowLayout>,
  zebra: boolean,
  fileUrl: string,
): void {
  const ops = page.ops;
  if (zebra) fillRect(ops, MARGIN_X, topY, TABLE_W, layout.rowH, VARIQO_ZEBRA);
  const ink = "0 0 0";
  const muted = "0.28 0.28 0.28";
  textAt(ops, "F2", 8.2, colX(0) + 5, topY + 14, muted, String(index + 1));
  drawCellLines(ops, layout.siteLines, colX(1), topY, "F2", VARIQO_DEEP_ORANGE);
  drawCellLines(ops, layout.issueLines, colX(2), topY, "F1", ink);
  if (layout.fileLines.length > 0) {
    const fileTop = topY + layout.issueLines.length * LINE_H;
    drawCellLines(ops, layout.fileLines, colX(2), fileTop, "F2", VARIQO_DEEP_ORANGE);
    if (fileUrl !== "") {
      const boxTop = fileTop + 4;
      const boxH = layout.fileLines.length * LINE_H + 4;
      page.links.push({
        x1: colX(2) + 4,
        y1: PAGE_H - (boxTop + boxH),
        x2: colX(2) + (COLS[2]?.w ?? 195) - 4,
        y2: PAGE_H - boxTop,
        uri: fileUrl,
      });
    }
  }
  drawPriorityPill(ops, colX(3), topY, row.criticality);
  const ageRgb = row.aging_days >= 30 ? "0.725 0.110 0.110" : row.aging_days >= 14 ? "0.706 0.325 0.035" : muted;
  textAt(ops, row.aging_days >= 14 ? "F2" : "F1", 8.2, colX(4) + 5, topY + 14, ageRgb, `${row.aging_days}d`);
  textAt(ops, "F1", 8.2, colX(5) + 5, topY + 14, muted, row.opened_on);
  drawCellLines(ops, layout.respLines, colX(6), topY, "F1", ink);
  drawCellLines(ops, layout.statusLines, colX(7), topY, "F1", ink);
  drawCellLines(ops, layout.execLines, colX(8), topY, "F1", muted);
  hLine(ops, MARGIN_X, MARGIN_X + TABLE_W, topY + layout.rowH, VARIQO_BORDER);
}

function drawPageFooter(ops: string[], pageNum: number, totalPages: number, opts: VariqoPdfOptions): void {
  hLine(ops, MARGIN_X, MARGIN_X + TABLE_W, 562, VARIQO_ORANGE, 0.8);
  textAt(ops, "F2", 8, MARGIN_X, 575, VARIQO_ORANGE, "Variqo Consulting LLP");
  textAt(ops, "F1", 8, MARGIN_X + 94, 575, "0.35 0.35 0.35", `- Daily Site Escalation Brief  |  ${opts.scopeLabel}`);
  textAt(ops, "F2", 8, MARGIN_X + TABLE_W - 125, 575, VARIQO_DEEP_ORANGE, `Page ${pageNum} of ${totalPages}  |  ${opts.asOn}`);
}

function assemblePdfBytes(pages: readonly { readonly stream: string; readonly links: readonly PdfLinkBox[] }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0];
  let bytePos = 0;
  let nextObjId = 5;

  const pushStr = (s: string): void => {
    const b = enc.encode(s);
    parts.push(b);
    bytePos += b.length;
  };
  const pushObj = (id: number, body: string): void => {
    offsets[id] = bytePos;
    pushStr(`${id} 0 obj\n${body}\nendobj\n`);
  };

  const pageMeta = pages.map((p) => {
    const streamId = nextObjId++;
    const pageId = nextObjId++;
    const annotIds = p.links.map(() => nextObjId++);
    return { stream: p.stream, links: p.links, streamId, pageId, annotIds };
  });

  pushStr("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  pushObj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  pushObj(2, `<< /Type /Pages /Kids [${pageMeta.map((m) => `${m.pageId} 0 R`).join(" ")}] /Count ${pageMeta.length} >>`);
  pushObj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  pushObj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");

  for (const m of pageMeta) {
    const streamLen = enc.encode(m.stream).length;
    pushObj(m.streamId, `<< /Length ${streamLen} >>\nstream\n${m.stream}\nendstream`);
    const annotsEntry = m.annotIds.length > 0 ? ` /Annots [${m.annotIds.map((id) => `${id} 0 R`).join(" ")}]` : "";
    pushObj(
      m.pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${m.streamId} 0 R${annotsEntry} >>`,
    );
    m.links.forEach((link, idx) => {
      const annotId = m.annotIds[idx];
      if (annotId !== undefined) {
        const rect = `[${link.x1.toFixed(2)} ${link.y1.toFixed(2)} ${link.x2.toFixed(2)} ${link.y2.toFixed(2)}]`;
        pushObj(annotId, `<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] /A << /S /URI /URI (${sanitizePdfUri(link.uri)}) >> >>`);
      }
    });
  }

  const xrefOffset = bytePos;
  pushStr(`xref\n0 ${nextObjId}\n0000000000 65535 f \n`);
  for (let id = 1; id < nextObjId; id += 1) {
    pushStr(`${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${nextObjId} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(bytePos);
  let cursor = 0;
  for (const p of parts) {
    out.set(p, cursor);
    cursor += p.length;
  }
  return out;
}

export function buildVariqoIssuesPdfBytes(opts: VariqoPdfOptions): Uint8Array {
  const pages: PageBuild[] = [];
  let page: PageBuild = { ops: [], links: [] };
  let y = drawTableHeader(page.ops, TABLE_TOP, opts.showCeoCol);

  if (opts.rows.length === 0) {
    textAt(page.ops, "F1", 10, MARGIN_X + 10, y + 20, "0.392 0.455 0.545", "No open site escalation issues in this view.");
  } else {
    opts.rows.forEach((row, idx) => {
      const layout = measureRowLayout(row, opts.showCeoCol);
      if (y + layout.rowH > BOTTOM_LIMIT) {
        pages.push(page);
        page = { ops: [], links: [] };
        y = drawTableHeader(page.ops, TABLE_TOP, opts.showCeoCol);
      }
      const fileUrl = row.photo_key !== "" ? (opts.attachmentUrls?.get(row.photo_key) ?? "") : "";
      drawTableRow(page, row, idx, y, layout, idx % 2 === 1, fileUrl);
      y += layout.rowH;
    });
  }
  pages.push(page);
  const totalPages = pages.length;
  const assembled = pages.map((p, idx) => {
    drawPageFooter(p.ops, idx + 1, totalPages, opts);
    return { stream: p.ops.join("\n"), links: p.links };
  });
  return assemblePdfBytes(assembled);
}
