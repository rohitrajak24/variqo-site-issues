// Site-wise Site Issue Sheet PDF serving, Partner/ED final approval gate & manual CEO PDF dispatch.
import { FINAL_APPROVER_LABEL, isFinalApprover } from "./approval-gate";
import type { KeyFetcher, TeamMember, WorkerEnv } from "./auth";
import { collectGmWhatsappTargets, isRecentlyClosed, persistRunAndDispatches } from "./automation";
import { buildDispatchRecord, loadSignedAttachmentMap, newAutoId, type PendingDispatchRecord } from "./automation-helpers";
import { dispatchSingleCeoSite, dispatchSingleGmSite, filterSingleSiteRows, mergeEmailAttachments, siteSlug } from "./automation-site-pdfs";
import { istToday } from "./dates";
import { dispatchEmailMessage } from "./email-dispatch";
import { HttpError } from "./http";
import { listActiveMemberContacts } from "./members";
import { formatShortDate } from "./pdf-card-draw";
import { buildVariqoIssuesPdfBytes } from "./pdf-generator";
import { listSiteIssues, type SiteIssueRow } from "./site-issues";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import siteIssueApprovalGetSql from "./sql/site_issue_approval_get.sql";
import siteIssueApprovalMarkSentSql from "./sql/site_issue_approval_mark_sent.sql";
import siteIssueApprovalsByDateSql from "./sql/site_issue_approvals_by_date.sql";
import siteIssueApprovalUpsertSql from "./sql/site_issue_approval_upsert.sql";
import { deliverWhatsappDirect, normalizeTransport } from "./whatsapp-dispatch";
import { fetchAllChannels, type WhatsappChannel } from "./whatsapp-routes";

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
  if (member.role === "admin") return true;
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
  if (actor.role !== "admin") throw new HttpError(403, "forbidden", "admin role required");
  const asOn = istToday(now);
  const res = await db.prepare(siteIssueApprovalsByDateSql).bind(asOn).all<SiteIssueApprovalRow>();
  return { as_on: asOn, approvals: res.results };
}

export async function setSiteIssueApproval(
  env: WorkerEnv,
  actor: TeamMember,
  rawBody: string,
  now: Date,
): Promise<{ readonly status: "saved"; readonly approval: SiteIssueApprovalRow }> {
  if (!isFinalApprover(actor)) {
    throw new HttpError(403, "forbidden", `Only ${FINAL_APPROVER_LABEL} can grant final approval.`);
  }
  const body = parseJsonObj(rawBody);
  const siteName = strField(body, "site_name");
  if (siteName === "") throw new HttpError(400, "bad_entry", "site_name is required");
  const rawDecision = strField(body, "decision") || "approved";
  if (rawDecision !== "approved" && rawDecision !== "revoked") {
    throw new HttpError(400, "bad_entry", "decision must be 'approved' or 'revoked'");
  }
  const asOn = istToday(now);
  const nowUtc = now.toISOString();
  const actorName = actor.name.trim() || actor.email;
  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(siteIssueApprovalUpsertSql).bind(siteName, asOn, rawDecision, actor.email, actorName, nowUtc),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(
      nowUtc,
      actor.email,
      rawDecision === "approved" ? "issue_sheet_approved" : "issue_sheet_revoked",
      `${siteName}/${asOn}`,
      JSON.stringify({ site_name: siteName, decision: rawDecision, actor_name: actorName }),
    ),
  ]);
  const row = await env.DB_ISSUES.prepare(siteIssueApprovalGetSql).bind(siteName, asOn).first<SiteIssueApprovalRow>();
  const fallback: SiteIssueApprovalRow = {
    site_name: siteName,
    approval_date: asOn,
    status: rawDecision,
    approved_by: actor.email,
    approved_by_name: actorName,
    approved_utc: nowUtc,
    last_sent_utc: "",
    last_sent_by: "",
  };
  return { status: "saved", approval: row ?? fallback };
}

