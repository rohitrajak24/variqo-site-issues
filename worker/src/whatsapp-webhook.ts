// Meta WhatsApp incoming webhook (GET challenge + HMAC-SHA256 POST) & urgent Leadership escalation.
import { isFinalApprover } from "./approval-gate";
import { constantTimeEqual, hasAllSiteReadScope, type KeyFetcher, type TeamMember, type WorkerEnv } from "./auth";
import { resolveLeadershipContacts } from "./automation";
import {
  formatPartnerEdAvailability,
  sendAdminLivePreview,
  sendScopedPdfOnWhatsapp,
  sendScopedSiteDetailText,
  sendScopedSiteListMenu,
  sendSingleSiteIssuePdf,
  type WhatsappScopeTarget,
} from "./ceo-whatsapp-interactive";
import { dispatchEmailMessage, normalizeEmailTransport, type EmailAttachment } from "./email-dispatch";
import { HttpError } from "./http";
import { createSignedPhotoUrl, storeInboundClientMedia } from "./media";
import { listActiveMemberContacts, type MemberRow } from "./members";
import { tryHandleProgressReviewWebhook } from "./progress-workflow";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import briefDispatchByProviderMsgSql from "./sql/brief_dispatch_by_provider_msg.sql";
import clientMessageByWaIdSql from "./sql/client_message_by_wa_id.sql";
import clientMessagesInsertSql from "./sql/client_messages_insert.sql";
import clientMessagesRecentSql from "./sql/client_messages_recent.sql";
import { normalizeTransport, sanitizeParam } from "./whatsapp-dispatch";
import { firstName, sendInteractiveButtons, sendNativeText } from "./whatsapp-interactive-ui";
import { fetchAllChannels, type WhatsappChannel } from "./whatsapp-routes";
import { getWhatsappSession, recordInboundSession, sendSmartWhatsapp, setWhatsappSessionPending } from "./whatsapp-session";
import { recordMetaStatusFailures, sendAdminSitePdfActions, tryHandleCeoCallAction } from "./whatsapp-call-routing";
import { tryHandleManagerWhatsappCommand } from "./whatsapp-manager";
import { sendSiteIssuesMenu, tryHandleSiteIssueAction } from "./whatsapp-site-issues-flow";
import { tryHandleAdminIssueSubmitAndProgress, tryHandleSiteTeamWebhook } from "./whatsapp-site-team";
import {
  buildRoleLabel,
  isIgnoredNoiseMessage,
  isRegisteredTeamMember,
  logIgnoredUnknownSender,
  matchSender,
  normalizePhone,
  recordIgnoredInboundAudit,
  type MatchedSender,
} from "./whatsapp-sender-gate";

export interface ClientWhatsappMessageRow {
  readonly msg_id: string;
  readonly wa_message_id: string;
  readonly sender_phone: string;
  readonly sender_name: string;
  readonly sender_role: "ceo" | "gm" | "unknown";
  readonly channel_key: string;
  readonly sites_csv: string;
  readonly message_type: string;
  readonly message_text: string;
  readonly media_key: string;
  readonly media_name: string;
  readonly media_mime: string;
  readonly media_url?: string;
  readonly forwarded_wa_status: string;
  readonly forwarded_email_status: string;
  readonly received_at: string;
}

interface ParsedInboundMessage {
  readonly waMessageId: string;
  readonly replyToMsgId: string;
  readonly senderPhone: string;
  readonly profileName: string;
  readonly messageType: string;
  readonly messageText: string;
  readonly buttonId: string;
  readonly mediaId: string;
  readonly mediaFilename: string;
  readonly mediaMime: string;
  readonly frequentlyForwarded: boolean;
}

