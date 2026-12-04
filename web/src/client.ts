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
  return {
    email: text(row, "email", "member"),
    name: text(row, "name", "member"),
    role,
    allowedSites: parseSitesField(row["allowed_sites"]),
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
  };
}
