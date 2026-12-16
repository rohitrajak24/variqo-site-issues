// Daily Site Progress persistence (append-only D1), PNG scorecard R2 cache & WhatsApp dispatch.
import { FINAL_APPROVER_LABEL } from "./approval-gate";
import { sendApproverCopyPdf } from "./approver-notify";
import { canWriteSiteData, hasAllSiteReadScope, type KeyFetcher, type TeamMember, type WorkerEnv } from "./auth";
import { formatDailyProgressClientBrief } from "./brief-formatter";
import { istToday, istYesterday } from "./dates";
import { HttpError } from "./http";
import { listActiveMemberContacts } from "./members";
import { buildProgressPdfBytes } from "./progress-pdf-generator";
import {
  calcProgressPct,
  formatProgressWhatsappMessage,
  type ProgressActivity,
  type ProgressReportData,
} from "./progress-card-svg";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import progressByIdSql from "./sql/progress_by_id.sql";
import progressFindCurrentSql from "./sql/progress_find_current.sql";
import progressInsertSql from "./sql/progress_insert.sql";
import progressListCurrentSql from "./sql/progress_list_current.sql";
import progressMarkDispatchedSql from "./sql/progress_mark_dispatched.sql";
import progressMarkSupersededSql from "./sql/progress_mark_superseded.sql";
import { normalizeTransport } from "./whatsapp-dispatch";
import { fetchAllChannels } from "./whatsapp-routes";
import { sendSmartWhatsapp } from "./whatsapp-session";

export type ProgressApprovalStatus = "pending" | "approved" | "held" | "rejected";

export interface ProgressReportOut extends ProgressReportData {
  readonly financial_pct: number;
  readonly whatsapp_text: string;
  readonly card_url: string;
  readonly pdf_url: string;
  readonly card_r2_key: string;
  readonly approval_status: ProgressApprovalStatus;
  readonly reviewed_by: string;
  readonly reviewed_at: string;
  readonly review_feedback: string;
  readonly dispatched_to_ceo_at: string;
}

export interface RawProgressRow {
  readonly report_id: string;
  readonly site_name: string;
  readonly report_date: string;
  readonly greeting: string;
  readonly plan_month_cr: number;
  readonly plan_till_date_cr: number;
  readonly achieved_till_date_cr: number;
  readonly achieved_day_cr: number;
  readonly activities_json: string;
  readonly remarks: string;
  readonly card_r2_key: string;
  readonly entered_by: string;
  readonly entered_utc: string;
  readonly approval_status?: string;
  readonly reviewed_by?: string;
  readonly reviewed_at?: string;
  readonly review_feedback?: string;
  readonly dispatched_to_ceo_at?: string;
}

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ACTIVITIES = 30;

function bad(detail: string): HttpError {
  return new HttpError(400, "bad_entry", detail);
}

function nonNegNum(val: unknown, label: string): number {
  const n = typeof val === "number" ? val : typeof val === "string" ? Number(val) : NaN;
  if (!Number.isFinite(n) || n < 0) throw bad(`${label} must be a non-negative number`);
  return Math.round(n * 10_000) / 10_000;
}

function canAccessSite(member: TeamMember, siteName: string): boolean {
  if (hasAllSiteReadScope(member.role)) return true;
  const clean = siteName.trim().toLowerCase();
  return member.allowedSites.some((s) => s.trim().toLowerCase() === clean);
}

function cleanStr(val: unknown, maxLen: number): string {
  return typeof val === "string" ? val.replaceAll(/[\r\n\t]+/g, " ").trim().slice(0, maxLen) : "";
}

function parseActivitiesArray(raw: unknown): ProgressActivity[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ACTIVITIES) {
    throw bad(`activities must have between 1 and ${MAX_ACTIVITIES} rows`);
  }
  const out: ProgressActivity[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw bad("Invalid activity item");
    const obj = item as Record<string, unknown>;
    const name = cleanStr(obj["name"], 64);
    if (name === "") throw bad("Each activity requires a name");
    out.push({
      name,
      unit: cleanStr(obj["unit"], 24),
      plan_ftm: nonNegNum(obj["plan_ftm"], `${name} Plan FTM`),
      ach_ftm: nonNegNum(obj["ach_ftm"], `${name} Ach FTM`),
      ach_day: nonNegNum(obj["ach_day"], `${name} Today`),
      ...(obj["hidden"] === true ? { hidden: true } : {}),
    });
  }
  return out;
}

