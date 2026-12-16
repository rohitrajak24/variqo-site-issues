// Daily 09:00 AM / 09:30 AM / 10:00 AM IST automation engine, native PDF/attachment delivery & dashboard.
import { isFinalApprover, resolvePartnerEdReviewers } from "./approval-gate";
import { hasAllSiteReadScope, type KeyFetcher, type TeamMember, type WorkerEnv } from "./auth";
import {
  buildDispatchRecord,
  loadSignedAttachmentMap,
  newAutoId,
  resolveLeadershipContacts,
  type LoadedAttachment,
  type PendingDispatchRecord,
} from "./automation-helpers";
import {
  appendCronIssueAdminCopies,
  collectDistinctSites,
  dispatchLeadershipSiteReviewPdfs,
  dispatchSingleCeoSite,
  dispatchSingleGmSite,
  mergeEmailAttachments,
} from "./automation-site-pdfs";
import {
  formatLeadershipNudgeText,
  formatLeadershipPreviewText,
  formatSiteNudgeText,
} from "./brief-formatter";
import { computeSiteCompliance, type SiteComplianceSummary } from "./compliance";
import { istToday, istYesterday } from "./dates";
import { dispatchEmailMessage, normalizeEmailTransport, type EmailSendRequest } from "./email-dispatch";
import { HttpError } from "./http";
import { createSignedBriefUrl } from "./media";
import { listActiveMemberContacts } from "./members";
import { dispatchApprovedProgressAt1000, sendBatchedProgressReviewToPartnerEd } from "./progress-workflow-dispatch";
import { listSiteIssues, type SiteIssueRow } from "./site-issues";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import automationRunInsertSql from "./sql/automation_run_insert.sql";
import automationRunsRecentSql from "./sql/automation_runs_recent.sql";
import dailyBriefDispatchInsertSql from "./sql/daily_brief_dispatch_insert.sql";
import dailyBriefDispatchesRecentSql from "./sql/daily_brief_dispatches_recent.sql";
import progressListCurrentSql from "./sql/progress_list_current.sql";
import siteIssueApprovalMarkSentSql from "./sql/site_issue_approval_mark_sent.sql";
import siteIssueApprovalsByDateSql from "./sql/site_issue_approvals_by_date.sql";
import { normalizeTransport } from "./whatsapp-dispatch";
import { sendSmartInteractiveOrTemplate } from "./whatsapp-interactive-ui";
import { fetchAllChannels, type WhatsappChannel } from "./whatsapp-routes";
import { sendSmartWhatsapp } from "./whatsapp-session";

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

export function isRecentlyClosed(row: SiteIssueRow, now: Date): boolean {
  if (row.resolved !== 1 || row.client_hold !== 0) return false;
  const ts = Date.parse(row.entered_utc);
  return Number.isFinite(ts) && now.getTime() - ts <= CLOSED_LOOKBACK_MS;
}

function deriveRunStatus(dispatches: readonly PendingDispatchRecord[]): "completed" | "partial" | "failed" {
  if (dispatches.length === 0) return "completed";
  const failed = dispatches.filter((d) => d.delivery_status === "failed" || d.delivery_status === "blocked_leak").length;
  if (failed === 0) return "completed";
  return failed === dispatches.length ? "failed" : "partial";
}

