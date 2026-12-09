// Site Issue Sheet PDF for CEOs, GM Planning & Web downloads (A4 portrait, white canvas matching Worker PDF).
// Layout lives in pdf-issue-sheet.ts; drawing primitives and PDF assembly in pdf-kit.ts.
import { sanitizePdfText } from "./pdf-card-draw";
import {
  drawCard,
  drawCover,
  drawSectionTitle,
  ensureSpace,
  planCard,
  type Flow,
} from "./pdf-issue-sheet";
import { assemblePdf, C, CW, drawFooters, drawRunningHeader, longDate, M, Page, TONES, wrap } from "./pdf-kit";
import type { SiteIssueRow } from "./site-issues-schema";

export interface VariqoPdfOptions {
  readonly title?: string;
  readonly scopeLabel: string;
  readonly asOn: string;
  readonly rows: readonly SiteIssueRow[];
  readonly closedRows?: readonly SiteIssueRow[];
  readonly showCeoCol: boolean;
  readonly attachmentUrls?: ReadonlyMap<string, string>;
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

function renderCards(flow: Flow, rows: readonly SiteIssueRow[], opts: VariqoPdfOptions, contHeader: (p: Page) => number): void {
  rows.forEach((row, idx) => {
    const plan = planCard(row);
    ensureSpace(flow, plan.height, contHeader);
    const pk = row.photo_key ?? "";
    const fileUrl = pk !== "" ? (opts.attachmentUrls?.get(pk) ?? "") : "";
    drawCard(flow.page, flow.y, row, idx, plan, fileUrl);
    flow.y += plan.height + 12;
  });
}

function drawAllClear(p: Page, top: number): number {
  p.round(M, top, CW, 64, 10, { fill: C.greenSoft, stroke: C.greenLine, width: 0.8 });
  p.text("B", 14, M + 20, top + 28, C.greenInk, "All clear");
  p.text("R", 10.5, M + 20, top + 46, C.ink2, "There are no open issues on these sites today.");
  return top + 80;
}

function drawSignOff(flow: Flow, contHeader: (p: Page) => number): void {
  const lines = wrap("Questions about any issue? Reply to this WhatsApp message or tap Call Partner / ED, and the right person will call you.", "R", 9.5, CW - 32);
  ensureSpace(flow, 20 + lines.length * 13, contHeader);
  flow.page.lines("R", 9.5, M, flow.y + 12, 13, C.muted, lines);
}

export function buildVariqoIssuesPdfBytes(opts: VariqoPdfOptions): Uint8Array {
  const openRows = sortOpenByUrgency(opts.rows.filter((r) => r.resolved === 0));
  const closedRows = mergeClosedRows(opts.rows, opts.closedRows);
  const dateText = longDate(opts.asOn);
  const pages: Page[] = [];
  const newPage = (): Page => {
    const p = new Page();
    pages.push(p);
    return p;
  };
  const contHeader = (p: Page): number => drawRunningHeader(p, "Site Issue Sheet", opts.scopeLabel, dateText);
  const first = newPage();
  const flow: Flow = { page: first, y: 0, pages, newPage };

  flow.y = drawCover(first, opts.scopeLabel, dateText);
  if (openRows.length === 0) flow.y = drawAllClear(first, flow.y);

  if (openRows.length > 0) {
    ensureSpace(flow, 120, contHeader);
    flow.y = drawSectionTitle(flow.page, flow.y, `Open issues (${openRows.length})`, "Highest priority first, then longest open", TONES.orange);
    renderCards(flow, openRows, opts, contHeader);
  }
  if (closedRows.length > 0) {
    ensureSpace(flow, 120, contHeader);
    flow.y = drawSectionTitle(flow.page, flow.y + 6, `Closed in the last 48 hours (${closedRows.length})`, "", TONES.green);
    renderCards(flow, closedRows, opts, contHeader);
  }
  drawSignOff(flow, contHeader);
  drawFooters(pages, `Site Issue Sheet  |  ${opts.scopeLabel}`);
  return assemblePdf(pages);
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
