// Runtime schemas and parsers for Daily Site Escalation Issues.
import { intReq, list, optText, record, SchemaError, text, textOrNull } from "./schema-kit";

export type IssueCriticality = "" | "High" | "Medium" | "Low";

export interface SiteIssueRow {
  readonly entry_id: string;
  readonly issue_key: string;
  readonly site_name: string;
  readonly issue: string;
  readonly timeline: string | null;
  readonly responsibility: string;
  readonly opened_on: string;
  readonly criticality: IssueCriticality;
  readonly impact: string;
  readonly current_status: string;
  readonly action_required: string;
  readonly ceo_name: string;
  readonly gm_planning: string;
  readonly resolved: number;
  readonly supersedes: string | null;
  readonly entered_by?: string;
  readonly entered_utc: string;
  readonly photo_key?: string;
  readonly client_hold?: number;
  readonly attachment_name?: string;
  readonly attachment_mime?: string;
  readonly aging_days: number;
}

export interface SiteIssueList {
  readonly as_on: string;
  readonly site_filter: string | null;
  readonly rows: readonly SiteIssueRow[];
}

export interface SiteIssueInput {
  readonly site_name: string;
  readonly issue: string;
  readonly timeline?: string | null;
  readonly responsibility?: string;
  readonly opened_on?: string;
  readonly criticality?: IssueCriticality;
  readonly impact?: string;
  readonly current_status?: string;
  readonly action_required?: string;
  readonly ceo_name?: string;
  readonly gm_planning?: string;
  readonly resolved?: 0 | 1;
  readonly supersedes?: string;
  readonly photo_key?: string;
  readonly client_hold?: 0 | 1;
  readonly attachment_name?: string;
  readonly attachment_mime?: string;
}

function parseCriticality(raw: unknown): IssueCriticality {
  if (raw === undefined || raw === null || raw === "") {
    return "";
  }
  if (raw === "High" || raw === "Medium" || raw === "Low") {
    return raw;
  }
  throw new SchemaError("criticality must be High, Medium, Low, or blank");
}

function parseResolved(raw: unknown): 0 | 1 {
  if (raw === 0 || raw === false) return 0;
  if (raw === 1 || raw === true) return 1;
  throw new SchemaError("resolved must be 0/1 or boolean");
}

function parseIssueRow(raw: unknown): SiteIssueRow {
  const what = "site_issue row";
  const row = record(raw, what);
  return {
    entry_id: text(row, "entry_id", what),
    issue_key: text(row, "issue_key", what),
    site_name: text(row, "site_name", what),
    issue: text(row, "issue", what),
    timeline: textOrNull(row, "timeline", what),
    responsibility: optText(row, "responsibility", what) ?? "",
    opened_on: text(row, "opened_on", what),
    criticality: parseCriticality(row["criticality"]),
    impact: optText(row, "impact", what) ?? "",
    current_status: optText(row, "current_status", what) ?? "",
    action_required: optText(row, "action_required", what) ?? "",
    ceo_name: optText(row, "ceo_name", what) ?? "",
    gm_planning: optText(row, "gm_planning", what) ?? "",
    resolved: parseResolved(row["resolved"]),
    supersedes: textOrNull(row, "supersedes", what),
    entered_by: optText(row, "entered_by", what) ?? "",
    entered_utc: text(row, "entered_utc", what),
    photo_key: optText(row, "photo_key", what) ?? "",
    client_hold: row["client_hold"] === 1 ? 1 : 0,
    attachment_name: optText(row, "attachment_name", what) ?? "",
    attachment_mime: optText(row, "attachment_mime", what) ?? "",
    aging_days: intReq(row, "aging_days", what),
  };
}

export function parseSiteIssueList(body: unknown): SiteIssueList {
  const what = "site_issues list";
  const root = record(body, what);
  return {
    as_on: text(root, "as_on", what),
    site_filter: textOrNull(root, "site_filter", what),
    rows: list(root, "rows", what).map(parseIssueRow),
  };
}

export function parseSiteIssueSaved(body: unknown): SiteIssueRow {
  const what = "site_issue saved";
  const root = record(body, what);
  if (root["status"] !== "saved") {
    throw new SchemaError("site_issue saved status mismatch");
  }
  return parseIssueRow(root["entry"]);
}
