// Pluggable WhatsApp dispatcher (`queue` | `bridge` | `meta` | `off`), outbox ack, and direct brief/media sends.
import type { KeyFetcher, TeamMember, WorkerEnv } from "./auth";
import { istToday } from "./dates";
import { HttpError } from "./http";
import type { SiteIssueRow } from "./site-issues";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import whatsappEventInsertSql from "./sql/whatsapp_event_insert.sql";
import whatsappOutboxByIdSql from "./sql/whatsapp_outbox_by_id.sql";
import whatsappOutboxFailCountSql from "./sql/whatsapp_outbox_fail_count.sql";
import whatsappOutboxInsertSql from "./sql/whatsapp_outbox_insert.sql";
import whatsappOutboxPendingSql from "./sql/whatsapp_outbox_pending.sql";
import { dispatchMetaTemplate, type MetaSendOutcome, type WhatsappMediaAttachment } from "./whatsapp-meta";
import {
  findCrossCeoLeak,
  getWhatsappChannelByKey,
  resolveSiteRouteContext,
  type WhatsappChannel,
} from "./whatsapp-routes";

export type { WhatsappMediaAttachment };
export type WhatsappTransport = "off" | "queue" | "bridge" | "meta";
export type WhatsappActionType = "issue_created" | "issue_updated" | "issue_resolved" | "test_ping";

interface RecipientTarget {
  readonly name: string;
  readonly role: "ceo" | "cc";
  readonly target: string;
}

export interface DispatchItemResult {
  readonly outbox_id: string;
  readonly recipient_name: string;
  readonly recipient_role: "ceo" | "cc";
  readonly target: string;
  readonly status: string;
  readonly provider_msg_id: string;
  readonly error_detail: string;
}

export interface PendingOutboxItem {
  readonly outbox_id: string;
  readonly entry_id: string;
  readonly site_name: string;
  readonly channel_key: string;
  readonly recipient_name: string;
  readonly recipient_role: "ceo" | "cc";
  readonly target: string;
  readonly action_type: WhatsappActionType;
  readonly message_text: string;
  readonly template_params_json: string;
  readonly created_at: string;
}

interface OutboxContext {
  readonly outboxId: string;
  readonly entryId: string;
  readonly siteName: string;
  readonly channelKey: string;
  readonly actionType: WhatsappActionType;
  readonly messageText: string;
  readonly templateParams: readonly string[];
  readonly templateName?: string;
  readonly mediaAttachment?: WhatsappMediaAttachment;
  readonly createdAt: string;
}

const ACTION_LABELS: Readonly<Record<WhatsappActionType, string>> = {
  issue_created: "NEW SITE ISSUE",
  issue_updated: "ISSUE UPDATE",
  issue_resolved: "ISSUE RESOLVED",
  test_ping: "TEST ALERT (VERIFY)",
};

const OUTBOX_LOOKBACK_MS = 48 * 3600 * 1000;
const OUTBOX_BATCH_LIMIT = 50;
const MAX_FAILED_ATTEMPTS = 5;

export function normalizeTransport(raw?: string): WhatsappTransport {
  const clean = (raw ?? "").trim().toLowerCase();
  if (clean === "queue" || clean === "bridge" || clean === "meta" || clean === "off") {
    return clean;
  }
  return "off";
}

