// Site-wise PDF builders and separate per-site dispatchers for CEOs, GM Planning & 09:30 AM Leadership Review.
import { approvalTemplateName, sendApproverCopyPdf } from "./approver-notify";
import type { KeyFetcher, WorkerEnv } from "./auth";
import {
  buildDispatchRecord,
  loadScopeAttachments,
  newAutoId,
  sendSiteAttachmentsOnWhatsapp,
  type LoadedAttachment,
  type PendingDispatchRecord,
} from "./automation-helpers";
import { countTodayIssueChanges, formatExecutiveClientBrief, formatSiteLeadershipReviewBrief } from "./brief-formatter";
import type { EmailAttachment } from "./email-dispatch";
import type { MemberRow } from "./members";
import { buildVariqoIssuesPdfBytes } from "./pdf-generator";
import type { SiteIssueRow } from "./site-issues";
import progressReviewMsgInsertSql from "./sql/progress_review_msg_insert.sql";
import { normalizeTransport } from "./whatsapp-dispatch";
import { sendInteractiveButtons } from "./whatsapp-interactive-ui";
import type { WhatsappChannel } from "./whatsapp-routes";
import { normalizePhoneE164, sendSmartWhatsapp } from "./whatsapp-session";

const MAX_EMAIL_ATTACHMENTS_BYTES = 10 * 1024 * 1024;
const DELTA_LOOKBACK_MS = 24 * 3600 * 1000;

export function siteSlug(site: string): string {
  return site.trim().replaceAll(/[^A-Za-z0-9_-]+/g, "_") || "site";
}

export function siteSlugLower(site: string): string {
  return siteSlug(site).toLowerCase();
}

export function filterSingleSiteRows(rows: readonly SiteIssueRow[], siteName: string): SiteIssueRow[] {
  const key = siteName.trim().toLowerCase();
  return rows.filter((r) => r.site_name.trim().toLowerCase() === key);
}

export function computeSiteDelta(
  openRows: readonly SiteIssueRow[],
  closedRows: readonly SiteIssueRow[],
  asOn: string,
  now: Date,
): { readonly isMonday: boolean; readonly hasDelta: boolean } {
  const istDay = new Date(now.getTime() + 19_800_000).getUTCDay();
  const isMonday = istDay === 1;
  const cutoff = now.getTime() - DELTA_LOOKBACK_MS;
  const openChanged = openRows.some((r) => r.opened_on === asOn || Date.parse(r.entered_utc) >= cutoff || r.aging_days === 14 || r.aging_days === 30);
  const closedChanged = closedRows.some((r) => Date.parse(r.entered_utc) >= cutoff);
  return { isMonday, hasDelta: openChanged || closedChanged };
}

export function collectDistinctSites(
  channels: readonly WhatsappChannel[],
  ...rowGroups: readonly (readonly SiteIssueRow[])[]
): string[] {
  const byLower = new Map<string, string>();
  const add = (site: string): void => {
    const clean = site.trim();
    const low = clean.toLowerCase();
    if (clean !== "" && !byLower.has(low)) byLower.set(low, clean);
  };
  for (const ch of channels) {
    if (ch.active === 1) ch.allowed_sites.forEach(add);
  }
  for (const grp of rowGroups) {
    for (const r of grp) add(r.site_name);
  }
  return [...byLower.values()];
}

export async function storeSitePdfArchive(
  env: WorkerEnv,
  r2Key: string,
  pdfBytes: Uint8Array,
  scopeLabel: string,
  asOn: string,
): Promise<string> {
  if (env.MEDIA_BUCKET === undefined) return "";
  await env.MEDIA_BUCKET.put(r2Key, pdfBytes, {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: { scope_label: scopeLabel, as_on: asOn },
  });
  return r2Key;
}

export function mergeEmailAttachments(
  pdfs: ReadonlyArray<{ readonly filename: string; readonly bytes: Uint8Array }>,
  loaded: readonly LoadedAttachment[],
): EmailAttachment[] {
  const out: EmailAttachment[] = pdfs.map((p) => ({ filename: p.filename, bytes: p.bytes, contentType: "application/pdf" }));
  let total = pdfs.reduce((sum, p) => sum + p.bytes.byteLength, 0);
  for (const item of loaded) {
    if (total + item.bytes.byteLength > MAX_EMAIL_ATTACHMENTS_BYTES) continue;
    out.push({ filename: item.filename, bytes: item.bytes, contentType: item.mimeType });
    total += item.bytes.byteLength;
  }
  return out;
}

