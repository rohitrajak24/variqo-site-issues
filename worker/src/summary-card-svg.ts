// Crisp 1080x920 Executive Visual Summary Card SVG generator for WhatsApp IMAGE preview.
import { formatShortDate } from "./pdf-card-draw";
import type { SiteIssueRow } from "./site-issues";
import { VARIQO_LOGO_JPG_B64 } from "./variqo-logo-data";

export interface SummaryCardOptions {
  readonly recipientName: string;
  readonly scopeLabel: string;
  readonly asOn: string;
  readonly rows: readonly SiteIssueRow[];
  readonly closedRows?: readonly SiteIssueRow[];
  readonly isWeeklySummary?: boolean;
}

const CRIT_RANK: Readonly<Record<string, number>> = { High: 0, Medium: 1, Low: 2, "": 3 };

function escXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function wrapLines(raw: string, maxChars: number, maxLines: number): string[] {
  const clean = raw.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/\s{2,}/g, " ").trim();
  if (clean === "") return ["-"];
  const out: string[] = [];
  let cur = "";
  for (const w of clean.split(" ")) {
    const next = cur === "" ? w : `${cur} ${w}`;
    if (next.length <= maxChars) cur = next;
    else {
      if (cur !== "") out.push(cur);
      cur = w;
      if (out.length >= maxLines) break;
    }
  }
  if (cur !== "" && out.length < maxLines) out.push(cur);
  if (out.length === maxLines && clean.length > out.join(" ").length + 2) {
    const last = out[maxLines - 1] ?? "";
    out[maxLines - 1] = `${last.slice(0, Math.max(0, maxChars - 3))}...`;
  }
  return out;
}

function sortUrgent(rows: readonly SiteIssueRow[]): SiteIssueRow[] {
  return [...rows].sort((a, b) => {
    const ra = CRIT_RANK[a.criticality] ?? 3;
    const rb = CRIT_RANK[b.criticality] ?? 3;
    return ra !== rb ? ra - rb : b.aging_days - a.aging_days;
  });
}

function renderHeader(opts: SummaryCardOptions): string {
  const tag = opts.isWeeklySummary ? "WEEKLY SITE ISSUE SHEET" : "SITE ISSUE SHEET";
  return [
    `<rect x="0" y="0" width="1080" height="114" fill="#FF5F04"/>`,
    `<rect x="28" y="18" width="198" height="78" rx="12" fill="#FFFFFF"/>`,
    `<image x="38" y="24" width="178" height="66" preserveAspectRatio="xMidYMid meet" href="data:image/jpeg;base64,${VARIQO_LOGO_JPG_B64}"/>`,
    `<text x="246" y="46" font-family="Poppins" font-size="23" font-weight="700" fill="#FFFFFF">VARIQO CONSULTING LLP  |  ${tag}</text>`,
    `<text x="246" y="84" font-family="Poppins" font-size="19" font-weight="400" fill="#FFF7ED">${escXml(`Sites: ${opts.scopeLabel}`.slice(0, 50))}</text>`,
    `<rect x="876" y="34" width="168" height="44" rx="10" fill="#C2410C"/>`,
    `<text x="960" y="63" text-anchor="middle" font-family="Poppins" font-size="20" font-weight="700" fill="#FFFFFF">${escXml(formatShortDate(opts.asOn))}</text>`,
  ].join("");
}

function renderKpis(active: number, high: number, aged: number, closed: number): string {
  const tiles = [
    { label: "ACTIVE ISSUES", val: active, bg: "#FFFFFF", border: "#CBD5E1", fg: "#0F172A" },
    { label: "HIGH PRIORITY", val: high, bg: "#FEF2F2", border: "#FCA5A5", fg: "#B91C1C" },
    { label: "AGED 14D+", val: aged, bg: "#FFFBEB", border: "#FCD34D", fg: "#B45309" },
    { label: "CLOSED (48H)", val: closed, bg: "#F0FDF4", border: "#86EFAC", fg: "#15803D" },
  ];
  return tiles
    .map((t, i) => {
      const x = 36 + i * 256;
      return [
        `<rect x="${x}" y="136" width="240" height="116" rx="14" fill="${t.bg}" stroke="${t.border}" stroke-width="2"/>`,
        `<text x="${x + 22}" y="196" font-family="Poppins" font-size="44" font-weight="700" fill="${t.fg}">${t.val}</text>`,
        `<text x="${x + 22}" y="232" font-family="Poppins" font-size="16" font-weight="700" fill="${t.fg}">${t.label}</text>`,
      ].join("");
    })
    .join("");
}

function cardStyle(crit: string): { readonly stripe: string; readonly bg: string; readonly border: string; readonly label: string } {
  if (crit === "High") return { stripe: "#DC2626", bg: "#FEF2F2", border: "#FCA5A5", label: "HIGH PRIORITY" };
  if (crit === "Medium") return { stripe: "#D97706", bg: "#FFFBEB", border: "#FCD34D", label: "MEDIUM PRIORITY" };
  return { stripe: "#475569", bg: "#F8FAFC", border: "#CBD5E1", label: crit === "Low" ? "LOW PRIORITY" : "OPEN" };
}

