// Daily 09:00 AM / 09:30 AM / 10:00 AM IST automation engine, native PDF/attachment delivery & dashboard.
import type { KeyFetcher, TeamMember, WorkerEnv } from "./auth";
import {
  buildDispatchRecord,
  buildEmailAttachmentList,
  loadScopeAttachments,
  loadSignedAttachmentMap,
  newAutoId,
  resolveLeadershipContacts,
  sendSiteAttachmentsOnWhatsapp,
  type PendingDispatchRecord,
} from "./automation-helpers";
import {
  formatExecutiveClientBrief,
  formatLeadershipNudgeText,
  formatLeadershipPreviewText,
  formatSiteNudgeText,
} from "./brief-formatter";
import { computeSiteCompliance, type SiteComplianceSummary } from "./compliance";
import { istToday, istYesterday } from "./dates";
import { dispatchEmailMessage, normalizeEmailTransport } from "./email-dispatch";
import { HttpError } from "./http";
import { createSignedBriefUrl } from "./media";
import { listActiveMemberContacts } from "./members";
import { buildVariqoIssuesPdfBytes } from "./pdf-generator";
import { dispatchApprovedProgressAt1000, sendBatchedProgressReviewToPartnerEd } from "./progress-workflow-dispatch";
import { listSiteIssues, type SiteIssueRow } from "./site-issues";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import automationRunInsertSql from "./sql/automation_run_insert.sql";
import automationRunsRecentSql from "./sql/automation_runs_recent.sql";
import dailyBriefDispatchInsertSql from "./sql/daily_brief_dispatch_insert.sql";
import dailyBriefDispatchesRecentSql from "./sql/daily_brief_dispatches_recent.sql";
import progressListCurrentSql from "./sql/progress_list_current.sql";
import { renderSummaryCardPng } from "./summary-card-png";
import { deliverWhatsappDirect, normalizeTransport, type WhatsappMediaAttachment } from "./whatsapp-dispatch";
import { sendSmartInteractiveOrTemplate } from "./whatsapp-interactive-ui";
import { fetchAllChannels, type WhatsappChannel } from "./whatsapp-routes";

export { resolveLeadershipContacts };
export type AutomationJobType = "site_nudge" | "leadership_digest" | "daily_client_brief";

export interface AutomationRunRow {
  readonly run_id: string;
  readonly run_type: AutomationJobType;
  readonly as_on: string;
  readonly trigger_source: "cron" | "manual";
  readonly status: "completed" | "partial" | "failed";
  readonly summary_json: string;
  readonly created_at: string;
}

export interface DailyBriefDispatchRow {
  readonly dispatch_id: string;
  readonly run_id: string;
  readonly as_on: string;
  readonly scope_key: string;
  readonly scope_label: string;
  readonly recipient_name: string;
  readonly channel: "whatsapp" | "email";
  readonly target: string;
  readonly pdf_r2_key: string;
  readonly pdf_url?: string;
  readonly issue_count: number;
  readonly high_count: number;
  readonly delivery_status: string;
  readonly transport: string;
  readonly provider_msg_id: string;
  readonly error_detail: string;
  readonly created_at: string;
}

const CRON_SITE_NUDGE = "30 3 * * *";
const CRON_LEADERSHIP_DIGEST = "0 4 * * *";
const CRON_DAILY_CLIENT_BRIEF = "30 4 * * *";
const CLOSED_LOOKBACK_MS = 48 * 3600 * 1000;
const DELTA_LOOKBACK_MS = 24 * 3600 * 1000;

function isRecentlyClosed(row: SiteIssueRow, now: Date): boolean {
  if (row.resolved !== 1 || row.client_hold !== 0) return false;
  const ts = Date.parse(row.entered_utc);
  return Number.isFinite(ts) && now.getTime() - ts <= CLOSED_LOOKBACK_MS;
}