export function verifyMetaWebhook(url: URL, env: WorkerEnv): Response {
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token") ?? "";
  const challenge = url.searchParams.get("hub.challenge") ?? "";
  const expected = (env.META_WHATSAPP_VERIFY_TOKEN ?? "").trim();
  if (mode === "subscribe" && expected !== "" && token === expected && challenge !== "") {
    return new Response(challenge, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  return new Response("forbidden", { status: 403 });
}

export async function verifyMetaSignature(rawBody: string, sigHeader: string | null, appSecret: string): Promise<boolean> {
  if (appSecret.trim() === "") return true;
  if (sigHeader === null || !sigHeader.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(appSecret.trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sigBytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
  const expectedHex = Array.from(sigBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return constantTimeEqual(`sha256=${expectedHex}`, sigHeader.trim().toLowerCase());
}

function extractMediaMeta(msg: Record<string, unknown>, msgType: string): {
  readonly mediaId: string;
  readonly mediaFilename: string;
  readonly mediaMime: string;
  readonly caption: string;
} {
  const block = typeof msg[msgType] === "object" && msg[msgType] !== null ? (msg[msgType] as Record<string, unknown>) : null;
  if (block === null) return { mediaId: "", mediaFilename: "", mediaMime: "", caption: "" };
  return {
    mediaId: typeof block["id"] === "string" ? block["id"] : "",
    mediaFilename: typeof block["filename"] === "string" ? block["filename"] : "",
    mediaMime: typeof block["mime_type"] === "string" ? block["mime_type"] : "",
    caption: typeof block["caption"] === "string" ? block["caption"] : "",
  };
}

function strField(obj: Record<string, unknown> | null, key: string): string {
  return obj !== null && typeof obj[key] === "string" ? obj[key] : "";
}

function extractButtonMeta(m: Record<string, unknown>): { readonly title: string; readonly id: string } {
  const btnObj = typeof m["button"] === "object" ? (m["button"] as Record<string, unknown> | null) : null;
  const direct = strField(btnObj, "text");
  if (direct !== "") return { title: direct, id: strField(btnObj, "payload") };
  const interObj = typeof m["interactive"] === "object" ? (m["interactive"] as Record<string, unknown> | null) : null;
  if (interObj === null) return { title: "", id: "" };
  const btnReplyObj = typeof interObj["button_reply"] === "object" ? (interObj["button_reply"] as Record<string, unknown> | null) : null;
  const btnTitle = strField(btnReplyObj, "title");
  if (btnTitle !== "") return { title: btnTitle, id: strField(btnReplyObj, "id") };
  const listReplyObj = typeof interObj["list_reply"] === "object" ? (interObj["list_reply"] as Record<string, unknown> | null) : null;
  const listId = strField(listReplyObj, "id");
  const listTitle = listId.startsWith("site:") && !listId.startsWith("site:submit_") && !listId.startsWith("site:issues") && !listId.startsWith("site:no_issues") && !listId.startsWith("site:prog_menu") && !listId.startsWith("site:reply_admin") && !listId.startsWith("site:cancel")
    ? listId.slice(5)
    : strField(listReplyObj, "title");
  return { title: listTitle, id: listId };
}

function parseSingleMessage(m: Record<string, unknown>, profileName: string): ParsedInboundMessage | null {
  const fromPhone = normalizePhone(strField(m, "from"));
  if (fromPhone === "") return null;
  const rawType = strField(m, "type") || "text";
  const textObj = typeof m["text"] === "object" ? (m["text"] as Record<string, unknown> | null) : null;
  const ctxObj = typeof m["context"] === "object" ? (m["context"] as Record<string, unknown> | null) : null;
  const media = extractMediaMeta(m, rawType);
  const btn = extractButtonMeta(m);
  const isButton = rawType === "button" || btn.title !== "" || btn.id !== "";
  const bodyTxt = strField(textObj, "body") || btn.title || media.caption;
  return {
    waMessageId: strField(m, "id") || `wa_${crypto.randomUUID()}`,
    replyToMsgId: strField(ctxObj, "id"),
    senderPhone: fromPhone,
    profileName,
    messageType: isButton ? "button" : rawType,
    messageText: bodyTxt.trim() || `[${rawType} message]`,
    buttonId: btn.id,
    mediaId: media.mediaId,
    mediaFilename: media.mediaFilename,
    mediaMime: media.mediaMime,
    frequentlyForwarded: ctxObj?.["frequently_forwarded"] === true,
  };
}

function asObj(val: unknown): Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
}

function asArr(val: unknown): Array<Record<string, unknown>> {
  return Array.isArray(val) ? (val as Array<Record<string, unknown>>) : [];
}

function extractInboundMessages(rawBody: string): ParsedInboundMessage[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, "bad_entry", "Invalid JSON webhook payload");
  }
  const out: ParsedInboundMessage[] = [];
  for (const entry of asArr(asObj(parsed)["entry"])) {
    for (const ch of asArr(entry["changes"])) {
      const val = asObj(ch["value"]);
      const profileName = strField(asObj(asArr(val["contacts"])[0]?.["profile"]), "name");
      for (const m of asArr(val["messages"])) {
        const parsedMsg = parseSingleMessage(m, profileName);
        if (parsedMsg !== null) out.push(parsedMsg);
      }
    }
  }
  return out;
}

function collectAllKnownSites(channels: readonly WhatsappChannel[], members: readonly MemberRow[]): string[] {
  const byLower = new Map<string, string>();
  const addSite = (site: string): void => {
    const clean = site.trim();
    if (clean !== "" && !byLower.has(clean.toLowerCase())) byLower.set(clean.toLowerCase(), clean);
  };
  for (const ch of channels) ch.allowed_sites.forEach(addSite);
  for (const member of members) member.allowed_sites.forEach(addSite);
  return [...byLower.values()];
}

function extractSiteFromScopeLabel(scopeLabel: string): string {
  const match = /^\[Site:\s*([^\]]+)\]/.exec(scopeLabel);
  return match?.[1] === undefined ? "" : match[1].trim();
}

function matchSitesInText(text: string, candidateSites: readonly string[]): string[] {
  const matched: string[] = [];
  for (const site of candidateSites) {
    const clean = site.trim();
    if (clean === "") continue;
    const escaped = clean.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(text)) {
      matched.push(clean);
    }
  }
  return matched;
}

