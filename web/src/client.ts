// API client for the standalone Worker endpoints under /api/v2/.
import { ApiError } from "./forms-common";
import { intReq, list, optText, record, text } from "./schema-kit";
import { parseSiteIssueList, parseSiteIssueSaved, type SiteIssueInput, type SiteIssueList, type SiteIssueRow } from "./site-issues-schema";

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;
export type MemberRole = "admin" | "editor" | "viewer";
export type AuthMode = "access" | "microsoft" | "passcode";

export interface AuthConfig {
  readonly microsoft_enabled: boolean;
  readonly passcode_enabled: boolean;
  readonly access_enabled: boolean;
}

export interface MemberInfo {
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly allowedSites: readonly string[] | null;
  readonly assignedSites?: readonly string[];
  readonly authMode?: AuthMode;
}

export interface MemberInput {
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly active?: 0 | 1;
  readonly allowed_sites?: readonly string[];
}

export interface AuditLogEntry {
  readonly audit_id: number;
  readonly occurred_at: string;
  readonly actor: string;
  readonly action: string;
  readonly entry_id: string;
  readonly detail: string;
}

export interface WhatsappCcTarget {
  readonly name: string;
  readonly target: string;
}

export interface WhatsappChannel {
  readonly channel_key: string;
  readonly ceo_name: string;
  readonly ceo_target: string;
  readonly cc_targets: readonly WhatsappCcTarget[];
  readonly allowed_sites: readonly string[];
  readonly active: 0 | 1;
  readonly updated_at: string;
  readonly updated_by: string;
}

export interface WhatsappChannelInput {
  readonly channel_key: string;
  readonly ceo_name: string;
  readonly ceo_target: string;
  readonly cc_targets: readonly WhatsappCcTarget[];
  readonly allowed_sites: readonly string[];
  readonly active: 0 | 1;
}

export interface WhatsappDeliveryEvent {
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
}

export interface WhatsappAdminState {
  readonly transport: string;
  readonly channels: readonly WhatsappChannel[];
  readonly recent_events: readonly WhatsappDeliveryEvent[];
}

export interface WhatsappTestResult {
  readonly status: string;
  readonly transport: string;
  readonly channel_key: string;
  readonly results: ReadonlyArray<{ readonly recipient_name: string; readonly target: string; readonly status: string; readonly error_detail: string }>;
}

export interface SiteIssuesApi {
  readonly authConfig: () => Promise<AuthConfig>;
  readonly me: () => Promise<MemberInfo>;
  readonly login: (email: string, passcode: string) => Promise<MemberInfo>;
  readonly logout: () => Promise<void>;
  readonly list: (site?: string, includeResolved?: boolean) => Promise<SiteIssueList>;
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
  readonly listMembers: () => Promise<readonly MemberInfo[]>;
  readonly saveMember: (input: MemberInput) => Promise<MemberInfo>;
  readonly listAuditLogs: () => Promise<readonly AuditLogEntry[]>;
  readonly getWhatsappAdmin: () => Promise<WhatsappAdminState>;
  readonly saveWhatsappChannel: (input: WhatsappChannelInput) => Promise<WhatsappChannel>;
  readonly sendWhatsappTest: (channelKey: string) => Promise<WhatsappTestResult>;
}

function parseSitesField(raw: unknown): readonly string[] | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((s): s is string => typeof s === "string" && s.trim() !== "");
}

function parseMember(raw: unknown): MemberInfo {
  const row = record(raw, "member");
  const roleRaw = text(row, "role", "member");
  const role: MemberRole = roleRaw === "admin" || roleRaw === "editor" || roleRaw === "viewer" ? roleRaw : "viewer";
  const assigned = parseSitesField(row["assigned_sites"]);
  return {
    email: text(row, "email", "member"),
    name: text(row, "name", "member"),
    role,
    allowedSites: parseSitesField(row["allowed_sites"]),
    ...(assigned === null ? {} : { assignedSites: assigned }),
  };
}

function parseAuthMember(body: unknown): MemberInfo {
  const root = record(body, "auth");
  const modeRaw = optText(root, "auth_mode", "auth");
  const authMode: AuthMode = modeRaw === "access" ? "access" : modeRaw === "microsoft" ? "microsoft" : "passcode";
  return { ...parseMember(root["member"]), authMode };
}

function parseAuthConfig(body: unknown): AuthConfig {
  const root = record(body, "auth_config");
  return {
    microsoft_enabled: root["microsoft_enabled"] === true,
    passcode_enabled: root["passcode_enabled"] !== false,
    access_enabled: root["access_enabled"] === true,
  };
}

function parseMembersList(body: unknown): readonly MemberInfo[] {
  const root = record(body, "members");
  return list(root, "rows", "members").map((r) => {
    const obj = record(r, "member");
    return parseMember({
      email: text(obj, "email", "m"),
      name: text(obj, "name", "m"),
      role: optText(obj, "role", "m") ?? "viewer",
      allowed_sites: obj["allowed_sites"] ?? [],
    });
  });
}

function parseAuditLogList(body: unknown): readonly AuditLogEntry[] {
  const root = record(body, "audit");
  return list(root, "rows", "audit").map((r) => {
    const obj = record(r, "audit_entry");
    return {
      audit_id: intReq(obj, "audit_id", "audit_entry"),
      occurred_at: text(obj, "occurred_at", "audit_entry"),
      actor: text(obj, "actor", "audit_entry"),
      action: text(obj, "action", "audit_entry"),
      entry_id: text(obj, "entry_id", "audit_entry"),
      detail: optText(obj, "detail", "audit_entry") ?? "",
    };
  });
}

