// Partner/ED & Admin WhatsApp tap-only approval, hold/update feedback loop & Virtual Group reply.
import { FINAL_APPROVER_LABEL, isFinalApprover } from "./approval-gate";
import { notifyAllOtherAdmins } from "./approver-notify";
import type { KeyFetcher, TeamMember, WorkerEnv } from "./auth";
import { resolveCanonicalIssueSite, setSiteIssueApproval } from "./site-issues-dispatch";
import { HttpError } from "./http";
import {
  listActiveMemberContacts,
  type MemberRow,
} from "./members";
import {
  notifySiteFeedbackAndConfirm,
  promptAdminFeedbackWithQuickButtons,
  relayAdminReplyToSiteTeam,
  sendAdminSitePicker,
  sendReportPdfToAdmin,
  type AdminInboundMsg,
} from "./progress-review-menus";
import {
  assertValidReviewDecision,
  listProgressReportsByStatus,
  notifyOtherReviewers,
  notifySiteTeamOfProgressFeedback,
  type PartnerEdReviewer,
} from "./progress-workflow-dispatch";
import {
  autoDispatchApprovedProgressReport,
  toOutReport,
  type ProgressAutoDispatchOutcome,
  type ProgressReportOut,
  type RawProgressRow,
} from "./site-progress";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import progressByIdSql from "./sql/progress_by_id.sql";
import progressReviewMsgByWamidSql from "./sql/progress_review_msg_by_wamid.sql";
import progressUpdateReviewSql from "./sql/progress_update_review.sql";
import {
  handleIssueChangesFeedbackReply,
  promptIssueChangesRequired,
  resolveLatestApprovalTarget,
  sendPendingApprovalsMenu,
  sendProgressApprovalCardById,
  sendSingleIssueApprovalCard,
} from "./whatsapp-approvals-flow";
import { sendNativeText } from "./whatsapp-interactive-ui";
import { handleResendIssueFromWhatsapp } from "./whatsapp-call-routing";
import { getWhatsappSession, normalizePhoneE164, setWhatsappSessionPending } from "./whatsapp-session";

export type InboundProgressMsg = AdminInboundMsg;

interface ParsedReviewCmd {
  readonly decision: "approved" | "held" | "rejected";
  readonly approveAll: boolean;
  readonly siteHint: string;
  readonly reason: string;
}

function matchSitePrefix(rest: string, candidates: readonly ProgressReportOut[]): { readonly siteName: string; readonly reason: string } | null {
  const lower = rest.trim().toLowerCase();
  const sorted = [...candidates].sort((a, b) => b.site_name.length - a.site_name.length);
  for (const r of sorted) {
    const s = r.site_name.trim();
    const sLow = s.toLowerCase();
    if (lower === sLow) return { siteName: s, reason: "" };
    if (lower.startsWith(`${sLow} `) || lower.startsWith(`${sLow}:`) || lower.startsWith(`${sLow}-`)) {
      return { siteName: s, reason: rest.trim().slice(s.length).replace(/^[:\s-]+/, "").trim() };
    }
  }
  return null;
}

function parseReviewCommand(text: string, candidates: readonly ProgressReportOut[]): ParsedReviewCmd | null {
  const clean = text.trim();
  const m = /^(approve|approved|hold|held|reject|rejected)\b(.*)$/i.exec(clean);
  if (m === null) return null;
  const kw = m[1]!.toLowerCase();
  const decision: "approved" | "held" | "rejected" = kw.startsWith("app") ? "approved" : kw.startsWith("h") ? "held" : "rejected";
  const rest = (m[2] ?? "").trim();
  if (decision === "approved" && /^all\b/i.test(rest)) return { decision, approveAll: true, siteHint: "", reason: "" };
  if (rest === "") return { decision, approveAll: false, siteHint: "", reason: "" };
  const siteHit = matchSitePrefix(rest, candidates);
  if (siteHit !== null) return { decision, approveAll: false, siteHint: siteHit.siteName, reason: siteHit.reason };
  if (decision !== "approved") return { decision, approveAll: false, siteHint: "", reason: rest };
  return { decision, approveAll: false, siteHint: rest, reason: "" };
}

