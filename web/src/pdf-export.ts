// Pure TypeScript A4 Portrait Mobile-First Variqo-Format Executive Cards PDF 1.4 generator (zero external deps, CSP-safe).
import {
  BOTTOM_LIMIT,
  CONTENT_W,
  drawContHeader,
  drawIssueCard,
  drawKpiStrip,
  drawSectionHeader,
  drawTopBanner,
  formatShortDate,
  hLine,
  MARGIN_X,
  measureCardLayout,
  PAGE_H,
  PAGE_W,
  sanitizePdfText,
  textAt,
  VARIQO_DEEP_ORANGE,
  VARIQO_ORANGE,
} from "./pdf-card-draw";
import type { SiteIssueRow } from "./site-issues-schema";
import { VARIQO_LOGO_H, VARIQO_LOGO_W, variqoLogoJpgBytes } from "./variqo-logo-data";

export interface VariqoPdfOptions {
  readonly title: string;
  readonly scopeLabel: string;
  readonly asOn: string;
  readonly rows: readonly SiteIssueRow[];
  readonly closedRows?: readonly SiteIssueRow[];
  readonly showCeoCol: boolean;
}

export { sanitizePdfText };

const CRIT_RANK: Readonly<Record<string, number>> = { High: 0, Medium: 1, Low: 2, "": 3 };

function sortOpenByUrgency(rows: readonly SiteIssueRow[]): SiteIssueRow[] {
  return [...rows].sort((a, b) => {
    const ra = CRIT_RANK[a.criticality] ?? 3;
    const rb = CRIT_RANK[b.criticality] ?? 3;
    if (ra !== rb) return ra - rb;
    return b.aging_days - a.aging_days;
  });
}

function mergeClosedRows(primary: readonly SiteIssueRow[], extra?: readonly SiteIssueRow[]): SiteIssueRow[] {
  const byId = new Map<string, SiteIssueRow>();
  for (const r of primary) {
    if (r.resolved === 1) byId.set(r.entry_id, r);
  }
  for (const r of extra ?? []) {
    if (!byId.has(r.entry_id)) byId.set(r.entry_id, { ...r, resolved: 1 });
  }
  return [...byId.values()];
}

function drawPageFooter(ops: string[], pageNum: number, totalPages: number, opts: VariqoPdfOptions): void {
  hLine(ops, MARGIN_X, MARGIN_X + CONTENT_W, 804, VARIQO_ORANGE, 0.85);
  textAt(ops, "F2", 8.5, MARGIN_X, 819, VARIQO_ORANGE, "Variqo Consulting LLP");
  textAt(ops, "F1", 8.5, MARGIN_X + 104, 819, "0.35 0.35 0.35", `- Site Issue Sheet  |  ${opts.scopeLabel}`);
  textAt(ops, "F2", 8.5, MARGIN_X + CONTENT_W - 118, 819, VARIQO_DEEP_ORANGE, `Page ${pageNum} of ${totalPages}  |  ${formatShortDate(opts.asOn)}`);
}

function assemblePdfBytes(pageStreams: readonly string[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0];
  let bytePos = 0;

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

  const logoBytes = variqoLogoJpgBytes();
  pushStr("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  pushObj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  const pageIds = pageStreams.map((_, idx) => 6 + idx * 2 + 1);
  pushObj(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
  pushObj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  pushObj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  pushBinObj(
    5,
    `<< /Type /XObject /Subtype /Image /Width ${VARIQO_LOGO_W} /Height ${VARIQO_LOGO_H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logoBytes.length} >>`,
    logoBytes,
  );

  pageStreams.forEach((stream, idx) => {
    const streamId = 6 + idx * 2;
    const pageId = streamId + 1;
    const streamLen = enc.encode(stream).length;
    pushObj(streamId, `<< /Length ${streamLen} >>\nstream\n${stream}\nendstream`);
    pushObj(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Im1 5 0 R >> >> /Contents ${streamId} 0 R >>`,
    );
  });

  const xrefOffset = bytePos;
  const totalObjs = 6 + pageStreams.length * 2;
  pushStr(`xref\n0 ${totalObjs}\n0000000000 65535 f \n`);
  for (let id = 1; id < totalObjs; id += 1) {
    pushStr(`${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(bytePos);
  let cursor = 0;
  for (const p of parts) {
    out.set(p, cursor);
    cursor += p.length;
  }
  return out;
}

function renderCardSection(
  pages: string[][],
  state: { ops: string[]; y: number },
  rows: readonly SiteIssueRow[],
  ctx: { readonly title: string; readonly isGreen: boolean; readonly opts: VariqoPdfOptions },
): void {
  if (rows.length === 0) return;
  if (state.y + 84 > BOTTOM_LIMIT) {
    pages.push(state.ops);
    state.ops = [];
    state.y = drawContHeader(state.ops, ctx.opts.scopeLabel, ctx.opts.asOn);
  }
  state.y = drawSectionHeader(state.ops, state.y, ctx.title, ctx.isGreen);
  rows.forEach((row, idx) => {
    const layout = measureCardLayout(row);
    if (state.y + layout.cardH > BOTTOM_LIMIT) {
      pages.push(state.ops);
      state.ops = [];
      state.y = drawContHeader(state.ops, ctx.opts.scopeLabel, ctx.opts.asOn);
    }
    drawIssueCard(state.ops, row, idx, state.y, layout);
    state.y += layout.cardH + 10;
  });
}

export function buildVariqoIssuesPdfBytes(opts: VariqoPdfOptions): Uint8Array {
  const openRows = sortOpenByUrgency(opts.rows.filter((r) => r.resolved === 0));
  const closedRows = mergeClosedRows(opts.rows, opts.closedRows);
  const highCount = openRows.filter((r) => r.criticality === "High").length;
  const agedCount = openRows.filter((r) => r.aging_days >= 14).length;

  const pages: string[][] = [];
  const state: { ops: string[]; y: number } = { ops: [], y: 0 };
  state.y = drawTopBanner(state.ops, opts.scopeLabel, opts.asOn);
  state.y = drawKpiStrip(state.ops, state.y, {
    active: openRows.length,
    high: highCount,
    aged: agedCount,
    closed: closedRows.length,
  });

  if (openRows.length === 0 && closedRows.length === 0) {
    textAt(state.ops, "F2", 11.5, MARGIN_X + 8, state.y + 18, "0.082 0.502 0.239", "All clear - 0 active escalations in this scope.");
  } else {
    renderCardSection(pages, state, openRows, { title: `ACTIVE ESCALATIONS (${openRows.length})`, isGreen: false, opts });
    renderCardSection(pages, state, closedRows, { title: `CLOSED / RESOLVED - COMPLETED (${closedRows.length})`, isGreen: true, opts });
  }
  pages.push(state.ops);

  const totalPages = pages.length;
  const streams = pages.map((pageOps, idx) => {
    drawPageFooter(pageOps, idx + 1, totalPages, opts);
    return pageOps.join("\n");
  });
  return assemblePdfBytes(streams);
}

export function downloadVariqoIssuesPdf(filename: string, bytes: Uint8Array): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
