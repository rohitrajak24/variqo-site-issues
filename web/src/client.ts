// API client for the standalone Worker endpoints under /api/v2/.
import { ApiError } from "./forms-common";
import { list, optText, record, text } from "./schema-kit";
import { parseSiteIssueList, parseSiteIssueSaved, type SiteIssueInput, type SiteIssueList, type SiteIssueRow } from "./site-issues-schema";

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;
export type MemberRole = "admin" | "editor" | "viewer";

export type AuthMode = "access" | "passcode";

export interface MemberInfo {
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly authMode?: AuthMode;
}

export interface MemberInput {
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly active?: 0 | 1;
}

export interface SiteIssuesApi {
  readonly me: () => Promise<MemberInfo>;
  readonly login: (email: string, passcode: string) => Promise<MemberInfo>;
  readonly logout: () => Promise<void>;
  readonly list: (site?: string, includeResolved?: boolean) => Promise<SiteIssueList>;
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
  readonly listMembers: () => Promise<readonly MemberInfo[]>;
  readonly saveMember: (input: MemberInput) => Promise<MemberInfo>;
}

function parseMember(raw: unknown): MemberInfo {
  const row = record(raw, "member");
  const roleRaw = text(row, "role", "member");
  const role: MemberRole = roleRaw === "admin" || roleRaw === "editor" || roleRaw === "viewer" ? roleRaw : "viewer";
  return { email: text(row, "email", "member"), name: text(row, "name", "member"), role };
}

function parseAuthMember(body: unknown): MemberInfo {
  const root = record(body, "auth");
  const modeRaw = optText(root, "auth_mode", "auth");
  const authMode: AuthMode = modeRaw === "access" ? "access" : "passcode";
  return { ...parseMember(root["member"]), authMode };
}

function parseMembersList(body: unknown): readonly MemberInfo[] {
  const root = record(body, "members");
  return list(root, "rows", "members").map((r) => {
    const obj = record(r, "member");
    return parseMember({ email: text(obj, "email", "m"), name: text(obj, "name", "m"), role: optText(obj, "role", "m") ?? "viewer" });
  });
}

async function callApi<T>(
  fetcher: Fetcher,
  path: string,
  method: "GET" | "POST",
  parse: (body: unknown) => T,
  body?: unknown,
): Promise<T> {
  const res = await fetcher(`/api/v2${path}`, {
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
  };
}
