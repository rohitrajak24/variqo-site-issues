// Free 24h WhatsApp customer-service window tracker & smart template/native sender.
import type { KeyFetcher, WorkerEnv } from "./auth";
import whatsappSessionExpireSql from "./sql/whatsapp_session_expire.sql";
import whatsappSessionGetSql from "./sql/whatsapp_session_get.sql";
import whatsappSessionSetPendingSql from "./sql/whatsapp_session_set_pending.sql";
import whatsappSessionUpsertSql from "./sql/whatsapp_session_upsert.sql";
import { deliverWhatsappDirect, normalizeTransport, type DirectWhatsappOutcome } from "./whatsapp-dispatch";
import { fetchWithMetaRetry, resolveMetaConfig, uploadMetaMedia, type WhatsappMediaAttachment } from "./whatsapp-meta";
import { findCrossCeoLeak } from "./whatsapp-routes";

const FREE_WINDOW_MS = 23.5 * 3600 * 1000;

export interface WhatsappSessionRow {
  readonly phone: string;
  readonly last_inbound_utc: string;
  readonly pending_action: string;
  readonly pending_ref_id: string;
  readonly pending_site: string;
  readonly pending_payload_json: string;
  readonly updated_at: string;
}

export function normalizePhoneE164(raw: string): string {
  const digits = raw.replaceAll(/\D+/g, "");
  return digits === "" ? "" : `+${digits}`;
}

export async function recordInboundSession(db: D1Database, phone: string, now: Date): Promise<void> {
  const clean = normalizePhoneE164(phone);
  if (clean === "") return;
  await db.prepare(whatsappSessionUpsertSql).bind(clean, now.toISOString()).run();
}

export async function getWhatsappSession(db: D1Database, phone: string): Promise<WhatsappSessionRow | null> {
  const clean = normalizePhoneE164(phone);
  if (clean === "") return null;
  return db.prepare(whatsappSessionGetSql).bind(clean).first<WhatsappSessionRow>();
}

export async function setWhatsappSessionPending(
  db: D1Database,
  phone: string,
  action: string,
  refId: string,
  site: string,
  now: Date,
  payloadJson = "",
): Promise<void> {
  const clean = normalizePhoneE164(phone);
  if (clean === "") return;
  await db.prepare(whatsappSessionSetPendingSql).bind(clean, action, refId, site, payloadJson, now.toISOString()).run();
}

export async function expireWhatsappSessionWindow(db: D1Database, phone: string, now: Date): Promise<void> {
  const clean = normalizePhoneE164(phone);
  if (clean === "") return;
  await db.prepare(whatsappSessionExpireSql).bind(clean, now.toISOString()).run();
}

export async function isWithinFreeWindow(db: D1Database, phone: string, now: Date): Promise<boolean> {
  const row = await getWhatsappSession(db, phone);
  if (row === null || row.last_inbound_utc === "") return false;
  const ts = Date.parse(row.last_inbound_utc);
  return Number.isFinite(ts) && now.getTime() - ts >= 0 && now.getTime() - ts < FREE_WINDOW_MS;
}

async function postFreeNativeMessage(
  env: WorkerEnv,
  target: string,
  messageText: string,
  mediaAttachment: WhatsappMediaAttachment | undefined,
  fetcher: KeyFetcher,
): Promise<{ readonly ok: boolean; readonly providerMsgId: string; readonly errorDetail: string }> {
  const cfg = resolveMetaConfig(env);
  if (cfg === null) {
    return { ok: false, providerMsgId: "", errorDetail: "Meta Cloud API token or phone number ID missing" };
  }
  const to = target.replace(/^\+/, "");
  let payload: Record<string, unknown>;
  if (mediaAttachment !== undefined) {
    const up = await uploadMetaMedia(cfg, mediaAttachment, fetcher);
    if (!up.ok) return { ok: false, providerMsgId: "", errorDetail: up.errorDetail };
    payload =
      mediaAttachment.kind === "image"
        ? { type: "image", image: { id: up.mediaId, caption: messageText.slice(0, 1024) } }
        : { type: "document", document: { id: up.mediaId, filename: mediaAttachment.filename, caption: messageText.slice(0, 1024) } };
  } else {
    payload = { type: "text", text: { body: messageText.slice(0, 4000) } };
  }
  const res = await fetchWithMetaRetry(fetcher, `https://graph.facebook.com/${cfg.version}/${cfg.phoneId}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to, ...payload }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = typeof body["error"] === "object" && body["error"] !== null ? (body["error"] as Record<string, unknown>) : {};
    return { ok: false, providerMsgId: "", errorDetail: typeof err["message"] === "string" ? err["message"] : `meta_http_${res.status}` };
  }
  const msgs = Array.isArray(body["messages"]) ? (body["messages"] as Array<Record<string, unknown>>) : [];
  return { ok: true, providerMsgId: typeof msgs[0]?.["id"] === "string" ? msgs[0]["id"] : "", errorDetail: "" };
}

export async function sendSmartWhatsapp(
  env: WorkerEnv,
  opts: {
    readonly refId: string;
    readonly siteName: string;
    readonly channelKey: string;
    readonly recipientName: string;
    readonly recipientRole: "ceo" | "cc" | "internal";
    readonly target: string;
    readonly messageText: string;
    readonly templateParams: readonly string[];
    readonly templateName: string;
    readonly mediaAttachment?: WhatsappMediaAttachment;
    readonly otherCeoSites?: readonly string[];
    readonly extraLeakText?: string;
  },
  fetcher: KeyFetcher,
  now: Date,
): Promise<DirectWhatsappOutcome & { readonly usedFreeWindow: boolean }> {
  const transport = normalizeTransport(env.WHATSAPP_TRANSPORT);
  const leak =
    opts.recipientRole === "ceo"
      ? findCrossCeoLeak(`${opts.messageText}\n${opts.extraLeakText ?? ""}`, opts.otherCeoSites ?? [])
      : null;
  if (leak !== null) {
    return { status: "blocked_leak", transport, providerMsgId: "", errorDetail: `Cross-CEO site leak blocked (${leak})`, usedFreeWindow: false };
  }
  if (transport === "meta" && opts.target.trim() !== "" && !opts.target.endsWith("@g.us")) {
    const freeOk = await isWithinFreeWindow(env.DB_ISSUES, opts.target, now);
    if (freeOk) {
      const freeRes = await postFreeNativeMessage(env, opts.target, opts.messageText, opts.mediaAttachment, fetcher);
      if (freeRes.ok) {
        return { status: "sent", transport, providerMsgId: freeRes.providerMsgId, errorDetail: "", usedFreeWindow: true };
      }
    }
  }
  const res = await deliverWhatsappDirect(
    env,
    {
      refId: opts.refId,
      siteName: opts.siteName,
      channelKey: opts.channelKey,
      recipientName: opts.recipientName,
      recipientRole: opts.recipientRole,
      target: opts.target,
      messageText: opts.messageText,
      templateParams: opts.templateParams,
      templateName: opts.templateName,
      ...(opts.mediaAttachment === undefined ? {} : { mediaAttachment: opts.mediaAttachment }),
      otherCeoSites: opts.otherCeoSites ?? [],
      ...(opts.extraLeakText === undefined ? {} : { extraLeakText: opts.extraLeakText }),
    },
    fetcher,
    now,
  );
  return { ...res, usedFreeWindow: false };
}
