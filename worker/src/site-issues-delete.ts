// Append-only soft-delete for site issues (role & site-scope guarded + audit log).
import { canWriteSiteData, type TeamMember } from "./auth";
import { istToday } from "./dates";
import { HttpError } from "./http";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import siteIssueApprovalInvalidateSql from "./sql/site_issue_approval_invalidate.sql";
import siteIssuesSoftDeleteInsertSql from "./sql/site_issues_soft_delete_insert.sql";
import siteIssuesTargetSql from "./sql/site_issues_target.sql";

interface TargetDeleteRow {
  readonly entry_id: string;
  readonly issue_key: string;
  readonly site_name: string;
  readonly issue: string;
  readonly timeline: string | null;
  readonly responsibility: string;
  readonly opened_on: string;
  readonly criticality: string;
  readonly impact: string;
  readonly current_status: string;
  readonly action_required: string;
  readonly ceo_name: string;
  readonly gm_planning: string;
  readonly resolved: number;
  readonly photo_key: string;
  readonly client_hold: number;
  readonly attachment_name: string;
  readonly attachment_mime: string;
  readonly deleted: number;
  readonly replaced_by: string | null;
}

function parseDeleteInput(rawBody: string, queryEntryId?: string): { readonly entryId: string; readonly reason: string } {
  const fromQuery = (queryEntryId ?? "").trim();
  if (fromQuery !== "") {
    return { entryId: fromQuery, reason: "" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, "bad_entry", "Invalid JSON payload");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, "bad_entry", "Body must be a JSON object");
  }
  const body = parsed as Record<string, unknown>;
  const entryId = typeof body["entry_id"] === "string" ? body["entry_id"].trim() : "";
  if (entryId === "") {
    throw new HttpError(400, "bad_entry", "entry_id is required");
  }
  const reason = typeof body["reason"] === "string" ? body["reason"].trim().slice(0, 200) : "";
  return { entryId, reason };
}

function canDeleteSite(member: TeamMember, siteName: string): boolean {
  if (member.role === "admin") return true;
  if (member.role !== "editor") return false;
  const clean = siteName.trim().toLowerCase();
  return member.allowedSites.some((s) => s.trim().toLowerCase() === clean);
}

function newDeleteId(now: Date): string {
  const stamp = now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15).replace("T", "");
  return `SD${stamp}${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

export async function deleteSiteIssue(
  db: D1Database,
  member: TeamMember,
  rawBody: string,
  now: Date,
  queryEntryId?: string,
): Promise<{ readonly status: "deleted"; readonly entry_id: string; readonly site_name: string }> {
  if (!canWriteSiteData(member.role)) {
    throw new HttpError(403, "forbidden", "editor or admin role required to delete issues");
  }
  const { entryId, reason } = parseDeleteInput(rawBody, queryEntryId);
  const prev = await db.prepare(siteIssuesTargetSql).bind(entryId).first<TargetDeleteRow>();
  if (prev === null) {
    throw new HttpError(404, "entry_not_found", "Site issue not found");
  }
  if (!canDeleteSite(member, prev.site_name)) {
    throw new HttpError(403, "forbidden", "Cannot delete another site's issue");
  }
  if (prev.replaced_by !== null || prev.deleted === 1) {
    throw new HttpError(409, "not_current", "the issue was already updated or deleted; reload and try again");
  }
  const delId = newDeleteId(now);
  const nowUtc = now.toISOString();
  const detail = JSON.stringify({
    issue_key: prev.issue_key,
    issue: prev.issue,
    superseded_id: prev.entry_id,
    reason,
  });
  await db.batch([
    db
      .prepare(siteIssuesSoftDeleteInsertSql)
      .bind(
        delId,
        prev.issue_key,
        prev.site_name,
        prev.issue,
        prev.timeline,
        prev.responsibility,
        prev.opened_on,
        prev.criticality,
        prev.impact,
        prev.current_status,
        prev.ceo_name,
        prev.gm_planning,
        prev.resolved,
        prev.entry_id,
        member.email,
        nowUtc,
        prev.photo_key,
        prev.client_hold,
        prev.attachment_name,
        prev.attachment_mime,
        prev.action_required ?? "",
      ),
    db.prepare(auditLogInsertSql).bind(nowUtc, member.email, "issue_deleted", `${prev.site_name}/${delId}`, detail),
    db.prepare(siteIssueApprovalInvalidateSql).bind(prev.site_name, istToday(now)),
  ]);
  return { status: "deleted", entry_id: delId, site_name: prev.site_name };
}