async function resolveReplySites(opts: {
  readonly db: D1Database;
  readonly replyToMsgId: string;
  readonly messageText: string;
  readonly senderRole: "ceo" | "gm" | "unknown";
  readonly isRegisteredClient: boolean;
  readonly candidateSites: readonly string[];
}): Promise<string[]> {
  if ((!opts.isRegisteredClient && opts.senderRole === "unknown") || opts.candidateSites.length === 0) return [];
  const canonicalByLower = new Map(opts.candidateSites.map((s) => [s.toLowerCase(), s] as const));
  if (opts.replyToMsgId !== "") {
    const row = await opts.db.prepare(briefDispatchByProviderMsgSql).bind(opts.replyToMsgId).first<{ scope_label: string }>();
    const tagged = extractSiteFromScopeLabel(row?.scope_label ?? "");
    const canonical = canonicalByLower.get(tagged.toLowerCase());
    if (canonical !== undefined) return [canonical];
  }
  const byText = matchSitesInText(opts.messageText, opts.candidateSites);
  if (byText.length > 0) return byText;
  return opts.senderRole === "gm" ? [] : [...opts.candidateSites];
}

function mergeReplyRecipients(
  leadership: ReturnType<typeof resolveLeadershipContacts>,
  members: readonly MemberRow[],
  matchedSites: readonly string[],
): { readonly emails: string[]; readonly waTargets: Array<{ name: string; target: string }> } {
  const emailSet = new Set(leadership.emails.map((e) => e.toLowerCase()));
  const waMap = new Map(leadership.waTargets.map((t) => [t.target, t.name] as const));
  if (matchedSites.length > 0) {
    const siteSet = new Set(matchedSites.map((s) => s.toLowerCase()));
    for (const member of members) {
      if (hasAllSiteReadScope(member.role) || !member.allowed_sites.some((s) => siteSet.has(s.toLowerCase()))) continue;
      if (member.email.includes("@")) emailSet.add(member.email.toLowerCase());
      if (member.whatsapp_phone !== "" && !waMap.has(member.whatsapp_phone)) waMap.set(member.whatsapp_phone, member.name);
    }
  }
  return {
    emails: [...emailSet],
    waTargets: [...waMap.entries()].map(([target, name]) => ({ name, target })),
  };
}