function parseSavedActivitiesJson(raw: string): ProgressActivity[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ProgressActivity[]) : [];
  } catch {
    return [];
  }
}

function apiPathPrefix(env: WorkerEnv): string {
  const raw = (env.PUBLIC_API_BASE_URL ?? "/api/v2").trim();
  try {
    return new URL(raw, "https://variqo.invalid").pathname.replace(/\/+$/, "");
  } catch {
    return "/api/v2";
  }
}

export function normalizeApprovalStatus(raw: string | undefined): ProgressApprovalStatus {
  if (raw === "approved" || raw === "held" || raw === "rejected") return raw;
  return "pending";
}

export function toOutReport(raw: RawProgressRow, env: WorkerEnv): ProgressReportOut {
  const activities = parseSavedActivitiesJson(raw.activities_json);
  const approvalStatus = normalizeApprovalStatus(raw.approval_status);
  const reviewedBy = raw.reviewed_by ?? "";
  const reviewedAt = raw.reviewed_at ?? "";
  const reviewFeedback = raw.review_feedback ?? "";
  const dispatchedAt = raw.dispatched_to_ceo_at ?? "";
  const data: ProgressReportData = {
    report_id: raw.report_id,
    site_name: raw.site_name,
    report_date: raw.report_date,
    greeting: raw.greeting,
    plan_month_cr: Number(raw.plan_month_cr) || 0,
    plan_till_date_cr: Number(raw.plan_till_date_cr) || 0,
    achieved_till_date_cr: Number(raw.achieved_till_date_cr) || 0,
    achieved_day_cr: Number(raw.achieved_day_cr) || 0,
    activities,
    remarks: raw.remarks,
    entered_by: raw.entered_by,
    entered_utc: raw.entered_utc,
    approval_status: approvalStatus,
    reviewed_by: reviewedBy,
    reviewed_at: reviewedAt,
    review_feedback: reviewFeedback,
    dispatched_to_ceo_at: dispatchedAt,
  };
  return {
    ...data,
    financial_pct: calcProgressPct(data.achieved_till_date_cr, data.plan_month_cr),
    whatsapp_text: formatProgressWhatsappMessage(data).messageText,
    card_url: `${apiPathPrefix(env)}/progress/card?id=${encodeURIComponent(raw.report_id)}`,
    pdf_url: `${apiPathPrefix(env)}/progress/pdf?id=${encodeURIComponent(raw.report_id)}`,
    card_r2_key: raw.card_r2_key,
    approval_status: approvalStatus,
    reviewed_by: reviewedBy,
    reviewed_at: reviewedAt,
    review_feedback: reviewFeedback,
    dispatched_to_ceo_at: dispatchedAt,
  };
}

function newProgressId(now: Date): string {
  const stamp = now.toISOString().replaceAll(/[-:T.Z]/g, "").slice(0, 14);
  const rand = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  return `PR${stamp}${rand}`;
}

function parseProgressPayload(rawBody: string, now: Date): {
  readonly siteName: string;
  readonly reportDate: string;
  readonly greeting: string;
  readonly planMonthCr: number;
  readonly planTillDateCr: number;
  readonly achievedTillDateCr: number;
  readonly achievedDayCr: number;
  readonly activities: readonly ProgressActivity[];
  readonly remarks: string;
} {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("obj");
    body = parsed as Record<string, unknown>;
  } catch {
    throw bad("Invalid JSON payload");
  }
  const siteName = cleanStr(body["site_name"], 80);
  if (siteName === "") throw bad("site_name is required");
  const reportDate = cleanStr(body["report_date"], 20) || istYesterday(now);
  if (!PLAIN_DATE.test(reportDate)) throw bad("report_date must be YYYY-MM-DD");
  return {
    siteName,
    reportDate,
    greeting: cleanStr(body["greeting"], 80),
    planMonthCr: nonNegNum(body["plan_month_cr"], "plan_month_cr"),
    planTillDateCr: nonNegNum(body["plan_till_date_cr"], "plan_till_date_cr"),
    achievedTillDateCr: nonNegNum(body["achieved_till_date_cr"], "achieved_till_date_cr"),
    achievedDayCr: nonNegNum(body["achieved_day_cr"], "achieved_day_cr"),
    activities: parseActivitiesArray(body["activities"]),
    remarks: cleanStr(body["remarks"], 300),
  };
}