function parseWhatsappCc(raw: unknown): readonly WhatsappCcTarget[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: WhatsappCcTarget[] = [];
  for (const item of raw) {
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>;
      if (typeof obj["name"] === "string" && typeof obj["target"] === "string") {
        out.push({ name: obj["name"], target: obj["target"] });
      }
    }
  }
  return out;
}

function parseWhatsappChannel(raw: unknown): WhatsappChannel {
  const obj = record(raw, "wa_channel");
  return {
    channel_key: text(obj, "channel_key", "wa_channel"),
    ceo_name: text(obj, "ceo_name", "wa_channel"),
    ceo_target: optText(obj, "ceo_target", "wa_channel") ?? "",
    cc_targets: parseWhatsappCc(obj["cc_targets"]),
    allowed_sites: parseSitesField(obj["allowed_sites"]) ?? [],
    active: obj["active"] === 0 ? 0 : 1,
    updated_at: optText(obj, "updated_at", "wa_channel") ?? "",
    updated_by: optText(obj, "updated_by", "wa_channel") ?? "",
  };
}

function parseWhatsappAdminState(body: unknown): WhatsappAdminState {
  const root = record(body, "wa_admin");
  const channels = list(root, "channels", "wa_admin").map((c) => parseWhatsappChannel(c));
  const events = list(root, "recent_events", "wa_admin").map((e) => {
    const obj = record(e, "wa_event");
    return {
      event_id: intReq(obj, "event_id", "wa_event"),
      outbox_id: text(obj, "outbox_id", "wa_event"),
      status: text(obj, "status", "wa_event"),
      transport: text(obj, "transport", "wa_event"),
      provider_msg_id: optText(obj, "provider_msg_id", "wa_event") ?? "",
      error_detail: optText(obj, "error_detail", "wa_event") ?? "",
      occurred_at: text(obj, "occurred_at", "wa_event"),
      site_name: text(obj, "site_name", "wa_event"),
      channel_key: text(obj, "channel_key", "wa_event"),
      recipient_name: text(obj, "recipient_name", "wa_event"),
      recipient_role: text(obj, "recipient_role", "wa_event"),
      target: text(obj, "target", "wa_event"),
      action_type: text(obj, "action_type", "wa_event"),
    };
  });
  return { transport: optText(root, "transport", "wa_admin") ?? "off", channels, recent_events: events };
}

function parseWhatsappSavedChannel(body: unknown): WhatsappChannel {
  const root = record(body, "wa_saved");
  return parseWhatsappChannel(root["channel"]);
}

function parseWhatsappTestResult(body: unknown): WhatsappTestResult {
  const root = record(body, "wa_test");
  const results = list(root, "results", "wa_test").map((r) => {
    const obj = record(r, "wa_test_item");
    return {
      recipient_name: text(obj, "recipient_name", "wa_test_item"),
      target: text(obj, "target", "wa_test_item"),
      status: text(obj, "status", "wa_test_item"),
      error_detail: optText(obj, "error_detail", "wa_test_item") ?? "",
    };
  });
  return {
    status: text(root, "status", "wa_test"),
    transport: text(root, "transport", "wa_test"),
    channel_key: text(root, "channel_key", "wa_test"),
    results,
  };
}

function resolveApiBase(): string {
  if (typeof window !== "undefined" && window.location.pathname.startsWith("/issues")) {
    return "/api/issues";
  }
  return "/api/v2";
}

async function callApi<T>(
  fetcher: Fetcher,
  path: string,
  method: "GET" | "POST",
  parse: (body: unknown) => T,
  body?: unknown,
): Promise<T> {
  const res = await fetcher(`${resolveApiBase()}${path}`, {
    method,
    credentials: "same-origin",
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const obj = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
    const code = typeof obj["error"] === "string" ? obj["error"] : `http_${res.status}`;
    const detail = typeof obj["detail"] === "string" ? obj["detail"] : undefined;
    throw new ApiError(res.status, code, detail);
  }
  return parse(payload);
}

export function createSiteIssuesApi(fetcher: Fetcher = (u, init) => fetch(u, init)): SiteIssuesApi {
  return {
    authConfig: () => callApi(fetcher, "/auth/config", "GET", parseAuthConfig),
    me: () => callApi(fetcher, "/auth/me", "GET", parseAuthMember),
    login: (email: string, passcode: string) =>
      callApi(fetcher, "/auth/login", "POST", parseAuthMember, { email, passcode }),
    logout: () => callApi(fetcher, "/auth/logout", "POST", () => undefined),
    list: (site?: string, includeResolved = false) => {
      const qs = new URLSearchParams();
      if (site) {
        qs.set("site", site);
      }
      if (includeResolved) {
        qs.set("include_resolved", "1");
      }
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return callApi(fetcher, `/forms/site_issues${suffix}`, "GET", parseSiteIssueList);
    },
    save: (entry: SiteIssueInput) => callApi(fetcher, "/forms/site_issues", "POST", parseSiteIssueSaved, entry),
    listMembers: () => callApi(fetcher, "/admin/members", "GET", parseMembersList),
    saveMember: (input: MemberInput) => callApi(fetcher, "/admin/members", "POST", parseAuthMember, input),
    listAuditLogs: () => callApi(fetcher, "/admin/audit", "GET", parseAuditLogList),
    getWhatsappAdmin: () => callApi(fetcher, "/admin/whatsapp/routes", "GET", parseWhatsappAdminState),
    saveWhatsappChannel: (input: WhatsappChannelInput) =>
      callApi(fetcher, "/admin/whatsapp/routes", "POST", parseWhatsappSavedChannel, input),
    sendWhatsappTest: (channelKey: string) =>
      callApi(fetcher, "/admin/whatsapp/test", "POST", parseWhatsappTestResult, { channel_key: channelKey }),
  };
}
