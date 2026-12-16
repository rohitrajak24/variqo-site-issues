// API client for the standalone Worker endpoints under /api/v2/.
import { ApiError } from "./forms-common";
import {
  parseClientMessages,
  parseIssueApproveResponse,
  parseIssueApprovalsList,
  parseIssuePdfSendResult,
  parseIssueSubmitReviewResult,
  type ClientWhatsappMessage,
  type IssueAudience,
  type IssuePdfSendResult,
  type SiteIssueApprovalRow,
} from "./issue-dispatch-api";
import type { ProgressReportInput, ProgressReportRow } from "./progress-parser";
export type { ClientWhatsappMessage, IssueAudience, IssuePdfSendResult, SiteIssueApprovalRow };
import { parseProgressList, parseProgressReviewed, parseProgressSaved, parseProgressSendResult } from "./progress-api-parsers";
import { intReq, list, optText, record, text } from "./schema-kit";
import { parseSiteIssueList, parseSiteIssueSaved, type SiteIssueInput, type SiteIssueList, type SiteIssueRow } from "./site-issues-schema";

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;
export type MemberRole = "admin" | "manager" | "editor" | "viewer";
export type AuthMode = "access" | "microsoft" | "passcode";

export interface AuthConfig {
  readonly microsoft_enabled: boolean;
  readonly passcode_enabled: boolean;
  readonly access_enabled: boolean;
}

export interface SiteExecEntry {
  readonly site?: string;
  readonly ceo: string;
  readonly gm: string;
}

export interface MemberInfo {
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly allowedSites: readonly string[] | null;
  readonly assignedSites?: readonly string[];
  readonly whatsapp_phone?: string;
  readonly isFinalApprover?: boolean;
  readonly authMode?: AuthMode;
  readonly siteExecMap?: Readonly<Record<string, SiteExecEntry>>;
  readonly defaultGmPlanning?: string;
}

