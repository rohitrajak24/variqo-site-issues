// Partner/ED WhatsApp approval & feedback loop + Admin review endpoint for Daily Site Progress.
import type { KeyFetcher, TeamMember, WorkerEnv } from "./auth";
import { HttpError } from "./http";
import type { MemberRow } from "./members";
import {
  assertValidReviewDecision,
  listProgressReportsByStatus,
  notifyOtherReviewers,
  notifySiteTeamOfProgressFeedback,
  resolvePartnerEdReviewers,
  type PartnerEdReviewer,
} from "./progress-workflow-dispatch";
import { toOutReport, type ProgressReportOut, type RawProgressRow } from "./site-progress";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import progressByIdSql from "./sql/progress_by_id.sql";
import progressReviewMsgByWamidSql from "./sql/progress_review_msg_by_wamid.sql";
import progressUpdateReviewSql from "./sql/progress_update_review.sql";
import {
  getWhatsappSession,
  normalizePhoneE164,
  setWhatsappSessionPending,
} from "./whatsapp-session";
import { resolveMetaConfig } from "./whatsapp-meta";
import { normalizeTransport } from "./whatsapp-dispatch";

export interface InboundProgressMsg {
  readonly waMessageId: string;
  readonly replyToMsgId: string;
  readonly senderPhone: string;
  readonly messageText: string;
}

interface ParsedReviewCmd {
  readonly decision: "approved" | "held" | "rejected";
  readonly approveAll: boolean;
  readonly siteHint: string;
  readonly reason: string;
}

function matchSitePrefix(
  rest: string,
  candidates: readonly ProgressReportOut[],
): { readonly siteName: string; readonly reason: string } | null {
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
  if (decision === "approved" && /^all\b/i.test(rest)) {
    return { decision, approveAll: true, siteHint: "", reason: "" };
  }
  if (rest === "") {
    return { decision, approveAll: false, siteHint: "", reason: "" };
  }
  const siteHit = matchSitePrefix(rest, candidates);
  if (siteHit !== null) {
    return { decision, approveAll: false, siteHint: siteHit.siteName, reason: siteHit.reason };
  }
  if (decision !== "approved") {
    return { decision, approveAll: false, siteHint: "", reason: rest };
  }
  return { decision, approveAll: false, siteHint: rest, reason: "" };
}

