// Meta WhatsApp incoming webhook (GET challenge + HMAC-SHA256 POST) & urgent Leadership escalation.
import { constantTimeEqual, type KeyFetcher, type TeamMember, type WorkerEnv } from "./auth";
import { resolveLeadershipContacts } from "./automation";
import { dispatchEmailMessage, type EmailAttachment } from "./email-dispatch";
import { HttpError } from "./http";
import { createSignedPhotoUrl, storeInboundClientMedia } from "./media";
import { listActiveMemberContacts, type MemberRow } from "./members";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import briefDispatchByProviderMsgSql from "./sql/brief_dispatch_by_provider_msg.sql";
import clientMessagesInsertSql from "./sql/client_messages_insert.sql";
import clientMessagesRecentSql from "./sql/client_messages_recent.sql";
import { deliverWhatsappDirect, sanitizeParam } from "./whatsapp-dispatch";
import { fetchAllChannels, type WhatsappChannel } from "./whatsapp-routes";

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
  readonly mediaId: string;
  readonly mediaFilename: string;
  readonly mediaMime: string;
}

function normalizePhone(raw: string): string {
  const digits = raw.replaceAll(/\D+/g, "");
  return digits === "" ? "" : `+${digits}`;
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

function parseSingleMessage(m: Record<string, unknown>, profileName: string): ParsedInboundMessage | null {
  const fromPhone = normalizePhone(strField(m, "from"));
  if (fromPhone === "") return null;
  const msgType = strField(m, "type") || "text";
  const textObj = typeof m["text"] === "object" ? (m["text"] as Record<string, unknown> | null) : null;
  const btnObj = typeof m["button"] === "object" ? (m["button"] as Record<string, unknown> | null) : null;
  const ctxObj = typeof m["context"] === "object" ? (m["context"] as Record<string, unknown> | null) : null;
  const media = extractMediaMeta(m, msgType);
  const bodyTxt = strField(textObj, "body") || strField(btnObj, "text") || media.caption;
  return {
    waMessageId: strField(m, "id") || `wa_${crypto.randomUUID()}`,
    replyToMsgId: strField(ctxObj, "id"),
    senderPhone: fromPhone,
    profileName,
    messageType: msgType,
    messageText: bodyTxt.trim() || `[${msgType} message]`,
    mediaId: media.mediaId,
    mediaFilename: media.mediaFilename,
    mediaMime: media.mediaMime,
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

function matchSender(
  phone: string,
  profileName: string,
  channels: readonly WhatsappChannel[],
  env: WorkerEnv,
): { readonly role: "ceo" | "gm" | "unknown"; readonly name: string; readonly channelKey: string; readonly sitesCsv: string; readonly allowedSites: readonly string[] } {
  const ceo = channels.find((c) => normalizePhone(c.ceo_target) === phone);
  if (ceo !== undefined) {
    return { role: "ceo", name: ceo.ceo_name, channelKey: ceo.channel_key, sitesCsv: ceo.allowed_sites.join(", "), allowedSites: ceo.allowed_sites };
  }
  const gmTarget = normalizePhone(env.GM_PLANNING_TARGET ?? "");
  if (gmTarget !== "" && gmTarget === phone) {
    return { role: "gm", name: (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More", channelKey: "gm_planning", sitesCsv: "All Sites", allowedSites: [] };
  }
  return { role: "unknown", name: profileName || phone, channelKey: "", sitesCsv: "", allowedSites: [] };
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
  readonly candidateSites: readonly string[];
}): Promise<string[]> {
  if (opts.senderRole === "unknown" || opts.candidateSites.length === 0) return [];
  const canonicalByLower = new Map(opts.candidateSites.map((s) => [s.toLowerCase(), s] as const));
  if (opts.replyToMsgId !== "") {
    const row = await opts.db.prepare(briefDispatchByProviderMsgSql).bind(opts.replyToMsgId).first<{ scope_label: string }>();
    const tagged = extractSiteFromScopeLabel(row?.scope_label ?? "");
    const canonical = canonicalByLower.get(tagged.toLowerCase());
    if (canonical !== undefined) return [canonical];
  }
  const byText = matchSitesInText(opts.messageText, opts.candidateSites);
  if (byText.length > 0) return byText;
  return opts.senderRole === "ceo" ? [...opts.candidateSites] : [];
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
      if (member.role === "admin" || !member.allowed_sites.some((s) => siteSet.has(s.toLowerCase()))) continue;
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

function buildRoleLabel(senderRole: "ceo" | "gm" | "unknown", routedSitesCsv: string, matchedSites: readonly string[]): string {
  if (senderRole === "ceo") return `CEO (${routedSitesCsv})`;
  if (senderRole === "gm") return matchedSites.length > 0 ? `Planning GM (${routedSitesCsv})` : "Planning GM (All Sites)";
  return "Client Contact";
}

async function processSingleInboundMessage(m: ParsedInboundMessage, ctx: InboundWebhookContext): Promise<void> {
  const { channels, members, leadership, env, now, fetcher } = ctx;
  const portalUrl = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/+$/, "");
  const urgentTpl = (env.META_WHATSAPP_URGENT_TEMPLATE_NAME ?? "variqo_client_reply_urgent_v1").trim() || "variqo_client_reply_urgent_v1";
  const sender = matchSender(m.senderPhone, m.profileName, channels, env);
  const candidateSites = sender.role === "ceo" ? sender.allowedSites : sender.role === "gm" ? collectAllKnownSites(channels, members) : [];
  const matchedSites = await resolveReplySites({ db: env.DB_ISSUES, replyToMsgId: m.replyToMsgId, messageText: m.messageText, senderRole: sender.role, candidateSites });
  const recipients = mergeReplyRecipients(leadership, members, matchedSites);
  const routedSitesCsv = matchedSites.length > 0 ? matchedSites.join(", ") : sender.sitesCsv;
  const media = await downloadMetaMedia(env, m, sender.name, now, fetcher);
  const mediaUrl = media.photoKey !== "" ? await createSignedPhotoUrl(env, media.photoKey, now) : "";
  const roleLabel = buildRoleLabel(sender.role, routedSitesCsv, matchedSites);
  const urgentText = [
    `*[URGENT HIGH-PRIORITY] CLIENT MESSAGE RECEIVED*`,
    `*From:* ${sender.name} — ${roleLabel} (${m.senderPhone})`,
    `*Message:* ${m.messageText}`,
    ...(mediaUrl !== "" ? [`*Attachment (${media.filename}):* ${mediaUrl}`] : []),
    `*Action:* Please review & respond promptly. Dashboard: ${portalUrl}/`,
  ].join("\n");
  const tplParams = [
    sanitizeParam(`${sender.name} (${roleLabel})`, 140),
    sanitizeParam(m.senderPhone, 40),
    sanitizeParam(m.messageText, 240),
    sanitizeParam(mediaUrl || `${portalUrl}/`, 200),
  ];
  const attachments: EmailAttachment[] = media.bytes !== undefined ? [{ filename: media.filename, bytes: media.bytes, contentType: media.mime }] : [];
  const emailOutcome = await dispatchEmailMessage(
    env,
    { to: recipients.emails, subject: `[URGENT CLIENT MESSAGE] ${sender.name} (${roleLabel})`, text: urgentText.replaceAll("*", ""), highPriority: true, attachments },
    fetcher,
  );
  const waStatuses: string[] = [];
  for (const target of recipients.waTargets) {
    const waOut = await deliverWhatsappDirect(
      env,
      { refId: `URG_${now.getTime()}`, siteName: routedSitesCsv || "CLIENT-REPLY", channelKey: sender.channelKey || "urgent_reply", recipientName: target.name, recipientRole: "internal", target: target.target, messageText: urgentText, templateParams: tplParams, templateName: urgentTpl, otherCeoSites: [] },
      fetcher,
      now,
    );
    waStatuses.push(`${target.name}:${waOut.status}`);
  }
  const msgId = `CM${now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15).replace("T", "")}${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const nowUtc = now.toISOString();
  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(clientMessagesInsertSql).bind(msgId, m.waMessageId, m.senderPhone, sender.name, sender.role, sender.channelKey, routedSitesCsv, m.messageType, m.messageText, media.photoKey, media.filename, media.mime, waStatuses.join(", ") || "no_targets", emailOutcome.status, nowUtc),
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
  const msgs = extractInboundMessages(rawBody);
  if (msgs.length === 0) {
    return new Response(JSON.stringify({ status: "ignored", count: 0 }), { status: 200, headers: { "content-type": "application/json" } });
  }
  const [channels, members] = await Promise.all([fetchAllChannels(env.DB_ISSUES), listActiveMemberContacts(env.DB_ISSUES)]);
  const leadership = resolveLeadershipContacts(env, members);
  for (const m of msgs) {
    await processSingleInboundMessage(m, { channels, members, leadership, env, now, fetcher });
  }
  return new Response(JSON.stringify({ status: "processed", count: msgs.length }), { status: 200, headers: { "content-type": "application/json" } });
}

export async function listClientMessages(
  db: D1Database,
  env: WorkerEnv,
  actor: TeamMember,
  now: Date,
): Promise<{ readonly rows: ClientWhatsappMessageRow[] }> {
  if (actor.role !== "admin") throw new HttpError(403, "forbidden", "admin role required");
  const res = await db.prepare(clientMessagesRecentSql).bind("", 50).all<ClientWhatsappMessageRow>();
  const rows = await Promise.all(
    res.results.map(async (r) => (r.media_key !== "" ? { ...r, media_url: await createSignedPhotoUrl(env, r.media_key, now) } : r)),
  );
  return { rows };
}
