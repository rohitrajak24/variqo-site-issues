// WhatsApp Pending Approvals menu, 1-tap Approve / Changes Required cards & Site Issue change requests.
import { FINAL_APPROVER_LABEL, isFinalApprover, type PartnerEdReviewer } from "./approval-gate";
import { notifyAllOtherAdmins } from "./approver-notify";
import type { KeyFetcher, WorkerEnv } from "./auth";
import { isRecentlyClosed } from "./automation";
import { loadSignedAttachmentMap, newAutoId } from "./automation-helpers";
import { filterSingleSiteRows, siteSlug } from "./automation-site-pdfs";
import { istToday } from "./dates";
import type { MemberRow } from "./members";
import { formatShortDate } from "./pdf-card-draw";
import { buildVariqoIssuesPdfBytes } from "./pdf-generator";
import { buildProgressPdfBytes } from "./progress-pdf-generator";
import type { AdminInboundMsg } from "./progress-review-menus";
import { listProgressReportsByStatus } from "./progress-workflow-dispatch";
import { listSiteIssues } from "./site-issues";
import { toOutReport, type ProgressReportOut, type RawProgressRow } from "./site-progress";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import progressByIdSql from "./sql/progress_by_id.sql";
import progressReviewMsgByWamidSql from "./sql/progress_review_msg_by_wamid.sql";
import progressReviewMsgLatestByPhoneSql from "./sql/progress_review_msg_latest_by_phone.sql";
import siteIssueApprovalInvalidateSql from "./sql/site_issue_approval_invalidate.sql";
import siteIssueApprovalsByDateSql from "./sql/site_issue_approvals_by_date.sql";
import { sanitizeParam } from "./whatsapp-dispatch";
import {
  fetchMetaMediaBytes,
  sendInteractiveButtons,
  sendInteractiveList,
  sendNativeMedia,
  sendNativeText,
  sendSmartInteractiveOrTemplate,
} from "./whatsapp-interactive-ui";
import { normalizePhoneE164, setWhatsappSessionPending } from "./whatsapp-session";

type PendingApprovalItem =
  | { readonly kind: "issue"; readonly siteName: string; readonly openCount: number }
  | { readonly kind: "progress"; readonly report: ProgressReportOut };

export type LatestApprovalTarget =
  | { readonly kind: "issue"; readonly siteName: string }
  | { readonly kind: "progress"; readonly reportId: string; readonly siteName: string };

async function loadPendingApprovalItems(env: WorkerEnv, now: Date): Promise<PendingApprovalItem[]> {
  const asOn = istToday(now);
  const [pendingProg, heldProg, issuesRes, appRes] = await Promise.all([
    listProgressReportsByStatus(env.DB_ISSUES, env, "pending"),
    listProgressReportsByStatus(env.DB_ISSUES, env, "held"),
    listSiteIssues(env.DB_ISSUES, null, true, now),
    env.DB_ISSUES.prepare(siteIssueApprovalsByDateSql).bind(asOn).all<{ site_name: string; status: string; approved_by: string }>(),
  ]);
  const approvedSites = new Set(
    appRes.results
      .filter((r) => r.status === "approved" && isFinalApprover({ email: r.approved_by }))
      .map((r) => r.site_name.trim().toLowerCase()),
  );
  const issueCounts = new Map<string, { site: string; count: number }>();
  for (const r of issuesRes.rows) {
    if (r.resolved !== 0 || r.client_hold !== 0) continue;
    const key = r.site_name.trim().toLowerCase();
    if (key === "" || approvedSites.has(key)) continue;
    const prev = issueCounts.get(key);
    issueCounts.set(key, { site: prev?.site ?? r.site_name.trim(), count: (prev?.count ?? 0) + 1 });
  }
  const items: PendingApprovalItem[] = [];
  for (const entry of issueCounts.values()) {
    items.push({ kind: "issue", siteName: entry.site, openCount: entry.count });
  }
  for (const rep of [...pendingProg, ...heldProg]) {
    items.push({ kind: "progress", report: rep });
  }
  return items;
}