export function sanitizeParam(raw: string, maxLen = 200): string {
  const clean = raw.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/\s{2,}/g, " ").trim();
  if (clean === "") {
    return "-";
  }
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 3)}...` : clean;
}

export function formatInstantIssueAlert(
  entry: SiteIssueRow,
  actionType: WhatsappActionType,
  asOnIso: string,
): { readonly messageText: string; readonly templateParams: readonly string[] } {
  const label = ACTION_LABELS[actionType];
  const crit = entry.criticality || "-";
  const status = entry.current_status || "-";
  const resp = entry.responsibility || "-";
  const timeline = entry.opened_on;
  const lines = [
    `*[${label}] ${entry.site_name}* (${asOnIso})`,
    `*Issue:* ${entry.issue}`,
    `*Criticality:* ${crit} | *Aging:* ${entry.aging_days} days`,
    `*Status:* ${status}`,
    `*Responsibility:* ${resp} | *Timeline (started):* ${timeline}`,
  ];
  if (entry.impact !== "") {
    lines.push(`*Impact:* ${entry.impact}`);
  }
  if (entry.action_required !== "") {
    lines.push(`*Action Required:* ${entry.action_required}`);
  }
  lines.push(`*Updated by:* ${entry.entered_by}`);
  const templateParams = [
    sanitizeParam(`[${label}] ${entry.site_name} (${asOnIso})`, 140),
    sanitizeParam(entry.issue, 220),
    sanitizeParam(`Crit: ${crit} | Aging: ${entry.aging_days}d | Status: ${status}`, 220),
    sanitizeParam(`Resp: ${resp} | Started: ${timeline} | By: ${entry.entered_by}`, 220),
  ];
  return { messageText: lines.join("\n"), templateParams };
}

function collectRecipients(channel: WhatsappChannel): RecipientTarget[] {
  if (channel.active !== 1) return [];
  const out: RecipientTarget[] = [];
  if (channel.ceo_target !== "") {
    out.push({ name: channel.ceo_name, role: "ceo", target: channel.ceo_target });
  }
  for (const cc of channel.cc_targets) {
    if (cc.target !== "" && cc.target !== channel.ceo_target) {
      out.push({ name: cc.name, role: "cc", target: cc.target });
    }
  }
  return out;
}

async function sendViaBridge(
  env: WorkerEnv,
  item: OutboxContext,
  recipient: { readonly name: string; readonly target: string },
  fetcher: KeyFetcher,
): Promise<MetaSendOutcome> {
  const bridgeUrl = (env.WHATSAPP_BRIDGE_URL ?? "").trim().replace(/\/+$/, "");
  if (bridgeUrl === "") {
    return { ok: false, retryable: false, providerMsgId: "", errorDetail: "WHATSAPP_BRIDGE_URL is not configured" };
  }
  const headers: Record<string, string> = { "content-type": "application/json" };
  const token = (env.WHATSAPP_BRIDGE_TOKEN ?? "").trim();
  if (token !== "") headers["authorization"] = `Bearer ${token}`;
  const res = await fetcher(`${bridgeUrl}/send`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      outbox_id: item.outboxId,
      target: recipient.target,
      text: item.messageText,
      site_name: item.siteName,
      recipient_name: recipient.name,
      ...(item.mediaAttachment === undefined ? {} : { filename: item.mediaAttachment.filename, mime_type: item.mediaAttachment.mimeType }),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) {
    return { ok: true, retryable: false, providerMsgId: typeof body["message_id"] === "string" ? body["message_id"] : "", errorDetail: "" };
  }
  const detail = typeof body["error"] === "string" ? body["error"] : `bridge_http_${res.status}`;
  return { ok: false, retryable: res.status >= 500 || res.status === 429, providerMsgId: "", errorDetail: detail };
}

async function sendWithRetry(
  transport: "bridge" | "meta",
  env: WorkerEnv,
  item: OutboxContext,
  recipient: { readonly name: string; readonly target: string },
  fetcher: KeyFetcher,
): Promise<MetaSendOutcome> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res =
        transport === "bridge"
          ? await sendViaBridge(env, item, recipient, fetcher)
          : await dispatchMetaTemplate(
              env,
              {
                target: recipient.target,
                templateParams: item.templateParams,
                ...(item.templateName === undefined ? {} : { templateName: item.templateName }),
                ...(item.mediaAttachment === undefined ? {} : { mediaAttachment: item.mediaAttachment }),
              },
              fetcher,
            );
      if (res.ok || !res.retryable) return res;
    } catch (err) {
      if (attempt === 1) {
        return { ok: false, retryable: false, providerMsgId: "", errorDetail: err instanceof Error ? err.message : String(err) };
      }
    }
  }
  return { ok: false, retryable: false, providerMsgId: "", errorDetail: "transport_retry_exhausted" };
}

async function recordDirectSend(
  env: WorkerEnv,
  transport: "bridge" | "meta",
  item: OutboxContext,
  recipient: RecipientTarget,
  fetcher: KeyFetcher,
  nowIso: string,
): Promise<DispatchItemResult> {
  const sent = await sendWithRetry(transport, env, item, recipient, fetcher);
  const status = sent.ok ? "sent" : "failed";
  const auditDetail = JSON.stringify({
    recipient: recipient.name,
    role: recipient.role,
    target: recipient.target,
    transport,
    provider_msg_id: sent.providerMsgId,
    error_detail: sent.errorDetail,
  });
  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(whatsappEventInsertSql).bind(item.outboxId, status, transport, sent.providerMsgId, sent.errorDetail, nowIso),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(nowIso, "whatsapp-dispatcher", sent.ok ? "whatsapp_sent" : "whatsapp_failed", `${item.siteName}/${item.outboxId}`, auditDetail),
  ]);
  return {
    outbox_id: item.outboxId,
    recipient_name: recipient.name,
    recipient_role: recipient.role,
    target: recipient.target,
    status,
    provider_msg_id: sent.providerMsgId,
    error_detail: sent.errorDetail,
  };
}

async function deliverRecipient(
  env: WorkerEnv,
  transport: WhatsappTransport,
  item: OutboxContext,
  recipient: RecipientTarget,
  otherCeoSites: readonly string[],
  fetcher: KeyFetcher,
): Promise<DispatchItemResult> {
  const leakSite = recipient.role === "ceo" ? findCrossCeoLeak(item.messageText, otherCeoSites) : null;
  await env.DB_ISSUES.prepare(whatsappOutboxInsertSql)
    .bind(
      item.outboxId,
      item.entryId,
      item.siteName,
      item.channelKey,
      recipient.name,
      recipient.role,
      recipient.target,
      item.actionType,
      item.messageText,
      JSON.stringify(item.templateParams),
      item.createdAt,
    )
    .run();

  if (leakSite !== null) {
    const detail = `Blocked potential cross-CEO mention of '${leakSite}'`;
    await env.DB_ISSUES.batch([
      env.DB_ISSUES.prepare(whatsappEventInsertSql).bind(item.outboxId, "blocked_leak", transport, "", detail, item.createdAt),
      env.DB_ISSUES.prepare(auditLogInsertSql).bind(item.createdAt, "whatsapp-guard", "whatsapp_blocked_leak", `${item.siteName}/${item.outboxId}`, JSON.stringify({ recipient: recipient.name, target: recipient.target, detail })),
    ]);
    return { outbox_id: item.outboxId, recipient_name: recipient.name, recipient_role: recipient.role, target: recipient.target, status: "blocked_leak", provider_msg_id: "", error_detail: detail };
  }

  if (transport === "off" || transport === "queue") {
    const detail = transport === "off" ? "transport_off" : "";
    await env.DB_ISSUES.prepare(whatsappEventInsertSql).bind(item.outboxId, "queued", transport, "", detail, item.createdAt).run();
    return { outbox_id: item.outboxId, recipient_name: recipient.name, recipient_role: recipient.role, target: recipient.target, status: "queued", provider_msg_id: "", error_detail: detail };
  }
  return recordDirectSend(env, transport, item, recipient, fetcher, new Date().toISOString());
}

function newOutboxId(now: Date): string {
  const stamp = now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15).replace("T", "");
  return `WO${stamp}${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

async function deliverToChannel(
  env: WorkerEnv,
  channel: WhatsappChannel,
  otherCeoSites: readonly string[],
  entry: SiteIssueRow,
  actionType: WhatsappActionType,
  now: Date,
  fetcher: KeyFetcher,
): Promise<DispatchItemResult[]> {
  const recipients = collectRecipients(channel);
  if (recipients.length === 0) return [];
  const transport = normalizeTransport(env.WHATSAPP_TRANSPORT);
  const formatted = formatInstantIssueAlert(entry, actionType, istToday(now));
  const createdAt = now.toISOString();
  const out: DispatchItemResult[] = [];
  for (const recipient of recipients) {
    const item: OutboxContext = {
      outboxId: newOutboxId(now),
      entryId: entry.entry_id,
      siteName: entry.site_name,
      channelKey: channel.channel_key,
      actionType,
      messageText: formatted.messageText,
      templateParams: formatted.templateParams,
      createdAt,
    };
    out.push(await deliverRecipient(env, transport, item, recipient, otherCeoSites, fetcher));
  }
  return out;
}

export async function dispatchTestPing(
  env: WorkerEnv,
  actor: TeamMember,
  rawBody: string,
  now: Date,
  fetcher: KeyFetcher,
): Promise<{ readonly status: "dispatched"; readonly transport: WhatsappTransport; readonly channel_key: string; readonly results: DispatchItemResult[] }> {
  if (actor.role !== "admin") throw new HttpError(403, "forbidden", "admin role required");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, "bad_entry", "Invalid JSON payload");
  }
  const channelKey =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && typeof (parsed as Record<string, unknown>)["channel_key"] === "string"
      ? String((parsed as Record<string, unknown>)["channel_key"]).trim()
      : "";
  if (channelKey === "") throw new HttpError(400, "bad_entry", "channel_key is required");
  const channel = await getWhatsappChannelByKey(env.DB_ISSUES, channelKey);
  if (channel === null) throw new HttpError(404, "not_found", `Unknown WhatsApp channel '${channelKey}'`);
  const siteName = channel.allowed_sites[0] ?? "TEST-SITE";
  const ctx = await resolveSiteRouteContext(env.DB_ISSUES, siteName);
  const today = istToday(now);
  const synthetic: SiteIssueRow = {
    entry_id: `TEST_${now.getTime()}`,
    issue_key: "TEST_PING",
    site_name: siteName,
    issue: `Automated WhatsApp routing verification for ${channel.ceo_name}`,
    timeline: today,
    responsibility: actor.name,
    opened_on: today,
    criticality: "Medium",
    impact: "Test message — no site action required",
    current_status: "Connected to https://tools.variqo.in/issues/",
    action_required: "",
    ceo_name: channel.ceo_name,
    gm_planning: "Planning GM",
    resolved: 0,
    supersedes: null,
    entered_by: actor.email,
    entered_utc: now.toISOString(),
    photo_key: "",
    client_hold: 0,
    attachment_name: "",
    attachment_mime: "",
    aging_days: 0,
  };
  const results = await deliverToChannel(env, channel, ctx.otherCeoSites, synthetic, "test_ping", now, fetcher);
  return { status: "dispatched", transport: normalizeTransport(env.WHATSAPP_TRANSPORT), channel_key: channel.channel_key, results };
}