async function maybeSendClientQuickButtons(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  target: string,
  site: string,
  usedFreeWindow: boolean,
): Promise<void> {
  if (!usedFreeWindow || target.trim() === "" || target.endsWith("@g.us")) return;
  await sendInteractiveButtons(env, fetcher, target, {
    body: `Need anything on ${site}?`,
    buttons: [
      { id: "ceo:noted", title: "Noted" },
      { id: "ceo:check_site", title: "Check a Site" },
      { id: "ceo:call_menu", title: "Call Leadership" },
    ],
  });
}

export async function dispatchSingleCeoSite(opts: {
  readonly env: WorkerEnv;
  readonly site: string;
  readonly channel: WhatsappChannel;
  readonly otherSites: readonly string[];
  readonly readyRows: readonly SiteIssueRow[];
  readonly closedRows: readonly SiteIssueRow[];
  readonly signedUrls: ReadonlyMap<string, string>;
  readonly asOn: string;
  readonly gmName: string;
  readonly triggerSource: "cron" | "manual";
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<{
  readonly records: PendingDispatchRecord[];
  readonly pdf?: { readonly filename: string; readonly bytes: Uint8Array };
  readonly loaded: readonly LoadedAttachment[];
}> {
  const { env, site, channel, otherSites, readyRows, closedRows, signedUrls, asOn, gmName, triggerSource, now, fetcher } = opts;
  const scopedRows = filterSingleSiteRows(readyRows, site);
  const scopedClosed = filterSingleSiteRows(closedRows, site);
  const highCount = scopedRows.filter((r) => r.criticality === "High").length;
  const delta = computeSiteDelta(scopedRows, scopedClosed, asOn, now);
  if (triggerSource === "cron" && !delta.isMonday && !delta.hasDelta) {
    return {
      records: [buildDispatchRecord(newAutoId("BD", now), { scopeKey: `${channel.channel_key}_${siteSlugLower(site)}`, scopeLabel: site, recipientName: channel.ceo_name, channel: "whatsapp", target: channel.ceo_target, r2Key: "", issueCount: scopedRows.length, highCount }, { status: "skipped_unconfigured", transport: normalizeTransport(env.WHATSAPP_TRANSPORT), providerMsgId: "", errorDetail: "skipped_no_change" })],
      loaded: [],
    };
  }
  const pdfFilename = `Site_Issue_Sheet_${siteSlug(site)}_${asOn}.pdf`;
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel: site, asOn, rows: scopedRows, closedRows: scopedClosed, showCeoCol: false, attachmentUrls: signedUrls });
  const r2Key = await storeSitePdfArchive(env, `briefs/${asOn}/${channel.channel_key}_${siteSlugLower(site)}.pdf`, pdfBytes, site, asOn);
  const { refs, loaded } = await loadScopeAttachments(env, scopedRows, signedUrls);
  const msg = formatExecutiveClientBrief({ recipientName: channel.ceo_name, scopeTitle: site, rows: scopedRows, closedRows: scopedClosed, asOn, pdfUrl: "", gmName, attachments: refs, isWeeklySummary: delta.isMonday });
  const briefTpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";
  const waId = newAutoId("BD", now);
  const waRes = await sendSmartWhatsapp(
    env,
    {
      refId: waId,
      siteName: site,
      channelKey: channel.channel_key,
      recipientName: channel.ceo_name,
      recipientRole: "ceo",
      target: channel.ceo_target,
      messageText: msg.messageText,
      templateParams: msg.templateParams,
      templateName: briefTpl,
      mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename: pdfFilename, kind: "document" },
      otherCeoSites: otherSites,
      extraLeakText: scopedRows.map((r) => `${r.issue} ${r.impact} ${r.current_status}`).join(" "),
    },
    fetcher,
    now,
  );
  const attRecords = await sendSiteAttachmentsOnWhatsapp(env, { scopeKey: channel.channel_key, scopeLabel: site, recipientName: channel.ceo_name, recipientRole: "ceo", target: channel.ceo_target, otherCeoSites: otherSites, loaded, r2Key }, fetcher, now);
  await maybeSendClientQuickButtons(env, fetcher, channel.ceo_target, site, waRes.usedFreeWindow);
  const waRecord = buildDispatchRecord(waId, { scopeKey: `${channel.channel_key}_${siteSlugLower(site)}`, scopeLabel: site, recipientName: channel.ceo_name, channel: "whatsapp", target: channel.ceo_target, r2Key, issueCount: scopedRows.length, highCount }, waRes);
  return { records: [waRecord, ...attRecords], pdf: { filename: pdfFilename, bytes: pdfBytes }, loaded };
}