async function downloadMetaMedia(
  env: WorkerEnv,
  msg: ParsedInboundMessage,
  senderLabel: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly photoKey: string; readonly filename: string; readonly mime: string; readonly bytes?: Uint8Array }> {
  const token = (env.META_WHATSAPP_ACCESS_TOKEN ?? "").trim();
  if (msg.mediaId === "" || token === "") return { photoKey: "", filename: msg.mediaFilename, mime: msg.mediaMime };
  const version = (env.META_WHATSAPP_API_VERSION ?? "v21.0").trim() || "v21.0";
  const metaRes = await fetcher(`https://graph.facebook.com/${version}/${msg.mediaId}`, { headers: { authorization: `Bearer ${token}` } });
  if (!metaRes.ok) return { photoKey: "", filename: msg.mediaFilename, mime: msg.mediaMime };
  const metaJson = (await metaRes.json().catch(() => ({}))) as Record<string, unknown>;
  const downloadUrl = typeof metaJson["url"] === "string" ? metaJson["url"] : "";
  if (downloadUrl === "") return { photoKey: "", filename: msg.mediaFilename, mime: msg.mediaMime };
  const binRes = await fetcher(downloadUrl, { headers: { authorization: `Bearer ${token}` } });
  if (!binRes.ok) return { photoKey: "", filename: msg.mediaFilename, mime: msg.mediaMime };
  const bytes = new Uint8Array(await binRes.arrayBuffer());
  const mime = msg.mediaMime || binRes.headers.get("content-type") || "application/octet-stream";
  const saved = await storeInboundClientMedia(env, bytes, mime, msg.mediaFilename || `client_${msg.mediaId}`, senderLabel, now);
  return { photoKey: saved.photoKey, filename: saved.cleanName, mime: saved.mime, bytes };
}

interface InboundWebhookContext {
  readonly channels: readonly WhatsappChannel[];
  readonly members: readonly MemberRow[];
  readonly leadership: ReturnType<typeof resolveLeadershipContacts>;
  readonly env: WorkerEnv;
  readonly now: Date;
  readonly fetcher: KeyFetcher;
}

function classifyReply(m: ParsedInboundMessage): { readonly isButton: boolean; readonly isAck: boolean; readonly isCallPartnerEd: boolean } {
  const isButton = m.messageType === "button";
  const txt = m.messageText.trim();
  const isAck = (isButton && /^noted\b/i.test(txt)) || m.buttonId === "ceo:noted";
  const isCallPartnerEd = isButton && /call partner|call.*ed|call.*projects?|call.*prince|call.*vinay|call.*prasoo?n|call me/i.test(txt);
  return { isButton, isAck, isCallPartnerEd };
}

async function sendButtonConfirmation(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  opts: { readonly phone: string; readonly senderName: string; readonly isAck: boolean; readonly isCallPartnerEd: boolean; readonly partnerEdNote: string },
): Promise<void> {
  if (normalizeTransport(env.WHATSAPP_TRANSPORT) !== "meta") return;
  const token = (env.META_WHATSAPP_ACCESS_TOKEN ?? "").trim();
  const phoneId = (env.META_WHATSAPP_PHONE_NUMBER_ID ?? "").trim();
  if (token === "" || phoneId === "") return;
  const version = (env.META_WHATSAPP_API_VERSION ?? "v21.0").trim() || "v21.0";
  const callTail = opts.partnerEdNote !== "" ? ` ${opts.partnerEdNote}` : "";
  const body = opts.isAck
    ? "Thank you sir."
    : opts.isCallPartnerEd
      ? `Noted sir — Partner & ED will call you shortly.${callTail}`
      : "Noted sir — our team has been informed.";
  try {
    await fetcher(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: opts.phone.replace(/^\+/, ""), type: "text", text: { body } }),
    });
  } catch {
    // Non-fatal: webhook persistence & Leadership escalation already succeeded.
  }
}

function buildReplyAlertPayload(opts: {
  readonly senderName: string;
  readonly roleLabel: string;
  readonly senderPhone: string;
  readonly messageText: string;
  readonly mediaFilename: string;
  readonly mediaUrl: string;
  readonly portalUrl: string;
  readonly isAck: boolean;
  readonly isCallPartnerEd: boolean;
}): { readonly urgentText: string; readonly tplParams: readonly string[]; readonly emailSubject: string } {
  const shortWho = `${firstName(opts.senderName)} sir`;
  const scope = opts.roleLabel;
  const urgentText = opts.isAck
    ? `${shortWho} reviewed today's brief (${scope}).`
    : opts.isCallPartnerEd
      ? `${shortWho} requested a call from Partner / ED (${scope}).`
      : [
          `${shortWho} (${scope}): "${opts.messageText}"`,
          ...(opts.mediaUrl !== "" ? [`Attachment (${opts.mediaFilename}): ${opts.mediaUrl}`] : []),
        ].join("\n");
  const summaryHeader = opts.isAck
    ? `${shortWho} reviewed (${scope})`
    : opts.isCallPartnerEd
      ? `Call request from ${shortWho} (${scope})`
      : `${shortWho} (${scope})`;
  const tplParams = [
    sanitizeParam(summaryHeader, 140),
    sanitizeParam(opts.senderPhone, 40),
    sanitizeParam(opts.messageText, 240),
    sanitizeParam(opts.mediaUrl || `${opts.portalUrl}/`, 200),
  ];
  const emailSubject = opts.isAck
    ? `${shortWho} reviewed today's brief (${scope})`
    : opts.isCallPartnerEd
      ? `Call Request: ${opts.senderName} (${scope})`
      : `Reply from ${opts.senderName} (${scope})`;
  return { urgentText, tplParams, emailSubject };
}

