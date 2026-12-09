// WhatsApp notifications & audit copies for final approvers (Vinay Sir & Prasoon Sir).
import { resolvePartnerEdReviewers } from "./approval-gate";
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
  const approvers = resolvePartnerEdReviewers(members).filter((r) => r.phone !== "" && !excluded.has(r.phone));
  if (approvers.length === 0) return [];

  const briefTpl = briefTemplateName(env);
  const portalUrl = basePortalUrl(env);
  const dateLbl = formatShortDate(asOn);
  const approverLabel = approvedByName.trim() || "Partner/ED";
  const messageText = `Copy for records — ${siteName} ${sheetTitle} (${dateLbl}), approved by ${approverLabel} and sent to ${audienceLabel}.`;
  const templateParams = [
    sanitizeParam(`${siteName} — ${sheetTitle} (${dateLbl})`, 140),
    sanitizeParam(`Approved by ${approverLabel} and sent to ${audienceLabel}.`, 220),
    sanitizeParam("Copy attached for your records.", 220),
    sanitizeParam(`Open portal: ${portalUrl}/`, 220),
  ];

  const out: ApproverCopyResult[] = [];
  for (const rev of approvers) {
    const res = await sendSmartWhatsapp(
      env,
      {
        refId: newAutoId("APC", now),
        siteName,
        channelKey: "approver_copy",
        recipientName: rev.name,
        recipientRole: "internal",
        target: rev.phone,
        messageText,
        templateParams,
        templateName: briefTpl,
        mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename, kind: "document" },
      },
      fetcher,
      now,
    );
    out.push({
      recipient_name: rev.name,
      target: rev.phone,
      status: res.status,
      error_detail: res.errorDetail,
      providerMsgId: res.providerMsgId,
      transport: res.transport || normalizeTransport(env.WHATSAPP_TRANSPORT),
    });
  }
  return out;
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
  const reviewers = resolvePartnerEdReviewers(members).filter((r) => r.phone !== "");
  if (reviewers.length === 0) return [];

  const briefTpl = briefTemplateName(env);
  const portalUrl = basePortalUrl(env);
  const dateLbl = formatShortDate(asOn);
  const sender = actorName.trim() || "Site Team";
  const issueWord = openCount === 1 ? "issue" : "issues";
  const messageText = `Hi sir, ${sender} submitted ${siteName}'s Site Issue Sheet (${dateLbl}, ${openCount} open ${issueWord}) for final approval. Reply "Approve Issues ${siteName}" or approve on portal.`;
  const templateParams = [
    sanitizeParam(`${siteName} — Site Issue Sheet for Approval (${dateLbl})`, 140),
    sanitizeParam(`${sender} submitted ${siteName}'s Site Issue Sheet (${openCount} open ${issueWord}).`, 220),
    sanitizeParam(`Approve on portal or reply "Approve Issues ${siteName}" to send automatically to CEO & GM.`, 220),
    sanitizeParam(`Open portal: ${portalUrl}/`, 220),
  ];

  const results: Array<{ readonly recipient_name: string; readonly target: string; readonly status: string; readonly error_detail: string }> = [];
  for (const rev of reviewers) {
    const res = await sendSmartWhatsapp(
      env,
      {
        refId: newAutoId("ISA", now),
        siteName,
        channelKey: "issue_approval_request",
        recipientName: rev.name,
        recipientRole: "internal",
        target: rev.phone,
        messageText,
        templateParams,
        templateName: briefTpl,
        mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename, kind: "document" },
      },
      fetcher,
      now,
    );
    if (res.usedFreeWindow) {
      await sendInteractiveButtons(env, fetcher, rev.phone, {
        body: `Approve ${siteName} Site Issue Sheet (${openCount} open ${issueWord}) to send automatically to CEO & GM?`,
        buttons: [{ id: `adm:approve_issue:${siteName}`, title: `Approve ${siteName}`.slice(0, 20) }],
      });
    }
    results.push({ recipient_name: rev.name, target: rev.phone, status: res.status, error_detail: res.errorDetail });
  }
  return results;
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
  const reviewers = resolvePartnerEdReviewers(members).filter((r) => r.phone !== "");
  if (reviewers.length === 0) return;

  const briefTpl = briefTemplateName(env);
  const portalUrl = basePortalUrl(env);
  const dateLbl = formatShortDate(report.report_date);
  const sender = actorName.trim() || "Site Team";
  const slug = report.site_name.trim().replaceAll(/[^A-Za-z0-9_-]+/g, "_") || "site";
  const filename = `Progress_Sheet_${slug}_${report.report_date}.pdf`;
  const pdfBytes = buildProgressPdfBytes([report], report.report_date);

  const btnBody = isResubmission
    ? `Hi sir, ${sender} has updated ${report.site_name}'s progress sheet (${dateLbl}) as requested. Tap below to approve or ask again.`
    : `Hi sir, ${sender} submitted ${report.site_name}'s progress sheet (${dateLbl}) for final approval. Tap below to approve or hold.`;
  const tplLine1 = isResubmission
    ? `${report.site_name} — updated progress ready (${dateLbl})`
    : `${report.site_name} — Daily Progress for Approval (${dateLbl})`;
  const tplLine2 = isResubmission
    ? `${sender} updated today's progress sheet as requested. Ready for your review.`
    : `${sender} submitted ${report.site_name}'s progress sheet (${report.financial_pct}% achieved). Ready for final approval.`;
  const templateParams = [
    sanitizeParam(tplLine1, 140),
    sanitizeParam(tplLine2, 220),
    sanitizeParam("Once approved, this PDF will be sent automatically to CEO & GM.", 220),
    sanitizeParam(`Open portal: ${portalUrl}/`, 220),
  ];

  for (const rev of reviewers) {
    const res = await sendSmartWhatsapp(
      env,
      {
        refId: newAutoId(isResubmission ? "PRU" : "PRS", now),
        siteName: report.site_name,
        channelKey: isResubmission ? "progress_resubmit" : "progress_submit",
        recipientName: rev.name,
        recipientRole: "internal",
        target: rev.phone,
        messageText: btnBody,
        templateParams,
        templateName: briefTpl,
        mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename, kind: "document" },
      },
      fetcher,
      now,
    );
    if (res.providerMsgId !== "") {
      await env.DB_ISSUES.prepare(progressReviewMsgInsertSql)
        .bind(res.providerMsgId, report.report_id, report.site_name, rev.phone, now.toISOString())
        .run();
    }
    if (res.usedFreeWindow) {
      await sendInteractiveButtons(env, fetcher, rev.phone, {
        body: btnBody,
        buttons: [
          { id: `adm:approve:${report.report_id}`, title: `Approve ${report.site_name}`.slice(0, 20) },
          { id: `adm:pdf:${report.report_id}`, title: isResubmission ? "View Updated PDF" : "View PDF" },
          { id: `adm:ask:${report.report_id}`, title: isResubmission ? "Ask Again" : "Hold / Update" },
        ],
      });
    }
  }
}
