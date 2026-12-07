// 1-Tap Passwordless Interactive CEO Mobile Board handlers (HTML view, on-demand PDF, & instant Leadership action POST).
import type { KeyFetcher, WorkerEnv } from "./auth";
import { loadSignedAttachmentMap, resolveLeadershipContacts } from "./automation-helpers";
import { renderCeoBoardHtml } from "./ceo-board-html";
import { formatExecutiveClientBrief } from "./brief-formatter";
import { dispatchEmailMessage } from "./email-dispatch";
import { HttpError, jsonResponse } from "./http";
import { createSignedCeoBoardUrl, verifyCeoBoardToken } from "./media";
import { listActiveMemberContacts } from "./members";
import { buildVariqoIssuesPdfBytes } from "./pdf-generator";
import { listSiteIssues, type SiteIssueRow } from "./site-issues";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import clientMessagesInsertSql from "./sql/client_messages_insert.sql";
import { renderSummaryCardPng } from "./summary-card-png";
import { deliverWhatsappDirect, sanitizeParam } from "./whatsapp-dispatch";
import { resolveMetaConfig, uploadMetaMedia } from "./whatsapp-meta";
import { fetchAllChannels, type WhatsappChannel } from "./whatsapp-routes";

const CLOSED_LOOKBACK_MS = 48 * 3600 * 1000;

interface ResolvedBoardScope {
  readonly scopeKey: string;
  readonly role: "ceo" | "gm" | "unknown";
  readonly recipientName: string;
  readonly scopeLabel: string;
  readonly showCeoCol: boolean;
  readonly allowedSites: readonly string[] | null;
}

function isRecentClosed(row: SiteIssueRow, now: Date): boolean {
  if (row.resolved !== 1 || row.client_hold !== 0) return false;
  const ts = Date.parse(row.entered_utc);
  return Number.isFinite(ts) && now.getTime() - ts <= CLOSED_LOOKBACK_MS;
}

