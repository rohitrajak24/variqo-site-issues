// Site-wise Site Issue Sheet PDF serving, Partner/ED final approval gate & instant/manual CEO+GM PDF dispatch.
import { FINAL_APPROVER_LABEL, isFinalApprover } from "./approval-gate";
import { notifyAllOtherAdmins, notifyApproversOfSiteIssueSubmission, sendApproverCopyPdf } from "./approver-notify";
import { canWriteSiteData, hasAllSiteReadScope, type KeyFetcher, type TeamMember, type WorkerEnv } from "./auth";
import { collectGmWhatsappTargets, isRecentlyClosed, persistRunAndDispatches } from "./automation";
import { buildDispatchRecord, loadSignedAttachmentMap, newAutoId, type PendingDispatchRecord } from "./automation-helpers";
import { collectDistinctSites, dispatchSingleCeoSite, dispatchSingleGmSite, filterSingleSiteRows, mergeEmailAttachments, siteSlug, siteSlugLower } from "./automation-site-pdfs";
import { istToday } from "./dates";
import { dispatchEmailMessage, normalizeEmailTransport } from "./email-dispatch";
import { HttpError } from "./http";
import { listActiveMemberContacts } from "./members";
import { formatShortDate } from "./pdf-card-draw";
import { buildVariqoIssuesPdfBytes } from "./pdf-generator";
import { countTodayIssueChanges } from "./brief-formatter";
import { listSiteIssues, type SiteIssueRow } from "./site-issues";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import siteIssueApprovalGetSql from "./sql/site_issue_approval_get.sql";
import siteIssueApprovalMarkSentSql from "./sql/site_issue_approval_mark_sent.sql";
import siteIssueApprovalsByDateSql from "./sql/site_issue_approvals_by_date.sql";
import siteIssueApprovalUpsertSql from "./sql/site_issue_approval_upsert.sql";
import { normalizeTransport } from "./whatsapp-dispatch";
import { dispatchIssueChangesFeedback } from "./whatsapp-approvals-flow";
import { fetchAllChannels, type WhatsappChannel } from "./whatsapp-routes";
import { normalizePhoneE164, sendSmartWhatsapp } from "./whatsapp-session";

export type IssueDispatchAudience = "both" | "ceo_only" | "gm_only";

export interface SiteIssueApprovalRow {
  readonly site_name: string;
  readonly approval_date: string;
  readonly status: "approved" | "revoked";
  readonly approved_by: string;
  readonly approved_by_name: string;
  readonly approved_utc: string;
  readonly last_sent_utc: string;
  readonly last_sent_by: string;
}

export interface IssueSendTargetResult {
  readonly recipient_name: string;
  readonly target: string;
  readonly status: string;
  readonly error_detail: string;
}

export interface IssueAutoDispatchOutcome {
  readonly attempted: boolean;
  readonly transport: string;
  readonly results: readonly IssueSendTargetResult[];
  readonly skipped_reason?: string;
}

function parseJsonObj(rawBody: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("obj");
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "bad_entry", "Invalid JSON payload");
  }
}

function strField(obj: Record<string, unknown>, key: string): string {
  return typeof obj[key] === "string" ? obj[key].trim() : "";
}

function canMemberReadSite(member: TeamMember, siteName: string): boolean {
  if (hasAllSiteReadScope(member.role)) return true;
  const want = siteName.trim().toLowerCase();
  return member.allowedSites.some((s) => s.trim().toLowerCase() === want);
}