export async function sendSingleIssueApprovalCard(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  phone: string,
  siteName: string,
  now: Date,
): Promise<void> {
  const list = await listSiteIssues(env.DB_ISSUES, null, true, now);
  const readyRows = filterSingleSiteRows(list.rows.filter((r) => r.resolved === 0 && r.client_hold === 0), siteName);
  const closedRows = filterSingleSiteRows(list.rows.filter((r) => isRecentlyClosed(r, now)), siteName);
  const signedUrls = await loadSignedAttachmentMap(env, [...readyRows, ...closedRows], now);
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel: siteName, asOn: list.as_on, rows: readyRows, closedRows, showCeoCol: false, attachmentUrls: signedUrls });
  const filename = `Site_Issue_Sheet_${siteSlug(siteName)}_${list.as_on}.pdf`;
  await sendNativeMedia(env, fetcher, phone, { bytes: pdfBytes, mimeType: "application/pdf", filename }, `${siteName} — Site Issue Sheet (${formatShortDate(list.as_on)})`);
  await sendInteractiveButtons(env, fetcher, phone, {
    body: `Please review ${siteName}'s Site Issue Sheet (${readyRows.length} open) above, sir:`,
    buttons: [
      { id: `adm:approve_issue:${siteName}`, title: "Approve" },
      { id: `adm:changes_issue:${siteName}`, title: "Hold / Feedback" },
    ],
  });
}

export async function sendSingleProgressApprovalCard(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  phone: string,
  report: ProgressReportOut,
): Promise<void> {
  const pdfBytes = buildProgressPdfBytes([report], report.report_date);
  const filename = `Progress_Sheet_${siteSlug(report.site_name)}_${report.report_date}.pdf`;
  await sendNativeMedia(env, fetcher, phone, { bytes: pdfBytes, mimeType: "application/pdf", filename }, `${report.site_name} — Daily Progress (${formatShortDate(report.report_date)})`);
  await sendInteractiveButtons(env, fetcher, phone, {
    body: `Please review ${report.site_name}'s Daily Progress (${report.financial_pct}% achieved) above, sir:`,
    buttons: [
      { id: `adm:approve:${report.report_id}`, title: "Approve" },
      { id: `adm:changes_prog:${report.report_id}`, title: "Hold / Feedback" },
    ],
  });
}

export async function sendProgressApprovalCardById(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  phone: string,
  reportId: string,
): Promise<void> {
  const raw = await env.DB_ISSUES.prepare(progressByIdSql).bind(reportId).first<RawProgressRow>();
  if (raw === null) {
    await sendNativeText(env, fetcher, phone, "That progress sheet is no longer available, sir.");
    return;
  }
  await sendSingleProgressApprovalCard(env, fetcher, phone, toOutReport(raw, env));
}

export async function sendPendingApprovalsMenu(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  reviewer: PartnerEdReviewer,
  now: Date,
): Promise<void> {
  if (!isFinalApprover({ email: reviewer.email })) {
    await sendNativeText(env, fetcher, reviewer.phone, `Only ${FINAL_APPROVER_LABEL} can approve sheets, sir.`);
    return;
  }
  const items = await loadPendingApprovalItems(env, now);
  if (items.length === 0) {
    await sendNativeText(env, fetcher, reviewer.phone, "No pending approvals right now, sir.");
    return;
  }
  if (items.length === 1) {
    const only = items[0]!;
    if (only.kind === "issue") await sendSingleIssueApprovalCard(env, fetcher, reviewer.phone, only.siteName, now);
    else await sendSingleProgressApprovalCard(env, fetcher, reviewer.phone, only.report);
    return;
  }
  const rows = items.slice(0, 10).map((it) =>
    it.kind === "issue"
      ? {
          id: `adm:review_issue:${it.siteName}`,
          title: `${it.siteName} Issues`.slice(0, 24),
          description: `${it.openCount} open issue${it.openCount === 1 ? "" : "s"} · awaiting approval`.slice(0, 72),
        }
      : {
          id: `adm:review_prog:${it.report.report_id}`,
          title: `${it.report.site_name} Progress`.slice(0, 24),
          description: `${it.report.financial_pct}% achieved · ${it.report.approval_status}`.slice(0, 72),
        },
  );
  await sendInteractiveList(env, fetcher, reviewer.phone, {
    header: "Pending Approvals",
    body: "Select a site sheet to review & approve, sir:",
    buttonText: "Review & Approve",
    sectionTitle: "Awaiting Approval",
    rows,
  });
}

export async function promptIssueChangesRequired(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  reviewer: PartnerEdReviewer,
  siteName: string,
  now: Date,
): Promise<void> {
  if (!isFinalApprover({ email: reviewer.email })) {
    await sendNativeText(env, fetcher, reviewer.phone, `Only ${FINAL_APPROVER_LABEL} can request approval changes, sir.`);
    return;
  }
  const cleanSite = siteName.trim();
  await setWhatsappSessionPending(env.DB_ISSUES, reviewer.phone, "admin_issue_changes", "", cleanSite, now, "");
  await sendNativeText(env, fetcher, reviewer.phone, `Please describe what should be changed for ${cleanSite}'s Site Issue Sheet, sir (you can type or send a voice note):`);
}

export interface IssueChangesMedia {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly filename: string;
}