async function resolveTargetReports(
  db: D1Database,
  cmd: ParsedReviewCmd,
  replyToMsgId: string,
  reviewables: readonly ProgressReportOut[],
): Promise<ProgressReportOut[] | string> {
  if (reviewables.length === 0) return "No pending progress sheets to review right now, sir.";
  if (cmd.approveAll) return [...reviewables];
  if (cmd.siteHint !== "") {
    const exact = reviewables.find((r) => r.site_name.trim().toLowerCase() === cmd.siteHint.trim().toLowerCase());
    if (exact === undefined) return `No pending progress sheet for '${cmd.siteHint}'. Pending: ${reviewables.map((r) => r.site_name).join(", ")}`;
    return [exact];
  }
  if (replyToMsgId !== "") {
    const ref = await db.prepare(progressReviewMsgByWamidSql).bind(replyToMsgId).first<{ report_id: string; site_name: string }>();
    if (ref !== null && ref.report_id !== "") {
      const hit = reviewables.find((r) => r.report_id === ref.report_id);
      if (hit !== undefined) return [hit];
    }
  }
  if (reviewables.length === 1) return [reviewables[0]!];
  return `Multiple sites pending (${reviewables.map((r) => r.site_name).join(", ")}). Tap Approve All or pick a site.`;
}

async function applyReportReviewDb(
  db: D1Database,
  reportId: string,
  decision: "approved" | "held" | "rejected",
  reviewerLabel: string,
  feedback: string,
  nowUtc: string,
  siteName: string,
): Promise<void> {
  await db.batch([
    db.prepare(progressUpdateReviewSql).bind(decision, reviewerLabel, nowUtc, feedback, reportId),
    db.prepare(auditLogInsertSql).bind(nowUtc, reviewerLabel, `progress_${decision}`, `${siteName}/${reportId}`, JSON.stringify({ decision, feedback })),
  ]);
}

async function handleApproveCommand(
  env: WorkerEnv,
  reviewer: PartnerEdReviewer,
  members: readonly MemberRow[],
  targets: readonly ProgressReportOut[],
  now: Date,
  fetcher: KeyFetcher,
): Promise<void> {
  if (!isFinalApprover({ email: reviewer.email })) {
    await sendNativeText(env, fetcher, reviewer.phone, `Only ${FINAL_APPROVER_LABEL} can grant final approval, sir.`);
    return;
  }
  const nowUtc = now.toISOString();
  let autoSentCount = 0;
  for (const r of targets) {
    await applyReportReviewDb(env.DB_ISSUES, r.report_id, "approved", reviewer.label, "", nowUtc, r.site_name);
    const out = await autoDispatchApprovedProgressReport(env, reviewer.email, { ...r, approval_status: "approved", reviewed_by: reviewer.label, reviewed_at: nowUtc }, now, fetcher);
    if (out.sent_count > 0) autoSentCount += 1;
  }
  await setWhatsappSessionPending(env.DB_ISSUES, reviewer.phone, "", "", "", now, "");
  const sitesCsv = targets.map((t) => t.site_name).join(", ");
  const statusPhrase = autoSentCount > 0 ? "approved & sent to CEO & GM" : "approved (will send once CEO/GM numbers are added)";
  await sendNativeText(env, fetcher, reviewer.phone, `Done — ${sitesCsv} ${statusPhrase}.`);
  if (autoSentCount === 0) {
    await notifyOtherReviewers(env, members, reviewer.phone, sitesCsv, `${reviewer.label} approved ${sitesCsv}.`, `${reviewer.label} approved ${sitesCsv}.`, now, fetcher);
  }
}

