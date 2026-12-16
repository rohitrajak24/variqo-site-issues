// Sender authentication, role labeling, noise filtering, and ignored-event logging for Meta WhatsApp webhooks.
import type { WorkerEnv } from "./auth";
import type { MemberRow } from "./members";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import type { WhatsappChannel } from "./whatsapp-routes";

export interface MatchedSender {
  readonly role: "ceo" | "gm" | "unknown";
  readonly isRegisteredClient: boolean;
  readonly name: string;
  readonly channelKey: string;
  readonly sitesCsv: string;
  readonly allowedSites: readonly string[];
}

export const IGNORED_INBOUND_TYPES = new Set<string>([
  "unsupported",
  "reaction",
  "sticker",
  "system",
  "ephemeral",
  "request_welcome",
  "order",
]);

export function isIgnoredNoiseMessage(messageType: string, frequentlyForwarded: boolean): boolean {
  return IGNORED_INBOUND_TYPES.has(messageType) || frequentlyForwarded;
}

export function normalizePhone(raw: string): string {
  const digits = raw.replaceAll(/\D+/g, "");
  return digits === "" ? "" : `+${digits}`;
}

export function isRegisteredTeamMember(members: readonly MemberRow[], senderPhone: string): boolean {
  return members.some((mem) => mem.active === 1 && normalizePhone(mem.whatsapp_phone) === senderPhone);
}

export function matchSender(
  phone: string,
  profileName: string,
  channels: readonly WhatsappChannel[],
  env: WorkerEnv,
): MatchedSender {
  const activeChannels = channels.filter((c) => c.active === 1);
  const ceo = activeChannels.find((c) => normalizePhone(c.ceo_target) === phone);
  if (ceo !== undefined) {
    return {
      role: "ceo",
      isRegisteredClient: true,
      name: ceo.ceo_name,
      channelKey: ceo.channel_key,
      sitesCsv: ceo.allowed_sites.join(", "),
      allowedSites: ceo.allowed_sites,
    };
  }
  const gmTarget = normalizePhone(env.GM_PLANNING_TARGET ?? "");
  if (gmTarget !== "" && gmTarget === phone) {
    return {
      role: "gm",
      isRegisteredClient: true,
      name: (env.GM_PLANNING_NAME ?? "Mr. Rakesh More").trim() || "Mr. Rakesh More",
      channelKey: "gm_planning",
      sitesCsv: "All Sites",
      allowedSites: [],
    };
  }
  for (const ch of activeChannels) {
    const cc = ch.cc_targets.find((t) => normalizePhone(t.target) === phone);
    if (cc !== undefined) {
      return {
        role: "unknown",
        isRegisteredClient: true,
        name: cc.name.trim() || profileName || phone,
        channelKey: ch.channel_key,
        sitesCsv: ch.allowed_sites.join(", "),
        allowedSites: ch.allowed_sites,
      };
    }
  }
  return {
    role: "unknown",
    isRegisteredClient: false,
    name: profileName || phone,
    channelKey: "",
    sitesCsv: "",
    allowedSites: [],
  };
}

export function buildRoleLabel(
  senderRole: "ceo" | "gm" | "unknown",
  isRegisteredClient: boolean,
  routedSitesCsv: string,
  matchedSites: readonly string[],
): string {
  if (senderRole === "ceo") return `CEO (${routedSitesCsv})`;
  if (senderRole === "gm") return matchedSites.length > 0 ? `Planning GM (${routedSitesCsv})` : "Planning GM (All Sites)";
  if (isRegisteredClient) return routedSitesCsv !== "" ? `Client Contact (${routedSitesCsv})` : "Client Contact";
  return "Unknown Number";
}

export function logIgnoredUnknownSender(senderPhone: string, waMessageId: string, messageType: string): void {
  console.info(
    JSON.stringify({
      level: "info",
      event: "whatsapp_unknown_sender_ignored",
      sender_phone: senderPhone,
      wa_message_id: waMessageId,
      message_type: messageType,
    }),
  );
}

export async function recordIgnoredInboundAudit(
  db: D1Database,
  now: Date,
  senderPhone: string,
  action: "whatsapp_unsupported_ignored" | "whatsapp_viral_forward_ignored",
  waMessageId: string,
  detail: Record<string, unknown>,
): Promise<void> {
  await db
    .prepare(auditLogInsertSql)
    .bind(now.toISOString(), senderPhone, action, waMessageId, JSON.stringify(detail))
    .run();
}