export async function listSiteProgressForMember(
  db: D1Database,
  member: TeamMember,
  env: WorkerEnv,
  now: Date,
): Promise<{ readonly as_on: string; readonly rows: readonly ProgressReportOut[] }> {
  const res = await db.prepare(progressListCurrentSql).all<RawProgressRow>();
  const rows = res.results.filter((r) => canAccessSite(member, r.site_name)).map((r) => toOutReport(r, env));
  return { as_on: istToday(now), rows };
}

export async function saveSiteProgress(
  env: WorkerEnv,
  member: TeamMember,
  rawBody: string,
  now: Date,
): Promise<{ readonly status: "saved"; readonly report: ProgressReportOut; readonly resubmitted_from?: ProgressApprovalStatus }> {
  if (!canWriteSiteData(member.role)) throw new HttpError(403, "forbidden", "Read-only members cannot submit progress");
  const parsed = parseProgressPayload(rawBody, now);
  if (!canAccessSite(member, parsed.siteName)) throw new HttpError(403, "forbidden", "Site outside your assigned scope");

  const existing = await env.DB_ISSUES.prepare(progressFindCurrentSql)
    .bind(parsed.siteName, parsed.reportDate)
    .first<{ report_id: string; approval_status?: string; reviewed_by?: string }>();
  const prevStatus = normalizeApprovalStatus(existing?.approval_status);
  const reportId = newProgressId(now);
  const enteredUtc = now.toISOString();
  const cardR2Key = "";
  const actsJson = JSON.stringify(parsed.activities);
  const stmts = [
    ...(existing !== null ? [env.DB_ISSUES.prepare(progressMarkSupersededSql).bind(existing.report_id)] : []),
    env.DB_ISSUES.prepare(progressInsertSql).bind(
      reportId, parsed.siteName, parsed.reportDate, parsed.greeting, parsed.planMonthCr, parsed.planTillDateCr,
      parsed.achievedTillDateCr, parsed.achievedDayCr, actsJson, parsed.remarks, cardR2Key, member.email, enteredUtc, existing?.report_id ?? null,
    ),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(enteredUtc, member.email, "progress_saved", `${parsed.siteName}/${reportId}`, JSON.stringify({ report_date: parsed.reportDate, activities: parsed.activities.length })),
  ];
  await env.DB_ISSUES.batch(stmts);
  const rawRow: RawProgressRow = {
    report_id: reportId, site_name: parsed.siteName, report_date: parsed.reportDate, greeting: parsed.greeting,
    plan_month_cr: parsed.planMonthCr, plan_till_date_cr: parsed.planTillDateCr, achieved_till_date_cr: parsed.achievedTillDateCr,
    achieved_day_cr: parsed.achievedDayCr, activities_json: actsJson, remarks: parsed.remarks, card_r2_key: cardR2Key,
    entered_by: member.email, entered_utc: enteredUtc, approval_status: "pending", reviewed_by: "", reviewed_at: "", review_feedback: "", dispatched_to_ceo_at: "",
  };
  const out: { readonly status: "saved"; readonly report: ProgressReportOut; readonly resubmitted_from?: ProgressApprovalStatus } =
    existing !== null && (prevStatus === "held" || prevStatus === "rejected")
      ? { status: "saved", report: toOutReport(rawRow, env), resubmitted_from: prevStatus }
      : { status: "saved", report: toOutReport(rawRow, env) };
  return out;
}

