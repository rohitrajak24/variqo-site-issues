// Soft-delete for Daily Site Progress (site-team pre-dispatch & admin anytime + audit log).
import { canWriteSiteData, type TeamMember } from "./auth";
import { HttpError } from "./http";
import type { RawProgressRow } from "./site-progress";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import progressByIdSql from "./sql/progress_by_id.sql";
import progressSoftDeleteSql from "./sql/progress_soft_delete.sql";

interface ProgressRowWithCurrent extends RawProgressRow {
  readonly is_current?: number;
}

function parseDeleteProgressInput(rawBody: string, queryReportId?: string): { readonly reportId: string; readonly reason: string } {
  const fromQuery = (queryReportId ?? "").trim();
  if (fromQuery !== "") {
    return { reportId: fromQuery, reason: "" };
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
  const reportId = typeof body["report_id"] === "string" ? body["report_id"].trim() : "";
  if (reportId === "") {
    throw new HttpError(400, "bad_entry", "report_id is required");
  }
  const reason = typeof body["reason"] === "string" ? body["reason"].trim().slice(0, 200) : "";
  return { reportId, reason };
}

function assertProgressDeleteAllowed(member: TeamMember, raw: ProgressRowWithCurrent): void {
  if (member.role === "admin") return;
  if (member.role !== "editor") {
    throw new HttpError(403, "forbidden", "editor or admin role required to delete progress");
  }
  const siteLower = raw.site_name.trim().toLowerCase();
  if (!member.allowedSites.some((s) => s.trim().toLowerCase() === siteLower)) {
    throw new HttpError(403, "forbidden", "Cannot delete another site's progress report");
  }
  if ((raw.dispatched_to_ceo_at ?? "").trim() !== "") {
    throw new HttpError(403, "forbidden", "Already dispatched to CEO; ask an admin to delete");
  }
}

export async function deleteSiteProgress(
  db: D1Database,
  member: TeamMember,
  rawBody: string,
  now: Date,
  queryReportId?: string,
): Promise<{ readonly status: "deleted"; readonly report_id: string; readonly site_name: string }> {
  if (!canWriteSiteData(member.role)) {
    throw new HttpError(403, "forbidden", "editor or admin role required to delete progress");
  }
  const { reportId, reason } = parseDeleteProgressInput(rawBody, queryReportId);
  const raw = await db.prepare(progressByIdSql).bind(reportId).first<ProgressRowWithCurrent>();
  if (raw === null || raw.is_current !== 1) {
    throw new HttpError(404, "not_found", "Progress report not found");
  }
  assertProgressDeleteAllowed(member, raw);

  const nowUtc = now.toISOString();
  const detail = JSON.stringify({
    report_date: raw.report_date,
    plan_month_cr: raw.plan_month_cr,
    achieved_till_date_cr: raw.achieved_till_date_cr,
    reason,
  });
  await db.batch([
    db.prepare(progressSoftDeleteSql).bind(member.email, nowUtc, reason || "Deleted", reportId),
    db.prepare(auditLogInsertSql).bind(nowUtc, member.email, "progress_deleted", `${raw.site_name}/${raw.report_id}`, detail),
  ]);
  return { status: "deleted", report_id: raw.report_id, site_name: raw.site_name };
}