function computeScopeDelta(openRows: readonly SiteIssueRow[], closedRows: readonly SiteIssueRow[], asOn: string, now: Date): {
  readonly isMonday: boolean;
  readonly hasDelta: boolean;
} {
  const istDay = new Date(now.getTime() + 19_800_000).getUTCDay();
  const isMonday = istDay === 1;
  const cutoff = now.getTime() - DELTA_LOOKBACK_MS;
  const openChanged = openRows.some((r) => r.opened_on === asOn || Date.parse(r.entered_utc) >= cutoff || r.aging_days === 14 || r.aging_days === 30);
  const closedChanged = closedRows.some((r) => Date.parse(r.entered_utc) >= cutoff);
  return { isMonday, hasDelta: openChanged || closedChanged };
}

async function selectBriefHeaderMedia(
  briefTpl: string,
  pdfFilename: string,
  pdfBytes: Uint8Array,
  cardOpts: { readonly recipientName: string; readonly scopeLabel: string; readonly asOn: string; readonly rows: readonly SiteIssueRow[]; readonly closedRows: readonly SiteIssueRow[]; readonly isWeeklySummary: boolean },
): Promise<WhatsappMediaAttachment> {
  if (briefTpl.includes("_card_")) {
    try {
      const png = await renderSummaryCardPng(cardOpts);
      return { bytes: png, mimeType: "image/png", filename: pdfFilename.replace(/\.pdf$/i, ".png"), kind: "image" };
    } catch {
      return { bytes: pdfBytes, mimeType: "application/pdf", filename: pdfFilename, kind: "document" };
    }
  }
  return { bytes: pdfBytes, mimeType: "application/pdf", filename: pdfFilename, kind: "document" };
}

function deriveRunStatus(dispatches: readonly PendingDispatchRecord[]): "completed" | "partial" | "failed" {
  if (dispatches.length === 0) return "completed";
  const failed = dispatches.filter((d) => d.delivery_status === "failed" || d.delivery_status === "blocked_leak").length;
  if (failed === 0) return "completed";
  return failed === dispatches.length ? "failed" : "partial";
}

async function persistRunAndDispatches(
  db: D1Database,
  opts: {
    readonly runId: string;
    readonly runType: AutomationJobType;
    readonly asOn: string;
    readonly triggerSource: "cron" | "manual";
    readonly summary: Record<string, unknown>;
    readonly dispatches: readonly PendingDispatchRecord[];
    readonly nowUtc: string;
  },
): Promise<AutomationRunRow> {
  const status = deriveRunStatus(opts.dispatches);
  const summaryJson = JSON.stringify(opts.summary);
  const stmts = [
    db.prepare(automationRunInsertSql).bind(opts.runId, opts.runType, opts.asOn, opts.triggerSource, status, summaryJson, opts.nowUtc),
    ...opts.dispatches.map((d) =>
      db
        .prepare(dailyBriefDispatchInsertSql)
        .bind(d.dispatch_id, opts.runId, opts.asOn, d.scope_key, d.scope_label, d.recipient_name, d.channel, d.target, d.pdf_r2_key, d.issue_count, d.high_count, d.delivery_status, d.transport, d.provider_msg_id, d.error_detail, opts.nowUtc),
    ),
    db.prepare(auditLogInsertSql).bind(opts.nowUtc, `automation:${opts.triggerSource}`, `automation_${opts.runType}`, opts.runId, summaryJson),
  ];
  await db.batch(stmts);
  return { run_id: opts.runId, run_type: opts.runType, as_on: opts.asOn, trigger_source: opts.triggerSource, status, summary_json: summaryJson, created_at: opts.nowUtc };
}

function filterChannelRows(rows: readonly SiteIssueRow[], channel: WhatsappChannel): SiteIssueRow[] {
  const siteSet = new Set(channel.allowed_sites.map((s) => s.trim().toLowerCase()));
  return rows.filter((r) => siteSet.has(r.site_name.trim().toLowerCase()));
}

function otherChannelSites(channels: readonly WhatsappChannel[], currentKey: string): string[] {
  const out: string[] = [];
  for (const ch of channels) {
    if (ch.channel_key === currentKey) continue;
    for (const s of ch.allowed_sites) out.push(s);
  }
  return out;
}

async function storePdfArchive(env: WorkerEnv, r2Key: string, pdfBytes: Uint8Array, scopeLabel: string, asOn: string): Promise<string> {
  if (env.MEDIA_BUCKET === undefined) return "";
  await env.MEDIA_BUCKET.put(r2Key, pdfBytes, {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: { scope_label: scopeLabel, as_on: asOn },
  });
  return r2Key;
}