export async function dispatchIssueChangesFeedback(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly members: readonly MemberRow[];
  readonly reviewer: PartnerEdReviewer;
  readonly siteName: string;
  readonly feedback: string;
  readonly media: IssueChangesMedia | null;
  readonly now: Date;
}): Promise<{ readonly notified: number; readonly feedback: string }> {
  const { env, fetcher, members, reviewer, siteName, media, now } = opts;
  const asOn = istToday(now);
  const nowUtc = now.toISOString();
  const feedback = opts.feedback.trim().slice(0, 400) || "Please review and update today's issues.";
  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(siteIssueApprovalInvalidateSql).bind(siteName, asOn),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(nowUtc, reviewer.email, "issue_sheet_changes_requested", `${siteName}/${asOn}`, JSON.stringify({ site_name: siteName, reviewer: reviewer.label, feedback })),
  ]);
  const siteLower = siteName.trim().toLowerCase();
  const dateLbl = formatShortDate(asOn);
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const nudgeTpl = (env.META_WHATSAPP_NUDGE_TEMPLATE_NAME ?? "variqo_site_nudge_v1").trim() || "variqo_site_nudge_v1";
  let notified = 0;
  for (const m of members) {
    const target = normalizePhoneE164(m.whatsapp_phone);
    if (m.role === "admin" || target === "") continue;
    if (!m.allowed_sites.some((s) => s.trim().toLowerCase() === siteLower)) continue;
    if (media !== null) await sendNativeMedia(env, fetcher, target, media, `${reviewer.label} on ${siteName}`);
    const bodyText = `${reviewer.label} requested changes on ${siteName}'s Site Issue Sheet (${dateLbl}): "${feedback}"`;
    const res = await sendSmartInteractiveOrTemplate(
      env,
      {
        refId: newAutoId("ISC", now),
        siteName,
        channelKey: "issue_changes_requested",
        recipientName: m.name,
        recipientRole: "internal",
        target,
        messageText: bodyText,
        templateParams: [sanitizeParam(`${siteName} — changes requested (${dateLbl})`, 100), sanitizeParam(`${reviewer.label}: ${feedback}`, 200), sanitizeParam(`${portalUrl}/`, 200)],
        templateName: nudgeTpl,
        buttons: [
          { id: "site:issues", title: "Update Issues" },
          { id: `site:submit_issues:${siteName}`, title: "Send for Approval" },
        ],
      },
      fetcher,
      now,
    );
    if (res.status === "sent" || res.status === "queued") notified += 1;
  }
  await notifyAllOtherAdmins({
    env,
    members,
    actorPhone: reviewer.phone,
    siteName,
    messageText: `${reviewer.label} requested changes on ${siteName}'s Site Issue Sheet: "${feedback}"`,
    summaryParam: `${reviewer.label} requested changes: ${feedback}`,
    now,
    fetcher,
  });
  return { notified, feedback };
}

export async function handleIssueChangesFeedbackReply(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly members: readonly MemberRow[];
  readonly reviewer: PartnerEdReviewer;
  readonly siteName: string;
  readonly msg: AdminInboundMsg;
  readonly now: Date;
}): Promise<boolean> {
  const { env, fetcher, members, reviewer, siteName, msg, now } = opts;
  await setWhatsappSessionPending(env.DB_ISSUES, reviewer.phone, "", "", "", now, "");
  const media = msg.mediaId !== "" ? await fetchMetaMediaBytes(env, fetcher, msg.mediaId, msg.mediaFilename, msg.mediaMime) : null;
  const { notified } = await dispatchIssueChangesFeedback({
    env,
    fetcher,
    members,
    reviewer,
    siteName,
    feedback: msg.messageText,
    media,
    now,
  });
  await sendNativeText(env, fetcher, reviewer.phone, `Done sir — your requested changes for ${siteName} have been sent to the site team (${notified}).`);
  return true;
}

export async function resolveLatestApprovalTarget(
  db: D1Database,
  reviewerPhone: string,
  replyToMsgId: string,
): Promise<LatestApprovalTarget | null> {
  const row =
    replyToMsgId !== ""
      ? await db.prepare(progressReviewMsgByWamidSql).bind(replyToMsgId).first<{ report_id: string; site_name: string }>()
      : await db.prepare(progressReviewMsgLatestByPhoneSql).bind(normalizePhoneE164(reviewerPhone)).first<{ report_id: string; site_name: string }>();
  if (row === null || row.report_id === "") return null;
  if (row.report_id.startsWith("ISSUE:")) {
    return { kind: "issue", siteName: row.site_name || row.report_id.slice(6) };
  }
  return { kind: "progress", reportId: row.report_id, siteName: row.site_name };
}