export async function serveSiteIssuesPdf(
  env: WorkerEnv,
  member: TeamMember,
  rawSite: string,
  now: Date,
): Promise<Response> {
  const site = rawSite.trim();
  if (site === "") throw new HttpError(400, "bad_entry", "site is required");
  if (!canMemberReadSite(member, site)) throw new HttpError(403, "forbidden", "Site outside your scope");

  const list = await listSiteIssues(env.DB_ISSUES, null, true, now);
  const readyRows = filterSingleSiteRows(list.rows.filter((r) => r.resolved === 0 && r.client_hold === 0), site);
  const closedRows = filterSingleSiteRows(list.rows.filter((r) => isRecentlyClosed(r, now)), site);
  const signedUrls = await loadSignedAttachmentMap(env, [...readyRows, ...closedRows], now);
  const pdf = buildVariqoIssuesPdfBytes({
    scopeLabel: site,
    asOn: list.as_on,
    rows: readyRows,
    closedRows,
    showCeoCol: false,
    attachmentUrls: signedUrls,
  });
  const copy = new Uint8Array(pdf.byteLength);
  copy.set(pdf);
  return new Response(copy.buffer, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="Site_Issue_Sheet_${siteSlug(site)}_${list.as_on}.pdf"`,
      "cache-control": "private, no-store",
    },
  });
}

export async function listSiteIssueApprovals(
  db: D1Database,
  actor: TeamMember,
  now: Date,
): Promise<{ readonly as_on: string; readonly approvals: readonly SiteIssueApprovalRow[] }> {
  if (!hasAllSiteReadScope(actor.role)) throw new HttpError(403, "forbidden", "admin or manager role required");
  const asOn = istToday(now);
  const res = await db.prepare(siteIssueApprovalsByDateSql).bind(asOn).all<SiteIssueApprovalRow>();
  return { as_on: asOn, approvals: res.results };
}

function findChannelForSite(channels: readonly WhatsappChannel[], siteName: string): WhatsappChannel | undefined {
  const want = siteName.trim().toLowerCase();
  return channels.find((c) => c.active === 1 && c.allowed_sites.some((s) => s.trim().toLowerCase() === want));
}

async function dispatchCeoAndGmForSite(opts: {
  readonly env: WorkerEnv;
  readonly siteName: string;
  readonly channel: WhatsappChannel | undefined;
  readonly channels: readonly WhatsappChannel[];
  readonly gmTargets: ReadonlyArray<{ readonly name: string; readonly target: string }>;
  readonly readyRows: readonly SiteIssueRow[];
  readonly closedRows: readonly SiteIssueRow[];
  readonly signedUrls: ReadonlyMap<string, string>;
  readonly asOn: string;
  readonly gmName: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<PendingDispatchRecord[]> {
  const { env, siteName, channel, channels, gmTargets, readyRows, closedRows, signedUrls, asOn, gmName, now, fetcher } = opts;
  const records: PendingDispatchRecord[] = [];
  if (channel !== undefined && channel.ceo_target.trim() !== "") {
    const otherSites = channels.filter((c) => c.channel_key !== channel.channel_key).flatMap((c) => c.allowed_sites);
    const ceoRes = await dispatchSingleCeoSite({ env, site: siteName, channel, otherSites, readyRows, closedRows, signedUrls, asOn, gmName, triggerSource: "manual", now, fetcher });
    records.push(...ceoRes.records);
    if (ceoRes.pdf !== undefined && channel.ceo_email.trim() !== "" && normalizeEmailTransport(env.EMAIL_TRANSPORT) !== "off") {
      const emailRes = await dispatchEmailMessage(env, { to: [channel.ceo_email.trim()], subject: `Site Issue Sheet (${asOn}) - ${siteName}`, text: `Attached is the Site Issue Sheet for ${siteName}.`, attachments: mergeEmailAttachments([ceoRes.pdf], ceoRes.loaded) }, fetcher);
      const scoped = filterSingleSiteRows(readyRows, siteName);
      records.push(buildDispatchRecord(newAutoId("BD", now), { scopeKey: channel.channel_key, scopeLabel: siteName, recipientName: channel.ceo_name, channel: "email", target: channel.ceo_email.trim(), r2Key: "", issueCount: scoped.length, highCount: scoped.filter((r) => r.criticality === "High").length }, emailRes));
    }
  }
  if (gmTargets.length > 0) {
    const gmRes = await dispatchSingleGmSite({ env, site: siteName, gmTargets, readyRows, closedRows, signedUrls, asOn, gmName, triggerSource: "manual", now, fetcher });
    records.push(...gmRes.records);
  }
  return records;
}

function validateAudienceTargets(
  audience: IssueDispatchAudience,
  siteName: string,
  channel: WhatsappChannel | undefined,
  gmTargets: ReadonlyArray<{ readonly name: string; readonly target: string }>,
): string | null {
  const hasCeo = channel !== undefined && channel.ceo_target.trim() !== "";
  const hasGm = gmTargets.length > 0;
  if (audience === "ceo_only" && !hasCeo) return `No CEO WhatsApp number configured for ${siteName}.`;
  if (audience === "gm_only" && !hasGm) return `No GM WhatsApp number configured for ${siteName}.`;
  if (audience === "both" && !hasCeo && !hasGm) return `No CEO or GM WhatsApp route configured for ${siteName}.`;
  return null;
}

async function appendIssueApproverCopies(opts: {
  readonly env: WorkerEnv;
  readonly members: readonly import("./members").MemberRow[];
  readonly siteName: string;
  readonly asOn: string;
  readonly approvedByName: string;
  readonly audience: IssueDispatchAudience;
  readonly readyRows: readonly SiteIssueRow[];
  readonly closedRows: readonly SiteIssueRow[];
  readonly signedUrls: ReadonlyMap<string, string>;
  readonly records: PendingDispatchRecord[];
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<void> {
  const { env, members, siteName, asOn, approvedByName, audience, readyRows, closedRows, signedUrls, records, now, fetcher } = opts;
  const externalSent = records.some((r) => r.channel === "whatsapp" && (r.delivery_status === "sent" || r.delivery_status === "queued"));
  if (!externalSent) return;
  const siteReady = filterSingleSiteRows(readyRows, siteName);
  const siteClosed = filterSingleSiteRows(closedRows, siteName);
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel: siteName, asOn, rows: siteReady, closedRows: siteClosed, showCeoCol: false, attachmentUrls: signedUrls });
  const audLabel = audience === "ceo_only" ? "CEO" : audience === "gm_only" ? "GM" : "CEO & GM";
  const copies = await sendApproverCopyPdf({
    env,
    members,
    siteName,
    asOn,
    sheetTitle: "Site Issue Sheet",
    approvedByName,
    audienceLabel: audLabel,
    pdfBytes,
    filename: `Site_Issue_Sheet_${siteSlug(siteName)}_${asOn}.pdf`,
    excludePhones: records.map((r) => r.target),
    now,
    fetcher,
  });
  const highCount = siteReady.filter((r) => r.criticality === "High").length;
  for (const c of copies) {
    records.push(
      buildDispatchRecord(
        newAutoId("APC", now),
        { scopeKey: `approver_copy_${siteSlugLower(siteName)}`, scopeLabel: `${siteName} (Approver Copy)`, recipientName: c.recipient_name, channel: "whatsapp", target: c.target, r2Key: "", issueCount: siteReady.length, highCount },
        { status: c.status, transport: c.transport, providerMsgId: c.providerMsgId, errorDetail: c.error_detail },
      ),
    );
  }
}

async function dispatchApprovedIssueForSite(opts: {
  readonly env: WorkerEnv;
  readonly actor: TeamMember;
  readonly siteName: string;
  readonly approvedByName: string;
  readonly audience: IssueDispatchAudience;
  readonly auditAction: string;
  readonly throwIfUnconfigured: boolean;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<IssueAutoDispatchOutcome> {
  const { env, actor, siteName, approvedByName, audience, auditAction, throwIfUnconfigured, now, fetcher } = opts;
  const [issuesRes, channels, members] = await Promise.all([
    listSiteIssues(env.DB_ISSUES, null, true, now),
    fetchAllChannels(env.DB_ISSUES),
    listActiveMemberContacts(env.DB_ISSUES),
  ]);
  const channel = audience === "gm_only" ? undefined : findChannelForSite(channels, siteName);
  const gmTargets = audience === "ceo_only" ? [] : collectGmWhatsappTargets(env, channels).filter((g) => g.target.trim() !== "");
  const missingReason = validateAudienceTargets(audience, siteName, channel, gmTargets);
  const transport = normalizeTransport(env.WHATSAPP_TRANSPORT);
  if (missingReason !== null) {
    if (throwIfUnconfigured) throw new HttpError(400, "bad_entry", missingReason);
    return { attempted: false, transport, results: [], skipped_reason: missingReason };
  }
  const readyRows = issuesRes.rows.filter((r) => r.resolved === 0 && r.client_hold === 0);
  const closedRows = issuesRes.rows.filter((r) => isRecentlyClosed(r, now));
  const signedUrls = await loadSignedAttachmentMap(env, [...readyRows, ...closedRows], now);
  const gmName = (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More";
  const records = await dispatchCeoAndGmForSite({ env, siteName, channel, channels, gmTargets, readyRows, closedRows, signedUrls, asOn: issuesRes.as_on, gmName, now, fetcher });
  await appendIssueApproverCopies({ env, members, siteName, asOn: issuesRes.as_on, approvedByName, audience, readyRows, closedRows, signedUrls, records, now, fetcher });
  const nowUtc = now.toISOString();
  await persistRunAndDispatches(env.DB_ISSUES, {
    runId: newAutoId("AR", now),
    runType: "daily_client_brief",
    asOn: issuesRes.as_on,
    triggerSource: "manual",
    summary: { manual_site: siteName, audience, approved_by: approvedByName, sent_by: actor.email, dispatch_count: records.length },
    dispatches: records,
    nowUtc,
  });
  const waSent = records.some((r) => r.channel === "whatsapp" && (r.delivery_status === "sent" || r.delivery_status === "queued"));
  const actorName = actor.name.trim() || actor.email;
  await env.DB_ISSUES.batch([
    ...(waSent ? [env.DB_ISSUES.prepare(siteIssueApprovalMarkSentSql).bind(nowUtc, actorName, siteName, issuesRes.as_on)] : []),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(nowUtc, actor.email, auditAction, `${siteName}/${issuesRes.as_on}`, JSON.stringify({ audience, approved_by: approvedByName, count: records.length })),
  ]);
  const results = records.filter((r) => r.channel === "whatsapp").map((r) => ({ recipient_name: r.recipient_name, target: r.target, status: r.delivery_status, error_detail: r.error_detail }));
  return { attempted: true, transport, results };
}

export async function resolveCanonicalIssueSite(
  env: WorkerEnv,
  rawSite: string,
  now: Date,
): Promise<string | null> {
  const clean = rawSite.trim();
  if (clean === "") return null;
  const [channels, issuesRes] = await Promise.all([
    fetchAllChannels(env.DB_ISSUES),
    listSiteIssues(env.DB_ISSUES, null, true, now),
  ]);
  const sites = collectDistinctSites(channels, issuesRes.rows);
  const low = clean.toLowerCase();
  const exact = sites.find((s) => s.trim().toLowerCase() === low);
  if (exact !== undefined) return exact;
  const partials = sites.filter((s) => s.toLowerCase().includes(low));
  return partials.length === 1 ? partials[0]! : null;
}

async function handleWebIssueFeedbackDecision(opts: {
  readonly env: WorkerEnv;
  readonly actor: TeamMember;
  readonly actorName: string;
  readonly siteName: string;
  readonly feedback: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<{ readonly status: "saved"; readonly approval: SiteIssueApprovalRow; readonly feedback_notified: number }> {
  const { env, actor, actorName, siteName, feedback, now, fetcher } = opts;
  const members = await listActiveMemberContacts(env.DB_ISSUES);
  const selfPhone = members.find((m) => m.email.toLowerCase() === actor.email.toLowerCase())?.whatsapp_phone ?? actor.whatsappPhone ?? "";
  const fbRes = await dispatchIssueChangesFeedback({
    env,
    fetcher,
    members,
    reviewer: { email: actor.email, name: actorName, label: actorName, phone: normalizePhoneE164(selfPhone) },
    siteName,
    feedback,
    media: null,
    now,
  });
  const asOn = istToday(now);
  const row = await env.DB_ISSUES.prepare(siteIssueApprovalGetSql).bind(siteName, asOn).first<SiteIssueApprovalRow>();
  const fallback: SiteIssueApprovalRow = { site_name: siteName, approval_date: asOn, status: "revoked", approved_by: "", approved_by_name: "", approved_utc: "", last_sent_utc: "", last_sent_by: "" };
  return { status: "saved", approval: row ?? fallback, feedback_notified: fbRes.notified };
}

async function notifyAdminsIfNoExternalDispatch(opts: {
  readonly env: WorkerEnv;
  readonly actor: TeamMember;
  readonly actorName: string;
  readonly siteName: string;
  readonly decision: "approved" | "revoked";
  readonly dispatch: IssueAutoDispatchOutcome | undefined;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<void> {
  const { env, actor, actorName, siteName, decision, dispatch, now, fetcher } = opts;
  const anyExternalSent = dispatch?.attempted === true && dispatch.results.some((r) => r.status === "sent" || r.status === "queued");
  if (anyExternalSent) return;
  const members = await listActiveMemberContacts(env.DB_ISSUES).catch(() => []);
  const selfPhone = members.find((m) => m.email.toLowerCase() === actor.email.toLowerCase())?.whatsapp_phone ?? actor.whatsappPhone ?? "";
  const msg = decision === "approved"
    ? `${actorName} approved ${siteName}'s Site Issue Sheet.`
    : `${actorName} revoked today's approval for ${siteName}'s Site Issue Sheet.`;
  await notifyAllOtherAdmins({ env, members, actorPhone: selfPhone, siteName, messageText: msg, summaryParam: msg, now, fetcher }).catch(() => {});
}

async function resolveApprovalDecisionInput(
  env: WorkerEnv,
  actor: TeamMember,
  rawBody: string,
  now: Date,
): Promise<{
  readonly siteName: string;
  readonly decision: "approved" | "revoked" | "feedback";
  readonly feedback: string;
  readonly audience: IssueDispatchAudience;
}> {
  if (!isFinalApprover(actor)) {
    throw new HttpError(403, "forbidden", `Only ${FINAL_APPROVER_LABEL} can grant final approval.`);
  }
  const body = parseJsonObj(rawBody);
  const rawSiteName = strField(body, "site_name");
  if (rawSiteName === "") throw new HttpError(400, "bad_entry", "site_name is required");
  const matched = await resolveCanonicalIssueSite(env, rawSiteName, now).catch(() => null);
  const siteName = matched !== null && matched.toLowerCase() === rawSiteName.toLowerCase() ? matched : rawSiteName;
  const rawDecision = strField(body, "decision") || "approved";
  if (rawDecision !== "approved" && rawDecision !== "revoked" && rawDecision !== "feedback") {
    throw new HttpError(400, "bad_entry", "decision must be 'approved', 'revoked', or 'feedback'");
  }
  const rawAud = strField(body, "audience");
  const aud = normalizeIssueSendAudience(rawAud);
  const audience: IssueDispatchAudience = aud === "self" ? "both" : aud;
  return { siteName, decision: rawDecision, feedback: strField(body, "feedback"), audience };
}

export async function setSiteIssueApproval(
  env: WorkerEnv,
  actor: TeamMember,
  rawBody: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly status: "saved"; readonly approval: SiteIssueApprovalRow; readonly dispatch?: IssueAutoDispatchOutcome; readonly feedback_notified?: number }> {
  const { siteName, decision, feedback, audience } = await resolveApprovalDecisionInput(env, actor, rawBody, now);
  const actorName = actor.name.trim() || actor.email;
  if (decision === "feedback") {
    return handleWebIssueFeedbackDecision({ env, actor, actorName, siteName, feedback, now, fetcher });
  }
  const asOn = istToday(now);
  const nowUtc = now.toISOString();
  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(siteIssueApprovalUpsertSql).bind(siteName, asOn, decision, actor.email, actorName, nowUtc),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(
      nowUtc,
      actor.email,
      decision === "approved" ? "issue_sheet_approved" : "issue_sheet_revoked",
      `${siteName}/${asOn}`,
      JSON.stringify({ site_name: siteName, decision, actor_name: actorName }),
    ),
  ]);
  const dispatch =
    decision === "approved"
      ? await dispatchApprovedIssueForSite({ env, actor, siteName, approvedByName: actorName, audience, auditAction: "issue_pdf_auto_send", throwIfUnconfigured: false, now, fetcher })
      : undefined;
  await notifyAdminsIfNoExternalDispatch({ env, actor, actorName, siteName, decision, dispatch, now, fetcher });
  const row = await env.DB_ISSUES.prepare(siteIssueApprovalGetSql).bind(siteName, asOn).first<SiteIssueApprovalRow>();
  const fallback: SiteIssueApprovalRow = {
    site_name: siteName,
    approval_date: asOn,
    status: decision,
    approved_by: actor.email,
    approved_by_name: actorName,
    approved_utc: nowUtc,
    last_sent_utc: "",
    last_sent_by: "",
  };
  return { status: "saved", approval: row ?? fallback, ...(dispatch === undefined ? {} : { dispatch }) };
}

