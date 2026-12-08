// Batched Partner/ED 10:00 AM progress review, site feedback fan-out & 11:11 AM approved CEO/GM dispatch.
import type { KeyFetcher, WorkerEnv } from "./auth";
import { buildDispatchRecord, newAutoId, type PendingDispatchRecord } from "./automation-helpers";
import { HttpError } from "./http";
import { listActiveMemberContacts, type MemberRow } from "./members";
import { formatShortDate } from "./pdf-card-draw";
import { calcProgressPct, formatCompactNum } from "./progress-card-svg";
import { buildProgressPdfBytes } from "./progress-pdf-generator";
import { toOutReport, type ProgressApprovalStatus, type ProgressReportOut, type RawProgressRow } from "./site-progress";
import progressListByStatusSql from "./sql/progress_list_by_status.sql";
import progressMarkDispatchedSql from "./sql/progress_mark_dispatched.sql";
import progressReviewMsgInsertSql from "./sql/progress_review_msg_insert.sql";
import { deliverWhatsappDirect, normalizeTransport, sanitizeParam } from "./whatsapp-dispatch";
import { fetchAllChannels, type WhatsappChannel } from "./whatsapp-routes";
import { normalizePhoneE164, sendSmartWhatsapp } from "./whatsapp-session";

export interface PartnerEdReviewer {
  readonly email: string;
  readonly name: string;
  readonly label: string;
  readonly phone: string;
}

export function resolvePartnerEdReviewers(members: readonly MemberRow[]): PartnerEdReviewer[] {
  const out: PartnerEdReviewer[] = [];
  for (const m of members) {
    if (m.role !== "admin") continue;
    const em = m.email.trim().toLowerCase();
    const nm = m.name.trim().toLowerCase();
    const phone = normalizePhoneE164(m.whatsapp_phone);
    if (em === "partner@variqo.in" || nm === "partner" || nm === "partner sir") {
      out.push({ email: m.email, name: m.name, label: m.name.trim() || "Partner", phone });
    } else if (em === "ed@variqo.in" || nm === "ed" || nm === "ed sir") {
      out.push({ email: m.email, name: m.name, label: m.name.trim() || "ED", phone });
    }
  }
  return out;
}

export async function listProgressReportsByStatus(
  db: D1Database,
  env: WorkerEnv,
  status: ProgressApprovalStatus,
): Promise<ProgressReportOut[]> {
  const res = await db.prepare(progressListByStatusSql).bind(status).all<RawProgressRow>();
  return res.results.map((r) => toOutReport(r, env));
}

function summarizeReportLine(r: ProgressReportOut, includeApprover: boolean): string {
  const pct = calcProgressPct(r.achieved_till_date_cr, r.plan_month_cr);
  const byTag = includeApprover && r.reviewed_by ? ` _(Approved by ${r.reviewed_by})_` : "";
  return `• *${r.site_name}* (${formatShortDate(r.report_date)}): *${pct}%* · ₹${formatCompactNum(r.achieved_till_date_cr)}/${formatCompactNum(r.plan_month_cr)} Cr · Today +₹${formatCompactNum(r.achieved_day_cr)} Cr${byTag}`;
}

