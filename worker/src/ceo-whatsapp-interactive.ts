// Pure WhatsApp-native PDF-only interactive responders for CEOs, GM Planning & Admins (Zero PNGs, site-wise PDFs).
import type { KeyFetcher, WorkerEnv } from "./auth";
import { readAttachmentBytes } from "./media";
import type { MemberRow } from "./members";
import { formatShortDate } from "./pdf-card-draw";
import { buildVariqoIssuesPdfBytes } from "./pdf-generator";
import { listSiteIssues, type SiteIssueRow } from "./site-issues";
import { sendInteractiveButtons, sendNativeText } from "./whatsapp-interactive-ui";
import { resolveMetaConfig, uploadMetaMedia } from "./whatsapp-meta";
import { normalizePhoneE164 } from "./whatsapp-session";

const CLOSED_LOOKBACK_MS = 48 * 3600 * 1000;
const CRIT_RANK: Readonly<Record<string, number>> = { High: 0, Medium: 1, Low: 2, "": 3 };

export interface WhatsappScopeTarget {
  readonly scopeKey: string;
  readonly role: "ceo" | "gm" | "admin" | "manager";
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

function siteSlug(site: string): string {
  return site.trim().replaceAll(/[^A-Za-z0-9_-]+/g, "_") || "site";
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

export async function sendSingleSiteIssuePdf(
  env: WorkerEnv,
  scope: WhatsappScopeTarget,
  siteName: string,
  targetPhone: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  const cfg = resolveMetaConfig(env);
  if (cfg === null) return false;
  if (scope.allowedSites !== null && !scope.allowedSites.some((s) => s.trim().toLowerCase() === siteName.trim().toLowerCase())) {
    return false;
  }
  const list = await listSiteIssues(env.DB_ISSUES, null, true, now);
  const siteLower = siteName.trim().toLowerCase();
  const openRows = list.rows.filter((r) => r.resolved === 0 && r.client_hold === 0 && r.site_name.trim().toLowerCase() === siteLower);
  const closedRows = list.rows.filter((r) => isRecentClosed(r, now) && r.site_name.trim().toLowerCase() === siteLower);
  const pdfBytes = buildVariqoIssuesPdfBytes({
    scopeLabel: siteName,
    asOn: list.as_on,
    rows: openRows,
    closedRows,
    showCeoCol: scope.role !== "ceo",
  });
  const sheetFile = `Site_Issue_Sheet_${siteSlug(siteName)}_${list.as_on}.pdf`;
  const pdfUp = await uploadMetaMedia(cfg, { bytes: pdfBytes, mimeType: "application/pdf", filename: sheetFile, kind: "document" }, fetcher);
  if (!pdfUp.ok) return false;
  const ok = await postMetaDirect(env, fetcher, targetPhone, {
    type: "document",
    document: {
      id: pdfUp.mediaId,
      filename: sheetFile,
      caption: `${siteName} — Site Issue Sheet (${formatShortDate(list.as_on)}) · ${openRows.length} open.`,
    },
  });
  if (!ok) return false;
  for (const row of openRows.filter((r) => r.photo_key !== "").slice(0, 5)) {
    const file = await readAttachmentBytes(env, row.photo_key);
    if (file === null) continue;
    const isImg = file.contentType.startsWith("image/");
    const up = await uploadMetaMedia(cfg, { bytes: file.bytes, mimeType: file.contentType, filename: file.filename, kind: isImg ? "image" : "document" }, fetcher);
    if (!up.ok) continue;
    const cap = `${row.site_name} attachment: ${row.attachment_name || file.filename}`;
    await postMetaDirect(env, fetcher, targetPhone, isImg ? { type: "image", image: { id: up.mediaId, caption: cap } } : { type: "document", document: { id: up.mediaId, filename: file.filename, caption: cap } });
  }
  return true;
}

export async function sendScopedPdfOnWhatsapp(
  env: WorkerEnv,
  scope: WhatsappScopeTarget,
  targetPhone: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  const list = await listSiteIssues(env.DB_ISSUES, null, true, now);
  const openRows = filterByScope(list.rows.filter((r) => r.resolved === 0 && r.client_hold === 0), scope.allowedSites);
  const closedRows = filterByScope(list.rows.filter((r) => isRecentClosed(r, now)), scope.allowedSites);
  const byLower = new Map<string, string>();
  for (const s of scope.allowedSites ?? []) {
    const clean = s.trim();
    if (clean !== "" && !byLower.has(clean.toLowerCase())) byLower.set(clean.toLowerCase(), clean);
  }
  for (const r of [...openRows, ...closedRows]) {
    const clean = r.site_name.trim();
    if (clean !== "" && !byLower.has(clean.toLowerCase())) byLower.set(clean.toLowerCase(), clean);
  }
  if (byLower.size === 0) return false;
  let allOk = true;
  for (const site of byLower.values()) {
    const ok = await sendSingleSiteIssuePdf(env, scope, site, targetPhone, now, fetcher);
    if (!ok) allOk = false;
  }
  return allOk;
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
  const lines = [`${siteName} — Site Issues (${formatShortDate(list.as_on)}):`];
  if (openRows.length === 0 && closedRows.length === 0) {
    lines.push(`0 active issues on ${siteName}.`);
  } else {
    openRows.slice(0, 8).forEach((r, i) => {
      lines.push(`${i + 1}. ${r.criticality || "Open"} (${r.aging_days}d): ${r.issue} — ${r.current_status || "Pending"}`);
    });
    if (closedRows.length > 0) {
      lines.push(`Closed recently: ${closedRows.slice(0, 3).map((c) => c.issue).join(" | ")}`);
    }
  }
  await sendSingleSiteIssuePdf(env, scope, siteName, targetPhone, now, fetcher);
  return postMetaDirect(env, fetcher, targetPhone, { type: "text", text: { body: lines.join("\n").slice(0, 3900) } });
}

export async function sendAdminLivePreview(
  env: WorkerEnv,
  adminName: string,
  adminPhone: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  return sendScopedPdfOnWhatsapp(
    env,
    { scopeKey: "admin_preview", role: "admin", recipientName: adminName, allowedSites: null },
    adminPhone,
    now,
    fetcher,
  );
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
      header: { type: "text", text: "Choose Site PDF" },
      body: { text: "Tap a site below to receive its separate PDF:" },
      action: { button: "Choose Site", sections: [{ title: "Sites", rows }] },
    },
  });
}

