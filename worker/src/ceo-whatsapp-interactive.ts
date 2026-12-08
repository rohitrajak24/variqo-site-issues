// Pure WhatsApp-native interactive responders for CEOs, GM Planning & Admins (Zero Web URLs).
import type { KeyFetcher, WorkerEnv } from "./auth";
import { formatExecutiveClientBrief } from "./brief-formatter";
import { readAttachmentBytes } from "./media";
import type { MemberRow } from "./members";
import { formatShortDate } from "./pdf-card-draw";
import { buildVariqoIssuesPdfBytes } from "./pdf-generator";
import { listSiteIssues, type SiteIssueRow } from "./site-issues";
import { renderSummaryCardPng } from "./summary-card-png";
import { uploadMetaMedia, resolveMetaConfig } from "./whatsapp-meta";

const CLOSED_LOOKBACK_MS = 48 * 3600 * 1000;
const CRIT_RANK: Readonly<Record<string, number>> = { High: 0, Medium: 1, Low: 2, "": 3 };

export interface WhatsappScopeTarget {
  readonly scopeKey: string;
  readonly role: "ceo" | "gm" | "admin";
  readonly recipientName: string;
  readonly allowedSites: readonly string[] | null;
}

function isRecentClosed(row: SiteIssueRow, now: Date): boolean {
  if (row.resolved !== 1 || row.client_hold !== 0) return false;
  const ts = Date.parse(row.entered_utc);
  return Number.isFinite(ts) && now.getTime() - ts <= CLOSED_LOOKBACK_MS;
}

function filterByScope(rows: readonly SiteIssueRow[], allowedSites: readonly string[] | null): SiteIssueRow[] {
  if (allowedSites === null) return [...rows];
  const allowed = new Set(allowedSites.map((s) => s.trim().toLowerCase()));
  return rows.filter((r) => allowed.has(r.site_name.trim().toLowerCase()));
}

function sortUrgent(rows: readonly SiteIssueRow[]): SiteIssueRow[] {
  return [...rows].sort((a, b) => {
    const ra = CRIT_RANK[a.criticality] ?? 3;
    const rb = CRIT_RANK[b.criticality] ?? 3;
    return ra !== rb ? ra - rb : b.aging_days - a.aging_days;
  });
}