async function sendIssueSelfPreview(opts: {
  readonly env: WorkerEnv;
  readonly actor: TeamMember;
  readonly siteName: string;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<{
  readonly status: "dispatched";
  readonly site_name: string;
  readonly audience: "self";
  readonly transport: string;
  readonly results: readonly IssueSendTargetResult[];
}> {
  const { env, actor, siteName, now, fetcher } = opts;
  const [issuesRes, members] = await Promise.all([listSiteIssues(env.DB_ISSUES, null, true, now), listActiveMemberContacts(env.DB_ISSUES)]);
  const self = members.find((m) => m.email.toLowerCase() === actor.email.toLowerCase());
  const target = (self?.whatsapp_phone ?? actor.whatsappPhone ?? "").trim();
  if (target === "") throw new HttpError(400, "bad_entry", "Your WhatsApp phone number is not configured.");

  const readyRows = filterSingleSiteRows(issuesRes.rows.filter((r) => r.resolved === 0 && r.client_hold === 0), siteName);
  const closedRows = filterSingleSiteRows(issuesRes.rows.filter((r) => isRecentlyClosed(r, now)), siteName);
  const signedUrls = await loadSignedAttachmentMap(env, [...readyRows, ...closedRows], now);
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel: siteName, asOn: issuesRes.as_on, rows: readyRows, closedRows, showCeoCol: false, attachmentUrls: signedUrls });
  const tpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";
  const dateLbl = formatShortDate(issuesRes.as_on);
  const issueWord = readyRows.length === 1 ? "issue" : "issues";
  const res = await sendSmartWhatsapp(
    env,
    {
      refId: newAutoId("BD", now),
      siteName,
      channelKey: "issue_self_preview",
      recipientName: self?.name ?? actor.name,
      recipientRole: "cc",
      target,
      messageText: `${siteName} — Site Issue Sheet (${dateLbl}) preview · ${readyRows.length} open.`,
      templateParams: [
        `${siteName} — Site Issue Sheet Preview (${dateLbl})`,
        `${readyRows.length} open ${issueWord}.`,
        "Preview sent to you.",
        "-",
      ],
      templateName: tpl,
      otherCeoSites: [],
      mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename: `Site_Issue_Sheet_${siteSlug(siteName)}_${issuesRes.as_on}.pdf`, kind: "document" },
    },
    fetcher,
    now,
  );
  await env.DB_ISSUES.prepare(auditLogInsertSql)
    .bind(now.toISOString(), actor.email, "issue_pdf_test_self", `${siteName}/${issuesRes.as_on}`, JSON.stringify({ status: res.status }))
    .run();
  return {
    status: "dispatched",
    site_name: siteName,
    audience: "self",
    transport: normalizeTransport(env.WHATSAPP_TRANSPORT),
    results: [{ recipient_name: self?.name ?? actor.name, target, status: res.status, error_detail: res.errorDetail }],
  };
}