export interface MemberInput {
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly active?: 0 | 1;
  readonly whatsapp_phone?: string;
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
  readonly ceo_email?: string;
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
  readonly ceo_email?: string;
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

export interface PhotoUploadResult {
  readonly photo_key: string;
  readonly photo_url: string;
  readonly attachment_name?: string;
  readonly content_type?: string;
}

export type AutomationJobType = "site_nudge" | "leadership_digest" | "daily_client_brief";

export interface SiteComplianceItem {
  readonly site_name: string;
  readonly open_count: number;
  readonly high_count: number;
  readonly aged_14_count: number;
  readonly stale_count: number;
  readonly incomplete_count?: number;
  readonly held_count?: number;
  readonly ready_count?: number;
  readonly updated_today: boolean;
  readonly last_updated_utc: string;
  readonly site_team_emails: readonly string[];
}

export interface SiteComplianceSummary {
  readonly as_on: string;
  readonly total_sites: number;
  readonly updated_today_count: number;
  readonly pending_today_count: number;
  readonly total_open: number;
  readonly total_high: number;
  readonly total_aged_14: number;
  readonly total_stale: number;
  readonly total_incomplete?: number;
  readonly total_held?: number;
  readonly total_ready?: number;
  readonly sites: readonly SiteComplianceItem[];
}

export interface AutomationRunRow {
  readonly run_id: string;
  readonly run_type: AutomationJobType;
  readonly as_on: string;
  readonly trigger_source: string;
  readonly status: string;
  readonly summary_json: string;
  readonly created_at: string;
}

export interface DailyBriefDispatchRow {
  readonly dispatch_id: string;
  readonly run_id: string;
  readonly as_on: string;
  readonly scope_key: string;
  readonly scope_label: string;
  readonly recipient_name: string;
  readonly channel: "whatsapp" | "email";
  readonly target: string;
  readonly pdf_r2_key: string;
  readonly pdf_url?: string;
  readonly issue_count: number;
  readonly high_count: number;
  readonly delivery_status: string;
  readonly transport: string;
  readonly provider_msg_id: string;
  readonly error_detail: string;
  readonly created_at: string;
}

export interface AutomationState {
  readonly schedule: {
    readonly site_nudge_ist: string;
    readonly leadership_digest_ist: string;
    readonly daily_client_brief_ist: string;
  };
  readonly whatsapp_transport: string;
  readonly email_transport: string;
  readonly gm_planning_name: string;
  readonly gm_planning_configured: boolean;
  readonly compliance: SiteComplianceSummary;
  readonly recent_runs: readonly AutomationRunRow[];
  readonly recent_dispatches: readonly DailyBriefDispatchRow[];
}

export type ProgressAudience = "self" | "leadership" | "ceo" | "ceo_only" | "gm_only" | "both";

export interface ProgressList {
  readonly as_on: string;
  readonly rows: readonly ProgressReportRow[];
}

export interface ProgressSendResult {
  readonly status: string;
  readonly transport: string;
  readonly report_id: string;
  readonly audience: string;
  readonly results: ReadonlyArray<{ readonly recipient_name: string; readonly target: string; readonly status: string; readonly error_detail: string }>;
}

export interface SiteIssuesApi {
  readonly authConfig: () => Promise<AuthConfig>;
  readonly me: () => Promise<MemberInfo>;
  readonly login: (email: string, passcode: string) => Promise<MemberInfo>;
  readonly logout: () => Promise<void>;
  readonly list: (site?: string, includeResolved?: boolean) => Promise<SiteIssueList>;
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
  readonly deleteIssue?: (entryId: string) => Promise<{ readonly status: string; readonly entry_id: string }>;
  readonly uploadPhoto?: (file: File, siteName: string) => Promise<PhotoUploadResult>;
  readonly toggleIssueHold?: (entryId: string, clientHold: 0 | 1) => Promise<SiteIssueRow>;
  readonly listClientMessages?: () => Promise<readonly ClientWhatsappMessage[]>;
  readonly listMembers: () => Promise<readonly MemberInfo[]>;
  readonly saveMember: (input: MemberInput) => Promise<MemberInfo>;
  readonly listAuditLogs: () => Promise<readonly AuditLogEntry[]>;
  readonly getWhatsappAdmin: () => Promise<WhatsappAdminState>;
  readonly saveWhatsappChannel: (input: WhatsappChannelInput) => Promise<WhatsappChannel>;
  readonly sendWhatsappTest: (channelKey: string) => Promise<WhatsappTestResult>;
  readonly getAutomation?: () => Promise<AutomationState>;
  readonly runAutomationJob?: (job: AutomationJobType) => Promise<{ readonly run: AutomationRunRow }>;
  readonly listProgress?: () => Promise<ProgressList>;
  readonly saveProgress?: (input: ProgressReportInput) => Promise<ProgressReportRow>;
  readonly deleteProgress?: (reportId: string) => Promise<{ readonly status: string; readonly report_id: string }>;
  readonly reviewProgress?: (reportId: string, decision: "approved" | "held" | "rejected", feedback?: string) => Promise<ProgressReportRow>;
  readonly sendProgressWhatsapp?: (reportId: string, audience: ProgressAudience) => Promise<ProgressSendResult>;
  readonly listIssueApprovals?: () => Promise<{ readonly as_on: string; readonly approvals: readonly SiteIssueApprovalRow[] }>;
  readonly approveIssuePdf?: (siteName: string, decision: "approved" | "revoked" | "feedback", feedback?: string, audience?: IssueAudience) => Promise<SiteIssueApprovalRow>;
  readonly sendIssuePdf?: (siteName: string, audience: IssueAudience) => Promise<IssuePdfSendResult>;
  readonly submitIssueForApproval?: (siteName: string) => Promise<IssuePdfSendResult>;
}

function parseSitesField(raw: unknown): readonly string[] | null {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) return [];
  return raw.filter((s): s is string => typeof s === "string" && s.trim() !== "");
}

function parseMember(raw: unknown): MemberInfo {
  const row = record(raw, "member");
  const roleRaw = text(row, "role", "member");
  const role: MemberRole = roleRaw === "admin" || roleRaw === "manager" || roleRaw === "editor" || roleRaw === "viewer" ? roleRaw : "viewer";
  const assigned = parseSitesField(row["assigned_sites"]);
  const waPhone = optText(row, "whatsapp_phone", "member") ?? "";
  return {
    email: text(row, "email", "member"),
    name: text(row, "name", "member"),
    role,
    allowedSites: parseSitesField(row["allowed_sites"]),
    ...(assigned === null ? {} : { assignedSites: assigned }),
    ...(waPhone === "" ? {} : { whatsapp_phone: waPhone }),
  };
}

