// Tap-only Admin/Partner/ED site pickers, quick feedback presets, PDF preview & Virtual Group site reply.
import type { KeyFetcher, WorkerEnv } from "./auth";
import type { MemberRow } from "./members";
import { buildProgressPdfBytes } from "./progress-pdf-generator";
import { notifySiteTeamOfProgressFeedback, type PartnerEdReviewer } from "./progress-workflow-dispatch";
import type { ProgressReportOut } from "./site-progress";
import {
  fetchMetaMediaBytes,
  firstName,
  sendInteractiveButtons,
  sendInteractiveList,
  sendNativeMedia,
  sendNativeText,
} from "./whatsapp-interactive-ui";
import { normalizePhoneE164, setWhatsappSessionPending } from "./whatsapp-session";

export interface AdminInboundMsg {
  readonly waMessageId: string;
  readonly replyToMsgId: string;
  readonly senderPhone: string;
  readonly messageType: string;
  readonly messageText: string;
  readonly buttonId: string;
  readonly mediaId: string;
  readonly mediaFilename: string;
  readonly mediaMime: string;
}

export async function promptAdminFeedbackWithQuickButtons(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  reviewerPhone: string,
  target: ProgressReportOut,
  decision: "held" | "rejected",
  now: Date,
): Promise<void> {
  const payload = JSON.stringify({ decision });
  await setWhatsappSessionPending(env.DB_ISSUES, reviewerPhone, "admin_feedback", target.report_id, target.site_name, now, payload);
  const prompt = decision === "rejected"
    ? `What should the ${target.site_name} team fix, sir?`
    : `What should the ${target.site_name} team update, sir?`;
  await sendInteractiveButtons(env, fetcher, reviewerPhone, {
    body: `${prompt} Tap a quick reason or type / send a voice note:`,
    buttons: [
      { id: "adm_fb:Check quantities please", title: "Check Quantities" },
      { id: "adm_fb:Please update remarks", title: "Update Remarks" },
      { id: "adm_fb:Held for today", title: "Hold for Today" },
    ],
  });
}

export async function sendAdminSitePicker(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  reviewerPhone: string,
  reviewables: readonly ProgressReportOut[],
  mode: "hold" | "update",
  now: Date,
): Promise<void> {
  if (reviewables.length === 0) {
    await sendNativeText(env, fetcher, reviewerPhone, "No pending progress sheets to review right now, sir.");
    return;
  }
  if (reviewables.length === 1) {
    await promptAdminFeedbackWithQuickButtons(env, fetcher, reviewerPhone, reviewables[0]!, "held", now);
    return;
  }
  const prefix = mode === "hold" ? "adm_site_hold:" : "adm_site_upd:";
  const body = mode === "hold" ? "Which site would you like to hold or reject, sir?" : "Which site needs an update, sir?";
  await sendInteractiveList(env, fetcher, reviewerPhone, {
    header: mode === "hold" ? "Hold / Reject Site" : "Request Update",
    body,
    buttonText: "Choose Site",
    sectionTitle: "Pending Sites",
    rows: reviewables.slice(0, 10).map((r) => ({
      id: `${prefix}${r.report_id}`,
      title: r.site_name.slice(0, 24),
      description: `${r.financial_pct}% achieved · ${r.approval_status}`.slice(0, 72),
    })),
  });
}

export async function sendReportPdfToAdmin(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  reviewerPhone: string,
  report: ProgressReportOut,
): Promise<void> {
  const bytes = buildProgressPdfBytes([report], report.report_date);
  await sendNativeMedia(
    env,
    fetcher,
    reviewerPhone,
    { bytes, mimeType: "application/pdf", filename: `Progress_${report.site_name}_${report.report_date}.pdf` },
    `${report.site_name} progress sheet (${report.financial_pct}%).`,
  );
  await sendInteractiveButtons(env, fetcher, reviewerPhone, {
    body: `Action for ${report.site_name}:`,
    buttons: [
      { id: `adm:approve:${report.report_id}`, title: `Approve ${report.site_name}`.slice(0, 20) },
      { id: `adm_site_upd:${report.report_id}`, title: "Request Update" },
      { id: `adm:reply_site:${report.site_name}`, title: `Reply ${report.site_name}`.slice(0, 20) },
    ],
  });
}