function renderIssueItem(row: SiteIssueRow, y: number): string {
  const st = cardStyle(row.criticality);
  const titleLines = wrapLines(row.issue, 54, 2);
  const sub = row.impact.trim() !== "" ? `Impact: ${row.impact}` : `Current Status: ${row.current_status || "Pending update"}`;
  const subText = wrapLines(`${sub}  •  Responsibility: ${row.responsibility || "-"}`, 74, 1)[0] ?? "";
  const ageFill = row.aging_days >= 14 ? "#B91C1C" : "#475569";
  return [
    `<rect x="36" y="${y}" width="1008" height="142" rx="14" fill="#FFFFFF" stroke="${st.border}" stroke-width="2"/>`,
    `<rect x="36" y="${y}" width="12" height="142" rx="4" fill="${st.stripe}"/>`,
    `<rect x="64" y="${y + 14}" width="180" height="30" rx="8" fill="${st.stripe}"/>`,
    `<text x="154" y="${y + 35}" text-anchor="middle" font-family="Poppins" font-size="15" font-weight="700" fill="#FFFFFF">${st.label}</text>`,
    `<text x="260" y="${y + 36}" font-family="Poppins" font-size="20" font-weight="700" fill="#0F172A">${escXml(row.site_name)}</text>`,
    `<text x="1020" y="${y + 36}" text-anchor="end" font-family="Poppins" font-size="18" font-weight="700" fill="${ageFill}">${row.aging_days}d open</text>`,
    `<text x="64" y="${y + 74}" font-family="Poppins" font-size="22" font-weight="700" fill="#111827">${escXml(titleLines[0] ?? "")}</text>`,
    titleLines[1] ? `<text x="64" y="${y + 102}" font-family="Poppins" font-size="22" font-weight="700" fill="#111827">${escXml(titleLines[1])}</text>` : "",
    `<text x="64" y="${y + 128}" font-family="Poppins" font-size="17" font-weight="400" fill="#475569">${escXml(subText)}</text>`,
  ].join("");
}

function renderClosedBanner(closed: readonly SiteIssueRow[], openCount: number, y: number): string {
  if (openCount === 0 && closed.length === 0) {
    return [
      `<rect x="36" y="${y}" width="1008" height="150" rx="16" fill="#DCFCE7" stroke="#22C55E" stroke-width="2"/>`,
      `<text x="540" y="${y + 72}" text-anchor="middle" font-family="Poppins" font-size="30" font-weight="700" fill="#15803D">ALL SITES CLEAR TODAY</text>`,
      `<text x="540" y="${y + 112}" text-anchor="middle" font-family="Poppins" font-size="20" font-weight="400" fill="#166534">Zero active escalations across your assigned sites.</text>`,
    ].join("");
  }
  if (closed.length === 0) {
    const more = openCount > 3 ? `+ ${openCount - 3} more active item(s) — tap 'View Full PDF' below` : "All active items summarized above";
    return [
      `<rect x="36" y="${y}" width="1008" height="72" rx="12" fill="#FFF7ED" stroke="#FED7AA" stroke-width="2"/>`,
      `<text x="540" y="${y + 44}" text-anchor="middle" font-family="Poppins" font-size="19" font-weight="700" fill="#C2410C">${escXml(more)}</text>`,
    ].join("");
  }
  const c = closed[0];
  const txt = c ? `[${c.site_name}] ${c.issue}` : "Completed";
  const line = wrapLines(txt, 62, 1)[0] ?? "";
  const extra = closed.length > 1 ? ` (+${closed.length - 1} more closed)` : "";
  return [
    `<rect x="36" y="${y}" width="1008" height="84" rx="14" fill="#DCFCE7" stroke="#4ADE80" stroke-width="2"/>`,
    `<rect x="36" y="${y}" width="12" height="84" rx="4" fill="#15803D"/>`,
    `<text x="66" y="${y + 34}" font-family="Poppins" font-size="16" font-weight="700" fill="#15803D">${escXml(`CLOSED / RESOLVED (${closed.length})${extra}`)}</text>`,
    `<text x="66" y="${y + 64}" font-family="Poppins" font-size="20" font-weight="700" fill="#14532D">${escXml(line)}</text>`,
  ].join("");
}

export function buildSummaryCardSvg(opts: SummaryCardOptions): string {
  const openRows = sortUrgent(opts.rows.filter((r) => r.resolved === 0));
  const closedRows = opts.closedRows ?? opts.rows.filter((r) => r.resolved === 1);
  const high = openRows.filter((r) => r.criticality === "High").length;
  const aged = openRows.filter((r) => r.aging_days >= 14).length;
  const topOpen = openRows.slice(0, 3);
  const cardsSvg = topOpen.map((row, idx) => renderIssueItem(row, 276 + idx * 156)).join("");
  const closedY = openRows.length === 0 ? 310 : 276 + topOpen.length * 156 + 6;
  const closedSvg = renderClosedBanner(closedRows, openRows.length, closedY);
  const footer = [
    `<rect x="0" y="852" width="1080" height="68" fill="#0F172A"/>`,
    `<text x="540" y="894" text-anchor="middle" font-family="Poppins" font-size="19" font-weight="700" fill="#FFFFFF">Tap &#39;View Full PDF&#39; below or reply with a site name (e.g. SLB) for details</text>`,
  ].join("");

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="920" viewBox="0 0 1080 920">`,
    `<rect x="0" y="0" width="1080" height="920" fill="#F1F5F9"/>`,
    renderHeader(opts),
    renderKpis(openRows.length, high, aged, closedRows.length),
    cardsSvg,
    closedSvg,
    footer,
    `</svg>`,
  ].join("");
}