function parseSiteExecMap(raw: unknown): Readonly<Record<string, SiteExecEntry>> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const out: Record<string, SiteExecEntry> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "object" || v === null || Array.isArray(v)) continue;
    const obj = v as Record<string, unknown>;
    const ceo = typeof obj["ceo"] === "string" ? obj["ceo"] : "";
    const gm = typeof obj["gm"] === "string" ? obj["gm"] : "";
    const site = typeof obj["site"] === "string" ? obj["site"] : undefined;
    if (ceo !== "" || gm !== "") out[k.toLowerCase()] = { ceo, gm, ...(site === undefined ? {} : { site }) };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseAuthMember(body: unknown): MemberInfo {
  const root = record(body, "auth");
  const modeRaw = optText(root, "auth_mode", "auth");
  const authMode: AuthMode = modeRaw === "access" ? "access" : modeRaw === "microsoft" ? "microsoft" : "passcode";
  const siteExecMap = parseSiteExecMap(root["site_exec_map"]);
  const defaultGmPlanning = optText(root, "default_gm_planning", "auth") ?? undefined;
  const rawMember = record(root["member"], "auth_member");
  return {
    ...parseMember(rawMember),
    isFinalApprover: rawMember["is_final_approver"] === true,
    authMode,
    ...(siteExecMap === undefined ? {} : { siteExecMap }),
    ...(defaultGmPlanning === undefined ? {} : { defaultGmPlanning }),
  };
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
      whatsapp_phone: optText(obj, "whatsapp_phone", "m") ?? "",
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
  if (!Array.isArray(raw)) return [];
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
    ceo_email: optText(obj, "ceo_email", "wa_channel") ?? "",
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
  return { status: text(root, "status", "wa_test"), transport: text(root, "transport", "wa_test"), channel_key: text(root, "channel_key", "wa_test"), results };
}

function resolveApiBase(): string {
  if (typeof window !== "undefined" && window.location.pathname.startsWith("/issues")) {
    return "/api/issues";
  }
  return "/api/v2";
}

async function callApi<T>(fetcher: Fetcher, path: string, method: "GET" | "POST", parse: (body: unknown) => T, body?: unknown): Promise<T> {
  const res = await fetcher(`${resolveApiBase()}${path}`, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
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
    throw new ApiError(res.status, typeof obj["error"] === "string" ? obj["error"] : `http_${res.status}`, typeof obj["detail"] === "string" ? obj["detail"] : undefined);
  }
  return parse(payload);
}

function parsePhotoUpload(body: unknown): PhotoUploadResult {
  const obj = record(body, "photo");
  return {
    photo_key: text(obj, "photo_key", "photo"),
    photo_url: text(obj, "photo_url", "photo"),
    attachment_name: optText(obj, "attachment_name", "photo") ?? "",
    content_type: optText(obj, "content_type", "photo") ?? "",
  };
}

function parseAutomationRun(raw: unknown): AutomationRunRow {
  const obj = record(raw, "auto_run");
  const rt = text(obj, "run_type", "auto_run");
  const runType: AutomationJobType = rt === "site_nudge" || rt === "leadership_digest" ? rt : "daily_client_brief";
  return {
    run_id: text(obj, "run_id", "auto_run"),
    run_type: runType,
    as_on: text(obj, "as_on", "auto_run"),
    trigger_source: optText(obj, "trigger_source", "auto_run") ?? "manual",
    status: optText(obj, "status", "auto_run") ?? "completed",
    summary_json: optText(obj, "summary_json", "auto_run") ?? "{}",
    created_at: text(obj, "created_at", "auto_run"),
  };
}

