// CEO WhatsApp channel routing, strict cross-CEO isolation checks, and delivery log queries.
import { hasAllSiteReadScope, type TeamMember } from "./auth";
import { HttpError } from "./http";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import whatsappChannelsAllSql from "./sql/whatsapp_channels_all.sql";
import whatsappChannelUpsertSql from "./sql/whatsapp_channel_upsert.sql";
import whatsappEventsRecentSql from "./sql/whatsapp_events_recent.sql";
import whatsappSiteRouteInsertSql from "./sql/whatsapp_site_route_insert.sql";
import whatsappSiteRoutesAllSql from "./sql/whatsapp_site_routes_all.sql";
import whatsappSiteRoutesDeleteChannelSql from "./sql/whatsapp_site_routes_delete_channel.sql";

const CHANNEL_KEY_RE = /^[a-z0-9_-]{2,48}$/;
const E164_PHONE_RE = /^\+[1-9]\d{7,14}$/;
const GROUP_JID_RE = /^[0-9-]{6,32}@g\.us$/;
const CHANNELS_LIMIT = 200;
const ROUTES_LIMIT = 500;
const EVENTS_LIMIT = 100;

export interface WhatsappCcTarget {
  readonly name: string;
  readonly target: string;
}

export interface WhatsappChannel {
  readonly channel_key: string;
  readonly ceo_name: string;
  readonly ceo_target: string;
  readonly ceo_email: string;
  readonly cc_targets: readonly WhatsappCcTarget[];
  readonly allowed_sites: readonly string[];
  readonly active: 0 | 1;
  readonly updated_at: string;
  readonly updated_by: string;
}

export interface WhatsappDeliveryEventRow {
  readonly event_id: number;
  readonly outbox_id: string;
  readonly status: string;
  readonly transport: string;
  readonly provider_msg_id: string;
  readonly error_detail: string;
  readonly occurred_at: string;
  readonly site_name: string;
  readonly channel_key: string;
  readonly recipient_name: string;
  readonly recipient_role: string;
  readonly target: string;
  readonly action_type: string;
  readonly message_text: string;
}

export interface SiteRouteContext {
  readonly channel: WhatsappChannel | null;
  readonly otherCeoSites: readonly string[];
}

interface RawChannelRow {
  readonly channel_key: string;
  readonly ceo_name: string;
  readonly ceo_target: string;
  readonly ceo_email: string;
  readonly cc_targets_json: string;
  readonly active: 0 | 1;
  readonly updated_at: string;
  readonly updated_by: string;
}

interface RawRouteRow {
  readonly site_name: string;
  readonly channel_key: string;
}

interface ParsedChannelInput {
  readonly channelKey: string;
  readonly ceoName: string;
  readonly ceoTarget: string;
  readonly ceoEmail: string;
  readonly ccTargets: readonly WhatsappCcTarget[];
  readonly allowedSites: readonly string[];
  readonly active: 0 | 1;
}

function assertAdmin(actor: TeamMember): void {
  if (actor.role !== "admin") {
    throw new HttpError(403, "forbidden", "admin role required");
  }
}

function bad(detail: string): HttpError {
  return new HttpError(400, "bad_entry", detail);
}

export function isValidWhatsappTarget(value: string): boolean {
  return E164_PHONE_RE.test(value) || GROUP_JID_RE.test(value);
}

function validateTarget(raw: unknown, fieldName: string, allowEmpty: boolean): string {
  if (raw === undefined || raw === null || raw === "") {
    if (allowEmpty) {
      return "";
    }
    throw bad(`${fieldName} is required`);
  }
  if (typeof raw !== "string") {
    throw bad(`${fieldName} must be a string`);
  }
  const clean = raw.trim();
  if (clean === "" && allowEmpty) {
    return "";
  }
  if (!isValidWhatsappTarget(clean)) {
    throw bad(`${fieldName} must be an E.164 phone (+91...) or WhatsApp group JID (... @g.us)`);
  }
  return clean;
}

function parseCcTargets(raw: unknown): readonly WhatsappCcTarget[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw bad("cc_targets must be an array");
  }
  const seen = new Set<string>();
  const out: WhatsappCcTarget[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw bad("Each CC target must be an object with name and target");
    }
    const obj = item as Record<string, unknown>;
    const rawName = obj["name"];
    if (typeof rawName !== "string" || rawName.trim() === "" || rawName.trim().length > 120) {
      throw bad("Each CC target requires a valid name");
    }
    const target = validateTarget(obj["target"], "cc_target", false);
    if (!seen.has(target)) {
      seen.add(target);
      out.push({ name: rawName.trim(), target });
    }
  }
  return out;
}