export async function notifySiteTeamOfProgressFeedback(
  env: WorkerEnv,
  report: ProgressReportOut,
  reviewerLabel: string,
  decision: "held" | "rejected",
  feedback: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<number> {
  const members = await listActiveMemberContacts(env.DB_ISSUES);
  const siteLower = report.site_name.trim().toLowerCase();
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const nudgeTpl = (env.META_WHATSAPP_NUDGE_TEMPLATE_NAME ?? "variqo_site_nudge_v1").trim() || "variqo_site_nudge_v1";
  const verb = decision === "rejected" ? "REJECTED" : "HELD";
  const reasonText = feedback.trim() || "Please review and update today's progress figures.";
  const msgText = [
    `*VARIQO DAILY PROGRESS ${verb} BY ${reviewerLabel.toUpperCase()}*`,
    `*Site:* ${report.site_name} (${report.report_date})`,
    `*Feedback:* ${reasonText}`,
    `Please update on your phone and re-save: ${portalUrl}/`,
  ].join("\n");
  const tplParams = [
    sanitizeParam(`${report.site_name} (${report.report_date})`, 100),
    sanitizeParam(`${verb} by ${reviewerLabel}: ${reasonText}`, 200),
    sanitizeParam(`Update & re-save: ${portalUrl}/`, 200),
  ];

  let notified = 0;
  for (const m of members) {
    if (m.role === "admin" || m.whatsapp_phone === "") continue;
    if (!m.allowed_sites.some((s) => s.trim().toLowerCase() === siteLower)) continue;
    const res = await sendSmartWhatsapp(
      env,
      {
        refId: newAutoId("PF", now),
        siteName: report.site_name,
        channelKey: "progress_feedback",
        recipientName: m.name,
        recipientRole: "internal",
        target: m.whatsapp_phone,
        messageText: msgText,
        templateParams: tplParams,
        templateName: nudgeTpl,
      },
      fetcher,
      now,
    );
    if (res.status === "sent" || res.status === "queued") notified += 1;
  }
  return notified;
}

export async function notifyOtherReviewers(
  env: WorkerEnv,
  reviewers: readonly PartnerEdReviewer[],
  actorPhone: string,
  siteName: string,
  messageText: string,
  summaryParam: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<void> {
  const actorNorm = normalizePhoneE164(actorPhone);
  const nudgeTpl = (env.META_WHATSAPP_NUDGE_TEMPLATE_NAME ?? "variqo_site_nudge_v1").trim() || "variqo_site_nudge_v1";
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  for (const r of reviewers) {
    if (r.phone === "" || r.phone === actorNorm) continue;
    await sendSmartWhatsapp(
      env,
      {
        refId: newAutoId("PRN", now),
        siteName,
        channelKey: "progress_review_sync",
        recipientName: r.name,
        recipientRole: "internal",
        target: r.phone,
        messageText,
        templateParams: [sanitizeParam(siteName, 100), sanitizeParam(summaryParam, 200), sanitizeParam(portalUrl, 200)],
        templateName: nudgeTpl,
      },
      fetcher,
      now,
    );
  }
}

export async function notifyPartnerEdOfProgressResubmission(
  env: WorkerEnv,
  report: ProgressReportOut,
  actorName: string,
  prevStatus: ProgressApprovalStatus,
  now: Date,
  fetcher: KeyFetcher,
): Promise<void> {
  const members = await listActiveMemberContacts(env.DB_ISSUES);
  const reviewers = resolvePartnerEdReviewers(members);
  const nudgeTpl = (env.META_WHATSAPP_NUDGE_TEMPLATE_NAME ?? "variqo_site_nudge_v1").trim() || "variqo_site_nudge_v1";
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const pct = calcProgressPct(report.achieved_till_date_cr, report.plan_month_cr);
  const msg = [
    `*${report.site_name} PROGRESS UPDATED AFTER ${prevStatus.toUpperCase()}* (${report.report_date})`,
    `Updated by ${actorName}: *${pct}%* (₹${formatCompactNum(report.achieved_till_date_cr)}/${formatCompactNum(report.plan_month_cr)} Cr · Today +₹${formatCompactNum(report.achieved_day_cr)} Cr)`,
    `Reply *Approve ${report.site_name}* to queue for next 11:11 AM CEO send, or *Hold ${report.site_name} <reason>*.`,
  ].join("\n");
  for (const r of reviewers) {
    if (r.phone === "") continue;
    await sendSmartWhatsapp(
      env,
      {
        refId: newAutoId("PRU", now),
        siteName: report.site_name,
        channelKey: "progress_resubmit",
        recipientName: r.name,
        recipientRole: "internal",
        target: r.phone,
        messageText: msg,
        templateParams: [
          sanitizeParam(`${report.site_name} (${report.report_date})`, 100),
          sanitizeParam(`Updated by ${actorName} (${pct}%). Reply 'Approve ${report.site_name}' for next 11:11 AM.`, 200),
          sanitizeParam(portalUrl, 200),
        ],
        templateName: nudgeTpl,
      },
      fetcher,
      now,
    );
  }
}

function buildReviewPromptPayload(
  pending: readonly ProgressReportOut[],
  asOn: string,
  portalUrl: string,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const siteCsv = pending.map((r) => r.site_name).join(", ");
  const messageText = [
    `*VARIQO 10:00 AM — DAILY PROGRESS APPROVAL* (${asOn})`,
    `*${pending.length} site(s)* awaiting Partner/ED approval for 11:11 AM CEO send:`,
    ...pending.slice(0, 10).map((r) => summarizeReportLine(r, true)),
    "",
    "Reply in WhatsApp:",
    "• *Approve All* (or *Approve <Site>*)",
    "• *Hold <Site> <reason>*  |  *Reject <Site> <reason>*",
  ].join("\n");
  const templateParams = [
    sanitizeParam(`Daily Progress Review (${asOn})`, 140),
    sanitizeParam(`${pending.length} site(s) pending: ${siteCsv}`, 220),
    sanitizeParam("Reply: 'Approve All', 'Approve <Site>', 'Hold <Site> <reason>', or 'Reject <Site> <reason>'", 220),
    sanitizeParam(`Combined Progress PDF attached above · Portal: ${portalUrl}/`, 220),
  ];
  return { messageText, templateParams };
}

export async function sendBatchedProgressReviewToPartnerEd(
  env: WorkerEnv,
  asOn: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<PendingDispatchRecord[]> {
  const pending = await listProgressReportsByStatus(env.DB_ISSUES, env, "pending");
  if (pending.length === 0) return [];
  const members = await listActiveMemberContacts(env.DB_ISSUES);
  const reviewers = resolvePartnerEdReviewers(members).filter((r) => r.phone !== "");
  if (reviewers.length === 0) return [];

  const pdfBytes = buildProgressPdfBytes(pending, asOn);
  const pdfFilename = `Progress_Sheet_Review_${asOn}.pdf`;
  const briefTpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const prompt = buildReviewPromptPayload(pending, asOn, portalUrl);
  const records: PendingDispatchRecord[] = [];
  for (const rev of reviewers) {
    const refId = newAutoId("PRV", now);
    const out = await sendSmartWhatsapp(
      env,
      {
        refId,
        siteName: "PROGRESS-REVIEW",
        channelKey: "progress_partner_ed_review",
        recipientName: rev.name,
        recipientRole: "internal",
        target: rev.phone,
        messageText: prompt.messageText,
        templateParams: prompt.templateParams,
        templateName: briefTpl,
        mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename: pdfFilename, kind: "document" },
      },
      fetcher,
      now,
    );
    if (out.providerMsgId !== "") {
      const targetSite = pending.length === 1 ? (pending[0]?.site_name ?? "") : "";
      const targetId = pending.length === 1 ? (pending[0]?.report_id ?? "") : "";
      await env.DB_ISSUES.prepare(progressReviewMsgInsertSql)
        .bind(out.providerMsgId, targetId, targetSite, rev.phone, now.toISOString())
        .run();
    }
    records.push(
      buildDispatchRecord(
        refId,
        {
          scopeKey: "progress_review",
          scopeLabel: `10:00 AM Progress Review (${rev.label})`,
          recipientName: rev.name,
          channel: "whatsapp",
          target: rev.phone,
          r2Key: "",
          issueCount: pending.length,
          highCount: 0,
        },
        out,
      ),
    );
  }
  return records;
}

function collectGmTargets(env: WorkerEnv, channels: readonly WhatsappChannel[]): Array<{ name: string; target: string }> {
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
  return out;
}

function otherCeoSitesFor(channels: readonly WhatsappChannel[], currentKey: string): string[] {
  const out: string[] = [];
  for (const ch of channels) {
    if (ch.channel_key === currentKey) continue;
    for (const s of ch.allowed_sites) out.push(s);
  }
  return out;
}

function buildProgressBriefPayload(
  scopeTitle: string,
  reports: readonly ProgressReportOut[],
  asOn: string,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const dateLbl = formatShortDate(asOn);
  const lines = [
    `*Progress Sheet — ${scopeTitle} (${dateLbl})*`,
    ...reports.map((r) => summarizeReportLine(r, false)),
    "",
    "_Progress Sheet PDF attached above._",
  ];
  const siteSummary = reports
    .map((r) => `${r.site_name} ${calcProgressPct(r.achieved_till_date_cr, r.plan_month_cr)}%`)
    .join(" | ");
  return {
    messageText: lines.join("\n"),
    templateParams: [
      sanitizeParam(`Progress Sheet (${scopeTitle} · ${dateLbl})`, 140),
      sanitizeParam(`${reports.length} site(s) updated`, 220),
      sanitizeParam(siteSummary, 220),
      sanitizeParam("Progress Sheet PDF attached above.", 220),
    ],
  };
}

async function dispatchCeoApprovedBatch(opts: {
  readonly env: WorkerEnv;
  readonly ch: WhatsappChannel;
  readonly allChannels: readonly WhatsappChannel[];
  readonly unsent: readonly ProgressReportOut[];
  readonly asOn: string;
  readonly briefTpl: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
  readonly dispatchedIds: Set<string>;
}): Promise<PendingDispatchRecord | null> {
  const { env, ch, allChannels, unsent, asOn, briefTpl, now, fetcher, dispatchedIds } = opts;
  if (ch.active !== 1 || ch.ceo_target.trim() === "") return null;
  const siteSet = new Set(ch.allowed_sites.map((s) => s.trim().toLowerCase()));
  const scoped = unsent.filter((r) => siteSet.has(r.site_name.trim().toLowerCase()));
  if (scoped.length === 0) return null;
  const sitesLabel = ch.allowed_sites.join(", ") || scoped.map((r) => r.site_name).join(", ");
  const pdfBytes = buildProgressPdfBytes(scoped, asOn);
  const payload = buildProgressBriefPayload(sitesLabel, scoped, asOn);
  const id = newAutoId("BDP", now);
  const res = await deliverWhatsappDirect(
    env,
    {
      refId: id,
      siteName: scoped[0]?.site_name ?? ch.channel_key,
      channelKey: `${ch.channel_key}_progress`,
      recipientName: ch.ceo_name,
      recipientRole: "ceo",
      target: ch.ceo_target,
      messageText: payload.messageText,
      templateParams: payload.templateParams,
      templateName: briefTpl,
      mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename: `Progress_Sheet_${asOn}.pdf`, kind: "document" },
      otherCeoSites: otherCeoSitesFor(allChannels, ch.channel_key),
      extraLeakText: scoped.map((r) => `${r.site_name} ${r.remarks}`).join(" "),
    },
    fetcher,
    now,
  );
  if (res.status === "sent" || res.status === "queued") scoped.forEach((r) => dispatchedIds.add(r.report_id));
  return buildDispatchRecord(
    id,
    {
      scopeKey: `${ch.channel_key}_progress`,
      scopeLabel: `11:11 AM Progress - ${ch.ceo_name}`,
      recipientName: ch.ceo_name,
      channel: "whatsapp",
      target: ch.ceo_target,
      r2Key: "",
      issueCount: scoped.length,
      highCount: 0,
    },
    res,
  );
}

async function dispatchGmApprovedBatch(
  env: WorkerEnv,
  channels: readonly WhatsappChannel[],
  unsent: readonly ProgressReportOut[],
  asOn: string,
  briefTpl: string,
  now: Date,
  fetcher: KeyFetcher,
  dispatchedIds: Set<string>,
): Promise<PendingDispatchRecord[]> {
  const gmTargets = collectGmTargets(env, channels);
  if (gmTargets.length === 0) return [];
  const gmPdf = buildProgressPdfBytes(unsent, asOn);
  const gmPayload = buildProgressBriefPayload("All Sites", unsent, asOn);
  const records: PendingDispatchRecord[] = [];
  for (const gm of gmTargets) {
    const id = newAutoId("BDP", now);
    const res = await deliverWhatsappDirect(
      env,
      {
        refId: id,
        siteName: "ALL-SITES",
        channelKey: "gm_planning_progress",
        recipientName: gm.name,
        recipientRole: "cc",
        target: gm.target,
        messageText: gmPayload.messageText,
        templateParams: gmPayload.templateParams,
        templateName: briefTpl,
        mediaAttachment: { bytes: gmPdf, mimeType: "application/pdf", filename: `Progress_Sheet_${asOn}.pdf`, kind: "document" },
        otherCeoSites: [],
      },
      fetcher,
      now,
    );
    if (res.status === "sent" || res.status === "queued") unsent.forEach((r) => dispatchedIds.add(r.report_id));
    records.push(
      buildDispatchRecord(
        id,
        {
          scopeKey: "gm_planning_progress",
          scopeLabel: `11:11 AM Progress - ${gm.name}`,
          recipientName: gm.name,
          channel: "whatsapp",
          target: gm.target,
          r2Key: "",
          issueCount: unsent.length,
          highCount: 0,
        },
        res,
      ),
    );
  }
  return records;
}

export async function dispatchApprovedProgressAt1111(
  env: WorkerEnv,
  asOn: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<PendingDispatchRecord[]> {
  const approved = await listProgressReportsByStatus(env.DB_ISSUES, env, "approved");
  const unsent = approved.filter((r) => r.dispatched_to_ceo_at === "");
  if (unsent.length === 0) return [];
  const channels = await fetchAllChannels(env.DB_ISSUES);
  const briefTpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";
  const records: PendingDispatchRecord[] = [];
  const dispatchedIds = new Set<string>();
  for (const ch of channels) {
    const rec = await dispatchCeoApprovedBatch({ env, ch, allChannels: channels, unsent, asOn, briefTpl, now, fetcher, dispatchedIds });
    if (rec !== null) records.push(rec);
  }
  records.push(...(await dispatchGmApprovedBatch(env, channels, unsent, asOn, briefTpl, now, fetcher, dispatchedIds)));
  if (dispatchedIds.size > 0 && normalizeTransport(env.WHATSAPP_TRANSPORT) !== "off") {
    const nowUtc = now.toISOString();
    await env.DB_ISSUES.batch([...dispatchedIds].map((rid) => env.DB_ISSUES.prepare(progressMarkDispatchedSql).bind(nowUtc, rid)));
  }
  return records;
}

export function assertValidReviewDecision(raw: unknown): "approved" | "held" | "rejected" {
  if (raw === "approved" || raw === "held" || raw === "rejected") return raw;
  throw new HttpError(400, "bad_entry", "decision must be approved, held, or rejected");
}
