// Runtime types & parsers for site-level Issue PDF approval and manual CEO/self dispatch.
import { optText, list, record, text } from "./schema-kit";

export interface ClientWhatsappMessage {
  readonly msg_id: string;
  readonly wa_message_id: string;
  readonly sender_phone: string;
  readonly sender_name: string;
  readonly sender_role: string;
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

export function parseClientMessages(body: unknown): readonly ClientWhatsappMessage[] {
  const root = record(body, "client_msgs");
  return list(root, "rows", "client_msgs").map((r) => {
    const obj = record(r, "client_msg");
    return {
      msg_id: text(obj, "msg_id", "client_msg"),
      wa_message_id: optText(obj, "wa_message_id", "client_msg") ?? "",
      sender_phone: text(obj, "sender_phone", "client_msg"),
      sender_name: optText(obj, "sender_name", "client_msg") ?? "",
      sender_role: optText(obj, "sender_role", "client_msg") ?? "unknown",
      channel_key: optText(obj, "channel_key", "client_msg") ?? "",
      sites_csv: optText(obj, "sites_csv", "client_msg") ?? "",
      message_type: optText(obj, "message_type", "client_msg") ?? "text",
      message_text: optText(obj, "message_text", "client_msg") ?? "",
      media_key: optText(obj, "media_key", "client_msg") ?? "",
      media_name: optText(obj, "media_name", "client_msg") ?? "",
      media_mime: optText(obj, "media_mime", "client_msg") ?? "",
      media_url: optText(obj, "media_url", "client_msg") ?? "",
      forwarded_wa_status: optText(obj, "forwarded_wa_status", "client_msg") ?? "",
      forwarded_email_status: optText(obj, "forwarded_email_status", "client_msg") ?? "",
      received_at: text(obj, "received_at", "client_msg"),
    };
  });
}

export type IssueAudience = "ceo" | "ceo_only" | "gm_only" | "self";

export interface SiteIssueApprovalRow {
  readonly site_name: string;
  readonly approval_date: string;
  readonly status: "approved" | "revoked";
  readonly approved_by: string;
  readonly approved_by_name: string;
  readonly approved_utc: string;
  readonly last_sent_utc: string;
  readonly last_sent_by: string;
  readonly dispatch_summary?: string;
  readonly feedback_notified?: number;
}

export interface IssuePdfSendResult {
  readonly status: string;
  readonly site_name: string;
  readonly audience: string;
  readonly transport: string;
  readonly approved_by?: string;
  readonly results: ReadonlyArray<{ readonly recipient_name: string; readonly target: string; readonly status: string; readonly error_detail: string }>;
}

export function parseIssueApprovalRow(raw: unknown): SiteIssueApprovalRow {
  const obj = record(raw, "issue_app");
  return {
    site_name: text(obj, "site_name", "issue_app"),
    approval_date: text(obj, "approval_date", "issue_app"),
    status: text(obj, "status", "issue_app") === "revoked" ? "revoked" : "approved",
    approved_by: optText(obj, "approved_by", "issue_app") ?? "",
    approved_by_name: optText(obj, "approved_by_name", "issue_app") ?? "",
    approved_utc: optText(obj, "approved_utc", "issue_app") ?? "",
    last_sent_utc: optText(obj, "last_sent_utc", "issue_app") ?? "",
    last_sent_by: optText(obj, "last_sent_by", "issue_app") ?? "",
  };
}

export function formatSendTargetsSummary(
  results: ReadonlyArray<{ readonly recipient_name?: unknown; readonly status?: unknown; readonly error_detail?: unknown }>,
  prefix: string,
  transport: string,
): string {
  const okCount = results.filter((r) => r.status === "sent" || r.status === "queued").length;
  const failed = results
    .filter((r) => r.status === "failed")
    .map((r) => {
      const who = typeof r.recipient_name === "string" && r.recipient_name ? r.recipient_name : "recipient";
      const err = typeof r.error_detail === "string" && r.error_detail ? `: ${r.error_detail}` : "";
      return `${who}${err}`;
    });
  const base = `${prefix}: ${okCount}/${results.length} (${transport})`;
  return failed.length > 0 ? `${base} — Failed: ${failed.join("; ")}` : base;
}

export function parseIssueApproveResponse(body: unknown): SiteIssueApprovalRow {
  const root = record(body, "issue_app_wrap");
  const row = parseIssueApprovalRow(root["approval"]);
  const fbNotified = typeof root["feedback_notified"] === "number" ? root["feedback_notified"] : undefined;
  const base = fbNotified === undefined ? row : { ...row, feedback_notified: fbNotified };
  const rawDisp = root["dispatch"];
  if (typeof rawDisp !== "object" || rawDisp === null || Array.isArray(rawDisp)) return base;
  const disp = rawDisp as Record<string, unknown>;
  if (disp["attempted"] === true && Array.isArray(disp["results"])) {
    const res = disp["results"] as Array<{ recipient_name?: unknown; status?: unknown; error_detail?: unknown }>;
    const tr = typeof disp["transport"] === "string" ? disp["transport"] : "meta";
    return { ...base, dispatch_summary: formatSendTargetsSummary(res, "Sent to CEO & GM + admin copy", tr) };
  }
  const skipped = typeof disp["skipped_reason"] === "string" ? disp["skipped_reason"] : "";
  return skipped !== "" ? { ...base, dispatch_summary: skipped } : base;
}

export function parseIssueApprovalsList(body: unknown): { readonly as_on: string; readonly approvals: readonly SiteIssueApprovalRow[] } {
  const root = record(body, "issue_apps");
  return {
    as_on: text(root, "as_on", "issue_apps"),
    approvals: list(root, "approvals", "issue_apps").map(parseIssueApprovalRow),
  };
}

export function parseIssuePdfSendResult(body: unknown): IssuePdfSendResult {
  const root = record(body, "issue_send");
  const results = list(root, "results", "issue_send").map((r) => {
    const obj = record(r, "issue_send_item");
    return {
      recipient_name: text(obj, "recipient_name", "issue_send_item"),
      target: text(obj, "target", "issue_send_item"),
      status: text(obj, "status", "issue_send_item"),
      error_detail: optText(obj, "error_detail", "issue_send_item") ?? "",
    };
  });
  const approvedBy = optText(root, "approved_by", "issue_send") ?? undefined;
  return {
    status: text(root, "status", "issue_send"),
    site_name: text(root, "site_name", "issue_send"),
    audience: text(root, "audience", "issue_send"),
    transport: text(root, "transport", "issue_send"),
    ...(approvedBy === undefined ? {} : { approved_by: approvedBy }),
    results,
  };
}

export function parseIssueSubmitReviewResult(body: unknown): IssuePdfSendResult {
  const root = record(body, "issue_sub");
  const results = list(root, "results", "issue_sub").map((r) => {
    const obj = record(r, "issue_sub_item");
    return {
      recipient_name: text(obj, "recipient_name", "issue_sub_item"),
      target: text(obj, "target", "issue_sub_item"),
      status: text(obj, "status", "issue_sub_item"),
      error_detail: optText(obj, "error_detail", "issue_sub_item") ?? "",
    };
  });
  return {
    status: text(root, "status", "issue_sub"),
    site_name: text(root, "site_name", "issue_sub"),
    audience: optText(root, "audience", "issue_sub") ?? "approvers",
    transport: text(root, "transport", "issue_sub"),
    results,
  };
}