export async function serveProgressPdf(reportId: string, env: WorkerEnv, member: TeamMember): Promise<Response> {
  const cleanId = reportId.trim();
  if (cleanId === "") throw bad("report id is required");
  const raw = await env.DB_ISSUES.prepare(progressByIdSql).bind(cleanId).first<RawProgressRow>();
  if (raw === null) throw new HttpError(404, "not_found", "Progress report not found");
  if (!canAccessSite(member, raw.site_name)) throw new HttpError(403, "forbidden", "Site outside your scope");
  const reports = [toOutReport(raw, env)];
  const slug = raw.site_name.replaceAll(/[^A-Za-z0-9_-]+/g, "_");
  const filename = `Progress_Sheet_${slug}_${raw.report_date}.pdf`;
  const pdf = buildProgressPdfBytes(reports, raw.report_date);
  const copy = new Uint8Array(pdf.byteLength);
  copy.set(pdf);
  return new Response(copy.buffer, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${filename}"`,
      "cache-control": "private, max-age=120",
    },
  });
}

export type ProgressDispatchAudience = "self" | "leadership" | "ceo" | "ceo_only" | "gm_only" | "ceo_gm" | "both";

interface ProgressTarget {
  readonly name: string;
  readonly target: string;
  readonly role: "ceo" | "admin" | "gm";
}