export async function persistRunAndDispatches(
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

async function maybeRecordEmailDispatch(opts: {
  readonly env: WorkerEnv;
  readonly req: EmailSendRequest;
  readonly meta: { readonly scopeKey: string; readonly scopeLabel: string; readonly recipientName: string; readonly target: string; readonly r2Key: string; readonly issueCount: number; readonly highCount: number };
  readonly now: Date;
  readonly fetcher: KeyFetcher;
  readonly records: PendingDispatchRecord[];
}): Promise<void> {
  if (normalizeEmailTransport(opts.env.EMAIL_TRANSPORT) === "off") return;
  const emailRes = await dispatchEmailMessage(opts.env, opts.req, opts.fetcher);
  opts.records.push(buildDispatchRecord(newAutoId("BD", opts.now), { ...opts.meta, channel: "email" }, emailRes));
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

function hasWaSent(records: readonly PendingDispatchRecord[]): boolean {
  return records.some((r) => r.channel === "whatsapp" && (r.delivery_status === "sent" || r.delivery_status === "queued"));
}

async function dispatchCeoScope(
  env: WorkerEnv,
  ctx: {
    readonly channel: WhatsappChannel;
    readonly allChannels: readonly WhatsappChannel[];
    readonly readyRows: readonly SiteIssueRow[];
    readonly closedRows: readonly SiteIssueRow[];
    readonly signedUrls: ReadonlyMap<string, string>;
    readonly approvedSites: ReadonlySet<string>;
    readonly sentSites: Set<string>;
    readonly asOn: string;
    readonly gmName: string;
    readonly triggerSource: "cron" | "manual";
    readonly now: Date;
    readonly fetcher: KeyFetcher;
  },
): Promise<PendingDispatchRecord[]> {
  const { channel, allChannels, readyRows, closedRows, signedUrls, approvedSites, sentSites, asOn, gmName, triggerSource, now, fetcher } = ctx;
  const otherSites = otherChannelSites(allChannels, channel.channel_key);
  const records: PendingDispatchRecord[] = [];
  const emailPdfs: Array<{ readonly filename: string; readonly bytes: Uint8Array }> = [];
  const emailLoaded: LoadedAttachment[] = [];
  for (const site of channel.allowed_sites) {
    if (!approvedSites.has(site.trim().toLowerCase())) continue;
    const res = await dispatchSingleCeoSite({ env, site, channel, otherSites, readyRows, closedRows, signedUrls, asOn, gmName, triggerSource, now, fetcher });
    records.push(...res.records);
    if (hasWaSent(res.records)) sentSites.add(site.trim());
    if (res.pdf !== undefined) emailPdfs.push(res.pdf);
    emailLoaded.push(...res.loaded);
  }
  if (emailPdfs.length === 0) return records;
  const sitesLabel = channel.allowed_sites.join(", ") || "Assigned Sites";
  const allScoped = filterChannelRows(readyRows, channel);
  await maybeRecordEmailDispatch({
    env,
    req: { to: channel.ceo_email !== "" ? [channel.ceo_email] : [], subject: `Site Issue Sheets (${asOn}) - ${sitesLabel}`, text: `Attached are today's separate site-wise PDFs for ${sitesLabel}.`, attachments: mergeEmailAttachments(emailPdfs, emailLoaded) },
    meta: { scopeKey: channel.channel_key, scopeLabel: sitesLabel, recipientName: channel.ceo_name, target: channel.ceo_email, r2Key: "", issueCount: allScoped.length, highCount: allScoped.filter((r) => r.criticality === "High").length },
    now,
    fetcher,
    records,
  });
  return records;
}

export function collectGmWhatsappTargets(env: WorkerEnv, channels: readonly WhatsappChannel[]): Array<{ name: string; target: string }> {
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
    readonly approvedSites: ReadonlySet<string>;
    readonly sentSites: Set<string>;
    readonly asOn: string;
    readonly gmName: string;
    readonly triggerSource: "cron" | "manual";
    readonly now: Date;
    readonly fetcher: KeyFetcher;
  },
): Promise<PendingDispatchRecord[]> {
  const { channels, readyRows, closedRows, signedUrls, approvedSites, sentSites, asOn, gmName, triggerSource, now, fetcher } = ctx;
  const gmTargets = collectGmWhatsappTargets(env, channels);
  const allSites = collectDistinctSites(channels, readyRows, closedRows).filter((s) => approvedSites.has(s.trim().toLowerCase()));
  const records: PendingDispatchRecord[] = [];
  const emailPdfs: Array<{ readonly filename: string; readonly bytes: Uint8Array }> = [];
  const emailLoaded: LoadedAttachment[] = [];
  for (const site of allSites) {
    const res = await dispatchSingleGmSite({ env, site, gmTargets, readyRows, closedRows, signedUrls, asOn, gmName, triggerSource, now, fetcher });
    records.push(...res.records);
    if (hasWaSent(res.records)) sentSites.add(site.trim());
    if (res.pdf !== undefined) emailPdfs.push(res.pdf);
    emailLoaded.push(...res.loaded);
  }
  if (emailPdfs.length === 0) return records;
  const gmEmail = (env.GM_PLANNING_EMAIL ?? "").trim();
  await maybeRecordEmailDispatch({
    env,
    req: { to: gmEmail !== "" ? [gmEmail] : [], subject: `Site Issue Sheets (${asOn}) - Site-Wise`, text: `Attached are today's separate site-wise PDFs (${emailPdfs.length} sites).`, attachments: mergeEmailAttachments(emailPdfs, emailLoaded) },
    meta: { scopeKey: "gm_planning", scopeLabel: "Site-Wise", recipientName: gmName, target: gmEmail, r2Key: "", issueCount: readyRows.length, highCount: readyRows.filter((r) => r.criticality === "High").length },
    now,
    fetcher,
    records,
  });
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

async function nudgeSingleFlaggedSite(opts: {
  readonly env: WorkerEnv;
  readonly item: { readonly site: SiteComplianceSummary["sites"][number]; readonly fmt: ReturnType<typeof formatSiteNudgeText> };
  readonly memberByEmail: ReadonlyMap<string, import("./members").MemberRow>;
  readonly nudgeTpl: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
  readonly dispatches: PendingDispatchRecord[];
}): Promise<void> {
  const { env, item, memberByEmail, nudgeTpl, now, fetcher, dispatches } = opts;
  const scopeKey = `site_${item.site.site_name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "_")}`;
  await maybeRecordEmailDispatch({
    env,
    req: { to: item.site.site_team_emails, subject: `[Variqo 9:00 AM Reminder] Update ${item.site.site_name}`, text: item.fmt.messageText.replaceAll("*", "") },
    meta: { scopeKey, scopeLabel: `09:00 AM Nudge - ${item.site.site_name}`, recipientName: `${item.site.site_name} Site Team`, target: item.site.site_team_emails.join(", "), r2Key: "", issueCount: item.site.open_count, highCount: item.site.high_count },
    now,
    fetcher,
    records: dispatches,
  });
  for (const email of item.site.site_team_emails) {
    const m = memberByEmail.get(email.toLowerCase());
    if (m === undefined || m.whatsapp_phone === "" || hasAllSiteReadScope(m.role)) continue;
    const waId = newAutoId("BD", now);
    const waRes = await sendSmartInteractiveOrTemplate(
      env,
      {
        refId: waId,
        siteName: item.site.site_name,
        channelKey: scopeKey,
        recipientName: m.name,
        recipientRole: "internal",
        target: m.whatsapp_phone,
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
    dispatches.push(buildDispatchRecord(waId, { scopeKey, scopeLabel: `09:00 AM Nudge - ${item.site.site_name}`, recipientName: m.name, channel: "whatsapp", target: m.whatsapp_phone, r2Key: "", issueCount: item.site.open_count, highCount: item.site.high_count }, waRes));
  }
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
    await nudgeSingleFlaggedSite({ env, item, memberByEmail, nudgeTpl, now, fetcher, dispatches });
  }

  if (flagged.length > 0) {
    const leadership = resolveLeadershipContacts(env, members);
    const leadFmt = formatLeadershipNudgeText(flagged.map((f) => ({ site: f.site, reason: f.fmt.reason })), compliance.as_on, portalUrl);
    await maybeRecordEmailDispatch({
      env,
      req: { to: leadership.emails, subject: `[Variqo 9:00 AM Compliance] ${flagged.length} site(s) pending or incomplete`, text: leadFmt.messageText.replaceAll("*", "") },
      meta: { scopeKey: "leadership_nudge", scopeLabel: "09:00 AM Leadership Compliance Alert", recipientName: "Vinay Sir / Prasoon Sir / Prince Sir / Rohit", target: leadership.emails.join(", "), r2Key: "", issueCount: compliance.total_open, highCount: compliance.total_high },
      now,
      fetcher,
      records: dispatches,
    });
    for (const leader of leadership.waTargets) {
      const waId = newAutoId("BD", now);
      const waRes = await sendSmartWhatsapp(env, { refId: waId, siteName: "LEADERSHIP", channelKey: "leadership_nudge", recipientName: leader.name, recipientRole: "internal", target: leader.target, messageText: leadFmt.messageText, templateParams: leadFmt.templateParams, templateName: nudgeTpl, otherCeoSites: [] }, fetcher, now);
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
  const reviewSites = collectDistinctSites(channels, readyRows, heldRows, closedRows);
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const leadership = resolveLeadershipContacts(env, members);
  const { approved: approvedMap, alreadySent: sentMap } = await loadApprovedUnsentIssueSites(env.DB_ISSUES, compliance.as_on);
  const skipWaReviewSites = new Set([...approvedMap.keys(), ...sentMap]);
  const reviewRes = await dispatchLeadershipSiteReviewPdfs({
    env,
    sites: reviewSites,
    readyRows,
    heldRows,
    closedRows,
    signedUrls,
    asOn: compliance.as_on,
    portalUrl,
    waTargets: leadership.waTargets,
    approverPhones: new Set(resolvePartnerEdReviewers(members).map((r) => r.phone).filter((p) => p !== "")),
    approvedSites: skipWaReviewSites,
    now,
    fetcher,
  });
  const ceoCounts = channels.filter((c) => c.active === 1).map((c) => `${c.ceo_name}: ${filterChannelRows(readyRows, c).length}`);
  const fmt = formatLeadershipPreviewText({ asOn: compliance.as_on, compliance, readyRows, heldRows, ceoCounts, pdfUrl: "", portalUrl });
  const dispatches: PendingDispatchRecord[] = [...reviewRes.records];
  await maybeRecordEmailDispatch({
    env,
    req: {
      to: leadership.emails,
      subject: `Variqo 09:30 AM Pre-Send Review (${compliance.as_on}) — ${readyRows.length} Ready for 10:00 AM`,
      text: fmt.messageText.replaceAll("*", ""),
      ...(reviewRes.emailPdfs.length > 0 ? { attachments: reviewRes.emailPdfs } : {}),
    },
    meta: { scopeKey: "leadership_digest", scopeLabel: "09:30 AM Leadership Pre-Send Review", recipientName: "Vinay Sir / Prasoon Sir / Prince Sir / Rohit", target: leadership.emails.join(", "), r2Key: reviewRes.firstR2Key, issueCount: readyRows.length, highCount: readyRows.filter((r) => r.criticality === "High").length },
    now,
    fetcher,
    records: dispatches,
  });
  dispatches.push(...(await sendBatchedProgressReviewToPartnerEd(env, compliance.as_on, now, fetcher)));

  const run = await persistRunAndDispatches(env.DB_ISSUES, { runId: newAutoId("AR", now), runType: "leadership_digest", asOn: compliance.as_on, triggerSource, summary: { updated_today: compliance.updated_today_count, total_sites: compliance.total_sites, ready_count: readyRows.length, held_count: heldRows.length }, dispatches, nowUtc: now.toISOString() });
  return { run, dispatches };
}

interface SiteApprovalBriefRow {
  readonly site_name: string;
  readonly status: string;
  readonly approved_by: string;
  readonly approved_by_name: string;
  readonly last_sent_utc: string;
}

async function loadApprovedUnsentIssueSites(
  db: D1Database,
  asOn: string,
): Promise<{ readonly approved: ReadonlyMap<string, string>; readonly alreadySent: ReadonlySet<string> }> {
  const res = await db.prepare(siteIssueApprovalsByDateSql).bind(asOn).all<SiteApprovalBriefRow>();
  const approved = new Map<string, string>();
  const alreadySent = new Set<string>();
  for (const row of res.results) {
    if (row.status !== "approved" || !isFinalApprover({ email: row.approved_by })) continue;
    const key = row.site_name.trim().toLowerCase();
    if (key === "") continue;
    if ((row.last_sent_utc ?? "").trim() !== "") alreadySent.add(key);
    else approved.set(key, (row.approved_by_name ?? "").trim() || row.approved_by);
  }
  return { approved, alreadySent };
}

export async function runDailyClientBriefJob(
  env: WorkerEnv,
  triggerSource: "cron" | "manual",
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly run: AutomationRunRow; readonly dispatches: readonly PendingDispatchRecord[] }> {
  const [issuesRes, channels, members] = await Promise.all([
    listSiteIssues(env.DB_ISSUES, null, true, now),
    fetchAllChannels(env.DB_ISSUES),
    listActiveMemberContacts(env.DB_ISSUES),
  ]);
  const { approved: approvedBySite, alreadySent: alreadySentIssueSites } = await loadApprovedUnsentIssueSites(env.DB_ISSUES, issuesRes.as_on);
  const approvedIssueSites = new Set(approvedBySite.keys());
  const readyRows = issuesRes.rows.filter((r) => r.resolved === 0 && r.client_hold === 0);
  const heldCount = issuesRes.rows.filter((r) => r.resolved === 0 && r.client_hold === 1).length;
  const closedRows = issuesRes.rows.filter((r) => isRecentlyClosed(r, now));
  const signedUrls = await loadSignedAttachmentMap(env, [...readyRows, ...closedRows], now);
  const gmName = (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More";
  const dispatches: PendingDispatchRecord[] = [];
  const sentIssueSites = new Set<string>();

  for (const ch of channels) {
    if (ch.active !== 1) continue;
    dispatches.push(...(await dispatchCeoScope(env, { channel: ch, allChannels: channels, readyRows, closedRows, signedUrls, approvedSites: approvedIssueSites, sentSites: sentIssueSites, asOn: issuesRes.as_on, gmName, triggerSource, now, fetcher })));
  }
  dispatches.push(...(await dispatchGmScope(env, { channels, readyRows, closedRows, signedUrls, approvedSites: approvedIssueSites, sentSites: sentIssueSites, asOn: issuesRes.as_on, gmName, triggerSource, now, fetcher })));
  if (sentIssueSites.size > 0 && normalizeTransport(env.WHATSAPP_TRANSPORT) !== "off") {
    const sentBy = triggerSource === "cron" ? "10:00 AM cron" : "manual brief";
    const nowUtc = now.toISOString();
    await env.DB_ISSUES.batch([...sentIssueSites].map((site) => env.DB_ISSUES.prepare(siteIssueApprovalMarkSentSql).bind(nowUtc, sentBy, site, issuesRes.as_on)));
    const excludePhones = dispatches.filter((d) => d.channel === "whatsapp" && d.target !== "").map((d) => d.target);
    dispatches.push(...(await appendCronIssueAdminCopies({ env, members, sentSites: sentIssueSites, approvedBySite, readyRows, closedRows, signedUrls, excludePhones, asOn: issuesRes.as_on, now, fetcher })));
  }
  dispatches.push(...(await dispatchApprovedProgressAt1000(env, issuesRes.as_on, now, fetcher)));

  const run = await persistRunAndDispatches(env.DB_ISSUES, {
    runId: newAutoId("AR", now),
    runType: "daily_client_brief",
    asOn: issuesRes.as_on,
    triggerSource,
    summary: {
      ceo_channels: channels.filter((c) => c.active === 1).length,
      approved_unsent_sites: approvedIssueSites.size,
      already_sent_skipped: alreadySentIssueSites.size,
      ready_issues: readyRows.length,
      closed_48h: closedRows.length,
      held_skipped: heldCount,
      dispatch_count: dispatches.length,
    },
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
  if (!hasAllSiteReadScope(actor.role)) throw new HttpError(403, "forbidden", "admin or manager role required");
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