export async function dispatchSingleGmSite(opts: {
  readonly env: WorkerEnv;
  readonly site: string;
  readonly gmTargets: ReadonlyArray<{ readonly name: string; readonly target: string }>;
  readonly readyRows: readonly SiteIssueRow[];
  readonly closedRows: readonly SiteIssueRow[];
  readonly signedUrls: ReadonlyMap<string, string>;
  readonly asOn: string;
  readonly gmName: string;
  readonly triggerSource: "cron" | "manual";
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<{
  readonly records: PendingDispatchRecord[];
  readonly pdf?: { readonly filename: string; readonly bytes: Uint8Array };
  readonly loaded: readonly LoadedAttachment[];
}> {
  const { env, site, gmTargets, readyRows, closedRows, signedUrls, asOn, gmName, triggerSource, now, fetcher } = opts;
  const scopedRows = filterSingleSiteRows(readyRows, site);
  const scopedClosed = filterSingleSiteRows(closedRows, site);
  const highCount = scopedRows.filter((r) => r.criticality === "High").length;
  const delta = computeSiteDelta(scopedRows, scopedClosed, asOn, now);
  if (triggerSource === "cron" && !delta.isMonday && !delta.hasDelta) {
    return {
      records: [buildDispatchRecord(newAutoId("BD", now), { scopeKey: `gm_${siteSlugLower(site)}`, scopeLabel: site, recipientName: gmName, channel: "whatsapp", target: (env.GM_PLANNING_TARGET ?? "").trim(), r2Key: "", issueCount: scopedRows.length, highCount }, { status: "skipped_unconfigured", transport: normalizeTransport(env.WHATSAPP_TRANSPORT), providerMsgId: "", errorDetail: "skipped_no_change" })],
      loaded: [],
    };
  }
  const pdfFilename = `Site_Issue_Sheet_${siteSlug(site)}_${asOn}.pdf`;
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel: site, asOn, rows: scopedRows, closedRows: scopedClosed, showCeoCol: true, attachmentUrls: signedUrls });
  const r2Key = await storeSitePdfArchive(env, `briefs/${asOn}/gm_${siteSlugLower(site)}.pdf`, pdfBytes, site, asOn);
  const { refs, loaded } = await loadScopeAttachments(env, scopedRows, signedUrls);
  const msg = formatExecutiveClientBrief({ recipientName: gmName, scopeTitle: site, rows: scopedRows, closedRows: scopedClosed, asOn, pdfUrl: "", gmName, attachments: refs, isWeeklySummary: delta.isMonday });
  const briefTpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";

  const records: PendingDispatchRecord[] = [];
  for (const gmTarget of gmTargets) {
    const waId = newAutoId("BD", now);
    const waRes = await sendSmartWhatsapp(
      env,
      { refId: waId, siteName: site, channelKey: "gm_planning", recipientName: gmTarget.name, recipientRole: "cc", target: gmTarget.target, messageText: msg.messageText, templateParams: msg.templateParams, templateName: briefTpl, mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename: pdfFilename, kind: "document" }, otherCeoSites: [] },
      fetcher,
      now,
    );
    records.push(buildDispatchRecord(waId, { scopeKey: `gm_${siteSlugLower(site)}`, scopeLabel: site, recipientName: gmTarget.name, channel: "whatsapp", target: gmTarget.target, r2Key, issueCount: scopedRows.length, highCount }, waRes));
    records.push(...(await sendSiteAttachmentsOnWhatsapp(env, { scopeKey: "gm_planning", scopeLabel: site, recipientName: gmTarget.name, recipientRole: "cc", target: gmTarget.target, otherCeoSites: [], loaded, r2Key }, fetcher, now)));
    await maybeSendClientQuickButtons(env, fetcher, gmTarget.target, site, waRes.usedFreeWindow);
  }
  return { records, pdf: { filename: pdfFilename, bytes: pdfBytes }, loaded };
}