export async function listPendingOutbox(
  db: D1Database,
  now: Date,
): Promise<{ readonly as_on: string; readonly items: PendingOutboxItem[] }> {
  const cutoff = new Date(now.getTime() - OUTBOX_LOOKBACK_MS).toISOString();
  const res = await db.prepare(whatsappOutboxPendingSql).bind(cutoff, OUTBOX_BATCH_LIMIT).all<PendingOutboxItem>();
  return { as_on: istToday(now), items: res.results };
}

function optStr(obj: Record<string, unknown>, key: string, maxLen: number, fallback = ""): string {
  const val = obj[key];
  if (typeof val !== "string") return fallback;
  const clean = val.trim();
  return clean === "" ? fallback : clean.slice(0, maxLen);
}

function parseAckBody(rawBody: string): {
  readonly outboxId: string;
  readonly ackStatus: "sent" | "failed";
  readonly providerMsgId: string;
  readonly errorDetail: string;
  readonly transport: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, "bad_entry", "Invalid JSON payload");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, "bad_entry", "Body must be a JSON object");
  }
  const body = parsed as Record<string, unknown>;
  const outboxId = optStr(body, "outbox_id", 120);
  const ackStatus = optStr(body, "status", 20);
  if (outboxId === "" || (ackStatus !== "sent" && ackStatus !== "failed")) {
    throw new HttpError(400, "bad_entry", "outbox_id and status ('sent' or 'failed') are required");
  }
  return {
    outboxId,
    ackStatus,
    providerMsgId: optStr(body, "provider_msg_id", 120),
    errorDetail: optStr(body, "error_detail", 300),
    transport: optStr(body, "transport", 40, "baileys"),
  };
}

