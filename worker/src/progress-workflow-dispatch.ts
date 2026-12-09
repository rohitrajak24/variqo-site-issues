// Batched Partner/ED 09:30 AM progress review, site feedback fan-out & 10:00 AM approved CEO/GM dispatch.
import type { KeyFetcher, WorkerEnv } from "./auth";
import { buildDispatchRecord, newAutoId, type PendingDispatchRecord } from "./automation-helpers";
import { HttpError } from "./http";
import { listActiveMemberContacts, type MemberRow } from "./members";
import { formatShortDate } from "./pdf-card-draw";
import { calcProgressPct } from "./progress-card-svg";
import { buildProgressPdfBytes } from "./progress-pdf-generator";
import { toOutReport, type ProgressApprovalStatus, type ProgressReportOut, type RawProgressRow } from "./site-progress";
import progressListByStatusSql from "./sql/progress_list_by_status.sql";
import progressMarkDispatchedSql from "./sql/progress_mark_dispatched.sql";
import progressReviewMsgInsertSql from "./sql/progress_review_msg_insert.sql";
import { deliverWhatsappDirect, normalizeTransport, sanitizeParam } from "./whatsapp-dispatch";
import { firstName, sendInteractiveButtons, sendSmartInteractiveOrTemplate } from "./whatsapp-interactive-ui";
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
  const dateLbl = formatShortDate(report.report_date);
  const reasonText = feedback.trim() || "Please review and update today's figures.";
  const tplParams = [
    sanitizeParam(`${report.site_name} update needed (${dateLbl})`, 100),
    sanitizeParam(`${reviewerLabel} (${decision}): ${reasonText}`, 200),
    sanitizeParam(`${portalUrl}/`, 200),
  ];

  let notified = 0;
  for (const m of members) {
    if (m.role === "admin" || m.whatsapp_phone === "") continue;
    if (!m.allowed_sites.some((s) => s.trim().toLowerCase() === siteLower)) continue;
    const personalized = `Hi ${firstName(m.name)}, ${reviewerLabel} requested a quick update on ${report.site_name} (${dateLbl}): "${reasonText}"`;
    const res = await sendSmartInteractiveOrTemplate(
      env,
      {
        refId: newAutoId("PF", now),
        siteName: report.site_name,
        channelKey: "progress_feedback",
        recipientName: m.name,
        recipientRole: "internal",
        target: m.whatsapp_phone,
        messageText: personalized,
        templateParams: tplParams,
        templateName: nudgeTpl,
        buttons: [
          { id: "site:prog_menu", title: "Fix a Number" },
          { id: "site:reply_admin", title: "Reply to Admin" },
          { id: "site:issues", title: "Update Issues" },
        ],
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
  now: Date,
  fetcher: KeyFetcher,
): Promise<void> {
  const members = await listActiveMemberContacts(env.DB_ISSUES);
  const reviewers = resolvePartnerEdReviewers(members);
  const nudgeTpl = (env.META_WHATSAPP_NUDGE_TEMPLATE_NAME ?? "variqo_site_nudge_v1").trim() || "variqo_site_nudge_v1";
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const dateLbl = formatShortDate(report.report_date);
  const msg = `${actorName} (${report.site_name}) updated today's progress sheet (${dateLbl}) as requested.`;
  for (const r of reviewers) {
    if (r.phone === "") continue;
    await sendSmartInteractiveOrTemplate(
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
          sanitizeParam(`${report.site_name} sheet updated (${dateLbl})`, 100),
          sanitizeParam(`${actorName} updated today's progress sheet as requested.`, 200),
          sanitizeParam(`${portalUrl}/`, 200),
        ],
        templateName: nudgeTpl,
        buttons: [
          { id: `adm:approve:${report.report_id}`, title: `Approve ${report.site_name}`.slice(0, 20) },
          { id: `adm:pdf:${report.report_id}`, title: "View Updated PDF" },
          { id: `adm:ask:${report.report_id}`, title: "Ask Again" },
        ],
      },
      fetcher,
      now,
    );
  }
}

function siteSlug(site: string): string {
  return site.trim().replaceAll(/[^A-Za-z0-9_-]+/g, "_") || "site";
}