async function forwardInboundAlerts(opts: {
  readonly env: WorkerEnv;
  readonly fetcher: KeyFetcher;
  readonly now: Date;
  readonly waTargets: ReadonlyArray<{ readonly name: string; readonly target: string }>;
  readonly routedSitesCsv: string;
  readonly channelKey: string;
  readonly urgentTpl: string;
  readonly alert: { readonly urgentText: string; readonly tplParams: readonly string[] };
  readonly senderPhone: string;
  readonly senderName: string;
  readonly senderRole: "ceo" | "gm" | "unknown";
  readonly replyKind: { readonly isButton: boolean; readonly isAck: boolean; readonly isCallPartnerEd: boolean };
  readonly partnerEdNote: string;
}): Promise<string> {
  const waStatuses: string[] = [];
  for (const target of opts.waTargets) {
    const waOut = await sendSmartWhatsapp(
      opts.env,
      { refId: `URG_${opts.now.getTime()}`, siteName: opts.routedSitesCsv || "CLIENT-REPLY", channelKey: opts.channelKey || "urgent_reply", recipientName: target.name, recipientRole: "internal", target: target.target, messageText: opts.alert.urgentText, templateParams: opts.alert.tplParams, templateName: opts.urgentTpl, otherCeoSites: [] },
      opts.fetcher,
      opts.now,
    );
    waStatuses.push(`${target.name}:${waOut.status}`);
  }
  if (opts.replyKind.isButton && (opts.senderRole === "ceo" || opts.senderRole === "gm")) {
    await sendButtonConfirmation(opts.env, opts.fetcher, { phone: opts.senderPhone, senderName: opts.senderName, isAck: opts.replyKind.isAck, isCallPartnerEd: opts.replyKind.isCallPartnerEd, partnerEdNote: opts.partnerEdNote });
  }
  return waStatuses.join(", ") || "no_targets";
}

function requestedIssuesSiteFilter(buttonId: string, txt: string): string | null {
  if (buttonId.startsWith("adm:site_issues:")) return buttonId.slice(16);
  const open = buttonId === "adm:issues_menu" || buttonId === "site:issues" || /^(issues|manage issues|edit issues|update issues)$/i.test(txt);
  return open ? "" : null;
}

async function tryHandleAdminIssues(
  m: ParsedInboundMessage,
  admin: MemberRow,
  allSites: readonly string[],
  ctx: InboundWebhookContext,
): Promise<boolean> {
  const txt = m.messageText.trim();
  const actor: TeamMember = { email: admin.email, name: admin.name, role: "admin", allowedSites: [], whatsappPhone: admin.whatsapp_phone };
  const session = await getWhatsappSession(ctx.env.DB_ISSUES, m.senderPhone);
  const hasPendingIssue = session?.pending_action.startsWith("site_iss_") ?? false;
  if ((m.buttonId === "site:cancel" || /^cancel$/i.test(txt)) && hasPendingIssue) {
    await setWhatsappSessionPending(ctx.env.DB_ISSUES, m.senderPhone, "", "", "", ctx.now, "");
    await sendNativeText(ctx.env, ctx.fetcher, m.senderPhone, "Cancelled.");
    return true;
  }
  const siteFilter = requestedIssuesSiteFilter(m.buttonId, txt);
  if (siteFilter !== null) {
    if (hasPendingIssue) await setWhatsappSessionPending(ctx.env.DB_ISSUES, m.senderPhone, "", "", "", ctx.now, "");
    await sendSiteIssuesMenu(ctx.env, ctx.fetcher, actor, m.senderPhone, "", ctx.now, allSites, { siteFilter });
    return true;
  }
  const handleIssue = m.buttonId.startsWith("iss_") || (hasPendingIssue && !m.buttonId.startsWith("site:submit_") && !m.buttonId.startsWith("prog_"));
  if (handleIssue && (await tryHandleSiteIssueAction({ msg: m, actor, channels: ctx.channels, session, defaultSite: allSites[0] ?? "", allSites, env: ctx.env, now: ctx.now, fetcher: ctx.fetcher }))) {
    return true;
  }
  return tryHandleAdminIssueSubmitAndProgress({ msg: m, actor, session, allSites, env: ctx.env, now: ctx.now, fetcher: ctx.fetcher });
}