export async function relayAdminReplyToSiteTeam(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly members: readonly MemberRow[];
  readonly adminName: string;
  readonly adminPhone: string;
  readonly siteName: string;
  readonly msg: AdminInboundMsg;
  readonly now: Date;
}): Promise<boolean> {
  const { env, fetcher, members, adminName, adminPhone, siteName, msg, now } = opts;
  const siteLower = siteName.trim().toLowerCase();
  const senderNorm = normalizePhoneE164(adminPhone);
  const targets = members.filter(
    (m) =>
      m.role !== "admin" &&
      normalizePhoneE164(m.whatsapp_phone) !== "" &&
      normalizePhoneE164(m.whatsapp_phone) !== senderNorm &&
      m.allowed_sites.some((s) => s.trim().toLowerCase() === siteLower),
  );
  await setWhatsappSessionPending(env.DB_ISSUES, adminPhone, "", "", "", now, "");
  if (targets.length === 0) {
    await sendNativeText(env, fetcher, adminPhone, `No active site team phone configured for ${siteName}, sir.`);
    return true;
  }
  const media = msg.mediaId !== "" ? await fetchMetaMediaBytes(env, fetcher, msg.mediaId, msg.mediaFilename, msg.mediaMime) : null;
  const label = firstName(adminName) === adminName ? adminName : `${firstName(adminName)} sir`;
  const cleanText = msg.messageText.trim();
  const headerLine = `${label} → ${siteName}: ${cleanText.startsWith("[") && media !== null ? "sent a file/voice note" : `"${cleanText}"`}`;

  for (const t of targets) {
    if (media !== null) {
      await sendNativeMedia(env, fetcher, t.whatsapp_phone, media, headerLine);
    }
    await sendInteractiveButtons(env, fetcher, t.whatsapp_phone, {
      body: headerLine,
      buttons: [
        { id: "site:reply_admin", title: "Reply" },
        { id: "site:issues", title: "Update Issues" },
        { id: "site:prog_menu", title: "Fix a Number" },
      ],
    });
  }
  await sendNativeText(env, fetcher, adminPhone, `Sent to ${siteName} team (${targets.length}), sir.`);
  return true;
}

export async function forwardReviewerMediaIfAny(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  members: readonly MemberRow[],
  report: ProgressReportOut,
  reviewer: PartnerEdReviewer,
  msg: AdminInboundMsg,
): Promise<void> {
  if (msg.mediaId === "") return;
  const media = await fetchMetaMediaBytes(env, fetcher, msg.mediaId, msg.mediaFilename, msg.mediaMime);
  if (media === null) return;
  const siteLower = report.site_name.trim().toLowerCase();
  const caption = `${reviewer.label} on ${report.site_name}`;
  for (const m of members) {
    if (m.role === "admin" || m.whatsapp_phone === "") continue;
    if (!m.allowed_sites.some((s) => s.trim().toLowerCase() === siteLower)) continue;
    await sendNativeMedia(env, fetcher, m.whatsapp_phone, media, caption);
  }
}

export async function notifySiteFeedbackAndConfirm(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly members: readonly MemberRow[];
  readonly reviewer: PartnerEdReviewer;
  readonly report: ProgressReportOut;
  readonly decision: "held" | "rejected";
  readonly feedback: string;
  readonly msg: AdminInboundMsg;
  readonly now: Date;
}): Promise<number> {
  const { env, fetcher, members, reviewer, report, decision, feedback, msg, now } = opts;
  const notified = await notifySiteTeamOfProgressFeedback(env, report, reviewer.label, decision, feedback, now, fetcher);
  await forwardReviewerMediaIfAny(env, fetcher, members, report, reviewer, msg);
  await sendNativeText(env, fetcher, reviewer.phone, `Shared with ${report.site_name} team (${notified}), sir.`);
  return notified;
}