function buildSiteProgressReviewPayload(
  rep: ProgressReportOut,
  portalUrl: string,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const dateLbl = formatShortDate(rep.report_date);
  const pct = calcProgressPct(rep.achieved_till_date_cr, rep.plan_month_cr);
  const messageText = `${rep.site_name} — Daily Progress for review (${dateLbl}): ${pct}% achieved.`;
  const templateParams = [
    sanitizeParam(`${rep.site_name} — Progress Review (${dateLbl})`, 140),
    sanitizeParam(`${pct}% achieved · Rs.${rep.achieved_till_date_cr}/${rep.plan_month_cr} Cr`, 220),
    sanitizeParam("Tap Approve All, Hold / Reject Site, or Request Update.", 220),
    sanitizeParam(`${portalUrl}/`, 220),
  ];
  return { messageText, templateParams };
}

export async function sendBatchedProgressReviewToPartnerEd(
  env: WorkerEnv,
  _asOn: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<PendingDispatchRecord[]> {
  const pending = await listProgressReportsByStatus(env.DB_ISSUES, env, "pending");
  if (pending.length === 0) return [];
  const members = await listActiveMemberContacts(env.DB_ISSUES);
  const reviewers = resolvePartnerEdReviewers(members).filter((r) => r.phone !== "");
  if (reviewers.length === 0) return [];

  const briefTpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const records: PendingDispatchRecord[] = [];
  for (const rev of reviewers) {
    let anyFree = false;
    for (const rep of pending) {
      const pdfBytes = buildProgressPdfBytes([rep], rep.report_date);
      const pdfFilename = `Progress_Sheet_${siteSlug(rep.site_name)}_${rep.report_date}.pdf`;
      const prompt = buildSiteProgressReviewPayload(rep, portalUrl);
      const refId = newAutoId("PRV", now);
      const out = await sendSmartWhatsapp(
        env,
        {
          refId,
          siteName: rep.site_name,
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
      if (out.usedFreeWindow) anyFree = true;
      if (out.providerMsgId !== "") {
        await env.DB_ISSUES.prepare(progressReviewMsgInsertSql)
          .bind(out.providerMsgId, rep.report_id, rep.site_name, rev.phone, now.toISOString())
          .run();
      }
      records.push(
        buildDispatchRecord(
          refId,
          { scopeKey: `progress_review_${siteSlug(rep.site_name).toLowerCase()}`, scopeLabel: `09:30 AM Progress Review - ${rep.site_name} (${rev.label})`, recipientName: rev.name, channel: "whatsapp", target: rev.phone, r2Key: "", issueCount: 1, highCount: 0 },
          out,
        ),
      );
    }
    if (anyFree) {
      await sendInteractiveButtons(env, fetcher, rev.phone, {
        body: `Review ${pending.map((r) => r.site_name).join(", ")}:`,
        buttons: [
          { id: "adm:approve_all", title: "Approve All" },
          { id: "adm:hold_pick", title: "Hold / Reject Site" },
          { id: "adm:update_pick", title: "Request Update" },
        ],
      });
    }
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

function buildSiteProgressBriefPayload(
  rep: ProgressReportOut,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const dateLbl = formatShortDate(rep.report_date);
  const pct = calcProgressPct(rep.achieved_till_date_cr, rep.plan_month_cr);
  const messageText = `${rep.site_name} — Daily Progress (${dateLbl}): ${pct}% achieved.`;
  return {
    messageText,
    templateParams: [
      sanitizeParam(`${rep.site_name} — Daily Progress (${dateLbl})`, 140),
      sanitizeParam(`${rep.site_name} ${pct}% achieved`, 220),
      sanitizeParam(`Attached is ${rep.site_name}'s daily site progress PDF.`, 220),
      sanitizeParam("Reply directly if you have any question.", 220),
    ],
  };
}

async function dispatchCeoApprovedBatch(opts: {
  readonly env: WorkerEnv;
  readonly ch: WhatsappChannel;
  readonly allChannels: readonly WhatsappChannel[];
  readonly unsent: readonly ProgressReportOut[];
  readonly briefTpl: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
  readonly dispatchedIds: Set<string>;
}): Promise<PendingDispatchRecord[]> {
  const { env, ch, allChannels, unsent, briefTpl, now, fetcher, dispatchedIds } = opts;
  if (ch.active !== 1 || ch.ceo_target.trim() === "") return [];
  const siteSet = new Set(ch.allowed_sites.map((s) => s.trim().toLowerCase()));
  const scoped = unsent.filter((r) => siteSet.has(r.site_name.trim().toLowerCase()));
  if (scoped.length === 0) return [];
  const otherSites = otherCeoSitesFor(allChannels, ch.channel_key);
  const records: PendingDispatchRecord[] = [];
  for (const rep of scoped) {
    const pdfBytes = buildProgressPdfBytes([rep], rep.report_date);
    const payload = buildSiteProgressBriefPayload(rep);
    const id = newAutoId("BDP", now);
    const res = await deliverWhatsappDirect(
      env,
      {
        refId: id,
        siteName: rep.site_name,
        channelKey: `${ch.channel_key}_progress`,
        recipientName: ch.ceo_name,
        recipientRole: "ceo",
        target: ch.ceo_target,
        messageText: payload.messageText,
        templateParams: payload.templateParams,
        templateName: briefTpl,
        mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename: `Progress_Sheet_${siteSlug(rep.site_name)}_${rep.report_date}.pdf`, kind: "document" },
        otherCeoSites: otherSites,
        extraLeakText: `${rep.site_name} ${rep.remarks}`,
      },
      fetcher,
      now,
    );
    if (res.status === "sent" || res.status === "queued") dispatchedIds.add(rep.report_id);
    records.push(
      buildDispatchRecord(
        id,
        { scopeKey: `${ch.channel_key}_progress_${siteSlug(rep.site_name).toLowerCase()}`, scopeLabel: `10:00 AM Progress - ${rep.site_name} (${ch.ceo_name})`, recipientName: ch.ceo_name, channel: "whatsapp", target: ch.ceo_target, r2Key: "", issueCount: 1, highCount: 0 },
        res,
      ),
    );
  }
  return records;
}

async function dispatchGmApprovedBatch(
  env: WorkerEnv,
  channels: readonly WhatsappChannel[],
  unsent: readonly ProgressReportOut[],
  briefTpl: string,
  now: Date,
  fetcher: KeyFetcher,
  dispatchedIds: Set<string>,
): Promise<PendingDispatchRecord[]> {
  const gmTargets = collectGmTargets(env, channels);
  if (gmTargets.length === 0) return [];
  const records: PendingDispatchRecord[] = [];
  for (const rep of unsent) {
    const pdfBytes = buildProgressPdfBytes([rep], rep.report_date);
    const payload = buildSiteProgressBriefPayload(rep);
    const filename = `Progress_Sheet_${siteSlug(rep.site_name)}_${rep.report_date}.pdf`;
    for (const gm of gmTargets) {
      const id = newAutoId("BDP", now);
      const res = await deliverWhatsappDirect(
        env,
        { refId: id, siteName: rep.site_name, channelKey: "gm_planning_progress", recipientName: gm.name, recipientRole: "cc", target: gm.target, messageText: payload.messageText, templateParams: payload.templateParams, templateName: briefTpl, mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename, kind: "document" }, otherCeoSites: [] },
        fetcher,
        now,
      );
      if (res.status === "sent" || res.status === "queued") dispatchedIds.add(rep.report_id);
      records.push(
        buildDispatchRecord(
          id,
          { scopeKey: `gm_progress_${siteSlug(rep.site_name).toLowerCase()}`, scopeLabel: `10:00 AM Progress - ${rep.site_name} (${gm.name})`, recipientName: gm.name, channel: "whatsapp", target: gm.target, r2Key: "", issueCount: 1, highCount: 0 },
          res,
        ),
      );
    }
  }
  return records;
}

export async function dispatchApprovedProgressAt1000(
  env: WorkerEnv,
  _asOn: string,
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
    records.push(...(await dispatchCeoApprovedBatch({ env, ch, allChannels: channels, unsent, briefTpl, now, fetcher, dispatchedIds })));
  }
  records.push(...(await dispatchGmApprovedBatch(env, channels, unsent, briefTpl, now, fetcher, dispatchedIds)));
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
