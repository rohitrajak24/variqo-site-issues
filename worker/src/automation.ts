// Daily 9:00 AM / 9:45 AM / 10:30 AM IST automation engine, PDF archival, and CEO/GM dispatch.
import type { KeyFetcher, TeamMember, WorkerEnv } from "./auth";
import { computeSiteCompliance, ESCALATION_AGING_DAYS, type SiteComplianceSummary } from "./compliance";
import { dispatchEmailMessage, normalizeEmailTransport } from "./email-dispatch";
import { HttpError } from "./http";
import { createSignedBriefUrl } from "./media";
import { buildVariqoIssuesPdfBytes } from "./pdf-generator";
import { listSiteIssues, type SiteIssueRow } from "./site-issues";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import automationRunInsertSql from "./sql/automation_run_insert.sql";
import automationRunsRecentSql from "./sql/automation_runs_recent.sql";
import dailyBriefDispatchInsertSql from "./sql/daily_brief_dispatch_insert.sql";
import dailyBriefDispatchesRecentSql from "./sql/daily_brief_dispatches_recent.sql";
import { deliverWhatsappDirect, normalizeTransport } from "./whatsapp-dispatch";
import { fetchAllChannels, type WhatsappChannel } from "./whatsapp-routes";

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

interface PendingDispatchRecord {
  readonly dispatch_id: string;
  readonly scope_key: string;
  readonly scope_label: string;
  readonly recipient_name: string;
  readonly channel: "whatsapp" | "email";
  readonly target: string;
  readonly pdf_r2_key: string;
  readonly issue_count: number;
  readonly high_count: number;
  readonly delivery_status: string;
  readonly transport: string;
  readonly provider_msg_id: string;
  readonly error_detail: string;
}

const CRON_SITE_NUDGE = "30 3 * * *";
const CRON_LEADERSHIP_DIGEST = "15 4 * * *";
const CRON_DAILY_CLIENT_BRIEF = "0 5 * * *";