async function dispatchCeoScope(
  env: WorkerEnv,
  ctx: {
    readonly channel: WhatsappChannel;
    readonly allChannels: readonly WhatsappChannel[];
    readonly readyRows: readonly SiteIssueRow[];
    readonly closedRows: readonly SiteIssueRow[];
    readonly signedUrls: ReadonlyMap<string, string>;
    readonly asOn: string;
    readonly gmName: string;
    readonly triggerSource: "cron" | "manual";
    readonly now: Date;
    readonly fetcher: KeyFetcher;
  },
): Promise<PendingDispatchRecord[]> {
  const { channel, allChannels, readyRows, closedRows, signedUrls, asOn, gmName, triggerSource, now, fetcher } = ctx;
  const scopedRows = filterChannelRows(readyRows, channel);
  const scopedClosed = filterChannelRows(closedRows, channel);
  const sitesLabel = channel.allowed_sites.join(", ") || "Assigned Sites";
  const scopeLabel = sitesLabel;
  const highCount = scopedRows.filter((r) => r.criticality === "High").length;
  const delta = computeScopeDelta(scopedRows, scopedClosed, asOn, now);
  if (triggerSource === "cron" && !delta.isMonday && !delta.hasDelta) {
    return [buildDispatchRecord(newAutoId("BD", now), { scopeKey: channel.channel_key, scopeLabel, recipientName: channel.ceo_name, channel: "whatsapp", target: channel.ceo_target, r2Key: "", issueCount: scopedRows.length, highCount }, { status: "skipped_unconfigured", transport: normalizeTransport(env.WHATSAPP_TRANSPORT), providerMsgId: "", errorDetail: "skipped_no_change" })];
  }
  const pdfFilename = `Site_Issue_Sheet_${asOn}.pdf`;
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel, asOn, rows: scopedRows, closedRows: scopedClosed, showCeoCol: false, attachmentUrls: signedUrls });
  const r2Key = await storePdfArchive(env, `briefs/${asOn}/${channel.channel_key}.pdf`, pdfBytes, scopeLabel, asOn);
  const { refs, loaded } = await loadScopeAttachments(env, scopedRows, signedUrls);
  const msg = formatExecutiveClientBrief({ recipientName: channel.ceo_name, scopeTitle: sitesLabel, rows: scopedRows, closedRows: scopedClosed, asOn, pdfUrl: "", gmName, attachments: refs, isWeeklySummary: delta.isMonday });
  const otherSites = otherChannelSites(allChannels, channel.channel_key);
  const briefTpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";
  const mediaAtt = await selectBriefHeaderMedia(briefTpl, pdfFilename, pdfBytes, { recipientName: channel.ceo_name, scopeLabel, asOn, rows: scopedRows, closedRows: scopedClosed, isWeeklySummary: delta.isMonday });

  const extraLeakText = scopedRows.map((r) => `${r.issue} ${r.impact} ${r.current_status}`).join(" ");
  const waId = newAutoId("BD", now);
  const waRes = await deliverWhatsappDirect(
    env,
    { refId: waId, siteName: channel.allowed_sites[0] ?? channel.channel_key, channelKey: channel.channel_key, recipientName: channel.ceo_name, recipientRole: "ceo", target: channel.ceo_target, messageText: msg.messageText, templateParams: msg.templateParams, templateName: briefTpl, mediaAttachment: mediaAtt, otherCeoSites: otherSites, extraLeakText },
    fetcher,
    now,
  );
  const attRecords = await sendSiteAttachmentsOnWhatsapp(env, { scopeKey: channel.channel_key, scopeLabel, recipientName: channel.ceo_name, recipientRole: "ceo", target: channel.ceo_target, otherCeoSites: otherSites, loaded, r2Key }, fetcher, now);
  const emailId = newAutoId("BD", now);
  const emailRes = await dispatchEmailMessage(
    env,
    { to: channel.ceo_email !== "" ? [channel.ceo_email] : [], subject: `Site Issue Sheet (${asOn}) - ${sitesLabel}`, text: msg.messageText.replaceAll("*", "").replaceAll("_", ""), attachments: buildEmailAttachmentList(pdfFilename, pdfBytes, loaded) },
    fetcher,
  );
  const base = { scopeKey: channel.channel_key, scopeLabel, recipientName: channel.ceo_name, r2Key, issueCount: scopedRows.length, highCount };
  return [buildDispatchRecord(waId, { ...base, channel: "whatsapp", target: channel.ceo_target }, waRes), ...attRecords, buildDispatchRecord(emailId, { ...base, channel: "email", target: channel.ceo_email }, emailRes)];
}

