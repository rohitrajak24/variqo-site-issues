// WhatsApp notifications & audit copies for all Admins and final approvers (Vinay Sir & Prasoon Sir).
import { resolveAllAdminContacts, type AdminWhatsappContact } from "./approval-gate";
import type { KeyFetcher, WorkerEnv } from "./auth";
import { newAutoId } from "./automation-helpers";
import type { MemberRow } from "./members";
import { formatShortDate } from "./pdf-card-draw";
import { buildProgressPdfBytes } from "./progress-pdf-generator";
import type { ProgressReportOut } from "./site-progress";
import progressReviewMsgInsertSql from "./sql/progress_review_msg_insert.sql";
import { normalizeTransport, sanitizeParam } from "./whatsapp-dispatch";
import { sendInteractiveButtons } from "./whatsapp-interactive-ui";
import { normalizePhoneE164, sendSmartWhatsapp } from "./whatsapp-session";

export interface ApproverCopyResult {
  readonly recipient_name: string;
  readonly target: string;
  readonly status: string;
  readonly error_detail: string;
  readonly providerMsgId: string;
  readonly transport: string;
}

function briefTemplateName(env: WorkerEnv): string {
  return (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";
}

export function approvalTemplateName(env: WorkerEnv): string {
  return (env.META_WHATSAPP_APPROVAL_TEMPLATE_NAME ?? "").trim() || briefTemplateName(env);
}

function basePortalUrl(env: WorkerEnv): string {
  return (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
}

export async function sendApproverCopyPdf(opts: {
  readonly env: WorkerEnv;
  readonly members: readonly MemberRow[];
  readonly siteName: string;
  readonly asOn: string;
  readonly sheetTitle: string;
  readonly approvedByName: string;
  readonly audienceLabel: string;
  readonly pdfBytes: Uint8Array;
  readonly filename: string;
  readonly excludePhones: readonly string[];
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<ApproverCopyResult[]> {
  const { env, members, siteName, asOn, sheetTitle, approvedByName, audienceLabel, pdfBytes, filename, excludePhones, now, fetcher } = opts;
  const excluded = new Set(excludePhones.map((p) => normalizePhoneE164(p)).filter((p) => p !== ""));
  const admins = resolveAllAdminContacts(members).filter((a) => !excluded.has(a.phone));
  if (admins.length === 0) return [];

  const briefTpl = briefTemplateName(env);
  const portalUrl = basePortalUrl(env);
  const dateLbl = formatShortDate(asOn);
  const approverLabel = approvedByName.trim() || "Partner/ED";
  const messageText = `${siteName} — ${sheetTitle} (${dateLbl}) sent to ${audienceLabel} (by ${approverLabel}).`;
  const templateParams = [
    sanitizeParam(`${siteName} — ${sheetTitle} (${dateLbl})`, 140),
    sanitizeParam(`Approved by ${approverLabel}, sent to ${audienceLabel}.`, 220),
    sanitizeParam("Copy for records.", 220),
    sanitizeParam(portalUrl, 220),
  ];

  const out: ApproverCopyResult[] = [];
  for (const admin of admins) {
    const res = await sendSmartWhatsapp(
      env,
      {
        refId: newAutoId("APC", now),
        siteName,
        channelKey: "approver_copy",
        recipientName: admin.name,
        recipientRole: "internal",
        target: admin.phone,
        messageText,
        templateParams,
        templateName: briefTpl,
        mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename, kind: "document" },
      },
      fetcher,
      now,
    );
    out.push({
      recipient_name: admin.name,
      target: admin.phone,
      status: res.status,
      error_detail: res.errorDetail,
      providerMsgId: res.providerMsgId,
      transport: res.transport || normalizeTransport(env.WHATSAPP_TRANSPORT),
    });
  }
  return out;
}

export async function notifyAllOtherAdmins(opts: {
  readonly env: WorkerEnv;
  readonly members: readonly MemberRow[];
  readonly actorPhone: string;
  readonly siteName: string;
  readonly messageText: string;
  readonly summaryParam: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<void> {
  const actorNorm = normalizePhoneE164(opts.actorPhone);
  const nudgeTpl = (opts.env.META_WHATSAPP_NUDGE_TEMPLATE_NAME ?? "variqo_site_nudge_v1").trim() || "variqo_site_nudge_v1";
  const portalUrl = basePortalUrl(opts.env);
  for (const admin of resolveAllAdminContacts(opts.members)) {
    if (admin.phone === "" || admin.phone === actorNorm) continue;
    await sendSmartWhatsapp(
      opts.env,
      {
        refId: newAutoId("ADN", opts.now),
        siteName: opts.siteName,
        channelKey: "admin_activity_sync",
        recipientName: admin.name,
        recipientRole: "internal",
        target: admin.phone,
        messageText: opts.messageText,
        templateParams: [sanitizeParam(opts.siteName, 100), sanitizeParam(opts.summaryParam, 200), sanitizeParam(portalUrl, 200)],
        templateName: nudgeTpl,
      },
      opts.fetcher,
      opts.now,
    );
  }
}

async function sendSingleIssueSubmissionAlert(opts: {
  readonly env: WorkerEnv;
  readonly admin: AdminWhatsappContact;
  readonly siteName: string;
  readonly asOn: string;
  readonly sender: string;
  readonly openCount: number;
  readonly pdfBytes: Uint8Array;
  readonly filename: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<{ readonly recipient_name: string; readonly target: string; readonly status: string; readonly error_detail: string }> {
  const { env, admin, siteName, asOn, sender, openCount, pdfBytes, filename, now, fetcher } = opts;
  const portalUrl = basePortalUrl(env);
  const dateLbl = formatShortDate(asOn);
  const isApprover = admin.isFinalApprover;
  const messageText = isApprover
    ? `${siteName} — Site Issue Sheet (${dateLbl}) by ${sender} (${openCount} open).`
    : `FYI: ${siteName} — Site Issue Sheet (${dateLbl}) by ${sender} (${openCount} open).`;
  const templateParams = isApprover
    ? [
        sanitizeParam(`${siteName} — Site Issue Sheet (${dateLbl})`, 140),
        sanitizeParam(`${sender} submitted (${openCount} open).`, 220),
        sanitizeParam('Send "Hi" for Approve / Hold buttons.', 220),
        sanitizeParam(portalUrl, 220),
      ]
    : [
        sanitizeParam(`${siteName} — Site Issue Sheet (${dateLbl})`, 140),
        sanitizeParam(`${sender} submitted (${openCount} open).`, 220),
        sanitizeParam("Pending final approval.", 220),
        sanitizeParam(portalUrl, 220),
      ];
  const res = await sendSmartWhatsapp(
    env,
    {
      refId: newAutoId("ISA", now),
      siteName,
      channelKey: isApprover ? "issue_approval_request" : "issue_submission_fyi",
      recipientName: admin.name,
      recipientRole: "internal",
      target: admin.phone,
      messageText,
      templateParams,
      templateName: isApprover ? approvalTemplateName(env) : briefTemplateName(env),
      mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename, kind: "document" },
    },
    fetcher,
    now,
  );
  if (isApprover && res.providerMsgId !== "") {
    await env.DB_ISSUES.prepare(progressReviewMsgInsertSql)
      .bind(res.providerMsgId, `ISSUE:${siteName}`, siteName, admin.phone, now.toISOString())
      .run();
  }
  if (isApprover && res.usedFreeWindow) {
    await sendInteractiveButtons(env, fetcher, admin.phone, {
      body: `Approve ${siteName} Site Issue Sheet?`,
      buttons: [
        { id: `adm:approve_issue:${siteName}`, title: "Approve" },
        { id: `adm:changes_issue:${siteName}`, title: "Hold / Feedback" },
      ],
    });
  }
  return { recipient_name: admin.name, target: admin.phone, status: res.status, error_detail: res.errorDetail };
}

export async function notifyApproversOfSiteIssueSubmission(opts: {
  readonly env: WorkerEnv;
  readonly members: readonly MemberRow[];
  readonly siteName: string;
  readonly asOn: string;
  readonly actorName: string;
  readonly openCount: number;
  readonly pdfBytes: Uint8Array;
  readonly filename: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<Array<{ readonly recipient_name: string; readonly target: string; readonly status: string; readonly error_detail: string }>> {
  const { env, members, siteName, asOn, actorName, openCount, pdfBytes, filename, now, fetcher } = opts;
  const admins = resolveAllAdminContacts(members);
  if (admins.length === 0) return [];
  const sender = actorName.trim() || "Site Team";
  const results: Array<{ readonly recipient_name: string; readonly target: string; readonly status: string; readonly error_detail: string }> = [];
  for (const admin of admins) {
    results.push(await sendSingleIssueSubmissionAlert({ env, admin, siteName, asOn, sender, openCount, pdfBytes, filename, now, fetcher }));
  }
  return results;
}

function buildProgressSubmissionCopy(opts: {
  readonly admin: AdminWhatsappContact;
  readonly report: ProgressReportOut;
  readonly sender: string;
  readonly isResubmission: boolean;
  readonly portalUrl: string;
}): { readonly messageText: string; readonly templateParams: readonly string[]; readonly channelKey: string } {
  const { admin, report, sender, isResubmission, portalUrl } = opts;
  const dateLbl = formatShortDate(report.report_date);
  const verb = isResubmission ? "updated" : "submitted";
  const pct = report.financial_pct;
  if (!admin.isFinalApprover) {
    return {
      channelKey: "progress_submission_fyi",
      messageText: `FYI: ${report.site_name} — Daily Progress (${dateLbl}) by ${sender} (${pct}%).`,
      templateParams: [
        sanitizeParam(`${report.site_name} — Daily Progress (${dateLbl})`, 140),
        sanitizeParam(`${sender} ${verb} (${pct}%).`, 220),
        sanitizeParam("Pending final approval.", 220),
        sanitizeParam(portalUrl, 220),
      ],
    };
  }
  const messageText = isResubmission
    ? `${report.site_name} — Progress updated by ${sender} (${pct}%).`
    : `${report.site_name} — Daily Progress (${dateLbl}) by ${sender} (${pct}%).`;
  return {
    channelKey: isResubmission ? "progress_resubmit" : "progress_submit",
    messageText,
    templateParams: [
      sanitizeParam(`${report.site_name} — Daily Progress (${dateLbl})`, 140),
      sanitizeParam(`${sender} ${verb} (${pct}%).`, 220),
      sanitizeParam('Send "Hi" for Approve / Hold buttons.', 220),
      sanitizeParam(portalUrl, 220),
    ],
  };
}

async function sendSingleProgressSubmissionAlert(opts: {
  readonly env: WorkerEnv;
  readonly admin: AdminWhatsappContact;
  readonly report: ProgressReportOut;
  readonly sender: string;
  readonly isResubmission: boolean;
  readonly pdfBytes: Uint8Array;
  readonly filename: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<void> {
  const { env, admin, report, sender, isResubmission, pdfBytes, filename, now, fetcher } = opts;
  const copy = buildProgressSubmissionCopy({ admin, report, sender, isResubmission, portalUrl: basePortalUrl(env) });
  const res = await sendSmartWhatsapp(
    env,
    {
      refId: newAutoId(isResubmission ? "PRU" : "PRS", now),
      siteName: report.site_name,
      channelKey: copy.channelKey,
      recipientName: admin.name,
      recipientRole: "internal",
      target: admin.phone,
      messageText: copy.messageText,
      templateParams: copy.templateParams,
      templateName: admin.isFinalApprover ? approvalTemplateName(env) : briefTemplateName(env),
      mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename, kind: "document" },
    },
    fetcher,
    now,
  );
  if (admin.isFinalApprover && res.providerMsgId !== "") {
    await env.DB_ISSUES.prepare(progressReviewMsgInsertSql)
      .bind(res.providerMsgId, report.report_id, report.site_name, admin.phone, now.toISOString())
      .run();
  }
  if (admin.isFinalApprover && res.usedFreeWindow) {
    await sendInteractiveButtons(env, fetcher, admin.phone, {
      body: copy.messageText,
      buttons: [
        { id: `adm:approve:${report.report_id}`, title: "Approve" },
        { id: `adm:changes_prog:${report.report_id}`, title: "Hold / Feedback" },
      ],
    });
  }
}

export async function notifyApproversOfProgressSubmission(opts: {
  readonly env: WorkerEnv;
  readonly members: readonly MemberRow[];
  readonly report: ProgressReportOut;
  readonly actorName: string;
  readonly isResubmission: boolean;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<void> {
  const { env, members, report, actorName, isResubmission, now, fetcher } = opts;
  const admins = resolveAllAdminContacts(members);
  if (admins.length === 0) return;
  const sender = actorName.trim() || "Site Team";
  const slug = report.site_name.trim().replaceAll(/[^A-Za-z0-9_-]+/g, "_") || "site";
  const filename = `Progress_Sheet_${slug}_${report.report_date}.pdf`;
  const pdfBytes = buildProgressPdfBytes([report], report.report_date);
  for (const admin of admins) {
    await sendSingleProgressSubmissionAlert({ env, admin, report, sender, isResubmission, pdfBytes, filename, now, fetcher });
  }
}