function newAutoId(prefix: string, now: Date): string {
  const stamp = now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15).replace("T", "");
  return `${prefix}${stamp}${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

function buildDispatchRecord(
  dispatchId: string,
  meta: {
    readonly scopeKey: string;
    readonly scopeLabel: string;
    readonly recipientName: string;
    readonly channel: "whatsapp" | "email";
    readonly target: string;
    readonly r2Key: string;
    readonly issueCount: number;
    readonly highCount: number;
  },
  outcome: { readonly status: string; readonly transport: string; readonly providerMsgId: string; readonly errorDetail: string },
): PendingDispatchRecord {
  return {
    dispatch_id: dispatchId,
    scope_key: meta.scopeKey,
    scope_label: meta.scopeLabel,
    recipient_name: meta.recipientName,
    channel: meta.channel,
    target: meta.target,
    pdf_r2_key: meta.r2Key,
    issue_count: meta.issueCount,
    high_count: meta.highCount,
    delivery_status: outcome.status,
    transport: outcome.transport,
    provider_msg_id: outcome.providerMsgId,
    error_detail: outcome.errorDetail,
  };
}

function deriveRunStatus(dispatches: readonly PendingDispatchRecord[]): "completed" | "partial" | "failed" {
  if (dispatches.length === 0) return "completed";
  const failed = dispatches.filter((d) => d.delivery_status === "failed" || d.delivery_status === "blocked_leak").length;
  if (failed === 0) return "completed";
  return failed === dispatches.length ? "failed" : "partial";
}

async function persistRunAndDispatches(
  db: D1Database,
  runId: string,
  runType: AutomationJobType,
  asOn: string,
  triggerSource: "cron" | "manual",
  summary: Record<string, unknown>,
  dispatches: readonly PendingDispatchRecord[],
  nowUtc: string,
): Promise<AutomationRunRow> {
  const status = deriveRunStatus(dispatches);
  const summaryJson = JSON.stringify(summary);
  const stmts = [
    db.prepare(automationRunInsertSql).bind(runId, runType, asOn, triggerSource, status, summaryJson, nowUtc),
    ...dispatches.map((d) =>
      db
        .prepare(dailyBriefDispatchInsertSql)
        .bind(
          d.dispatch_id,
          runId,
          asOn,
          d.scope_key,
          d.scope_label,
          d.recipient_name,
          d.channel,
          d.target,
          d.pdf_r2_key,
          d.issue_count,
          d.high_count,
          d.delivery_status,
          d.transport,
          d.provider_msg_id,
          d.error_detail,
          nowUtc,
        ),
    ),
    db.prepare(auditLogInsertSql).bind(nowUtc, `automation:${triggerSource}`, `automation_${runType}`, runId, summaryJson),
  ];
  await db.batch(stmts);
  return { run_id: runId, run_type: runType, as_on: asOn, trigger_source: triggerSource, status, summary_json: summaryJson, created_at: nowUtc };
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
  if (env.MEDIA_BUCKET === undefined) {
    return "";
  }
  await env.MEDIA_BUCKET.put(r2Key, pdfBytes, {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: { scope_label: scopeLabel, as_on: asOn },
  });
  return r2Key;
}

function formatDailyWhatsappText(
  header: string,
  rows: readonly SiteIssueRow[],
  asOn: string,
  pdfUrl: string,
  gmName: string,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const highCount = rows.filter((r) => r.criticality === "High").length;
  const aged14 = rows.filter((r) => r.aging_days >= ESCALATION_AGING_DAYS).length;
  const lines = [
    `*${header}* (${asOn})`,
    `Open: *${rows.length}* | High: *${highCount}* | 14d+ Aged: *${aged14}*`,
    `Planning GM: ${gmName}`,
  ];
  for (const r of rows.slice(0, 5)) {
    lines.push(`- ${r.site_name} [${r.criticality || "Open"}, ${r.aging_days}d]: ${r.issue}`);
  }
  if (rows.length > 5) {
    lines.push(`+ ${rows.length - 5} more item(s) in the attached Variqo PDF.`);
  }
  if (pdfUrl !== "") {
    lines.push(`Variqo PDF Brief: ${pdfUrl}`);
  }
  const templateParams = [
    header,
    `Open: ${rows.length} | High: ${highCount} | Aged 14d+: ${aged14}`,
    rows[0] !== undefined ? `${rows[0].site_name}: ${rows[0].issue}` : "All clear — 0 open issues.",
    pdfUrl || `As on ${asOn} | GM: ${gmName}`,
  ];
  return { messageText: lines.join("\n"), templateParams };
}

async function dispatchCeoScope(
  env: WorkerEnv,
  channel: WhatsappChannel,
  allChannels: readonly WhatsappChannel[],
  allRows: readonly SiteIssueRow[],
  asOn: string,
  gmName: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<PendingDispatchRecord[]> {
  const scopedRows = filterChannelRows(allRows, channel);
  const scopeLabel = `${channel.ceo_name} (${channel.allowed_sites.join(", ") || "No sites"})`;
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel, asOn, rows: scopedRows, showCeoCol: false });
  const r2Key = await storePdfArchive(env, `briefs/${asOn}/${channel.channel_key}.pdf`, pdfBytes, scopeLabel, asOn);
  const pdfUrl = r2Key !== "" ? await createSignedBriefUrl(env, r2Key, now) : "";
  const highCount = scopedRows.filter((r) => r.criticality === "High").length;
  const msg = formatDailyWhatsappText(`VARIQO 10:30 AM BRIEF - ${channel.ceo_name}`, scopedRows, asOn, pdfUrl, gmName);

  const waId = newAutoId("BD", now);
  const waRes = await deliverWhatsappDirect(
    env,
    {
      refId: waId,
      siteName: channel.allowed_sites[0] ?? channel.channel_key,
      channelKey: channel.channel_key,
      recipientName: channel.ceo_name,
      recipientRole: "ceo",
      target: channel.ceo_target,
      messageText: msg.messageText,
      templateParams: msg.templateParams,
      otherCeoSites: otherChannelSites(allChannels, channel.channel_key),
    },
    fetcher,
    now,
  );
  const emailId = newAutoId("BD", now);
  const emailRes = await dispatchEmailMessage(
    env,
    {
      to: channel.ceo_email !== "" ? [channel.ceo_email] : [],
      subject: `Variqo Daily Site Escalation Brief (${asOn}) - ${channel.ceo_name}`,
      text: msg.messageText.replaceAll("*", ""),
      attachment: { filename: `Variqo_Escalation_Brief_${channel.channel_key}_${asOn}.pdf`, bytes: pdfBytes },
    },
    fetcher,
  );
  const base = { scopeKey: channel.channel_key, scopeLabel, recipientName: channel.ceo_name, r2Key, issueCount: scopedRows.length, highCount };
  return [
    buildDispatchRecord(waId, { ...base, channel: "whatsapp", target: channel.ceo_target }, waRes),
    buildDispatchRecord(emailId, { ...base, channel: "email", target: channel.ceo_email }, emailRes),
  ];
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
  channels: readonly WhatsappChannel[],
  allRows: readonly SiteIssueRow[],
  asOn: string,
  gmName: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<PendingDispatchRecord[]> {
  const scopeLabel = `All Sites - ${gmName}`;
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel, asOn, rows: allRows, showCeoCol: true });
  const r2Key = await storePdfArchive(env, `briefs/${asOn}/gm_planning.pdf`, pdfBytes, scopeLabel, asOn);
  const pdfUrl = r2Key !== "" ? await createSignedBriefUrl(env, r2Key, now) : "";
  const highCount = allRows.filter((r) => r.criticality === "High").length;
  const msg = formatDailyWhatsappText(`VARIQO 10:30 AM ALL-SITES BRIEF - ${gmName}`, allRows, asOn, pdfUrl, gmName);

  const records: PendingDispatchRecord[] = [];
  for (const gmTarget of collectGmWhatsappTargets(env, channels)) {
    const waId = newAutoId("BD", now);
    const waRes = await deliverWhatsappDirect(
      env,
      {
        refId: waId,
        siteName: "ALL-SITES",
        channelKey: "gm_planning",
        recipientName: gmTarget.name,
        recipientRole: "cc",
        target: gmTarget.target,
        messageText: msg.messageText,
        templateParams: msg.templateParams,
        otherCeoSites: [],
      },
      fetcher,
      now,
    );
    records.push(
      buildDispatchRecord(
        waId,
        { scopeKey: "gm_planning", scopeLabel, recipientName: gmTarget.name, channel: "whatsapp", target: gmTarget.target, r2Key, issueCount: allRows.length, highCount },
        waRes,
      ),
    );
  }
  const gmEmail = (env.GM_PLANNING_EMAIL ?? "").trim();
  const emailRes = await dispatchEmailMessage(
    env,
    {
      to: gmEmail !== "" ? [gmEmail] : [],
      subject: `Variqo All-Sites Daily Escalation Brief (${asOn}) - ${gmName}`,
      text: msg.messageText.replaceAll("*", ""),
      attachment: { filename: `Variqo_All_Sites_Brief_${asOn}.pdf`, bytes: pdfBytes },
    },
    fetcher,
  );
  records.push(
    buildDispatchRecord(
      newAutoId("BD", now),
      { scopeKey: "gm_planning", scopeLabel, recipientName: gmName, channel: "email", target: gmEmail, r2Key, issueCount: allRows.length, highCount },
      emailRes,
    ),
  );
  return records;
}

export async function runSiteNudgeJob(
  env: WorkerEnv,
  triggerSource: "cron" | "manual",
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly run: AutomationRunRow; readonly dispatches: readonly PendingDispatchRecord[] }> {
  const compliance = await computeSiteCompliance(env.DB_ISSUES, now);
  const needsNudge = compliance.sites.filter((s) => s.open_count > 0 && (!s.updated_today || s.stale_count > 0));
  const baseUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const dispatches: PendingDispatchRecord[] = [];

  for (const site of needsNudge) {
    const id = newAutoId("BD", now);
    const text = [
      `Variqo 9:00 AM Update Reminder — ${site.site_name} (${compliance.as_on})`,
      `Open issues: ${site.open_count} | High: ${site.high_count} | Stale (>=3d): ${site.stale_count}`,
      `Please review and update before the 10:30 AM IST Client Brief: ${baseUrl}/`,
    ].join("\n");
    const res = await dispatchEmailMessage(
      env,
      {
        to: site.site_team_emails,
        subject: `[Variqo Reminder] Update ${site.site_name} issues before 10:30 AM Client Brief`,
        text,
      },
      fetcher,
    );
    dispatches.push({
      dispatch_id: id,
      scope_key: `site_${site.site_name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "_")}`,
      scope_label: `9:00 AM Nudge - ${site.site_name}`,
      recipient_name: `${site.site_name} Site Team`,
      channel: "email",
      target: site.site_team_emails.join(", "),
      pdf_r2_key: "",
      issue_count: site.open_count,
      high_count: site.high_count,
      delivery_status: res.status,
      transport: res.transport,
      provider_msg_id: res.providerMsgId,
      error_detail: res.errorDetail,
    });
  }

  const runId = newAutoId("AR", now);
  const run = await persistRunAndDispatches(
    env.DB_ISSUES,
    runId,
    "site_nudge",
    compliance.as_on,
    triggerSource,
    { nudged_sites: needsNudge.map((s) => s.site_name), count: needsNudge.length },
    dispatches,
    now.toISOString(),
  );
  return { run, dispatches };
}

export async function runLeadershipDigestJob(
  env: WorkerEnv,
  triggerSource: "cron" | "manual",
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly run: AutomationRunRow; readonly dispatches: readonly PendingDispatchRecord[] }> {
  const compliance = await computeSiteCompliance(env.DB_ISSUES, now);
  const recipients = (env.LEADERSHIP_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.includes("@"));
  const pendingNames = compliance.sites.filter((s) => s.open_count > 0 && !s.updated_today).map((s) => s.site_name);
  const baseUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const text = [
    `Variqo 9:45 AM Leadership Visibility Digest (${compliance.as_on})`,
    `Sites updated today: ${compliance.updated_today_count}/${compliance.total_sites}`,
    `Total Open: ${compliance.total_open} | High: ${compliance.total_high} | Aged 14d+: ${compliance.total_aged_14} | Stale (>=3d): ${compliance.total_stale}`,
    `Sites pending update today: ${pendingNames.join(", ") || "None"}`,
    `10:30 AM Client Briefs auto-deliver on schedule. Live view: ${baseUrl}/`,
  ].join("\n");

  const res = await dispatchEmailMessage(
    env,
    { to: recipients, subject: `Variqo 9:45 AM Leadership Visibility (${compliance.as_on})`, text },
    fetcher,
  );
  const dispatch: PendingDispatchRecord = {
    dispatch_id: newAutoId("BD", now),
    scope_key: "leadership_digest",
    scope_label: "9:45 AM Partner / ED / Projects Visibility",
    recipient_name: "Variqo Leadership",
    channel: "email",
    target: recipients.join(", "),
    pdf_r2_key: "",
    issue_count: compliance.total_open,
    high_count: compliance.total_high,
    delivery_status: res.status,
    transport: res.transport,
    provider_msg_id: res.providerMsgId,
    error_detail: res.errorDetail,
  };
  const run = await persistRunAndDispatches(
    env.DB_ISSUES,
    newAutoId("AR", now),
    "leadership_digest",
    compliance.as_on,
    triggerSource,
    {
      updated_today: compliance.updated_today_count,
      total_sites: compliance.total_sites,
      pending_sites: pendingNames,
      total_open: compliance.total_open,
      total_high: compliance.total_high,
    },
    [dispatch],
    now.toISOString(),
  );
  return { run, dispatches: [dispatch] };
}

export async function runDailyClientBriefJob(
  env: WorkerEnv,
  triggerSource: "cron" | "manual",
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly run: AutomationRunRow; readonly dispatches: readonly PendingDispatchRecord[] }> {
  const [issuesRes, channels] = await Promise.all([listSiteIssues(env.DB_ISSUES, null, false, now), fetchAllChannels(env.DB_ISSUES)]);
  const gmName = (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More";
  const dispatches: PendingDispatchRecord[] = [];

  for (const ch of channels) {
    if (ch.active !== 1) continue;
    dispatches.push(...(await dispatchCeoScope(env, ch, channels, issuesRes.rows, issuesRes.as_on, gmName, now, fetcher)));
  }
  dispatches.push(...(await dispatchGmScope(env, channels, issuesRes.rows, issuesRes.as_on, gmName, now, fetcher)));

  const run = await persistRunAndDispatches(
    env.DB_ISSUES,
    newAutoId("AR", now),
    "daily_client_brief",
    issuesRes.as_on,
    triggerSource,
    {
      ceo_channels: channels.filter((c) => c.active === 1).length,
      open_issues: issuesRes.rows.length,
      dispatch_count: dispatches.length,
    },
    dispatches,
    now.toISOString(),
  );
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
  if (actor.role !== "admin") {
    throw new HttpError(403, "forbidden", "admin role required");
  }
  const [compliance, runsRes, dispRes] = await Promise.all([
    computeSiteCompliance(db, now),
    db.prepare(automationRunsRecentSql).bind("", 20).all<AutomationRunRow>(),
    db.prepare(dailyBriefDispatchesRecentSql).bind("", 50).all<DailyBriefDispatchRow>(),
  ]);
  const dispatches = await Promise.all(
    dispRes.results.map(async (d) =>
      d.pdf_r2_key === "" ? d : { ...d, pdf_url: await createSignedBriefUrl(env, d.pdf_r2_key, now) },
    ),
  );
  return {
    schedule: {
      site_nudge_ist: "09:00 IST (30 3 * * * UTC)",
      leadership_digest_ist: "09:45 IST (15 4 * * * UTC)",
      daily_client_brief_ist: "10:30 IST (0 5 * * * UTC)",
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
  if (actor.role !== "admin") {
    throw new HttpError(403, "forbidden", "admin role required");
  }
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