async function tryHandleAdminCommand(m: ParsedInboundMessage, ctx: InboundWebhookContext): Promise<boolean> {
  const admin = ctx.members.find((mem) => mem.role === "admin" && normalizePhone(mem.whatsapp_phone) === m.senderPhone);
  if (admin === undefined) return false;
  const txt = m.messageText.trim();
  const scope: WhatsappScopeTarget = { scopeKey: "admin_preview", role: "admin", recipientName: admin.name, allowedSites: null };
  const allSites = collectAllKnownSites(ctx.channels, ctx.members);
  if (await tryHandleAdminIssues(m, admin, allSites, ctx)) return true;
  if (/^(view full pdf|pdf|full pdf)$/i.test(txt) || m.buttonId === "adm:full_pdf") {
    await sendScopedPdfOnWhatsapp(ctx.env, scope, m.senderPhone, ctx.now, ctx.fetcher);
    return true;
  }
  if (/^(sites|select site)$/i.test(txt) || m.buttonId === "adm:sites_menu") {
    await sendScopedSiteListMenu(ctx.env, scope, allSites, m.senderPhone, ctx.now, ctx.fetcher);
    return true;
  }
  if (/^(preview|brief|status)$/i.test(txt)) {
    await sendAdminLivePreview(ctx.env, admin.name, m.senderPhone, ctx.now, ctx.fetcher);
    return true;
  }
  const pickedSite = allSites.find((s) => s.trim().toLowerCase() === txt.toLowerCase());
  if (pickedSite !== undefined) {
    await sendSingleSiteIssuePdf(ctx.env, scope, pickedSite, m.senderPhone, ctx.now, ctx.fetcher);
    await sendAdminSitePdfActions(ctx.env, ctx.fetcher, admin, pickedSite, ctx.now);
    return true;
  }
  const buttons = isFinalApprover(admin)
    ? [
        { id: "adm:pending_approvals", title: "Pending Approvals" },
        { id: "adm:issues_menu", title: "Manage Issues" },
        { id: "adm:sites_menu", title: "Pick a Site PDF" },
      ]
    : [
        { id: "adm:issues_menu", title: "Manage Issues" },
        { id: "adm:sites_menu", title: "Pick a Site PDF" },
        { id: "adm:full_pdf", title: "All Site PDFs" },
      ];
  await sendInteractiveButtons(ctx.env, ctx.fetcher, m.senderPhone, {
    body: `Hi ${firstName(admin.name)} sir:`,
    buttons,
  });
  return true;
}

async function tryHandleCeoSelfService(
  m: ParsedInboundMessage,
  sender: MatchedSender,
  candidateSites: readonly string[],
  ctx: InboundWebhookContext,
): Promise<boolean> {
  if (sender.role !== "ceo" && sender.role !== "gm") return false;
  if (await tryHandleCeoCallAction({ msg: m, sender, members: ctx.members, leadership: ctx.leadership, env: ctx.env, now: ctx.now, fetcher: ctx.fetcher })) {
    return true;
  }
  const txt = m.messageText.trim();
  const scope: WhatsappScopeTarget = {
    scopeKey: sender.channelKey || "gm_planning",
    role: sender.role,
    recipientName: sender.name,
    allowedSites: sender.role === "ceo" ? sender.allowedSites : null,
  };
  if (m.buttonId === "ceo:check_site" || /^(select site|sites|check a site)$/i.test(txt)) {
    await sendScopedSiteListMenu(ctx.env, scope, candidateSites, m.senderPhone, ctx.now, ctx.fetcher);
    return true;
  }
  if (/^(view full pdf|pdf|full pdf)$/i.test(txt)) {
    await sendScopedPdfOnWhatsapp(ctx.env, scope, m.senderPhone, ctx.now, ctx.fetcher);
    return true;
  }
  const siteMatch = candidateSites.find((s) => s.trim().toLowerCase() === txt.toLowerCase());
  if (siteMatch !== undefined) {
    await sendScopedSiteDetailText(ctx.env, scope, siteMatch, m.senderPhone, ctx.now, ctx.fetcher);
    return true;
  }
  return false;
}