async function appendCeoProgressTargets(
  env: WorkerEnv,
  siteName: string,
  opts: { readonly includeCeo: boolean; readonly includeGm: boolean },
  add: (name: string, target: string, role: "ceo" | "admin" | "gm") => void,
): Promise<void> {
  const channels = await fetchAllChannels(env.DB_ISSUES);
  const siteLower = siteName.trim().toLowerCase();
  for (const ch of channels) {
    if (ch.active !== 1 || !ch.allowed_sites.some((s) => s.trim().toLowerCase() === siteLower)) continue;
    if (opts.includeCeo && ch.ceo_target !== "") add(ch.ceo_name, ch.ceo_target, "ceo");
    if (opts.includeGm) for (const cc of ch.cc_targets) add(cc.name, cc.target, "gm");
  }
  if (opts.includeGm) {
    const gmTarget = (env.GM_PLANNING_TARGET ?? "").trim();
    if (gmTarget !== "") add((env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More", gmTarget, "gm");
  }
}

const CEO_AUDIENCES = new Set<ProgressDispatchAudience>(["ceo", "ceo_only", "ceo_gm", "both"]);
const GM_AUDIENCES = new Set<ProgressDispatchAudience>(["ceo", "gm_only", "ceo_gm", "both"]);

async function resolveProgressTargets(
  env: WorkerEnv,
  member: TeamMember,
  siteName: string,
  audience: ProgressDispatchAudience,
): Promise<ProgressTarget[]> {
  const out: ProgressTarget[] = [];
  const seen = new Set<string>();
  const add = (name: string, target: string, role: "ceo" | "admin" | "gm"): void => {
    const clean = target.trim();
    if (clean !== "" && !seen.has(clean)) {
      seen.add(clean);
      out.push({ name, target: clean, role });
    }
  };
  const members = await listActiveMemberContacts(env.DB_ISSUES);
  if (audience === "self") {
    const self = members.find((m) => m.email.toLowerCase() === member.email.toLowerCase());
    add(self?.name ?? member.name, self?.whatsapp_phone ?? member.whatsappPhone ?? "", "admin");
    return out;
  }
  if (audience === "leadership" || audience === "both") {
    members.filter((m) => hasAllSiteReadScope(m.role)).forEach((m) => add(m.name, m.whatsapp_phone, "admin"));
  }
  const includeCeo = CEO_AUDIENCES.has(audience);
  const includeGm = GM_AUDIENCES.has(audience);
  if (includeCeo || includeGm) await appendCeoProgressTargets(env, siteName, { includeCeo, includeGm }, add);
  return out;
}

interface ProgressSendTargetResult {
  readonly recipient_name: string;
  readonly target: string;
  readonly status: string;
  readonly error_detail: string;
}

async function dispatchProgressPdfToTargets(opts: {
  readonly env: WorkerEnv;
  readonly report: ProgressReportOut;
  readonly targets: readonly ProgressTarget[];
  readonly audience: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<ProgressSendTargetResult[]> {
  const { env, report, targets, audience, now, fetcher } = opts;
  const pdfBytes = buildProgressPdfBytes([report], report.report_date);
  const slug = report.site_name.replaceAll(/[^A-Za-z0-9_-]+/g, "_");
  const filename = `Progress_Sheet_${slug}_${report.report_date}.pdf`;
  const tpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";
  const pct = calcProgressPct(report.achieved_till_date_cr, report.plan_month_cr);
  const payload = formatDailyProgressClientBrief(report.site_name, report.report_date, pct);
  const results: ProgressSendTargetResult[] = [];
  for (const t of targets) {
    const res = await sendSmartWhatsapp(
      env,
      {
        refId: report.report_id,
        siteName: report.site_name,
        channelKey: `progress_${audience}`,
        recipientName: t.name,
        recipientRole: t.role === "ceo" ? "ceo" : "cc",
        target: t.target,
        messageText: payload.messageText,
        templateParams: payload.templateParams,
        templateName: tpl,
        otherCeoSites: [],
        mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename, kind: "document" },
      },
      fetcher,
      now,
    );
    results.push({ recipient_name: t.name, target: t.target, status: res.status, error_detail: res.errorDetail });
  }
  return results;
}

export interface ProgressAutoDispatchOutcome {
  readonly attempted: boolean;
  readonly sent_count: number;
  readonly total_count: number;
  readonly transport: string;
  readonly results: readonly ProgressSendTargetResult[];
  readonly skipped_reason?: string;
}

async function appendProgressApproverCopies(opts: {
  readonly env: WorkerEnv;
  readonly report: ProgressReportOut;
  readonly approvedByName: string;
  readonly audienceLabel: string;
  readonly excludePhones: readonly string[];
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<ProgressSendTargetResult[]> {
  const { env, report, approvedByName, audienceLabel, excludePhones, now, fetcher } = opts;
  const members = await listActiveMemberContacts(env.DB_ISSUES);
  const slug = report.site_name.replaceAll(/[^A-Za-z0-9_-]+/g, "_");
  const pdfBytes = buildProgressPdfBytes([report], report.report_date);
  const copies = await sendApproverCopyPdf({
    env,
    members,
    siteName: report.site_name,
    asOn: report.report_date,
    sheetTitle: "Daily Progress",
    approvedByName,
    audienceLabel,
    pdfBytes,
    filename: `Progress_Sheet_${slug}_${report.report_date}.pdf`,
    excludePhones,
    now,
    fetcher,
  });
  return copies.map((c) => ({
    recipient_name: c.recipient_name,
    target: c.target,
    status: c.status,
    error_detail: c.error_detail,
  }));
}

export async function autoDispatchApprovedProgressReport(
  env: WorkerEnv,
  actorEmail: string,
  report: ProgressReportOut,
  now: Date,
  fetcher: KeyFetcher,
): Promise<ProgressAutoDispatchOutcome> {
  const out: ProgressTarget[] = [];
  const seen = new Set<string>();
  await appendCeoProgressTargets(env, report.site_name, { includeCeo: true, includeGm: true }, (name, target, role) => {
    const clean = target.trim();
    if (clean !== "" && !seen.has(clean)) {
      seen.add(clean);
      out.push({ name, target: clean, role });
    }
  });
  const transport = normalizeTransport(env.WHATSAPP_TRANSPORT);
  if (out.length === 0) {
    return { attempted: false, sent_count: 0, total_count: 0, transport, results: [], skipped_reason: `No CEO or GM WhatsApp number configured for ${report.site_name} yet.` };
  }
  const baseResults = await dispatchProgressPdfToTargets({ env, report, targets: out, audience: "ceo_gm", now, fetcher });
  const baseSent = baseResults.some((r) => r.status === "sent" || r.status === "queued");
  const copyResults = baseSent
    ? await appendProgressApproverCopies({ env, report, approvedByName: report.reviewed_by || "Partner/ED", audienceLabel: "CEO & GM", excludePhones: [...seen], now, fetcher })
    : [];
  const results = [...baseResults, ...copyResults];
  const sentCount = results.filter((r) => r.status === "sent" || r.status === "queued").length;
  const auditDetail = JSON.stringify({ site_name: report.site_name, audience: "ceo_gm", approved_by: report.reviewed_by, sent_count: sentCount, count: results.length });
  const stmts = [
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(now.toISOString(), actorEmail, "progress_auto_send_on_approve", report.report_id, auditDetail),
  ];
  if (sentCount > 0) stmts.push(env.DB_ISSUES.prepare(progressMarkDispatchedSql).bind(now.toISOString(), report.report_id));
  await env.DB_ISSUES.batch(stmts);
  return { attempted: true, sent_count: sentCount, total_count: results.length, transport, results };
}

const VALID_PROGRESS_AUDIENCES = new Set<ProgressDispatchAudience>(["self", "leadership", "ceo", "ceo_only", "gm_only", "ceo_gm", "both"]);

function parseSendProgressReq(rawBody: string): {
  readonly reportId: string;
  readonly audience: ProgressDispatchAudience;
} {
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    throw bad("Invalid JSON payload");
  }
  const reportId = cleanStr(body["report_id"], 80);
  if (reportId === "") throw bad("report_id is required");
  const rawAud = cleanStr(body["audience"], 20) || "self";
  const audience = VALID_PROGRESS_AUDIENCES.has(rawAud as ProgressDispatchAudience) ? (rawAud as ProgressDispatchAudience) : "self";
  return { reportId, audience };
}

const EXTERNAL_AUDIENCES = new Set<ProgressDispatchAudience>(["ceo", "ceo_only", "gm_only", "ceo_gm", "both"]);

function progressAudienceLabel(audience: ProgressDispatchAudience): string {
  if (audience === "ceo_only") return "CEO";
  if (audience === "gm_only") return "GM";
  return "CEO & GM";
}

export async function sendSiteProgressWhatsapp(
  env: WorkerEnv,
  member: TeamMember,
  rawBody: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<{
  readonly status: "dispatched";
  readonly transport: string;
  readonly report_id: string;
  readonly audience: string;
  readonly results: readonly ProgressSendTargetResult[];
}> {
  if (member.role !== "admin") throw new HttpError(403, "forbidden", "Admin role required to dispatch progress WhatsApp");
  const { reportId, audience } = parseSendProgressReq(rawBody);
  const raw = await env.DB_ISSUES.prepare(progressByIdSql).bind(reportId).first<RawProgressRow>();
  if (raw === null) throw new HttpError(404, "not_found", "Progress report not found");
  const report = toOutReport(raw, env);
  const toExternal = EXTERNAL_AUDIENCES.has(audience);
  if (toExternal && report.approval_status !== "approved") {
    throw new HttpError(409, "approval_required", `Final approval from ${FINAL_APPROVER_LABEL} is required before sending to CEO.`);
  }
  const targets = await resolveProgressTargets(env, member, report.site_name, audience);
  if (toExternal && targets.length === 0) {
    throw new HttpError(400, "bad_entry", `No CEO or GM WhatsApp number configured for ${report.site_name}.`);
  }
  const baseResults = await dispatchProgressPdfToTargets({ env, report, targets, audience, now, fetcher });
  const baseSent = toExternal && baseResults.some((r) => r.status === "sent" || r.status === "queued");
  const copyResults = baseSent
    ? await appendProgressApproverCopies({ env, report, approvedByName: report.reviewed_by || "Partner/ED", audienceLabel: progressAudienceLabel(audience), excludePhones: targets.map((t) => t.target), now, fetcher })
    : [];
  const results = [...baseResults, ...copyResults];
  const auditDetail = JSON.stringify({ site_name: report.site_name, audience, approved_by: report.reviewed_by, count: results.length });
  const stmts = [
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(now.toISOString(), member.email, toExternal ? "progress_manual_send_ceo" : "progress_whatsapp_sent", report.report_id, auditDetail),
  ];
  if (toExternal && results.some((r) => r.status === "sent" || r.status === "queued")) {
    stmts.push(env.DB_ISSUES.prepare(progressMarkDispatchedSql).bind(now.toISOString(), report.report_id));
  }
  await env.DB_ISSUES.batch(stmts);
  return { status: "dispatched", transport: normalizeTransport(env.WHATSAPP_TRANSPORT), report_id: report.report_id, audience, results };
}