function collectGmWhatsappTargets(env: WorkerEnv, channels: readonly WhatsappChannel[]): Array<{ name: string; target: string }> {
  const gmName = (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More";
  const seen = new Set<string>();
  const out: Array<{ name: string; target: string }> = [];
  const primary = (env.GM_PLANNING_TARGET ?? "").trim();
  if (primary !== "") {
    seen.add(primary);
    out.push({ name: gmName, target: primary });
  }
  for (const ch of channels) {
    if (ch.active !== 1) continue;
    for (const cc of ch.cc_targets) {
      if (cc.target !== "" && !seen.has(cc.target)) {
        seen.add(cc.target);
        out.push({ name: cc.name, target: cc.target });
      }
    }
  }
  return out.length > 0 ? out : [{ name: gmName, target: "" }];
}

async function dispatchGmScope(
  env: WorkerEnv,
  ctx: {
    readonly channels: readonly WhatsappChannel[];
    readonly readyRows: readonly SiteIssueRow[];
    readonly closedRows: readonly SiteIssueRow[];
    readonly signedUrls: ReadonlyMap<string, string>;
    readonly asOn: string;
    readonly gmName: string;
    readonly triggerSource: "cron" | "manual";
    readonly now: Date;
    readonly fetcher: KeyFetcher;
  },
): Promise<PendingDispatchRecord[]> {
  const { channels, readyRows, closedRows, signedUrls, asOn, gmName, triggerSource, now, fetcher } = ctx;
  const scopeLabel = "All Sites";
  const highCount = readyRows.filter((r) => r.criticality === "High").length;
  const delta = computeScopeDelta(readyRows, closedRows, asOn, now);
  if (triggerSource === "cron" && !delta.isMonday && !delta.hasDelta) {
    return [buildDispatchRecord(newAutoId("BD", now), { scopeKey: "gm_planning", scopeLabel, recipientName: gmName, channel: "whatsapp", target: (env.GM_PLANNING_TARGET ?? "").trim(), r2Key: "", issueCount: readyRows.length, highCount }, { status: "skipped_unconfigured", transport: normalizeTransport(env.WHATSAPP_TRANSPORT), providerMsgId: "", errorDetail: "skipped_no_change" })];
  }
  const pdfFilename = `Site_Issue_Sheet_${asOn}.pdf`;
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel, asOn, rows: readyRows, closedRows, showCeoCol: true, attachmentUrls: signedUrls });
  const r2Key = await storePdfArchive(env, `briefs/${asOn}/gm_planning.pdf`, pdfBytes, scopeLabel, asOn);
  const { refs, loaded } = await loadScopeAttachments(env, readyRows, signedUrls);
  const msg = formatExecutiveClientBrief({ recipientName: gmName, scopeTitle: "All Sites", rows: readyRows, closedRows, asOn, pdfUrl: "", gmName, attachments: refs, isWeeklySummary: delta.isMonday });
  const briefTpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";
  const mediaAtt = await selectBriefHeaderMedia(briefTpl, pdfFilename, pdfBytes, { recipientName: gmName, scopeLabel: "All Sites", asOn, rows: readyRows, closedRows, isWeeklySummary: delta.isMonday });

  const records: PendingDispatchRecord[] = [];
  for (const gmTarget of collectGmWhatsappTargets(env, channels)) {
    const waId = newAutoId("BD", now);
    const waRes = await deliverWhatsappDirect(
      env,
      { refId: waId, siteName: "ALL-SITES", channelKey: "gm_planning", recipientName: gmTarget.name, recipientRole: "cc", target: gmTarget.target, messageText: msg.messageText, templateParams: msg.templateParams, templateName: briefTpl, mediaAttachment: mediaAtt, otherCeoSites: [] },
      fetcher,
      now,
    );
    records.push(buildDispatchRecord(waId, { scopeKey: "gm_planning", scopeLabel, recipientName: gmTarget.name, channel: "whatsapp", target: gmTarget.target, r2Key, issueCount: readyRows.length, highCount }, waRes));
    records.push(...(await sendSiteAttachmentsOnWhatsapp(env, { scopeKey: "gm_planning", scopeLabel, recipientName: gmTarget.name, recipientRole: "cc", target: gmTarget.target, otherCeoSites: [], loaded, r2Key }, fetcher, now)));
  }
  const gmEmail = (env.GM_PLANNING_EMAIL ?? "").trim();
  const emailRes = await dispatchEmailMessage(
    env,
    { to: gmEmail !== "" ? [gmEmail] : [], subject: `Site Issue Sheet (${asOn}) - All Sites`, text: msg.messageText.replaceAll("*", "").replaceAll("_", ""), attachments: buildEmailAttachmentList(pdfFilename, pdfBytes, loaded) },
    fetcher,
  );
  records.push(buildDispatchRecord(newAutoId("BD", now), { scopeKey: "gm_planning", scopeLabel, recipientName: gmName, channel: "email", target: gmEmail, r2Key, issueCount: readyRows.length, highCount }, emailRes));
  return records;
}