async function tryHandleInternalTeamWebhook(m: ParsedInboundMessage, ctx: InboundWebhookContext): Promise<boolean> {
  if (await tryHandleProgressReviewWebhook(m, ctx.members, ctx.env, ctx.now, ctx.fetcher)) return true;
  if (await tryHandleAdminCommand(m, ctx)) return true;
  if (await tryHandleManagerWhatsappCommand({ msg: m, members: ctx.members, allSites: collectAllKnownSites(ctx.channels, ctx.members), env: ctx.env, now: ctx.now, fetcher: ctx.fetcher })) return true;
  return tryHandleSiteTeamWebhook(m, ctx.members, ctx.channels, ctx.env, ctx.now, ctx.fetcher);
}

async function shouldIgnoreInboundMessage(m: ParsedInboundMessage, sender: MatchedSender, ctx: InboundWebhookContext): Promise<boolean> {
  if (!isRegisteredTeamMember(ctx.members, m.senderPhone) && !sender.isRegisteredClient) {
    logIgnoredUnknownSender(m.senderPhone, m.waMessageId, m.messageType);
    return true;
  }
  if (isIgnoredNoiseMessage(m.messageType, m.frequentlyForwarded)) {
    const action = m.frequentlyForwarded ? "whatsapp_viral_forward_ignored" : "whatsapp_unsupported_ignored";
    await recordIgnoredInboundAudit(ctx.env.DB_ISSUES, ctx.now, m.senderPhone, action, m.waMessageId, {
      profile_name: m.profileName,
      message_type: m.messageType,
      frequently_forwarded: m.frequentlyForwarded,
    });
    return true;
  }
  return false;
}