export async function ackOutboxDelivery(
  db: D1Database,
  rawBody: string,
  now: Date,
): Promise<{ readonly status: "recorded"; readonly outbox_id: string; readonly event_status: string }> {
  const ack = parseAckBody(rawBody);
  const [item, countRow] = await db.batch([
    db.prepare(whatsappOutboxByIdSql).bind(ack.outboxId),
    db.prepare(whatsappOutboxFailCountSql).bind(ack.outboxId),
  ]);
  const outbox = (item?.results?.[0] ?? null) as { outbox_id: string; site_name: string; recipient_name: string; target: string } | null;
  if (outbox === null) throw new HttpError(404, "not_found", `Unknown outbox_id '${ack.outboxId}'`);
  const priorFails = Number(((countRow?.results?.[0] ?? {}) as { fail_count?: number }).fail_count ?? 0);
  const finalStatus = ack.ackStatus === "failed" && priorFails + 1 >= MAX_FAILED_ATTEMPTS ? "dead_letter" : ack.ackStatus;
  const nowUtc = now.toISOString();
  const auditDetail = JSON.stringify({
    recipient: outbox.recipient_name,
    target: outbox.target,
    transport: ack.transport,
    final_status: finalStatus,
    provider_msg_id: ack.providerMsgId,
    error_detail: ack.errorDetail,
  });
  await db.batch([
    db.prepare(whatsappEventInsertSql).bind(ack.outboxId, finalStatus, ack.transport, ack.providerMsgId, ack.errorDetail, nowUtc),
    db.prepare(auditLogInsertSql).bind(nowUtc, `runner:${ack.transport}`, ack.ackStatus === "sent" ? "whatsapp_sent" : "whatsapp_failed", `${outbox.site_name}/${ack.outboxId}`, auditDetail),
  ]);
  return { status: "recorded", outbox_id: ack.outboxId, event_status: finalStatus };
}