async function loadSitesWithLatestProgress(db: D1Database, asOn: string, yesterday: string): Promise<Set<string>> {
  const res = await db.prepare(progressListCurrentSql).all<{ site_name: string; report_date: string; entered_utc: string }>();
  const out = new Set<string>();
  for (const r of res.results) {
    if (r.report_date >= yesterday || istToday(new Date(r.entered_utc)) === asOn) {
      out.add(r.site_name.trim().toLowerCase());
    }
  }
  return out;
}

export async function runSiteNudgeJob(
  env: WorkerEnv,
  triggerSource: "cron" | "manual",
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly run: AutomationRunRow; readonly dispatches: readonly PendingDispatchRecord[] }> {
  const [compliance, members] = await Promise.all([computeSiteCompliance(env.DB_ISSUES, now), listActiveMemberContacts(env.DB_ISSUES)]);
  const sitesWithProgress = await loadSitesWithLatestProgress(env.DB_ISSUES, compliance.as_on, istYesterday(now));
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const flagged = compliance.sites
    .map((site) => ({ site, progressMissing: !sitesWithProgress.has(site.site_name.trim().toLowerCase()) }))
    .filter((x) => !x.site.updated_today || x.site.incomplete_count > 0 || x.site.stale_count > 0 || x.progressMissing)
    .map((x) => ({ site: x.site, fmt: formatSiteNudgeText(x.site, compliance.as_on, portalUrl, x.progressMissing) }));
  const nudgeTpl = (env.META_WHATSAPP_NUDGE_TEMPLATE_NAME ?? "variqo_site_nudge_v1").trim() || "variqo_site_nudge_v1";
  const dispatches: PendingDispatchRecord[] = [];
  const memberByEmail = new Map(members.map((m) => [m.email.toLowerCase(), m]));

  for (const item of flagged) {
    const scopeKey = `site_${item.site.site_name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "_")}`;
    const emailRes = await dispatchEmailMessage(env, { to: item.site.site_team_emails, subject: `[Variqo 9:00 AM Reminder] Update ${item.site.site_name}`, text: item.fmt.messageText.replaceAll("*", "") }, fetcher);
    dispatches.push(buildDispatchRecord(newAutoId("BD", now), { scopeKey, scopeLabel: `09:00 AM Nudge - ${item.site.site_name}`, recipientName: `${item.site.site_name} Site Team`, channel: "email", target: item.site.site_team_emails.join(", "), r2Key: "", issueCount: item.site.open_count, highCount: item.site.high_count }, emailRes));

    for (const email of item.site.site_team_emails) {
      const m = memberByEmail.get(email.toLowerCase());
      const waTarget = m?.whatsapp_phone ?? "";
      if (waTarget === "") continue;
      const waId = newAutoId("BD", now);
      const waRes = await sendSmartInteractiveOrTemplate(
        env,
        {
          refId: waId,
          siteName: item.site.site_name,
          channelKey: scopeKey,
          recipientName: m?.name ?? email,
          recipientRole: "internal",
          target: waTarget,
          messageText: item.fmt.messageText,
          templateParams: item.fmt.templateParams,
          templateName: nudgeTpl,
          buttons: [
            { id: "site:issues", title: "Update Issues" },
            { id: "site:no_issues", title: "No New Issues Today" },
          ],
        },
        fetcher,
        now,
      );
      dispatches.push(buildDispatchRecord(waId, { scopeKey, scopeLabel: `09:00 AM Nudge - ${item.site.site_name}`, recipientName: m?.name ?? email, channel: "whatsapp", target: waTarget, r2Key: "", issueCount: item.site.open_count, highCount: item.site.high_count }, waRes));
    }
  }

  if (flagged.length > 0) {
    const leadership = resolveLeadershipContacts(env, members);
    const leadFmt = formatLeadershipNudgeText(flagged.map((f) => ({ site: f.site, reason: f.fmt.reason })), compliance.as_on, portalUrl);
    const leadEmailRes = await dispatchEmailMessage(env, { to: leadership.emails, subject: `[Variqo 9:00 AM Compliance] ${flagged.length} site(s) pending or incomplete`, text: leadFmt.messageText.replaceAll("*", "") }, fetcher);
    dispatches.push(buildDispatchRecord(newAutoId("BD", now), { scopeKey: "leadership_nudge", scopeLabel: "09:00 AM Leadership Compliance Alert", recipientName: "Vinay Sir / Prasoon Sir / Rohit", channel: "email", target: leadership.emails.join(", "), r2Key: "", issueCount: compliance.total_open, highCount: compliance.total_high }, leadEmailRes));
    for (const leader of leadership.waTargets) {
      const waId = newAutoId("BD", now);
      const waRes = await deliverWhatsappDirect(env, { refId: waId, siteName: "LEADERSHIP", channelKey: "leadership_nudge", recipientName: leader.name, recipientRole: "internal", target: leader.target, messageText: leadFmt.messageText, templateParams: leadFmt.templateParams, templateName: nudgeTpl, otherCeoSites: [] }, fetcher, now);
      dispatches.push(buildDispatchRecord(waId, { scopeKey: "leadership_nudge", scopeLabel: "09:00 AM Leadership Compliance Alert", recipientName: leader.name, channel: "whatsapp", target: leader.target, r2Key: "", issueCount: compliance.total_open, highCount: compliance.total_high }, waRes));
    }
  }

  const run = await persistRunAndDispatches(env.DB_ISSUES, { runId: newAutoId("AR", now), runType: "site_nudge", asOn: compliance.as_on, triggerSource, summary: { nudged_sites: flagged.map((f) => f.site.site_name), count: flagged.length }, dispatches, nowUtc: now.toISOString() });
  return { run, dispatches };
}