function optInt(obj: Record<string, unknown>, key: string): number {
  const v = obj[key];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function parseComplianceSite(raw: unknown): SiteComplianceItem {
  const obj = record(raw, "comp_site");
  return {
    site_name: text(obj, "site_name", "comp_site"),
    open_count: intReq(obj, "open_count", "comp_site"),
    high_count: intReq(obj, "high_count", "comp_site"),
    aged_14_count: intReq(obj, "aged_14_count", "comp_site"),
    stale_count: intReq(obj, "stale_count", "comp_site"),
    incomplete_count: optInt(obj, "incomplete_count"),
    held_count: optInt(obj, "held_count"),
    ready_count: optInt(obj, "ready_count"),
    updated_today: obj["updated_today"] === true,
    last_updated_utc: optText(obj, "last_updated_utc", "comp_site") ?? "",
    site_team_emails: parseSitesField(obj["site_team_emails"]) ?? [],
  };
}

function parseBriefDispatch(raw: unknown): DailyBriefDispatchRow {
  const obj = record(raw, "brief_dispatch");
  const ch = text(obj, "channel", "brief_dispatch");
  return {
    dispatch_id: text(obj, "dispatch_id", "brief_dispatch"),
    run_id: text(obj, "run_id", "brief_dispatch"),
    as_on: text(obj, "as_on", "brief_dispatch"),
    scope_key: text(obj, "scope_key", "brief_dispatch"),
    scope_label: text(obj, "scope_label", "brief_dispatch"),
    recipient_name: text(obj, "recipient_name", "brief_dispatch"),
    channel: ch === "email" ? "email" : "whatsapp",
    target: optText(obj, "target", "brief_dispatch") ?? "",
    pdf_r2_key: optText(obj, "pdf_r2_key", "brief_dispatch") ?? "",
    pdf_url: optText(obj, "pdf_url", "brief_dispatch") ?? "",
    issue_count: intReq(obj, "issue_count", "brief_dispatch"),
    high_count: intReq(obj, "high_count", "brief_dispatch"),
    delivery_status: text(obj, "delivery_status", "brief_dispatch"),
    transport: text(obj, "transport", "brief_dispatch"),
    provider_msg_id: optText(obj, "provider_msg_id", "brief_dispatch") ?? "",
    error_detail: optText(obj, "error_detail", "brief_dispatch") ?? "",
    created_at: text(obj, "created_at", "brief_dispatch"),
  };
}

function parseAutomationState(body: unknown): AutomationState {
  const root = record(body, "automation");
  const sched = record(root["schedule"], "auto_sched");
  const comp = record(root["compliance"], "auto_comp");
  return {
    schedule: {
      site_nudge_ist: text(sched, "site_nudge_ist", "auto_sched"),
      leadership_digest_ist: text(sched, "leadership_digest_ist", "auto_sched"),
      daily_client_brief_ist: text(sched, "daily_client_brief_ist", "auto_sched"),
    },
    whatsapp_transport: optText(root, "whatsapp_transport", "automation") ?? "off",
    email_transport: optText(root, "email_transport", "automation") ?? "off",
    gm_planning_name: optText(root, "gm_planning_name", "automation") ?? "Mr. Rakesh More",
    gm_planning_configured: root["gm_planning_configured"] === true,
    compliance: {
      as_on: text(comp, "as_on", "auto_comp"),
      total_sites: intReq(comp, "total_sites", "auto_comp"),
      updated_today_count: intReq(comp, "updated_today_count", "auto_comp"),
      pending_today_count: intReq(comp, "pending_today_count", "auto_comp"),
      total_open: intReq(comp, "total_open", "auto_comp"),
      total_high: intReq(comp, "total_high", "auto_comp"),
      total_aged_14: intReq(comp, "total_aged_14", "auto_comp"),
      total_stale: intReq(comp, "total_stale", "auto_comp"),
      total_incomplete: optInt(comp, "total_incomplete"),
      total_held: optInt(comp, "total_held"),
      total_ready: optInt(comp, "total_ready"),
      sites: list(comp, "sites", "auto_comp").map(parseComplianceSite),
    },
    recent_runs: list(root, "recent_runs", "automation").map(parseAutomationRun),
    recent_dispatches: list(root, "recent_dispatches", "automation").map(parseBriefDispatch),
  };
}

export function createSiteIssuesApi(fetcher: Fetcher = (u, init) => fetch(u, init)): SiteIssuesApi {
  return {
    authConfig: () => callApi(fetcher, "/auth/config", "GET", parseAuthConfig),
    me: () => callApi(fetcher, "/auth/me", "GET", parseAuthMember),
    login: (email: string, passcode: string) => callApi(fetcher, "/auth/login", "POST", parseAuthMember, { email, passcode }),
    logout: () => callApi(fetcher, "/auth/logout", "POST", () => undefined),
    list: (site?: string, includeResolved = false) => {
      const qs = new URLSearchParams();
      if (site) qs.set("site", site);
      if (includeResolved) qs.set("include_resolved", "1");
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return callApi(fetcher, `/forms/site_issues${suffix}`, "GET", parseSiteIssueList);
    },
    save: (entry: SiteIssueInput) => callApi(fetcher, "/forms/site_issues", "POST", parseSiteIssueSaved, entry),
    deleteIssue: (entryId: string) =>
      callApi(fetcher, "/forms/site_issues/delete", "POST", (b) => {
        const obj = record(b, "del_issue");
        return { status: text(obj, "status", "del_issue"), entry_id: text(obj, "entry_id", "del_issue") };
      }, { entry_id: entryId }),
    uploadPhoto: async (file: File, siteName: string) => {
      const qs = siteName.trim() !== "" ? `?site=${encodeURIComponent(siteName.trim())}` : "";
      const res = await fetcher(`${resolveApiBase()}/attachments${qs}`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          accept: "application/json",
          "content-type": file.type || "application/octet-stream",
          "x-variqo-filename": encodeURIComponent(file.name || "attachment"),
        },
        body: file,
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const obj = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
        throw new ApiError(res.status, typeof obj["error"] === "string" ? obj["error"] : `http_${res.status}`, typeof obj["detail"] === "string" ? obj["detail"] : undefined);
      }
      return parsePhotoUpload(payload);
    },
    toggleIssueHold: (entryId: string, clientHold: 0 | 1) =>
      callApi(fetcher, "/admin/issues/hold", "POST", parseSiteIssueSaved, { entry_id: entryId, client_hold: clientHold }),
    listClientMessages: () => callApi(fetcher, "/admin/client-messages", "GET", parseClientMessages),
    listMembers: () => callApi(fetcher, "/admin/members", "GET", parseMembersList),
    saveMember: (input: MemberInput) => callApi(fetcher, "/admin/members", "POST", parseAuthMember, input),
    listAuditLogs: () => callApi(fetcher, "/admin/audit", "GET", parseAuditLogList),
    getWhatsappAdmin: () => callApi(fetcher, "/admin/whatsapp/routes", "GET", parseWhatsappAdminState),
    saveWhatsappChannel: (input: WhatsappChannelInput) => callApi(fetcher, "/admin/whatsapp/routes", "POST", parseWhatsappSavedChannel, input),
    sendWhatsappTest: (channelKey: string) => callApi(fetcher, "/admin/whatsapp/test", "POST", parseWhatsappTestResult, { channel_key: channelKey }),
    getAutomation: () => callApi(fetcher, "/admin/automation", "GET", parseAutomationState),
    runAutomationJob: (job: AutomationJobType) =>
      callApi(fetcher, "/admin/automation/run", "POST", (body) => ({ run: parseAutomationRun(record(body, "auto_run_wrap")["run"]) }), { job }),
    listProgress: () => callApi(fetcher, "/progress", "GET", parseProgressList),
    saveProgress: (input: ProgressReportInput) => callApi(fetcher, "/progress", "POST", parseProgressSaved, input),
    deleteProgress: (reportId: string) =>
      callApi(fetcher, "/progress/delete", "POST", (b) => {
        const obj = record(b, "del_prog");
        return { status: text(obj, "status", "del_prog"), report_id: text(obj, "report_id", "del_prog") };
      }, { report_id: reportId }),
    reviewProgress: (reportId: string, decision: "approved" | "held" | "rejected", feedback = "") =>
      callApi(fetcher, "/progress/review", "POST", parseProgressReviewed, { report_id: reportId, decision, feedback }),
    sendProgressWhatsapp: (reportId: string, audience: ProgressAudience) =>
      callApi(fetcher, "/progress/send", "POST", parseProgressSendResult, { report_id: reportId, audience }),
    listIssueApprovals: () => callApi(fetcher, "/admin/issues/approvals", "GET", parseIssueApprovalsList),
    approveIssuePdf: (siteName: string, decision: "approved" | "revoked" | "feedback", feedback?: string, audience?: IssueAudience) =>
      callApi(fetcher, "/admin/issues/approve", "POST", parseIssueApproveResponse, {
        site_name: siteName,
        decision,
        ...(feedback === undefined ? {} : { feedback }),
        ...(audience === undefined ? {} : { audience }),
      }),
    sendIssuePdf: (siteName: string, audience: IssueAudience) =>
      callApi(fetcher, "/admin/issues/send", "POST", parseIssuePdfSendResult, { site_name: siteName, audience }),
    submitIssueForApproval: (siteName: string) =>
      callApi(fetcher, "/forms/site_issues/submit-review", "POST", parseIssueSubmitReviewResult, { site_name: siteName }),
  };
}