async function postMetaDirect(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  phone: string,
  payload: Record<string, unknown>,
): Promise<boolean> {
  const cfg = resolveMetaConfig(env);
  if (cfg === null) return false;
  const res = await fetcher(`https://graph.facebook.com/${cfg.version}/${cfg.phoneId}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: phone.replace(/^\+/, ""), ...payload }),
  });
  return res.ok;
}

export async function sendScopedPdfOnWhatsapp(
  env: WorkerEnv,
  scope: WhatsappScopeTarget,
  targetPhone: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  const cfg = resolveMetaConfig(env);
  if (cfg === null) return false;
  const list = await listSiteIssues(env.DB_ISSUES, null, true, now);
  const openRows = filterByScope(list.rows.filter((r) => r.resolved === 0 && r.client_hold === 0), scope.allowedSites);
  const closedRows = filterByScope(list.rows.filter((r) => isRecentClosed(r, now)), scope.allowedSites);
  const scopeLabel = scope.allowedSites === null ? "All Sites" : scope.allowedSites.join(", ");
  const pdfBytes = buildVariqoIssuesPdfBytes({
    scopeLabel,
    asOn: list.as_on,
    rows: openRows,
    closedRows,
    showCeoCol: false,
  });
  const sheetFile = `Site_Issue_Sheet_${list.as_on}.pdf`;
  const pdfUp = await uploadMetaMedia(cfg, { bytes: pdfBytes, mimeType: "application/pdf", filename: sheetFile, kind: "document" }, fetcher);
  if (!pdfUp.ok) return false;
  const ok = await postMetaDirect(env, fetcher, targetPhone, {
    type: "document",
    document: {
      id: pdfUp.mediaId,
      filename: sheetFile,
      caption: `*Site Issue Sheet — ${scopeLabel} (${formatShortDate(list.as_on)})*\nActive: ${openRows.length} | Closed (48h): ${closedRows.length}`,
    },
  });
  if (!ok) return false;
  for (const row of openRows.filter((r) => r.photo_key !== "").slice(0, 5)) {
    const file = await readAttachmentBytes(env, row.photo_key);
    if (file === null) continue;
    const isImg = file.contentType.startsWith("image/");
    const up = await uploadMetaMedia(cfg, { bytes: file.bytes, mimeType: file.contentType, filename: file.filename, kind: isImg ? "image" : "document" }, fetcher);
    if (!up.ok) continue;
    const cap = `[${row.site_name}] ${row.attachment_name || file.filename}`;
    await postMetaDirect(env, fetcher, targetPhone, isImg ? { type: "image", image: { id: up.mediaId, caption: cap } } : { type: "document", document: { id: up.mediaId, filename: file.filename, caption: cap } });
  }
  return true;
}

export async function sendScopedSiteDetailText(
  env: WorkerEnv,
  scope: WhatsappScopeTarget,
  siteName: string,
  targetPhone: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  const list = await listSiteIssues(env.DB_ISSUES, null, true, now);
  const siteLower = siteName.trim().toLowerCase();
  const openRows = sortUrgent(filterByScope(list.rows.filter((r) => r.resolved === 0 && r.client_hold === 0), scope.allowedSites).filter((r) => r.site_name.trim().toLowerCase() === siteLower));
  const closedRows = filterByScope(list.rows.filter((r) => isRecentClosed(r, now)), scope.allowedSites).filter((r) => r.site_name.trim().toLowerCase() === siteLower);
  const lines = [`*${siteName} — Live Site Summary (${formatShortDate(list.as_on)})*`];
  if (openRows.length === 0 && closedRows.length === 0) {
    lines.push(`✅ All clear — 0 active issues on ${siteName}.`);
  } else {
    openRows.slice(0, 8).forEach((r, i) => {
      const icon = r.criticality === "High" ? "🔴" : r.criticality === "Medium" ? "🟡" : "⚪";
      lines.push(`${i + 1}. ${icon} *${r.criticality || "Open"} (${r.aging_days}d):* ${r.issue}`);
      const startDate = formatShortDate(r.opened_on || r.timeline || "-");
      lines.push(`   _Impact:_ ${r.impact.trim() || "-"}`);
      lines.push(`   _Current Status:_ ${r.current_status || "Pending"}`);
      lines.push(`   _Responsibility:_ ${r.responsibility || "-"} | _Start Date:_ ${startDate}`);
    });
    if (closedRows.length > 0) {
      lines.push(``, `🟢 *Closed Recently:* ${closedRows.slice(0, 3).map((c) => c.issue).join(" | ")}`);
    }
  }
  lines.push(``, `_Reply 'PDF' for the full Portrait PDF + photos, or 'Call me' if urgent._`);
  return postMetaDirect(env, fetcher, targetPhone, { type: "text", text: { body: lines.join("\n").slice(0, 3900) } });
}

export async function sendAdminLivePreview(
  env: WorkerEnv,
  adminName: string,
  adminPhone: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  const cfg = resolveMetaConfig(env);
  if (cfg === null) return false;
  const list = await listSiteIssues(env.DB_ISSUES, null, true, now);
  const openRows = list.rows.filter((r) => r.resolved === 0 && r.client_hold === 0);
  const closedRows = list.rows.filter((r) => isRecentClosed(r, now));
  const png = await renderSummaryCardPng({ recipientName: adminName, scopeLabel: "All Sites (WhatsApp Card)", asOn: list.as_on, rows: openRows, closedRows });
  const msg = formatExecutiveClientBrief({
    recipientName: adminName,
    scopeTitle: "All Sites",
    rows: openRows,
    closedRows,
    asOn: list.as_on,
    pdfUrl: "",
    gmName: (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More",
    attachments: [],
  });
  const up = await uploadMetaMedia(cfg, { bytes: png, mimeType: "image/png", filename: "Variqo_Live_Brief.png", kind: "image" }, fetcher);
  if (!up.ok) return false;
  return postMetaDirect(env, fetcher, adminPhone, { type: "image", image: { id: up.mediaId, caption: msg.messageText } });
}

export async function sendScopedSiteListMenu(
  env: WorkerEnv,
  scope: WhatsappScopeTarget,
  candidateSites: readonly string[],
  targetPhone: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  const sites = (scope.allowedSites ?? candidateSites).slice(0, 10);
  if (sites.length === 0) return false;
  const list = await listSiteIssues(env.DB_ISSUES, null, true, now);
  const openRows = filterByScope(list.rows.filter((r) => r.resolved === 0 && r.client_hold === 0), scope.allowedSites);
  const rows = sites.map((site) => {
    const match = openRows.filter((r) => r.site_name.trim().toLowerCase() === site.trim().toLowerCase());
    const high = match.filter((r) => r.criticality === "High").length;
    const desc = match.length === 0 ? "All clear (0 active)" : `${match.length} open (${high} High)`;
    return { id: `site:${site}`, title: site.slice(0, 24), description: desc.slice(0, 72) };
  });
  return postMetaDirect(env, fetcher, targetPhone, {
    type: "interactive",
    interactive: {
      type: "list",
      header: { type: "text", text: "Select a Site" },
      body: { text: "Tap any site below to view its live open & recently closed issues:" },
      action: { button: "Choose Site", sections: [{ title: "Your Sites", rows }] },
    },
  });
}

export function formatPartnerEdAvailability(members: readonly MemberRow[]): string {
  const parts: string[] = [];
  for (const m of members) {
    if (m.role !== "admin" || m.whatsapp_phone === "") continue;
    const em = m.email.toLowerCase();
    const nm = m.name.trim().toLowerCase();
    if (em === "partner@variqo.in" || nm === "partner") parts.push(`${m.name.trim() || "Partner"} (${m.whatsapp_phone})`);
    if (em === "ed@variqo.in" || nm === "ed") parts.push(`${m.name.trim() || "ED"} (${m.whatsapp_phone})`);
  }
  return parts.length > 0 ? `Available direct contacts: ${parts.join(", ")}.` : "";
}