async function processSingleInboundMessage(m: ParsedInboundMessage, ctx: InboundWebhookContext): Promise<void> {
  const sender = matchSender(m.senderPhone, m.profileName, ctx.channels, ctx.env);
  if (await shouldIgnoreInboundMessage(m, sender, ctx)) return;
  await recordInboundSession(ctx.env.DB_ISSUES, m.senderPhone, ctx.now);
  if (await tryHandleInternalTeamWebhook(m, ctx)) return;
  const { channels, members, leadership, env, now, fetcher } = ctx;
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const urgentTpl = (env.META_WHATSAPP_URGENT_TEMPLATE_NAME ?? "variqo_client_reply_urgent_v1").trim() || "variqo_client_reply_urgent_v1";
  const candidateSites = sender.role === "gm" ? collectAllKnownSites(channels, members) : sender.allowedSites;
  if (await tryHandleCeoSelfService(m, sender, candidateSites, ctx)) return;
  const existing = await env.DB_ISSUES.prepare(clientMessageByWaIdSql).bind(m.waMessageId).first<{ msg_id: string }>();
  if (existing !== null) {
    console.info(JSON.stringify({ level: "info", event: "whatsapp_duplicate_ignored", wa_message_id: m.waMessageId, msg_id: existing.msg_id }));
    return;
  }
  const matchedSites = await resolveReplySites({
    db: env.DB_ISSUES,
    replyToMsgId: m.replyToMsgId,
    messageText: m.messageText,
    senderRole: sender.role,
    isRegisteredClient: sender.isRegisteredClient,
    candidateSites,
  });
  const recipients = mergeReplyRecipients(leadership, members, matchedSites);
  const routedSitesCsv = matchedSites.length > 0 ? matchedSites.join(", ") : sender.sitesCsv;
  const media = await downloadMetaMedia(env, m, sender.name, now, fetcher);
  const mediaUrl = media.photoKey !== "" ? await createSignedPhotoUrl(env, media.photoKey, now) : "";
  const roleLabel = buildRoleLabel(sender.role, sender.isRegisteredClient, routedSitesCsv, matchedSites);
  const replyKind = classifyReply(m);
  const alert = buildReplyAlertPayload({ senderName: sender.name, roleLabel, senderPhone: m.senderPhone, messageText: m.messageText, mediaFilename: media.filename, mediaUrl, portalUrl, isAck: replyKind.isAck, isCallPartnerEd: replyKind.isCallPartnerEd });
  const attachments: EmailAttachment[] = media.bytes !== undefined ? [{ filename: media.filename, bytes: media.bytes, contentType: media.mime }] : [];
  const emailStatus =
    normalizeEmailTransport(env.EMAIL_TRANSPORT) === "off"
      ? ""
      : (await dispatchEmailMessage(env, { to: recipients.emails, subject: alert.emailSubject, text: alert.urgentText.replaceAll("*", ""), highPriority: !replyKind.isAck, attachments }, fetcher)).status;
  const partnerEdNote = replyKind.isCallPartnerEd ? formatPartnerEdAvailability(members) : "";
  const waSummary = await forwardInboundAlerts({ env, fetcher, now, waTargets: recipients.waTargets, routedSitesCsv, channelKey: sender.channelKey, urgentTpl, alert, senderPhone: m.senderPhone, senderName: sender.name, senderRole: sender.role, replyKind, partnerEdNote });
  const msgId = `CM${now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15).replace("T", "")}${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const nowUtc = now.toISOString();
  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(clientMessagesInsertSql).bind(msgId, m.waMessageId, m.senderPhone, sender.name, sender.role, sender.channelKey, routedSitesCsv, m.messageType, m.messageText, media.photoKey, media.filename, media.mime, waSummary, emailStatus, nowUtc),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(nowUtc, m.senderPhone, "client_message_received", msgId, JSON.stringify({ sender_name: sender.name, sender_role: sender.role, matched_sites: matchedSites, text: m.messageText })),
  ]);
}

export async function handleIncomingMetaWebhook(
  request: Request,
  env: WorkerEnv,
  now: Date,
  fetcher: KeyFetcher,
): Promise<Response> {
  const rawBody = await request.text();
  const sigOk = await verifyMetaSignature(rawBody, request.headers.get("x-hub-signature-256"), env.META_APP_SECRET ?? "");
  if (!sigOk) {
    throw new HttpError(403, "forbidden", "Invalid Meta webhook signature");
  }
  await recordMetaStatusFailures(env.DB_ISSUES, rawBody, now);
  const msgs = extractInboundMessages(rawBody);
  if (msgs.length === 0) {
    return new Response(JSON.stringify({ status: "ignored", count: 0 }), { status: 200, headers: { "content-type": "application/json" } });
  }
  const [channels, members] = await Promise.all([fetchAllChannels(env.DB_ISSUES), listActiveMemberContacts(env.DB_ISSUES)]);
  const leadership = resolveLeadershipContacts(env, members);
  let failed = 0;
  for (const m of msgs) {
    try {
      await processSingleInboundMessage(m, { channels, members, leadership, env, now, fetcher });
    } catch (err) {
      failed += 1;
      const errText = err instanceof Error ? err.message : String(err);
      await env.DB_ISSUES.prepare(auditLogInsertSql)
        .bind(now.toISOString(), m.senderPhone, "whatsapp_webhook_error", m.waMessageId, JSON.stringify({ error: errText.slice(0, 300) }))
        .run()
        .catch(() => {});
    }
  }
  return new Response(JSON.stringify({ status: "processed", count: msgs.length, failed }), { status: 200, headers: { "content-type": "application/json" } });
}

export async function listClientMessages(
  db: D1Database,
  env: WorkerEnv,
  actor: TeamMember,
  now: Date,
): Promise<{ readonly rows: ClientWhatsappMessageRow[] }> {
  if (!hasAllSiteReadScope(actor.role)) throw new HttpError(403, "forbidden", "admin or manager role required");
  const res = await db.prepare(clientMessagesRecentSql).bind("", 50).all<ClientWhatsappMessageRow>();
  const rows = await Promise.all(
    res.results.map(async (r) => (r.media_key !== "" ? { ...r, media_url: await createSignedPhotoUrl(env, r.media_key, now) } : r)),
  );
  return { rows };
}
