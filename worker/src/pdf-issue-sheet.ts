// Site Issue Sheet layout for CEOs: a plain-English summary first, then counts, a by-site chart,
// and one card per issue (highest priority, then longest open). Closed issues follow in green.
import { formatShortDate } from "./pdf-card-draw";
import { BOTTOM, C, CW, fit, M, Page, plain, textWidth, TONES, wrap, type Tone } from "./pdf-kit";
import type { SiteIssueRow } from "./site-issues";

export const AGED_DAYS = 14;

export function priorityTone(row: SiteIssueRow): { readonly tone: Tone; readonly label: string } {
  if (row.resolved === 1) return { tone: TONES.green, label: "CLOSED / RESOLVED" };
  if (row.criticality === "High") return { tone: TONES.coral, label: "HIGH PRIORITY" };
  if (row.criticality === "Medium") return { tone: TONES.amber, label: "MEDIUM PRIORITY" };
  if (row.criticality === "Low") return { tone: TONES.blue, label: "LOW PRIORITY" };
  return { tone: TONES.slate, label: "" };
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function drawCover(p: Page, scope: string, dateText: string): number {
  p.logo(M, 30, 30);
  p.text("R", 9, M + CW, 40, C.muted, "Issues as reported by site teams", "right");
  p.text("B", 9, M + CW, 53, C.ink, dateText, "right");
  p.rect(M, 72, CW, 2.2, C.orange);
  p.text("B", 24, M, 108, C.ink, "Site Issue Sheet");
  p.text("R", 12, M, 127, C.muted, fit(scope, "R", 12, CW));
  return 154;
}

export function drawSectionTitle(p: Page, top: number, title: string, hint: string, tone: Tone): number {
  p.text("B", 14, M, top + 14, C.ink, title);
  if (hint !== "") p.text("R", 9, M + CW, top + 13, C.muted, hint, "right");
  p.round(M, top + 22, 28, 3, 1.5, { fill: tone.solid });
  return top + 36;
}

const LABEL_W = 92;
const BODY_SIZE = 10;
const BODY_LH = 13.5;

export interface CardPlan {
  readonly height: number;
  readonly title: readonly string[];
  readonly fields: ReadonlyArray<readonly [string, readonly string[]]>;
  readonly file: string;
}

function cardFields(row: SiteIssueRow, valueW: number): Array<readonly [string, readonly string[]]> {
  const wrapCell = (val: string): readonly string[] => (val !== "" ? wrap(val, "R", BODY_SIZE, valueW) : [""]);
  const status = row.current_status.trim() || (row.resolved === 1 ? "Resolved and closed" : "");
  const fields: Array<readonly [string, readonly string[]]> = [];
  if (row.impact.trim() !== "") fields.push(["Impact", wrap(row.impact, "R", BODY_SIZE, valueW)]);
  fields.push([row.resolved === 1 ? "How it closed" : "Current status", wrapCell(status)]);
  const actionReq = (row.action_required ?? "").trim();
  if (actionReq !== "") fields.push(["Action required", wrap(actionReq, "R", BODY_SIZE, valueW)]);
  fields.push(["Responsibility", wrapCell(row.responsibility.trim())]);
  const rawDate = (row.opened_on || row.timeline || "").trim();
  fields.push(["Start date", [rawDate !== "" ? formatShortDate(rawDate) : ""]]);
  return fields;
}

export function planCard(row: SiteIssueRow): CardPlan {
  const valueW = CW - 32 - LABEL_W;
  const title = wrap(row.issue, "B", 13, CW - 32);
  const fields = cardFields(row, valueW);
  const file = row.photo_key !== "" ? plain(row.attachment_name || "Site file") : "";
  const fieldsH = fields.reduce((h, [, lines]) => h + lines.length * BODY_LH + 5, 0);
  const height = 52 + title.length * 16.5 + fieldsH + (file !== "" ? 26 : 0);
  return { height: Math.ceil(height), title, fields, file };
}

function ageText(row: SiteIssueRow): { readonly text: string; readonly rgb: string } {
  if (row.resolved === 1) return { text: "Closed", rgb: C.greenInk };
  if (row.opened_on.trim() === "" && (row.timeline ?? "").trim() === "") return { text: "", rgb: C.muted };
  const d = row.aging_days;
  const text = d <= 0 ? "Opened today" : `Open ${plural(d, "day")}`;
  return { text, rgb: d >= AGED_DAYS ? C.coralInk : C.muted };
}

export function drawCard(p: Page, top: number, row: SiteIssueRow, index: number, plan: CardPlan, fileUrl: string): void {
  const { tone, label } = priorityTone(row);
  p.round(M, top, CW, plan.height, 10, { fill: row.resolved === 1 ? C.greenSoft : C.white, stroke: tone.line, width: 0.9 });
  p.round(M + 6, top + 12, 3.5, plan.height - 24, 1.75, { fill: tone.solid });

  const x = M + 18;
  p.text("B", 9, x, top + 24, C.muted, `${index + 1}`);
  const siteW = textWidth(row.site_name, "B", 9) + 16;
  const sx = x + 14;
  p.round(sx, top + 12, siteW, 17, 8.5, { fill: C.ink });
  p.text("B", 9, sx + 8, top + 24, C.white, row.site_name);
  if (label !== "") p.pill(sx + siteW + 6, top + 12.75, label, tone, { size: 7.5, solid: row.resolved !== 1 && row.criticality === "High" });
  const age = ageText(row);
  if (age.text !== "") p.text("B", 9.5, M + CW - 16, top + 24, age.rgb, age.text, "right");

  let y = p.lines("B", 13, x, top + 50, 16.5, C.ink, plan.title) + 20;
  for (const [name, lines] of plan.fields) {
    p.text("B", 8.5, x, y - 0.5, C.muted, name);
    if (!(lines.length === 1 && lines[0] === "")) {
      p.lines("R", BODY_SIZE, x + LABEL_W, y, BODY_LH, name === "Current status" ? C.ink : C.ink2, lines);
    }
    y += lines.length * BODY_LH + 5;
  }
  if (plan.file !== "") {
    const label2 = fit(`Open attachment: ${plan.file}`, "B", 9, 300);
    const bw = textWidth(label2, "B", 9) + 22;
    p.round(x, y - 6, bw, 20, 6, { fill: C.orangeSoft, stroke: C.orangeLine, width: 0.6 });
    p.text("B", 9, x + 11, y + 7.5, C.orangeInk, label2);
    if (fileUrl !== "") p.link(x, y - 6, bw, 20, fileUrl);
  }
}

export interface Flow {
  page: Page;
  y: number;
  readonly pages: Page[];
  readonly newPage: () => Page;
}

export function ensureSpace(flow: Flow, need: number, contHeader: (p: Page) => number): void {
  if (flow.y + need <= BOTTOM) return;
  flow.page = flow.newPage();
  flow.y = contHeader(flow.page);
}