export type LeadershipCallKey = "partner" | "ed" | "projects";

export interface LeadershipCallContact {
  readonly key: LeadershipCallKey;
  readonly name: string;
  readonly label: string;
  readonly phone: string;
}

export function resolveLeadershipCallContacts(members: readonly MemberRow[]): LeadershipCallContact[] {
  const byKey = new Map<LeadershipCallKey, LeadershipCallContact>();
  for (const m of members) {
    if (m.role !== "admin") continue;
    const phone = normalizePhoneE164(m.whatsapp_phone);
    if (phone === "") continue;
    const em = m.email.trim().toLowerCase();
    const nm = m.name.trim().toLowerCase();
    if (em === "partner@variqo.in" || nm === "partner" || nm === "partner sir") {
      byKey.set("partner", { key: "partner", name: m.name.trim() || "Vinay Sir", label: "Vinay Sir", phone });
    } else if (em === "ed@variqo.in" || nm === "ed" || nm === "ed sir") {
      byKey.set("ed", { key: "ed", name: m.name.trim() || "Prasoon Sir", label: "Prasoon Sir", phone });
    } else if (em === "projects@variqo.in") {
      byKey.set("projects", { key: "projects", name: m.name.trim() || "Prince Sir", label: "Prince Sir (Projects)", phone });
    }
  }
  const order: readonly LeadershipCallKey[] = ["partner", "ed", "projects"];
  return order.map((k) => byKey.get(k)).filter((x): x is LeadershipCallContact => x !== undefined);
}

export function formatPartnerEdAvailability(members: readonly MemberRow[]): string {
  const contacts = resolveLeadershipCallContacts(members);
  if (contacts.length === 0) return "";
  return `Available direct contacts: ${contacts.map((c) => `${c.name} (${c.phone})`).join(", ")}.`;
}

export async function sendCeoCallLeadershipPicker(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  phone: string,
  members: readonly MemberRow[],
): Promise<void> {
  const contacts = resolveLeadershipCallContacts(members);
  if (contacts.length === 0) {
    await sendNativeText(env, fetcher, phone, "Noted sir — our leadership team has been informed and will call you shortly.");
    return;
  }
  const buttonTitles: Readonly<Record<LeadershipCallKey, string>> = {
    partner: "Call Vinay Sir",
    ed: "Call Prasoon Sir",
    projects: "Call Projects",
  };
  const lines = contacts.map((c) => `${c.label}: ${c.phone}`);
  await sendInteractiveButtons(env, fetcher, phone, {
    body: `Who would you like to speak with, sir?\n${lines.join("\n")}`,
    buttons: contacts.map((c) => ({ id: `ceo:call:${c.key}`, title: buttonTitles[c.key] })),
  });
}