async function replyToReviewerFree(
  env: WorkerEnv,
  phone: string,
  body: string,
  fetcher: KeyFetcher,
): Promise<void> {
  if (normalizeTransport(env.WHATSAPP_TRANSPORT) !== "meta") return;
  const cfg = resolveMetaConfig(env);
  if (cfg === null) return;
  try {
    await fetcher(`https://graph.facebook.com/${cfg.version}/${cfg.phoneId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: phone.replace(/^\+/, ""), type: "text", text: { body: body.slice(0, 4000) } }),
    });
  } catch {
    // Non-fatal reply confirmation
  }
}

async function resolveTargetReports(
  db: D1Database,
  cmd: ParsedReviewCmd,
  replyToMsgId: string,
  reviewables: readonly ProgressReportOut[],
): Promise<ProgressReportOut[] | string> {
  if (reviewables.length === 0) return "No pending or held Daily Progress reports to review right now.";
  if (cmd.approveAll) return [...reviewables];
  if (cmd.siteHint !== "") {
    const exact = reviewables.find((r) => r.site_name.trim().toLowerCase() === cmd.siteHint.trim().toLowerCase());
    if (exact === undefined) return `No pending Daily Progress report found for site '${cmd.siteHint}'. Pending: ${reviewables.map((r) => r.site_name).join(", ")}`;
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
  const sites = reviewables.map((r) => r.site_name).join(", ");
  return cmd.decision === "approved"
    ? `Multiple sites pending (${sites}). Reply 'Approve All' or 'Approve <Site>'.`
    : `Multiple sites pending (${sites}). Reply '${cmd.decision === "held" ? "Hold" : "Reject"} <Site> <reason>'.`;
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
  allReviewers: readonly PartnerEdReviewer[],
  targets: readonly ProgressReportOut[],
  now: Date,
  fetcher: KeyFetcher,
): Promise<void> {
  const nowUtc = now.toISOString();
  for (const r of targets) {
    await applyReportReviewDb(env.DB_ISSUES, r.report_id, "approved", reviewer.label, "", nowUtc, r.site_name);
  }
  await setWhatsappSessionPending(env.DB_ISSUES, reviewer.phone, "", "", "", now);
  const sitesCsv = targets.map((t) => t.site_name).join(", ");
  await replyToReviewerFree(
    env,
    reviewer.phone,
    `✅ Approved by ${reviewer.label}: ${sitesCsv}. Queued for next 10:00 AM IST CEO & GM send.`,
    fetcher,
  );
  await notifyOtherReviewers(
    env,
    allReviewers,
    reviewer.phone,
    sitesCsv,
    `ℹ️ *${reviewer.label} approved* Daily Progress for *${sitesCsv}* (queued for next 10:00 AM IST CEO & GM send).`,
    `${reviewer.label} approved ${sitesCsv} for 10:00 AM send.`,
    now,
    fetcher,
  );
}

async function handleHoldOrRejectCommand(
  env: WorkerEnv,
  reviewer: PartnerEdReviewer,
  allReviewers: readonly PartnerEdReviewer[],
  target: ProgressReportOut,
  decision: "held" | "rejected",
  reason: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<void> {
  const nowUtc = now.toISOString();
  await applyReportReviewDb(env.DB_ISSUES, target.report_id, decision, reviewer.label, reason, nowUtc, target.site_name);
  const icon = decision === "rejected" ? "❌" : "⏸️";
  const verb = decision === "rejected" ? "rejected" : "held";
  if (reason === "") {
    await setWhatsappSessionPending(env.DB_ISSUES, reviewer.phone, "feedback", target.report_id, target.site_name, now);
    await replyToReviewerFree(
      env,
      reviewer.phone,
      `${icon} ${target.site_name} marked *${verb}* by ${reviewer.label}. Reply with your feedback message to send directly to the ${target.site_name} site team:`,
      fetcher,
    );
    return;
  }
  await setWhatsappSessionPending(env.DB_ISSUES, reviewer.phone, "", "", "", now);
  const notified = await notifySiteTeamOfProgressFeedback(env, target, reviewer.label, decision, reason, now, fetcher);
  await replyToReviewerFree(
    env,
    reviewer.phone,
    `${icon} ${target.site_name} marked *${verb}* by ${reviewer.label}. Feedback sent to ${notified} site team member(s).`,
    fetcher,
  );
  await notifyOtherReviewers(
    env,
    allReviewers,
    reviewer.phone,
    target.site_name,
    `ℹ️ *${reviewer.label} ${verb}* *${target.site_name}* Daily Progress.\n*Feedback:* ${reason}`,
    `${reviewer.label} ${verb} ${target.site_name}: ${reason}`,
    now,
    fetcher,
  );
}

async function handlePendingFeedbackReply(
  env: WorkerEnv,
  reviewer: PartnerEdReviewer,
  allReviewers: readonly PartnerEdReviewer[],
  reportId: string,
  feedback: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  const raw = await env.DB_ISSUES.prepare(progressByIdSql).bind(reportId).first<RawProgressRow>();
  await setWhatsappSessionPending(env.DB_ISSUES, reviewer.phone, "", "", "", now);
  if (raw === null) return false;
  const report = toOutReport(raw, env);
  const decision = report.approval_status === "rejected" ? "rejected" : "held";
  await applyReportReviewDb(env.DB_ISSUES, report.report_id, decision, reviewer.label, feedback, now.toISOString(), report.site_name);
  const notified = await notifySiteTeamOfProgressFeedback(env, report, reviewer.label, decision, feedback, now, fetcher);
  await replyToReviewerFree(
    env,
    reviewer.phone,
    `✅ Feedback saved & sent to ${notified} ${report.site_name} site team member(s).`,
    fetcher,
  );
  await notifyOtherReviewers(
    env,
    allReviewers,
    reviewer.phone,
    report.site_name,
    `ℹ️ *${reviewer.label} feedback on ${report.site_name}:* ${feedback} _(Sent to site team)_`,
    `${reviewer.label} sent feedback on ${report.site_name}: ${feedback}`,
    now,
    fetcher,
  );
  return true;
}

export async function tryHandleProgressReviewWebhook(
  msg: InboundProgressMsg,
  members: readonly MemberRow[],
  env: WorkerEnv,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  const reviewers = resolvePartnerEdReviewers(members);
  const senderPhone = normalizePhoneE164(msg.senderPhone);
  const reviewer = reviewers.find((r) => r.phone !== "" && r.phone === senderPhone);
  if (reviewer === undefined) return false;

  const [pending, held, session] = await Promise.all([
    listProgressReportsByStatus(env.DB_ISSUES, env, "pending"),
    listProgressReportsByStatus(env.DB_ISSUES, env, "held"),
    getWhatsappSession(env.DB_ISSUES, senderPhone),
  ]);
  const reviewables = [...pending, ...held];
  const cmd = parseReviewCommand(msg.messageText, reviewables);
  if (cmd !== null) {
    const resolved = await resolveTargetReports(env.DB_ISSUES, cmd, msg.replyToMsgId, reviewables);
    if (typeof resolved === "string") {
      await replyToReviewerFree(env, reviewer.phone, resolved, fetcher);
      return true;
    }
    if (cmd.decision === "approved") {
      await handleApproveCommand(env, reviewer, reviewers, resolved, now, fetcher);
    } else {
      await handleHoldOrRejectCommand(env, reviewer, reviewers, resolved[0]!, cmd.decision, cmd.reason, now, fetcher);
    }
    return true;
  }

  if (session !== null && session.pending_action === "feedback" && session.pending_ref_id !== "") {
    if (/^(preview|brief|status|view full pdf|pdf|full pdf|sites|select site)$/i.test(msg.messageText.trim())) {
      await setWhatsappSessionPending(env.DB_ISSUES, senderPhone, "", "", "", now);
      return false;
    }
    return handlePendingFeedbackReply(env, reviewer, reviewers, session.pending_ref_id, msg.messageText.trim(), now, fetcher);
  }
  return false;
}

export async function reviewSiteProgress(
  env: WorkerEnv,
  actor: TeamMember,
  rawBody: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly status: "reviewed"; readonly report: ProgressReportOut }> {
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
  const feedback = typeof body["feedback"] === "string" ? body["feedback"].trim().slice(0, 400) : "";

  const raw = await env.DB_ISSUES.prepare(progressByIdSql).bind(reportId).first<RawProgressRow>();
  if (raw === null) throw new HttpError(404, "not_found", "Progress report not found");
  const nowUtc = now.toISOString();
  const reviewerLabel = actor.name.trim() || actor.email;
  await applyReportReviewDb(env.DB_ISSUES, reportId, decision, reviewerLabel, decision === "approved" ? "" : feedback, nowUtc, raw.site_name);
  const updated = toOutReport(
    { ...raw, approval_status: decision, reviewed_by: reviewerLabel, reviewed_at: nowUtc, review_feedback: decision === "approved" ? "" : feedback },
    env,
  );
  if (decision !== "approved" && feedback !== "") {
    await notifySiteTeamOfProgressFeedback(env, updated, reviewerLabel, decision, feedback, now, fetcher);
  }
  return { status: "reviewed", report: updated };
}