function parseSites(raw: unknown): readonly string[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw bad("allowed_sites must be an array of site names");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw bad("Each site must be a string");
    }
    const clean = item.trim();
    if (clean === "" || clean.length > 120) {
      continue;
    }
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function validateOptionalEmail(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") {
    return "";
  }
  if (typeof raw !== "string") {
    throw bad("ceo_email must be a string");
  }
  const clean = raw.trim().toLowerCase();
  if (clean === "") {
    return "";
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) || clean.length > 120) {
    throw bad("ceo_email must be a valid email address");
  }
  return clean;
}

function parseChannelBody(rawBody: string): ParsedChannelInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw bad("Invalid JSON payload");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw bad("Body must be a JSON object");
  }
  const body = parsed as Record<string, unknown>;
  const rawKey = body["channel_key"];
  const rawCeo = body["ceo_name"];
  if (typeof rawKey !== "string" || !CHANNEL_KEY_RE.test(rawKey.trim())) {
    throw bad("channel_key must be 2-48 lowercase letters, digits, hyphens, or underscores");
  }
  if (typeof rawCeo !== "string" || rawCeo.trim() === "" || rawCeo.trim().length > 120) {
    throw bad("ceo_name is required");
  }
  return {
    channelKey: rawKey.trim(),
    ceoName: rawCeo.trim(),
    ceoTarget: validateTarget(body["ceo_target"], "ceo_target", true),
    ceoEmail: validateOptionalEmail(body["ceo_email"]),
    ccTargets: parseCcTargets(body["cc_targets"]),
    allowedSites: parseSites(body["allowed_sites"]),
    active: body["active"] === 0 || body["active"] === false ? 0 : 1,
  };
}