function normalizeIssueSendAudience(raw: string): "self" | IssueDispatchAudience {
  if (raw === "self") return "self";
  if (raw === "ceo_only") return "ceo_only";
  if (raw === "gm_only") return "gm_only";
  return "both";
}

export async function sendSiteIssuePdfManual(
  env: WorkerEnv,
  actor: TeamMember,
  rawBody: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<{
  readonly status: "dispatched";
  readonly site_name: string;
  readonly audience: string;
  readonly transport: string;
  readonly approved_by?: string;
  readonly results: readonly IssueSendTargetResult[];
}> {
  if (actor.role !== "admin") throw new HttpError(403, "forbidden", "admin role required");
  const body = parseJsonObj(rawBody);
  const siteName = strField(body, "site_name");
  if (siteName === "") throw new HttpError(400, "bad_entry", "site_name is required");
  const rawAud = strField(body, "audience");
  const audience = normalizeIssueSendAudience(rawAud);
  if (audience === "self") {
    return sendIssueSelfPreview({ env, actor, siteName, now, fetcher });
  }
  const asOn = istToday(now);
  const approval = await env.DB_ISSUES.prepare(siteIssueApprovalGetSql).bind(siteName, asOn).first<SiteIssueApprovalRow>();
  if (approval === null || approval.status !== "approved" || !isFinalApprover({ email: approval.approved_by })) {
    throw new HttpError(409, "approval_required", `Final approval from ${FINAL_APPROVER_LABEL} is required before sending this site PDF to CEO.`);
  }
  const out = await dispatchApprovedIssueForSite({
    env,
    actor,
    siteName,
    approvedByName: approval.approved_by_name,
    audience,
    auditAction: "issue_pdf_manual_send",
    throwIfUnconfigured: true,
    now,
    fetcher,
  });
  return {
    status: "dispatched",
    site_name: siteName,
    audience: rawAud || "both",
    transport: out.transport,
    approved_by: approval.approved_by_name,
    results: out.results,
  };
}

export async function submitSiteIssueForApproval(
  env: WorkerEnv,
  actor: TeamMember,
  rawBody: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<{
  readonly status: "submitted";
  readonly site_name: string;
  readonly as_on: string;
  readonly transport: string;
  readonly results: readonly IssueSendTargetResult[];
}> {
  if (!canWriteSiteData(actor.role)) throw new HttpError(403, "forbidden", "Read-only members cannot submit issues for approval");
  const body = parseJsonObj(rawBody);
  const siteName = strField(body, "site_name");
  if (siteName === "") throw new HttpError(400, "bad_entry", "site_name is required");
  if (!canMemberReadSite(actor, siteName)) throw new HttpError(403, "forbidden", "Site outside your scope");

  const [issuesRes, members] = await Promise.all([listSiteIssues(env.DB_ISSUES, null, true, now), listActiveMemberContacts(env.DB_ISSUES)]);
  const readyRows = filterSingleSiteRows(issuesRes.rows.filter((r) => r.resolved === 0 && r.client_hold === 0), siteName);
  const closedRows = filterSingleSiteRows(issuesRes.rows.filter((r) => isRecentlyClosed(r, now)), siteName);
  const signedUrls = await loadSignedAttachmentMap(env, [...readyRows, ...closedRows], now);
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel: siteName, asOn: issuesRes.as_on, rows: readyRows, closedRows, showCeoCol: false, attachmentUrls: signedUrls });
  const filename = `Site_Issue_Sheet_${siteSlug(siteName)}_${issuesRes.as_on}.pdf`;
  const actorName = actor.name.trim() || actor.email;
  const changesToday = countTodayIssueChanges([...readyRows, ...closedRows], issuesRes.as_on);
  const results = await notifyApproversOfSiteIssueSubmission({ env, members, siteName, asOn: issuesRes.as_on, actorName, openCount: readyRows.length, changesToday, pdfBytes, filename, now, fetcher });
  await env.DB_ISSUES.prepare(auditLogInsertSql)
    .bind(now.toISOString(), actor.email, "issue_sheet_submitted_for_approval", `${siteName}/${issuesRes.as_on}`, JSON.stringify({ site_name: siteName, open_count: readyRows.length, notified: results.length }))
    .run();
  return { status: "submitted", site_name: siteName, as_on: issuesRes.as_on, transport: normalizeTransport(env.WHATSAPP_TRANSPORT), results };
}