async function resolveBoardScope(url: URL, env: WorkerEnv, now: Date): Promise<ResolvedBoardScope> {
  const scopeKey = (url.searchParams.get("scope") ?? "").trim();
  const ok = await verifyCeoBoardToken(env, scopeKey, url.searchParams.get("exp"), url.searchParams.get("sig"), now);
  if (!ok) throw new HttpError(401, "unauthorized", "Invalid or expired brief link");

  if (scopeKey === "gm_planning") {
    const gmName = (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More";
    return { scopeKey, role: "gm", recipientName: gmName, scopeLabel: "All Sites Roll-Up", showCeoCol: true, allowedSites: null };
  }
  if (scopeKey === "leadership_preview") {
    return { scopeKey, role: "unknown", recipientName: "Variqo Leadership", scopeLabel: "All Sites Live Preview", showCeoCol: true, allowedSites: null };
  }
  const channels: readonly WhatsappChannel[] = await fetchAllChannels(env.DB_ISSUES);
  const ch = channels.find((c) => c.channel_key === scopeKey && c.active === 1);
  if (ch === undefined) throw new HttpError(404, "not_found", "CEO channel not found");
  return {
    scopeKey,
    role: "ceo",
    recipientName: ch.ceo_name,
    scopeLabel: ch.allowed_sites.join(", ") || "Assigned Sites",
    showCeoCol: false,
    allowedSites: ch.allowed_sites,
  };
}

function filterScoped(rows: readonly SiteIssueRow[], allowedSites: readonly string[] | null): SiteIssueRow[] {
  if (allowedSites === null) return [...rows];
  const allowed = new Set(allowedSites.map((s) => s.trim().toLowerCase()));
  return rows.filter((r) => allowed.has(r.site_name.trim().toLowerCase()));
}

export async function serveCeoBoardPage(url: URL, env: WorkerEnv, now: Date): Promise<Response> {
  const scope = await resolveBoardScope(url, env, now);
  const list = await listSiteIssues(env.DB_ISSUES, null, true, now);
  const openRows = filterScoped(list.rows.filter((r) => r.resolved === 0 && r.client_hold === 0), scope.allowedSites);
  const closedRows = filterScoped(list.rows.filter((r) => isRecentClosed(r, now)), scope.allowedSites);
  const attachmentUrls = await loadSignedAttachmentMap(env, [...openRows, ...closedRows], now);
  const pdfPath = url.pathname.replace(/\/brief$/, "/pdf");
  const html = renderCeoBoardHtml({
    recipientName: scope.recipientName,
    scopeLabel: scope.scopeLabel,
    asOn: list.as_on,
    pdfHref: `${pdfPath}${url.search}`,
    openRows,
    closedRows,
    attachmentUrls,
  });
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

export async function serveCeoBoardPdf(url: URL, env: WorkerEnv, now: Date): Promise<Response> {
  const scope = await resolveBoardScope(url, env, now);
  const list = await listSiteIssues(env.DB_ISSUES, null, true, now);
  const openRows = filterScoped(list.rows.filter((r) => r.resolved === 0 && r.client_hold === 0), scope.allowedSites);
  const closedRows = filterScoped(list.rows.filter((r) => isRecentClosed(r, now)), scope.allowedSites);
  const attachmentUrls = await loadSignedAttachmentMap(env, [...openRows, ...closedRows], now);
  const pdfBytes = buildVariqoIssuesPdfBytes({
    scopeLabel: `${scope.recipientName} (${scope.scopeLabel})`,
    asOn: list.as_on,
    rows: openRows,
    closedRows,
    showCeoCol: scope.showCeoCol,
    attachmentUrls,
  });
  const body = new Uint8Array(pdfBytes.byteLength);
  body.set(pdfBytes);
  return new Response(body.buffer, {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="Variqo_Brief_${scope.scopeKey}_${list.as_on}.pdf"`,
      "cache-control": "no-store",
    },
  });
}

function parseBoardActionBody(rawBody: string): { readonly action: "call_me" | "noted" | "note"; readonly siteName: string; readonly issue: string; readonly note: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, "bad_entry", "Invalid JSON payload");
  }
  const obj = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const action = obj["action"];
  if (action !== "call_me" && action !== "noted" && action !== "note") {
    throw new HttpError(400, "bad_entry", "action must be call_me, noted, or note");
  }
  const siteName = typeof obj["site_name"] === "string" ? obj["site_name"].trim().slice(0, 120) : "";
  const issue = typeof obj["issue"] === "string" ? obj["issue"].trim().slice(0, 240) : "";
  const note = typeof obj["note"] === "string" ? obj["note"].trim().slice(0, 300) : "";
  if (action === "note" && note === "") throw new HttpError(400, "bad_entry", "note cannot be empty");
  return { action, siteName, issue, note };
}

function buildBoardAlert(
  scope: ResolvedBoardScope,
  body: ReturnType<typeof parseBoardActionBody>,
  portalUrl: string,
): { readonly isAck: boolean; readonly actionSummary: string; readonly prefix: string; readonly alertText: string; readonly tplParams: readonly string[] } {
  const isAck = body.action === "noted";
  const prefix = isAck ? "[CEO REVIEWED]" : "[URGENT HIGH-PRIORITY]";
  const actionSummary = body.action === "call_me" ? `Call requested on [${body.siteName}]: ${body.issue}` : body.action === "note" ? `[${body.siteName}] ${body.note} (Re: ${body.issue})` : `Noted [${body.siteName}]: ${body.issue}`;
  const alertText = `${prefix} ${scope.recipientName} via Live Brief: ${actionSummary}. Dashboard: ${portalUrl}/`;
  const tplParams = [
    sanitizeParam(`${prefix} ${scope.recipientName}`, 140),
    sanitizeParam("Live Board Tap", 40),
    sanitizeParam(actionSummary, 240),
    sanitizeParam(`${portalUrl}/`, 200),
  ];
  return { isAck, actionSummary, prefix, alertText, tplParams };
}

export async function handleCeoBoardAction(
  request: Request,
  url: URL,
  env: WorkerEnv,
  now: Date,
  fetcher: KeyFetcher,
): Promise<Response> {
  const scope = await resolveBoardScope(url, env, now);
  const body = parseBoardActionBody(await request.text());
  if (scope.allowedSites !== null && body.siteName !== "") {
    const allowed = new Set(scope.allowedSites.map((s) => s.trim().toLowerCase()));
    if (!allowed.has(body.siteName.toLowerCase())) {
      throw new HttpError(403, "forbidden", "Cross-CEO site mismatch blocked");
    }
  }
  const members = await listActiveMemberContacts(env.DB_ISSUES);
  const leadership = resolveLeadershipContacts(env, members);
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const alert = buildBoardAlert(scope, body, portalUrl);
  const urgentTpl = (env.META_WHATSAPP_URGENT_TEMPLATE_NAME ?? "variqo_client_reply_urgent_v1").trim() || "variqo_client_reply_urgent_v1";

  const emailRes = await dispatchEmailMessage(env, { to: leadership.emails, subject: `${alert.prefix} ${scope.recipientName} — ${body.siteName || "Site Brief"}`, text: alert.alertText, highPriority: !alert.isAck }, fetcher);
  const waStatuses: string[] = [];
  for (const target of leadership.waTargets) {
    const waOut = await deliverWhatsappDirect(env, { refId: `ACT_${now.getTime()}`, siteName: body.siteName || "CEO-BOARD", channelKey: scope.scopeKey, recipientName: target.name, recipientRole: "internal", target: target.target, messageText: alert.alertText, templateParams: alert.tplParams, templateName: urgentTpl, otherCeoSites: [] }, fetcher, now);
    waStatuses.push(`${target.name}:${waOut.status}`);
  }
  const msgId = `CB${now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15).replace("T", "")}${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(clientMessagesInsertSql).bind(msgId, `board_${msgId}`, scope.scopeKey, scope.recipientName, scope.role, scope.scopeKey, body.siteName || scope.scopeLabel, "ceo_board", alert.actionSummary, "", "", "", waStatuses.join(", ") || "no_targets", emailRes.status, now.toISOString()),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(now.toISOString(), scope.scopeKey, "ceo_board_action", msgId, JSON.stringify({ action: body.action, site: body.siteName, note: body.note })),
  ]);
  return jsonResponse(200, { ok: true, message: alert.isAck ? "Noted on Variqo dashboard" : "Variqo Leadership alerted immediately" }, msgId);
}

export async function sendAdminLivePreview(
  env: WorkerEnv,
  adminName: string,
  adminPhone: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<boolean> {
  const cfg = resolveMetaConfig(env);
  if (cfg === null) return false;
  const list = await listSiteIssues(env.DB_ISSUES, null, true, now);
  const openRows = list.rows.filter((r) => r.resolved === 0 && r.client_hold === 0);
  const closedRows = list.rows.filter((r) => isRecentClosed(r, now));
  const [boardUrl, png] = await Promise.all([
    createSignedCeoBoardUrl(env, "leadership_preview", now),
    renderSummaryCardPng({ recipientName: adminName, scopeLabel: "All Sites Live Preview", asOn: list.as_on, rows: openRows, closedRows }),
  ]);
  const msg = formatExecutiveClientBrief({
    recipientName: adminName,
    scopeTitle: "All Sites Live Preview",
    rows: openRows,
    closedRows,
    asOn: list.as_on,
    pdfUrl: "",
    boardUrl,
    gmName: (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More",
    attachments: [],
  });
  const up = await uploadMetaMedia(cfg, { bytes: png, mimeType: "image/png", filename: "Variqo_Live_Brief.png", kind: "image" }, fetcher);
  if (!up.ok) return false;
  const res = await fetcher(`https://graph.facebook.com/${cfg.version}/${cfg.phoneId}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: adminPhone.replace(/^\+/, ""),
      type: "image",
      image: { id: up.mediaId, caption: msg.messageText },
    }),
  });
  return res.ok;
}