async function sendSiteReviewToLeader(opts: {
  readonly env: WorkerEnv;
  readonly site: string;
  readonly leader: { readonly name: string; readonly target: string };
  readonly isApprover: boolean;
  readonly fmt: { readonly messageText: string; readonly templateParams: readonly string[] };
  readonly pdfBytes: Uint8Array;
  readonly pdfFilename: string;
  readonly r2Key: string;
  readonly openCount: number;
  readonly highCount: number;
  readonly heldCount: number;
  readonly briefTpl: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<PendingDispatchRecord> {
  const { env, site, leader, isApprover, fmt, pdfBytes, pdfFilename, r2Key, openCount, highCount, heldCount, briefTpl, now, fetcher } = opts;
  const waId = newAutoId("BD", now);
  const mediaAttachment = { bytes: pdfBytes, mimeType: "application/pdf", filename: pdfFilename, kind: "document" as const };
  let waRes: { status: string; transport: string; providerMsgId: string; errorDetail: string };
  if (isApprover) {
    const smart = await sendSmartWhatsapp(
      env,
      { refId: waId, siteName: site, channelKey: "leadership_digest", recipientName: leader.name, recipientRole: "internal", target: leader.target, messageText: fmt.messageText, templateParams: fmt.templateParams, templateName: approvalTemplateName(env), mediaAttachment },
      fetcher,
      now,
    );
    const phone = normalizePhoneE164(leader.target);
    if (smart.providerMsgId !== "" && phone !== "") {
      await env.DB_ISSUES.prepare(progressReviewMsgInsertSql).bind(smart.providerMsgId, `ISSUE:${site}`, site, phone, now.toISOString()).run();
    }
    if (smart.usedFreeWindow) {
      const heldPart = heldCount > 0 ? `, ${heldCount} held` : "";
      await sendInteractiveButtons(env, fetcher, leader.target, {
        body: `Approve ${site} Site Issue Sheet (${openCount} open${heldPart})?`,
        buttons: [
          { id: `adm:approve_issue:${site}`, title: "Approve" },
          { id: `adm:changes_issue:${site}`, title: "Hold / Feedback" },
        ],
      });
    }
    waRes = smart;
  } else {
    waRes = await sendSmartWhatsapp(
      env,
      { refId: waId, siteName: site, channelKey: "leadership_digest", recipientName: leader.name, recipientRole: "internal", target: leader.target, messageText: fmt.messageText, templateParams: fmt.templateParams, templateName: briefTpl, mediaAttachment, otherCeoSites: [] },
      fetcher,
      now,
    );
  }
  return buildDispatchRecord(waId, { scopeKey: `review_${siteSlugLower(site)}`, scopeLabel: `09:30 AM Review - ${site}`, recipientName: leader.name, channel: "whatsapp", target: leader.target, r2Key, issueCount: openCount, highCount }, waRes);
}

export async function dispatchLeadershipSiteReviewPdfs(opts: {
  readonly env: WorkerEnv;
  readonly sites: readonly string[];
  readonly readyRows: readonly SiteIssueRow[];
  readonly heldRows: readonly SiteIssueRow[];
  readonly closedRows: readonly SiteIssueRow[];
  readonly signedUrls: ReadonlyMap<string, string>;
  readonly asOn: string;
  readonly portalUrl: string;
  readonly waTargets: ReadonlyArray<{ readonly name: string; readonly target: string }>;
  readonly approverPhones?: ReadonlySet<string>;
  readonly approvedSites?: ReadonlySet<string>;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<{
  readonly records: PendingDispatchRecord[];
  readonly emailPdfs: EmailAttachment[];
  readonly firstR2Key: string;
}> {
  const { env, sites, readyRows, heldRows, closedRows, signedUrls, asOn, portalUrl, waTargets, approverPhones, approvedSites, now, fetcher } = opts;
  const briefTpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";
  const records: PendingDispatchRecord[] = [];
  const emailPdfs: EmailAttachment[] = [];
  let firstR2Key = "";

  for (const site of sites) {
    const siteReady = filterSingleSiteRows(readyRows, site);
    const siteHeld = filterSingleSiteRows(heldRows, site);
    const siteClosed = filterSingleSiteRows(closedRows, site);
    const pdfFilename = `Site_Issue_Sheet_${siteSlug(site)}_Review_${asOn}.pdf`;
    const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel: `${site} — 09:30 AM Review`, asOn, rows: siteReady, closedRows: siteClosed, showCeoCol: true, attachmentUrls: signedUrls });
    const r2Key = await storeSitePdfArchive(env, `briefs/${asOn}/review_${siteSlugLower(site)}.pdf`, pdfBytes, `${site} Review`, asOn);
    if (firstR2Key === "" && r2Key !== "") firstR2Key = r2Key;
    emailPdfs.push({ filename: pdfFilename, bytes: pdfBytes, contentType: "application/pdf" });
    const hasActivity = siteReady.length > 0 || siteHeld.length > 0 || siteClosed.length > 0;
    const alreadyApproved = approvedSites?.has(site.trim().toLowerCase()) ?? false;
    if (!hasActivity || alreadyApproved) continue;
    const changesToday = countTodayIssueChanges([...siteReady, ...siteHeld, ...siteClosed], asOn);
    const fmt = formatSiteLeadershipReviewBrief(site, asOn, siteReady.length, siteHeld.length, portalUrl, changesToday);
    const highCount = siteReady.filter((r) => r.criticality === "High").length;
    for (const leader of waTargets) {
      const isApprover = approverPhones?.has(normalizePhoneE164(leader.target)) ?? false;
      records.push(await sendSiteReviewToLeader({ env, site, leader, isApprover, fmt, pdfBytes, pdfFilename, r2Key, openCount: siteReady.length, highCount, heldCount: siteHeld.length, briefTpl, now, fetcher }));
    }
  }
  return { records, emailPdfs, firstR2Key };
}

export async function appendCronIssueAdminCopies(opts: {
  readonly env: WorkerEnv;
  readonly members: readonly MemberRow[];
  readonly sentSites: ReadonlySet<string>;
  readonly approvedBySite: ReadonlyMap<string, string>;
  readonly readyRows: readonly SiteIssueRow[];
  readonly closedRows: readonly SiteIssueRow[];
  readonly signedUrls: ReadonlyMap<string, string>;
  readonly excludePhones: readonly string[];
  readonly asOn: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<PendingDispatchRecord[]> {
  const { env, members, sentSites, approvedBySite, readyRows, closedRows, signedUrls, excludePhones, asOn, now, fetcher } = opts;
  const records: PendingDispatchRecord[] = [];
  for (const site of sentSites) {
    const siteReady = filterSingleSiteRows(readyRows, site);
    const siteClosed = filterSingleSiteRows(closedRows, site);
    const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel: site, asOn, rows: siteReady, closedRows: siteClosed, showCeoCol: false, attachmentUrls: signedUrls });
    const approvedByName = approvedBySite.get(site.trim().toLowerCase()) ?? "Partner/ED";
    const copies = await sendApproverCopyPdf({
      env,
      members,
      siteName: site,
      asOn,
      sheetTitle: "Site Issue Sheet",
      approvedByName,
      audienceLabel: "CEO & GM",
      pdfBytes,
      filename: `Site_Issue_Sheet_${siteSlug(site)}_${asOn}.pdf`,
      excludePhones,
      now,
      fetcher,
    });
    const highCount = siteReady.filter((r) => r.criticality === "High").length;
    for (const c of copies) {
      records.push(
        buildDispatchRecord(
          newAutoId("APC", now),
          { scopeKey: `approver_copy_${siteSlugLower(site)}`, scopeLabel: `${site} (Approver Copy)`, recipientName: c.recipient_name, channel: "whatsapp", target: c.target, r2Key: "", issueCount: siteReady.length, highCount },
          { status: c.status, transport: c.transport, providerMsgId: c.providerMsgId, errorDetail: c.error_detail },
        ),
      );
    }
  }
  return records;
}