export async function runLeadershipDigestJob(
  env: WorkerEnv,
  triggerSource: "cron" | "manual",
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly run: AutomationRunRow; readonly dispatches: readonly PendingDispatchRecord[] }> {
  const [compliance, issuesRes, channels, members] = await Promise.all([
    computeSiteCompliance(env.DB_ISSUES, now),
    listSiteIssues(env.DB_ISSUES, null, true, now),
    fetchAllChannels(env.DB_ISSUES),
    listActiveMemberContacts(env.DB_ISSUES),
  ]);
  const readyRows = issuesRes.rows.filter((r) => r.resolved === 0 && r.client_hold === 0);
  const heldRows = issuesRes.rows.filter((r) => r.resolved === 0 && r.client_hold === 1);
  const closedRows = issuesRes.rows.filter((r) => isRecentlyClosed(r, now));
  const signedUrls = await loadSignedAttachmentMap(env, [...readyRows, ...closedRows], now);
  const pdfFilename = `Site_Issue_Sheet_Review_${compliance.as_on}.pdf`;
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel: "09:30 AM Leadership Review (Queued for 10:00 AM)", asOn: compliance.as_on, rows: readyRows, closedRows, showCeoCol: true, attachmentUrls: signedUrls });
  const r2Key = await storePdfArchive(env, `briefs/${compliance.as_on}/leadership_preview.pdf`, pdfBytes, "09:30 AM Leadership Review", compliance.as_on);
  const pdfUrl = r2Key !== "" ? await createSignedBriefUrl(env, r2Key, now) : "";
  const ceoCounts = channels.filter((c) => c.active === 1).map((c) => `${c.ceo_name}: ${filterChannelRows(readyRows, c).length}`);
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const fmt = formatLeadershipPreviewText({ asOn: compliance.as_on, compliance, readyRows, heldRows, ceoCounts, pdfUrl, portalUrl });
  const leadership = resolveLeadershipContacts(env, members);
  const briefTpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";

  const dispatches: PendingDispatchRecord[] = [];
  const emailRes = await dispatchEmailMessage(env, { to: leadership.emails, subject: `Variqo 09:30 AM Pre-Send Review (${compliance.as_on}) — ${readyRows.length} Ready for 10:00 AM`, text: fmt.messageText.replaceAll("*", ""), attachment: { filename: pdfFilename, bytes: pdfBytes, contentType: "application/pdf" } }, fetcher);
  dispatches.push(buildDispatchRecord(newAutoId("BD", now), { scopeKey: "leadership_digest", scopeLabel: "09:30 AM Leadership Pre-Send Review", recipientName: "Vinay Sir / Prasoon Sir / Rohit", channel: "email", target: leadership.emails.join(", "), r2Key, issueCount: readyRows.length, highCount: readyRows.filter((r) => r.criticality === "High").length }, emailRes));

  for (const leader of leadership.waTargets) {
    const waId = newAutoId("BD", now);
    const waRes = await deliverWhatsappDirect(env, { refId: waId, siteName: "LEADERSHIP-PREVIEW", channelKey: "leadership_digest", recipientName: leader.name, recipientRole: "internal", target: leader.target, messageText: fmt.messageText, templateParams: fmt.templateParams, templateName: briefTpl, mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename: pdfFilename, kind: "document" }, otherCeoSites: [] }, fetcher, now);
    dispatches.push(buildDispatchRecord(waId, { scopeKey: "leadership_digest", scopeLabel: "09:30 AM Leadership Pre-Send Review", recipientName: leader.name, channel: "whatsapp", target: leader.target, r2Key, issueCount: readyRows.length, highCount: readyRows.filter((r) => r.criticality === "High").length }, waRes));
  }
  dispatches.push(...(await sendBatchedProgressReviewToPartnerEd(env, compliance.as_on, now, fetcher)));

  const run = await persistRunAndDispatches(env.DB_ISSUES, { runId: newAutoId("AR", now), runType: "leadership_digest", asOn: compliance.as_on, triggerSource, summary: { updated_today: compliance.updated_today_count, total_sites: compliance.total_sites, ready_count: readyRows.length, held_count: heldRows.length }, dispatches, nowUtc: now.toISOString() });
  return { run, dispatches };
}