function decodeCcJson(rawJson: string): readonly WhatsappCcTarget[] {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const out: WhatsappCcTarget[] = [];
    for (const item of parsed) {
      if (typeof item === "object" && item !== null && !Array.isArray(item)) {
        const obj = item as Record<string, unknown>;
        if (typeof obj["name"] === "string" && typeof obj["target"] === "string") {
          out.push({ name: obj["name"], target: obj["target"] });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchAllChannels(db: D1Database): Promise<WhatsappChannel[]> {
  const [chRes, rtRes] = await db.batch([
    db.prepare(whatsappChannelsAllSql).bind(0, CHANNELS_LIMIT),
    db.prepare(whatsappSiteRoutesAllSql).bind("", ROUTES_LIMIT),
  ]);
  const chRows = (chRes?.results ?? []) as RawChannelRow[];
  const rtRows = (rtRes?.results ?? []) as RawRouteRow[];
  const sitesByChannel = new Map<string, string[]>();
  for (const r of rtRows) {
    const list = sitesByChannel.get(r.channel_key) ?? [];
    list.push(r.site_name);
    sitesByChannel.set(r.channel_key, list);
  }
  return chRows.map((c) => ({
    channel_key: c.channel_key,
    ceo_name: c.ceo_name,
    ceo_target: c.ceo_target,
    ceo_email: c.ceo_email ?? "",
    cc_targets: decodeCcJson(c.cc_targets_json),
    allowed_sites: sitesByChannel.get(c.channel_key) ?? [],
    active: c.active,
    updated_at: c.updated_at,
    updated_by: c.updated_by,
  }));
}

function assertDisjointChannel(existing: readonly WhatsappChannel[], input: ParsedChannelInput): void {
  const incomingSites = new Set(input.allowedSites.map((s) => s.toLowerCase()));
  const incomingCcTargets = new Set(input.ccTargets.map((cc) => cc.target));
  for (const other of existing) {
    if (other.channel_key === input.channelKey) {
      continue;
    }
    for (const site of other.allowed_sites) {
      if (incomingSites.has(site.toLowerCase())) {
        throw new HttpError(409, "cross_ceo_conflict", `Site '${site}' is already assigned to ${other.ceo_name}`);
      }
    }
    if (input.ceoTarget !== "" && other.ceo_target === input.ceoTarget) {
      throw new HttpError(409, "cross_ceo_conflict", `Target '${input.ceoTarget}' is already used by ${other.ceo_name}`);
    }
    if (input.ceoTarget !== "" && other.cc_targets.some((cc) => cc.target === input.ceoTarget)) {
      throw new HttpError(409, "cross_ceo_conflict", `CEO target '${input.ceoTarget}' cannot appear in ${other.ceo_name}'s CC list`);
    }
    if (other.ceo_target !== "" && incomingCcTargets.has(other.ceo_target)) {
      throw new HttpError(409, "cross_ceo_conflict", `Cannot CC ${other.ceo_name}'s exclusive CEO target '${other.ceo_target}'`);
    }
  }
}

export async function listWhatsappRoutingState(
  db: D1Database,
  actor: TeamMember,
  transport: string,
): Promise<{
  readonly transport: string;
  readonly channels: readonly WhatsappChannel[];
  readonly recent_events: readonly WhatsappDeliveryEventRow[];
}> {
  if (!hasAllSiteReadScope(actor.role)) {
    throw new HttpError(403, "forbidden", "admin or manager role required");
  }
  const [channels, evRes] = await Promise.all([
    fetchAllChannels(db),
    db.prepare(whatsappEventsRecentSql).bind(0, EVENTS_LIMIT).all<WhatsappDeliveryEventRow>(),
  ]);
  return { transport, channels, recent_events: evRes.results };
}

export async function getWhatsappChannelByKey(db: D1Database, channelKey: string): Promise<WhatsappChannel | null> {
  const channels = await fetchAllChannels(db);
  return channels.find((c) => c.channel_key === channelKey) ?? null;
}

export async function saveWhatsappChannel(
  db: D1Database,
  actor: TeamMember,
  rawBody: string,
  now: Date,
): Promise<{ readonly status: "saved"; readonly channel: WhatsappChannel }> {
  assertAdmin(actor);
  const input = parseChannelBody(rawBody);
  const existing = await fetchAllChannels(db);
  assertDisjointChannel(existing, input);
  const nowUtc = now.toISOString();
  const ccJson = JSON.stringify(input.ccTargets);
  const auditDetail = JSON.stringify({
    ceo_name: input.ceoName,
    ceo_target: input.ceoTarget,
    ceo_email: input.ceoEmail,
    cc_count: input.ccTargets.length,
    allowed_sites: input.allowedSites,
    active: input.active,
  });
  const stmts = [
    db
      .prepare(whatsappChannelUpsertSql)
      .bind(input.channelKey, input.ceoName, input.ceoTarget, input.ceoEmail, ccJson, input.active, nowUtc, actor.email),
    db.prepare(whatsappSiteRoutesDeleteChannelSql).bind(input.channelKey),
    ...input.allowedSites.map((s) => db.prepare(whatsappSiteRouteInsertSql).bind(s, input.channelKey, nowUtc)),
    db.prepare(auditLogInsertSql).bind(nowUtc, actor.email, "whatsapp_route_saved", input.channelKey, auditDetail),
  ];
  await db.batch(stmts);
  return {
    status: "saved",
    channel: {
      channel_key: input.channelKey,
      ceo_name: input.ceoName,
      ceo_target: input.ceoTarget,
      ceo_email: input.ceoEmail,
      cc_targets: input.ccTargets,
      allowed_sites: input.allowedSites,
      active: input.active,
      updated_at: nowUtc,
      updated_by: actor.email,
    },
  };
}

export async function resolveSiteRouteContext(db: D1Database, siteName: string): Promise<SiteRouteContext> {
  const channels = await fetchAllChannels(db);
  const needle = siteName.trim().toLowerCase();
  const matched = channels.find((c) => c.allowed_sites.some((s) => s.trim().toLowerCase() === needle)) ?? null;
  const otherCeoSites: string[] = [];
  for (const ch of channels) {
    if (matched !== null && ch.channel_key === matched.channel_key) {
      continue;
    }
    for (const s of ch.allowed_sites) {
      if (s.trim().toLowerCase() !== needle) {
        otherCeoSites.push(s);
      }
    }
  }
  return { channel: matched, otherCeoSites };
}

export function findCrossCeoLeak(text: string, otherCeoSites: readonly string[]): string | null {
  for (const site of otherCeoSites) {
    const clean = site.trim();
    if (clean === "") {
      continue;
    }
    const escaped = clean.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
    if (pattern.test(text)) {
      return clean;
    }
  }
  return null;
}