export interface DirectWhatsappBriefInput {
  readonly refId: string;
  readonly siteName: string;
  readonly channelKey: string;
  readonly recipientName: string;
  readonly recipientRole: "ceo" | "cc" | "internal";
  readonly target: string;
  readonly messageText: string;
  readonly templateParams: readonly string[];
  readonly templateName?: string;
  readonly mediaAttachment?: WhatsappMediaAttachment;
  readonly otherCeoSites: readonly string[];
  readonly extraLeakText?: string;
}

export interface DirectWhatsappOutcome {
  readonly status: "queued" | "sent" | "failed" | "skipped_unconfigured" | "blocked_leak";
  readonly transport: WhatsappTransport;
  readonly providerMsgId: string;
  readonly errorDetail: string;
}

export async function deliverWhatsappDirect(
  env: WorkerEnv,
  input: DirectWhatsappBriefInput,
  fetcher: KeyFetcher,
  now: Date,
): Promise<DirectWhatsappOutcome> {
  const transport = normalizeTransport(env.WHATSAPP_TRANSPORT);
  const leak = input.recipientRole === "ceo" ? findCrossCeoLeak(`${input.messageText}\n${input.extraLeakText ?? ""}`, input.otherCeoSites) : null;
  if (leak !== null) {
    return { status: "blocked_leak", transport, providerMsgId: "", errorDetail: `Cross-CEO site leak blocked (${leak})` };
  }
  if (input.target.trim() === "") {
    return { status: "skipped_unconfigured", transport, providerMsgId: "", errorDetail: "WhatsApp target missing" };
  }
  if (transport === "off") {
    return { status: "skipped_unconfigured", transport, providerMsgId: "", errorDetail: "WHATSAPP_TRANSPORT=off" };
  }
  if (transport === "queue") {
    return { status: "queued", transport, providerMsgId: "", errorDetail: "Queued in dry-run mode (WHATSAPP_TRANSPORT=queue)" };
  }
  const res = await sendWithRetry(
    transport,
    env,
    {
      outboxId: input.refId,
      entryId: input.refId,
      siteName: input.siteName,
      channelKey: input.channelKey,
      actionType: "issue_updated",
      messageText: input.messageText,
      templateParams: input.templateParams,
      ...(input.templateName === undefined ? {} : { templateName: input.templateName }),
      ...(input.mediaAttachment === undefined ? {} : { mediaAttachment: input.mediaAttachment }),
      createdAt: now.toISOString(),
    },
    { name: input.recipientName, target: input.target },
    fetcher,
  );
  return {
    status: res.ok ? "sent" : "failed",
    transport,
    providerMsgId: res.providerMsgId,
    errorDetail: res.errorDetail,
  };
}