async function handleHoldOrRejectCommand(opts: {
  readonly env: WorkerEnv;
  readonly members: readonly MemberRow[];
  readonly reviewer: PartnerEdReviewer;
  readonly target: ProgressReportOut;
  readonly decision: "held" | "rejected";
  readonly reason: string;
  readonly msg: AdminInboundMsg;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<void> {
  const { env, members, reviewer, target, decision, reason, msg, now, fetcher } = opts;
  const nowUtc = now.toISOString();
  await applyReportReviewDb(env.DB_ISSUES, target.report_id, decision, reviewer.label, reason, nowUtc, target.site_name);
  if (reason === "") {
    await promptAdminFeedbackWithQuickButtons(env, fetcher, reviewer.phone, target, decision, now);
    return;
  }
  await setWhatsappSessionPending(env.DB_ISSUES, reviewer.phone, "", "", "", now, "");
  await notifySiteFeedbackAndConfirm({ env, fetcher, members, reviewer, report: target, decision, feedback: reason, msg, now });
  const verb = decision === "rejected" ? "rejected" : "held";
  await notifyOtherReviewers(env, members, reviewer.phone, target.site_name, `${reviewer.label} ${verb} ${target.site_name}: "${reason}"`, `${reviewer.label} ${verb} ${target.site_name}: ${reason}`, now, fetcher);
}

async function handlePendingFeedbackReply(opts: {
  readonly env: WorkerEnv;
  readonly members: readonly MemberRow[];
  readonly reviewer: PartnerEdReviewer;
  readonly reportId: string;
  readonly feedback: string;
  readonly defaultDecision: "held" | "rejected";
  readonly msg: AdminInboundMsg;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<boolean> {
  const { env, members, reviewer, reportId, feedback, defaultDecision, msg, now, fetcher } = opts;
  const raw = await env.DB_ISSUES.prepare(progressByIdSql).bind(reportId).first<RawProgressRow>();
  await setWhatsappSessionPending(env.DB_ISSUES, reviewer.phone, "", "", "", now, "");
  if (raw === null) return false;
  const report = toOutReport(raw, env);
  const decision = report.approval_status === "rejected" ? "rejected" : defaultDecision;
  const cleanFb = msg.buttonId.startsWith("adm_fb:") ? msg.buttonId.slice(7) : feedback;
  await applyReportReviewDb(env.DB_ISSUES, report.report_id, decision, reviewer.label, cleanFb, now.toISOString(), report.site_name);
  await notifySiteFeedbackAndConfirm({ env, fetcher, members, reviewer, report, decision, feedback: cleanFb, msg, now });
  await notifyOtherReviewers(env, members, reviewer.phone, report.site_name, `${reviewer.label} requested changes on ${report.site_name}: "${cleanFb}"`, `${reviewer.label} requested changes: ${cleanFb}`, now, fetcher);
  return true;
}

async function promptProgressChangesRequired(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  reviewer: PartnerEdReviewer,
  reportId: string,
  siteName: string,
  now: Date,
): Promise<void> {
  if (!isFinalApprover({ email: reviewer.email })) {
    await sendNativeText(env, fetcher, reviewer.phone, `Only ${FINAL_APPROVER_LABEL} can request approval changes, sir.`);
    return;
  }
  await setWhatsappSessionPending(env.DB_ISSUES, reviewer.phone, "admin_feedback", reportId, siteName, now, JSON.stringify({ decision: "held" }));
  await sendNativeText(env, fetcher, reviewer.phone, `What should be changed for ${siteName} Progress? (type or voice note)`);
}

async function handleApproveIssueFromWhatsapp(
  env: WorkerEnv,
  reviewer: PartnerEdReviewer,
  members: readonly MemberRow[],
  siteName: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<void> {
  if (!isFinalApprover({ email: reviewer.email })) {
    await sendNativeText(env, fetcher, reviewer.phone, `Only ${FINAL_APPROVER_LABEL} can grant final approval, sir.`);
    return;
  }
  const canonical = await resolveCanonicalIssueSite(env, siteName, now);
  if (canonical === null) {
    await sendNativeText(env, fetcher, reviewer.phone, `Could not match site '${siteName.trim()}', sir. Please check the site name and try again.`);
    return;
  }
  const actor: TeamMember = { email: reviewer.email, name: reviewer.name, role: "admin", allowedSites: [] };
  const res = await setSiteIssueApproval(env, actor, JSON.stringify({ site_name: canonical, decision: "approved" }), now, fetcher);
  const sent = (res.dispatch?.results ?? []).filter((r) => r.status === "sent" || r.status === "queued").length;
  const tail = sent > 0 ? " & sent to CEO & GM" : " (will send once CEO/GM numbers are added)";
  await sendNativeText(env, fetcher, reviewer.phone, `Done — ${canonical} Site Issue Sheet approved${tail}.`);
  void members;
}

async function handleApprovalCardButton(
  id: string,
  reviewer: PartnerEdReviewer,
  members: readonly MemberRow[],
  reviewables: readonly ProgressReportOut[],
  env: WorkerEnv,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  if (id.startsWith("adm:approve_issue:")) {
    await handleApproveIssueFromWhatsapp(env, reviewer, members, id.slice(18), now, fetcher);
    return true;
  }
  if (id.startsWith("adm:resend_issue:")) {
    await handleResendIssueFromWhatsapp({ env, reviewer, siteName: id.slice(17), now, fetcher });
    return true;
  }
  if (id.startsWith("adm:changes_issue:")) {
    await promptIssueChangesRequired(env, fetcher, reviewer, id.slice(18), now);
    return true;
  }
  if (id.startsWith("adm:review_issue:")) {
    await sendSingleIssueApprovalCard(env, fetcher, reviewer.phone, id.slice(17), now);
    return true;
  }
  if (id.startsWith("adm:review_prog:")) {
    await sendProgressApprovalCardById(env, fetcher, reviewer.phone, id.slice(16));
    return true;
  }
  if (id.startsWith("adm:changes_prog:")) {
    const rid = id.slice(17);
    const hit = reviewables.find((r) => r.report_id === rid);
    const raw = hit === undefined ? await env.DB_ISSUES.prepare(progressByIdSql).bind(rid).first<RawProgressRow>() : null;
    await promptProgressChangesRequired(env, fetcher, reviewer, rid, hit?.site_name ?? raw?.site_name ?? "site", now);
    return true;
  }
  return false;
}

async function handleAdminReportButton(
  id: string,
  reviewer: PartnerEdReviewer,
  members: readonly MemberRow[],
  reviewables: readonly ProgressReportOut[],
  env: WorkerEnv,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  if (await handleApprovalCardButton(id, reviewer, members, reviewables, env, now, fetcher)) return true;
  if (id.startsWith("adm_site_hold:") || id.startsWith("adm_site_upd:") || id.startsWith("adm:ask:")) {
    const rid = id.startsWith("adm:ask:") ? id.slice(8) : (id.split(":")[1] ?? "");
    const target = reviewables.find((r) => r.report_id === rid);
    if (target !== undefined) await promptAdminFeedbackWithQuickButtons(env, fetcher, reviewer.phone, target, "held", now);
    else {
      const raw = await env.DB_ISSUES.prepare(progressByIdSql).bind(rid).first<RawProgressRow>();
      if (raw !== null) await promptAdminFeedbackWithQuickButtons(env, fetcher, reviewer.phone, toOutReport(raw, env), "held", now);
    }
    return true;
  }
  if (id.startsWith("adm:approve:")) {
    const raw = await env.DB_ISSUES.prepare(progressByIdSql).bind(id.slice(12)).first<RawProgressRow>();
    if (raw !== null) await handleApproveCommand(env, reviewer, members, [toOutReport(raw, env)], now, fetcher);
    return true;
  }
  if (id.startsWith("adm:pdf:")) {
    const raw = await env.DB_ISSUES.prepare(progressByIdSql).bind(id.slice(8)).first<RawProgressRow>();
    if (raw !== null) await sendReportPdfToAdmin(env, fetcher, reviewer.phone, toOutReport(raw, env));
    return true;
  }
  return false;
}

async function handleAdminButtonAction(opts: {
  readonly msg: AdminInboundMsg;
  readonly reviewer: PartnerEdReviewer;
  readonly members: readonly MemberRow[];
  readonly reviewables: readonly ProgressReportOut[];
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<boolean> {
  const { msg, reviewer, members, reviewables, env, now, fetcher } = opts;
  const id = msg.buttonId;
  const txt = msg.messageText.trim();
  if (id === "adm:pending_approvals" || /^(pending\s+approvals?|approvals?)$/i.test(txt)) {
    await sendPendingApprovalsMenu(env, fetcher, reviewer, now);
    return true;
  }
  if (id === "adm:approve_all") {
    if (reviewables.length === 0) await sendNativeText(env, fetcher, reviewer.phone, "All pending sheets are already approved, sir.");
    else await handleApproveCommand(env, reviewer, members, reviewables, now, fetcher);
    return true;
  }
  if (id === "adm:hold_pick" || /^hold\s*\/\s*reject(\s+a)?\s+site$/i.test(txt)) {
    await sendAdminSitePicker(env, fetcher, reviewer.phone, reviewables, "hold", now);
    return true;
  }
  if (id === "adm:update_pick" || /^request\s+update$/i.test(txt)) {
    await sendAdminSitePicker(env, fetcher, reviewer.phone, reviewables, "update", now);
    return true;
  }
  if (id.startsWith("adm:reply_site:")) {
    const siteName = id.slice(15);
    await setWhatsappSessionPending(env.DB_ISSUES, reviewer.phone, "reply_to_site", "", siteName, now, "");
    await sendNativeText(env, fetcher, reviewer.phone, `Type or send a voice note for the ${siteName} team, sir:`);
    return true;
  }
  return handleAdminReportButton(id, reviewer, members, reviewables, env, now, fetcher);
}

function resolveAnyAdminAsReviewer(members: readonly MemberRow[], phone: string): PartnerEdReviewer | undefined {
  const admin = members.find((m) => m.role === "admin" && normalizePhoneE164(m.whatsapp_phone) === phone);
  if (admin === undefined) return undefined;
  return { email: admin.email, name: admin.name, label: admin.name.trim() || "Admin", phone };
}

function parseDecisionPayload(raw: string): "held" | "rejected" {
  try {
    const p = JSON.parse(raw) as { decision?: string };
    return p.decision === "rejected" ? "rejected" : "held";
  } catch {
    return "held";
  }
}

const EXIT_SESSION_WORDS = /^(preview|brief|status|view full pdf|pdf|full pdf|sites|select site|pending approvals?|approvals?|approve|hold\s*\/\s*(give\s+)?feedback|changes?\s+required|cancel)$/i;

function matchIssueSendTarget(buttonId: string, txt: string): string | null {
  if (buttonId !== "" || /^send\s+for\s+approval$/i.test(txt)) return null;
  const m = /^(?:re)?send\s+(?:issues?\s+)?(.+)$/i.exec(txt);
  return m?.[1] ?? null;
}

async function tryHandleQuickApprovalText(opts: {
  readonly txt: string;
  readonly msg: AdminInboundMsg;
  readonly reviewer: PartnerEdReviewer;
  readonly members: readonly MemberRow[];
  readonly reviewables: readonly ProgressReportOut[];
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<boolean> {
  const { txt, msg, reviewer, members, reviewables, env, now, fetcher } = opts;
  const issueApproveMatch = /^approve\s+issues?\s+(.+)$/i.exec(txt);
  if (issueApproveMatch !== null) {
    await handleApproveIssueFromWhatsapp(env, reviewer, members, issueApproveMatch[1]!, now, fetcher);
    return true;
  }
  const sendSite = matchIssueSendTarget(msg.buttonId, txt);
  if (sendSite !== null) {
    await handleResendIssueFromWhatsapp({ env, reviewer, siteName: sendSite, now, fetcher });
    return true;
  }
  if (/^(hold\s*\/\s*(give\s+)?feedback|changes?\s+required)$/i.test(txt)) {
    const target = await resolveLatestApprovalTarget(env.DB_ISSUES, reviewer.phone, msg.replyToMsgId);
    if (target?.kind === "issue") await promptIssueChangesRequired(env, fetcher, reviewer, target.siteName, now);
    else if (target?.kind === "progress") await promptProgressChangesRequired(env, fetcher, reviewer, target.reportId, target.siteName, now);
    else await sendPendingApprovalsMenu(env, fetcher, reviewer, now);
    return true;
  }
  if (!/^approve$/i.test(txt)) return false;
  const target = await resolveLatestApprovalTarget(env.DB_ISSUES, reviewer.phone, msg.replyToMsgId);
  if (target?.kind === "issue") {
    await handleApproveIssueFromWhatsapp(env, reviewer, members, target.siteName, now, fetcher);
    return true;
  }
  const hit = target?.kind === "progress" ? reviewables.find((r) => r.report_id === target.reportId) : undefined;
  if (hit !== undefined) {
    await handleApproveCommand(env, reviewer, members, [hit], now, fetcher);
    return true;
  }
  if (reviewables.length === 0) {
    await sendPendingApprovalsMenu(env, fetcher, reviewer, now);
    return true;
  }
  return false;
}

async function tryHandleSessionOrIssueText(opts: {
  readonly msg: AdminInboundMsg;
  readonly reviewer: PartnerEdReviewer;
  readonly members: readonly MemberRow[];
  readonly reviewables: readonly ProgressReportOut[];
  readonly session: Awaited<ReturnType<typeof getWhatsappSession>>;
  readonly senderPhone: string;
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<boolean> {
  const { msg, reviewer, members, reviewables, session, senderPhone, env, now, fetcher } = opts;
  const txt = msg.messageText.trim();
  const action = session?.pending_action ?? "";
  const site = session?.pending_site ?? "";
  if ((action === "reply_to_site" || action === "admin_issue_changes") && site !== "") {
    if (msg.messageType === "button" || EXIT_SESSION_WORDS.test(txt)) {
      await setWhatsappSessionPending(env.DB_ISSUES, senderPhone, "", "", "", now, "");
      if (/^cancel$/i.test(txt)) return true;
      return tryHandleQuickApprovalText({ txt, msg, reviewer, members, reviewables, env, now, fetcher });
    }
    if (action === "admin_issue_changes") {
      return handleIssueChangesFeedbackReply({ env, fetcher, members, reviewer, siteName: site, msg, now });
    }
    return relayAdminReplyToSiteTeam({ env, fetcher, members, adminName: reviewer.label, adminPhone: reviewer.phone, siteName: site, msg, now });
  }
  return tryHandleQuickApprovalText({ txt, msg, reviewer, members, reviewables, env, now, fetcher });
}

async function dispatchReviewCommand(opts: {
  readonly cmd: ParsedReviewCmd;
  readonly msg: AdminInboundMsg;
  readonly reviewer: PartnerEdReviewer;
  readonly members: readonly MemberRow[];
  readonly reviewables: readonly ProgressReportOut[];
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<void> {
  const { cmd, msg, reviewer, members, reviewables, env, now, fetcher } = opts;
  const resolved = await resolveTargetReports(env.DB_ISSUES, cmd, msg.replyToMsgId, reviewables);
  if (typeof resolved === "string") {
    if (cmd.decision === "approved" && !cmd.approveAll && cmd.siteHint !== "") {
      const issueSite = await resolveCanonicalIssueSite(env, cmd.siteHint, now);
      if (issueSite !== null) {
        await handleApproveIssueFromWhatsapp(env, reviewer, members, issueSite, now, fetcher);
        return;
      }
    }
    await sendNativeText(env, fetcher, reviewer.phone, resolved);
    return;
  }
  if (cmd.decision === "approved") await handleApproveCommand(env, reviewer, members, resolved, now, fetcher);
  else await handleHoldOrRejectCommand({ env, members, reviewer, target: resolved[0]!, decision: cmd.decision, reason: cmd.reason, msg, now, fetcher });
}

export async function tryHandleProgressReviewWebhook(
  msg: AdminInboundMsg,
  members: readonly MemberRow[],
  env: WorkerEnv,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  const senderPhone = normalizePhoneE164(msg.senderPhone);
  const reviewer = resolveAnyAdminAsReviewer(members, senderPhone);
  if (reviewer === undefined) return false;
  const [pending, held, session] = await Promise.all([
    listProgressReportsByStatus(env.DB_ISSUES, env, "pending"),
    listProgressReportsByStatus(env.DB_ISSUES, env, "held"),
    getWhatsappSession(env.DB_ISSUES, senderPhone),
  ]);
  const reviewables = [...pending, ...held];
  if (await handleAdminButtonAction({ msg, reviewer, members, reviewables, env, now, fetcher })) return true;
  const pend = session?.pending_action ?? "";
  if (pend.startsWith("site_iss_") || pend === "site_prog_fix" || pend === "prog_confirm") {
    return false;
  }
  if (await tryHandleSessionOrIssueText({ msg, reviewer, members, reviewables, session, senderPhone, env, now, fetcher })) return true;

  const cmd = parseReviewCommand(msg.messageText, reviewables);
  if (cmd !== null) {
    await dispatchReviewCommand({ cmd, msg, reviewer, members, reviewables, env, now, fetcher });
    return true;
  }

  if (session !== null && (session.pending_action === "admin_feedback" || session.pending_action === "feedback") && session.pending_ref_id !== "") {
    if (/^(preview|brief|status|view full pdf|pdf|full pdf|sites|select site|pending approvals?|approvals?)$/i.test(msg.messageText.trim())) {
      await setWhatsappSessionPending(env.DB_ISSUES, senderPhone, "", "", "", now, "");
      return false;
    }
    return handlePendingFeedbackReply({ env, members, reviewer, reportId: session.pending_ref_id, feedback: msg.messageText.trim(), defaultDecision: parseDecisionPayload(session.pending_payload_json), msg, now, fetcher });
  }
  return false;
}

function parseReviewRequest(actor: TeamMember, rawBody: string): {
  readonly reportId: string;
  readonly decision: "approved" | "held" | "rejected";
  readonly feedback: string;
} {
  if (actor.role !== "admin") throw new HttpError(403, "forbidden", "Admin role required to review progress");
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("obj");
    body = parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "bad_entry", "Invalid JSON payload");
  }
  const reportId = typeof body["report_id"] === "string" ? body["report_id"].trim() : "";
  if (reportId === "") throw new HttpError(400, "bad_entry", "report_id is required");
  const decision = assertValidReviewDecision(body["decision"]);
  if (decision === "approved" && !isFinalApprover(actor)) {
    throw new HttpError(403, "forbidden", `Only ${FINAL_APPROVER_LABEL} can grant final approval.`);
  }
  const feedback = typeof body["feedback"] === "string" ? body["feedback"].trim().slice(0, 400) : "";
  return { reportId, decision, feedback };
}

export async function reviewSiteProgress(
  env: WorkerEnv,
  actor: TeamMember,
  rawBody: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly status: "reviewed"; readonly report: ProgressReportOut; readonly dispatch?: ProgressAutoDispatchOutcome }> {
  const { reportId, decision, feedback } = parseReviewRequest(actor, rawBody);
  const [raw, members] = await Promise.all([
    env.DB_ISSUES.prepare(progressByIdSql).bind(reportId).first<RawProgressRow>(),
    listActiveMemberContacts(env.DB_ISSUES).catch(() => [] as MemberRow[]),
  ]);
  if (raw === null) throw new HttpError(404, "not_found", "Progress report not found");
  const nowUtc = now.toISOString();
  const reviewerLabel = actor.name.trim() || actor.email;
  const selfPhone = members.find((m) => m.email.toLowerCase() === actor.email.toLowerCase())?.whatsapp_phone ?? "";
  await applyReportReviewDb(env.DB_ISSUES, reportId, decision, reviewerLabel, decision === "approved" ? "" : feedback, nowUtc, raw.site_name);
  const baseUpdated = toOutReport(
    { ...raw, approval_status: decision, reviewed_by: reviewerLabel, reviewed_at: nowUtc, review_feedback: decision === "approved" ? "" : feedback },
    env,
  );
  if (decision === "approved") {
    const dispatch = await autoDispatchApprovedProgressReport(env, actor.email, baseUpdated, now, fetcher);
    if (dispatch.sent_count === 0) {
      const msg = `${reviewerLabel} approved ${baseUpdated.site_name}'s Daily Progress (${baseUpdated.financial_pct}%).`;
      await notifyAllOtherAdmins({ env, members, actorPhone: selfPhone, siteName: baseUpdated.site_name, messageText: msg, summaryParam: msg, now, fetcher }).catch(() => {});
    }
    const updated = dispatch.sent_count > 0 ? { ...baseUpdated, dispatched_to_ceo_at: nowUtc } : baseUpdated;
    return { status: "reviewed", report: updated, dispatch };
  }
  if (feedback !== "") {
    await notifySiteTeamOfProgressFeedback(env, baseUpdated, reviewerLabel, decision, feedback, now, fetcher);
  }
  const verb = decision === "held" ? "put on hold" : "rejected";
  const adminMsg = `${reviewerLabel} ${verb} ${baseUpdated.site_name}'s Daily Progress${feedback ? `: "${feedback}"` : "."}`;
  await notifyAllOtherAdmins({ env, members, actorPhone: selfPhone, siteName: baseUpdated.site_name, messageText: adminMsg, summaryParam: adminMsg, now, fetcher }).catch(() => {});
  return { status: "reviewed", report: baseUpdated };
}