async function sendIssueSelfPreview(opts: {
  readonly env: WorkerEnv;
  readonly actor: TeamMember;
  readonly siteName: string;
  readonly asOn: string;
  readonly readyRows: readonly SiteIssueRow[];
  readonly closedRows: readonly SiteIssueRow[];
  readonly signedUrls: ReadonlyMap<string, string>;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}): Promise<{
  readonly status: "dispatched";
  readonly site_name: string;
  readonly audience: "self";
  readonly transport: string;
  readonly results: readonly IssueSendTargetResult[];
}> {
  const { env, actor, siteName, asOn, readyRows, closedRows, signedUrls, now, fetcher } = opts;
  const members = await listActiveMemberContacts(env.DB_ISSUES);
  const self = members.find((m) => m.email.toLowerCase() === actor.email.toLowerCase());
  const target = (self?.whatsapp_phone ?? actor.whatsappPhone ?? "").trim();
  if (target === "") throw new HttpError(400, "bad_entry", "Your WhatsApp phone number is not configured.");

  const scopedOpen = filterSingleSiteRows(readyRows, siteName);
  const scopedClosed = filterSingleSiteRows(closedRows, siteName);
  const pdfBytes = buildVariqoIssuesPdfBytes({ scopeLabel: siteName, asOn, rows: scopedOpen, closedRows: scopedClosed, showCeoCol: false, attachmentUrls: signedUrls });
  const tpl = (env.META_WHATSAPP_BRIEF_TEMPLATE_NAME ?? "variqo_daily_brief_pdf_v1").trim() || "variqo_daily_brief_pdf_v1";
  const dateLbl = formatShortDate(asOn);
  const res = await deliverWhatsappDirect(
    env,
    {
      refId: newAutoId("BD", now),
      siteName,
      channelKey: "issue_self_preview",
      recipientName: self?.name ?? actor.name,
      recipientRole: "cc",
      target,
      messageText: `${siteName} — Site Issue Sheet (${dateLbl}): ${scopedOpen.length} open`,
      templateParams: [`${siteName} — Site Issue Sheet (${dateLbl})`, `${scopedOpen.length} open`, "Self preview PDF attached.", "-"],
      templateName: tpl,
      otherCeoSites: [],
      mediaAttachment: { bytes: pdfBytes, mimeType: "application/pdf", filename: `Site_Issue_Sheet_${siteSlug(siteName)}_${asOn}.pdf`, kind: "document" },
    },
    fetcher,
    now,
  );
  await env.DB_ISSUES.prepare(auditLogInsertSql)
    .bind(now.toISOString(), actor.email, "issue_pdf_test_self", `${siteName}/${asOn}`, JSON.stringify({ status: res.status }))
    .run();
  return {
    status: "dispatched",
    site_name: siteName,
    audience: "self",
    transport: normalizeTransport(env.WHATSAPP_TRANSPORT),
    results: [{ recipient_name: self?.name ?? actor.name, target, status: res.status, error_detail: res.errorDetail }],
  };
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
  if (channel !== undefined) {
    const otherSites = channels.filter((c) => c.channel_key !== channel.channel_key).flatMap((c) => c.allowed_sites);
    const ceoRes = await dispatchSingleCeoSite({ env, site: siteName, channel, otherSites, readyRows, closedRows, signedUrls, asOn, gmName, triggerSource: "manual", now, fetcher });
    records.push(...ceoRes.records);
    if (ceoRes.pdf !== undefined && channel.ceo_email.trim() !== "") {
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

export async function sendSiteIssuePdfManual(
  env: WorkerEnv,
  actor: TeamMember,
  rawBody: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<{
  readonly status: "dispatched";
  readonly site_name: string;
  readonly audience: "ceo" | "self";
  readonly transport: string;
  readonly approved_by?: string;
  readonly results: readonly IssueSendTargetResult[];
}> {
  if (actor.role !== "admin") throw new HttpError(403, "forbidden", "admin role required");
  const body = parseJsonObj(rawBody);
  const siteName = strField(body, "site_name");
  if (siteName === "") throw new HttpError(400, "bad_entry", "site_name is required");
  const audience = strField(body, "audience") === "self" ? "self" : "ceo";

  const [issuesRes, channels] = await Promise.all([listSiteIssues(env.DB_ISSUES, null, true, now), fetchAllChannels(env.DB_ISSUES)]);
  const readyRows = issuesRes.rows.filter((r) => r.resolved === 0 && r.client_hold === 0);
  const closedRows = issuesRes.rows.filter((r) => isRecentlyClosed(r, now));
  const signedUrls = await loadSignedAttachmentMap(env, [...readyRows, ...closedRows], now);
  if (audience === "self") {
    return sendIssueSelfPreview({ env, actor, siteName, asOn: issuesRes.as_on, readyRows, closedRows, signedUrls, now, fetcher });
  }

  const approval = await env.DB_ISSUES.prepare(siteIssueApprovalGetSql).bind(siteName, issuesRes.as_on).first<SiteIssueApprovalRow>();
  if (approval === null || approval.status !== "approved" || !isFinalApprover({ email: approval.approved_by })) {
    throw new HttpError(409, "approval_required", "Final approval from Vinay Sir or Prasoon Sir is required before sending this site PDF to CEO.");
  }
  const channel = findChannelForSite(channels, siteName);
  const gmTargets = collectGmWhatsappTargets(env, channels).filter((g) => g.target.trim() !== "");
  if ((channel === undefined || channel.ceo_target.trim() === "") && gmTargets.length === 0) {
    throw new HttpError(400, "bad_entry", `No CEO or GM WhatsApp route configured for ${siteName}.`);
  }

  const gmName = (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More";
  const records = await dispatchCeoAndGmForSite({ env, siteName, channel, channels, gmTargets, readyRows, closedRows, signedUrls, asOn: issuesRes.as_on, gmName, now, fetcher });
  const nowUtc = now.toISOString();
  await persistRunAndDispatches(env.DB_ISSUES, {
    runId: newAutoId("AR", now),
    runType: "daily_client_brief",
    asOn: issuesRes.as_on,
    triggerSource: "manual",
    summary: { manual_site: siteName, approved_by: approval.approved_by_name, sent_by: actor.email, dispatch_count: records.length },
    dispatches: records,
    nowUtc,
  });
  const waSent = records.some((r) => r.channel === "whatsapp" && (r.delivery_status === "sent" || r.delivery_status === "queued"));
  const actorName = actor.name.trim() || actor.email;
  await env.DB_ISSUES.batch([
    ...(waSent ? [env.DB_ISSUES.prepare(siteIssueApprovalMarkSentSql).bind(nowUtc, actorName, siteName, issuesRes.as_on)] : []),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(nowUtc, actor.email, "issue_pdf_manual_send", `${siteName}/${issuesRes.as_on}`, JSON.stringify({ approved_by: approval.approved_by_name, count: records.length })),
  ]);
  const results = records
    .filter((r) => r.channel === "whatsapp")
    .map((r) => ({ recipient_name: r.recipient_name, target: r.target, status: r.delivery_status, error_detail: r.error_detail }));
  return { status: "dispatched", site_name: siteName, audience: "ceo", transport: normalizeTransport(env.WHATSAPP_TRANSPORT), approved_by: approval.approved_by_name, results };
}