export async function runDailyClientBriefJob(
  env: WorkerEnv,
  triggerSource: "cron" | "manual",
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly run: AutomationRunRow; readonly dispatches: readonly PendingDispatchRecord[] }> {
  const [issuesRes, channels] = await Promise.all([listSiteIssues(env.DB_ISSUES, null, true, now), fetchAllChannels(env.DB_ISSUES)]);
  const readyRows = issuesRes.rows.filter((r) => r.resolved === 0 && r.client_hold === 0);
  const heldCount = issuesRes.rows.filter((r) => r.resolved === 0 && r.client_hold === 1).length;
  const closedRows = issuesRes.rows.filter((r) => isRecentlyClosed(r, now));
  const signedUrls = await loadSignedAttachmentMap(env, [...readyRows, ...closedRows], now);
  const gmName = (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More";
  const dispatches: PendingDispatchRecord[] = [];

  for (const ch of channels) {
    if (ch.active !== 1) continue;
    dispatches.push(...(await dispatchCeoScope(env, { channel: ch, allChannels: channels, readyRows, closedRows, signedUrls, asOn: issuesRes.as_on, gmName, triggerSource, now, fetcher })));
  }
  dispatches.push(...(await dispatchGmScope(env, { channels, readyRows, closedRows, signedUrls, asOn: issuesRes.as_on, gmName, triggerSource, now, fetcher })));
  dispatches.push(...(await dispatchApprovedProgressAt1000(env, issuesRes.as_on, now, fetcher)));

  const run = await persistRunAndDispatches(env.DB_ISSUES, {
    runId: newAutoId("AR", now),
    runType: "daily_client_brief",
    asOn: issuesRes.as_on,
    triggerSource,
    summary: { ceo_channels: channels.filter((c) => c.active === 1).length, ready_issues: readyRows.length, closed_48h: closedRows.length, held_skipped: heldCount, dispatch_count: dispatches.length },
    dispatches,
    nowUtc: now.toISOString(),
  });
  return { run, dispatches };
}

export async function getAutomationDashboard(
  db: D1Database,
  env: WorkerEnv,
  actor: TeamMember,
  now: Date,
): Promise<{
  readonly schedule: { readonly site_nudge_ist: string; readonly leadership_digest_ist: string; readonly daily_client_brief_ist: string };
  readonly whatsapp_transport: string;
  readonly email_transport: string;
  readonly gm_planning_name: string;
  readonly gm_planning_configured: boolean;
  readonly compliance: SiteComplianceSummary;
  readonly recent_runs: readonly AutomationRunRow[];
  readonly recent_dispatches: readonly DailyBriefDispatchRow[];
}> {
  if (actor.role !== "admin") throw new HttpError(403, "forbidden", "admin role required");
  const [compliance, runsRes, dispRes] = await Promise.all([
    computeSiteCompliance(db, now),
    db.prepare(automationRunsRecentSql).bind("", 20).all<AutomationRunRow>(),
    db.prepare(dailyBriefDispatchesRecentSql).bind("", 50).all<DailyBriefDispatchRow>(),
  ]);
  const dispatches = await Promise.all(
    dispRes.results.map(async (d) => (d.pdf_r2_key === "" ? d : { ...d, pdf_url: await createSignedBriefUrl(env, d.pdf_r2_key, now) })),
  );
  return {
    schedule: {
      site_nudge_ist: "09:00 IST (30 3 * * * UTC)",
      leadership_digest_ist: "09:30 IST (0 4 * * * UTC)",
      daily_client_brief_ist: "10:00 IST (30 4 * * * UTC)",
    },
    whatsapp_transport: normalizeTransport(env.WHATSAPP_TRANSPORT),
    email_transport: normalizeEmailTransport(env.EMAIL_TRANSPORT),
    gm_planning_name: (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More",
    gm_planning_configured: (env.GM_PLANNING_TARGET ?? "").trim() !== "" || (env.GM_PLANNING_EMAIL ?? "").trim() !== "",
    compliance,
    recent_runs: runsRes.results,
    recent_dispatches: dispatches,
  };
}

export async function runManualAutomationJob(
  env: WorkerEnv,
  actor: TeamMember,
  rawBody: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly run: AutomationRunRow; readonly dispatches: readonly PendingDispatchRecord[] }> {
  if (actor.role !== "admin") throw new HttpError(403, "forbidden", "admin role required");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, "bad_entry", "Invalid JSON payload");
  }
  const job = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)["job"] : "";
  if (job === "site_nudge") return runSiteNudgeJob(env, "manual", now, fetcher);
  if (job === "leadership_digest") return runLeadershipDigestJob(env, "manual", now, fetcher);
  if (job === "daily_client_brief") return runDailyClientBriefJob(env, "manual", now, fetcher);
  throw new HttpError(400, "bad_entry", "job must be site_nudge, leadership_digest, or daily_client_brief");
}

export async function handleScheduledCron(cron: string, env: WorkerEnv, now: Date, fetcher: KeyFetcher): Promise<void> {
  if (cron === CRON_SITE_NUDGE) {
    await runSiteNudgeJob(env, "cron", now, fetcher);
    return;
  }
  if (cron === CRON_LEADERSHIP_DIGEST) {
    await runLeadershipDigestJob(env, "cron", now, fetcher);
    return;
  }
  if (cron === CRON_DAILY_CLIENT_BRIEF || cron === "") {
    await runDailyClientBriefJob(env, "cron", now, fetcher);
  }
}
