// JSON response parsers for Daily Site Progress API endpoints.
import type { ProgressList, ProgressSendResult } from "./client";
import type { ProgressApprovalStatus, ProgressActivity, ProgressReportRow } from "./progress-parser";
import { list, optText, record, text } from "./schema-kit";

function optFloat(obj: Record<string, unknown>, key: string): number {
  const v = obj[key];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function parseProgressActivities(raw: unknown): ProgressActivity[] {
  if (!Array.isArray(raw)) return [];
  const out: ProgressActivity[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    out.push({
      name: text(obj, "name", "progress_act"),
      unit: optText(obj, "unit", "progress_act") ?? "",
      plan_ftm: optFloat(obj, "plan_ftm"),
      ach_ftm: optFloat(obj, "ach_ftm"),
      ach_day: optFloat(obj, "ach_day"),
      ...(obj["hidden"] === true ? { hidden: true } : {}),
    });
  }
  return out;
}

function optApprovalStatus(raw: unknown): ProgressApprovalStatus {
  return raw === "approved" || raw === "held" || raw === "rejected" ? raw : "pending";
}

function parseProgressRow(raw: unknown): ProgressReportRow {
  const obj = record(raw, "progress_row");
  return {
    report_id: text(obj, "report_id", "progress_row"),
    site_name: text(obj, "site_name", "progress_row"),
    report_date: text(obj, "report_date", "progress_row"),
    greeting: optText(obj, "greeting", "progress_row") ?? "",
    plan_month_cr: optFloat(obj, "plan_month_cr"),
    plan_till_date_cr: optFloat(obj, "plan_till_date_cr"),
    achieved_till_date_cr: optFloat(obj, "achieved_till_date_cr"),
    achieved_day_cr: optFloat(obj, "achieved_day_cr"),
    activities: parseProgressActivities(obj["activities"]),
    remarks: optText(obj, "remarks", "progress_row") ?? "",
    financial_pct: optFloat(obj, "financial_pct"),
    whatsapp_text: optText(obj, "whatsapp_text", "progress_row") ?? "",
    card_url: optText(obj, "card_url", "progress_row") ?? "",
    ...(optText(obj, "pdf_url", "progress_row") ? { pdf_url: optText(obj, "pdf_url", "progress_row") ?? "" } : {}),
    entered_by: optText(obj, "entered_by", "progress_row") ?? "",
    entered_utc: optText(obj, "entered_utc", "progress_row") ?? "",
    approval_status: optApprovalStatus(obj["approval_status"]),
    reviewed_by: optText(obj, "reviewed_by", "progress_row") ?? "",
    reviewed_at: optText(obj, "reviewed_at", "progress_row") ?? "",
    review_feedback: optText(obj, "review_feedback", "progress_row") ?? "",
    dispatched_to_ceo_at: optText(obj, "dispatched_to_ceo_at", "progress_row") ?? "",
  };
}

export function parseProgressList(body: unknown): ProgressList {
  const root = record(body, "progress_list");
  return { as_on: text(root, "as_on", "progress_list"), rows: list(root, "rows", "progress_list").map(parseProgressRow) };
}

export function parseProgressSaved(body: unknown): ProgressReportRow {
  return parseProgressRow(record(body, "progress_saved")["report"]);
}

export function parseProgressReviewed(body: unknown): ProgressReportRow {
  return parseProgressRow(record(body, "progress_reviewed")["report"]);
}

export function parseProgressSendResult(body: unknown): ProgressSendResult {
  const root = record(body, "progress_send");
  const results = list(root, "results", "progress_send").map((r) => {
    const obj = record(r, "progress_send_item");
    return {
      recipient_name: text(obj, "recipient_name", "progress_send_item"),
      target: optText(obj, "target", "progress_send_item") ?? "",
      status: text(obj, "status", "progress_send_item"),
      error_detail: optText(obj, "error_detail", "progress_send_item") ?? "",
    };
  });
  return {
    status: text(root, "status", "progress_send"),
    transport: optText(root, "transport", "progress_send") ?? "off",
    report_id: text(root, "report_id", "progress_send"),
    audience: optText(root, "audience", "progress_send") ?? "self",
    results,
  };
}
