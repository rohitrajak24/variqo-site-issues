// Validation, append-only versioning (`supersedes`), holdback toggle, aging math, and D1 queries for site issues.
import { daysBetween, istToday } from "./dates";
import { HttpError } from "./http";
import { hasAllSiteReadScope, type TeamMember } from "./auth";
import {
  buildIssueAuditDetail,
  resolveIssueAuditAction,
  snapshotFromFields,
  type SiteIssueSnapshot,
} from "./site-issues-audit";
import {
  DEFAULT_GM_PLANNING,
  parseHoldRequest,
  parseSiteIssueEntry,
  resolveSupersededStartDate,
  type SiteIssueEntryInput,
} from "./site-issues-parse";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import photoByKeySql from "./sql/photo_by_key.sql";
import siteIssueApprovalInvalidateSql from "./sql/site_issue_approval_invalidate.sql";
import siteIssuesByActorPageSql from "./sql/site_issues_by_actor_page.sql";
import siteIssuesBySitePageSql from "./sql/site_issues_by_site_page.sql";
import siteIssuesCurrentPageSql from "./sql/site_issues_current_page.sql";
import siteIssuesInsertSql from "./sql/site_issues_insert.sql";
import siteIssuesTargetSql from "./sql/site_issues_target.sql";

export { DEFAULT_GM_PLANNING, parseSiteIssueEntry, type SiteIssueEntryInput };

export const SITE_ISSUE_MAX_ROWS = 500;
const CRIT_ORDER: Readonly<Record<string, number>> = { High: 0, Medium: 1, Low: 2, "": 3 };

export const SITE_ISSUE_SQL = {
  currentPage: siteIssuesCurrentPageSql,
  bySitePage: siteIssuesBySitePageSql,
  byActorPage: siteIssuesByActorPageSql,
  target: siteIssuesTargetSql,
  insert: siteIssuesInsertSql,
  auditInsert: auditLogInsertSql,
} as const;

export interface SiteIssueRow {
  readonly entry_id: string;
  readonly issue_key: string;
  readonly site_name: string;
  readonly issue: string;
  readonly timeline: string | null;
  readonly responsibility: string;
  readonly opened_on: string;
  readonly criticality: "" | "High" | "Medium" | "Low";
  readonly impact: string;
  readonly current_status: string;
  readonly action_required: string;
  readonly ceo_name: string;
  readonly gm_planning: string;
  readonly resolved: 0 | 1;
  readonly supersedes: string | null;
  readonly entered_by: string;
  readonly entered_utc: string;
  readonly photo_key: string;
  readonly client_hold: 0 | 1;
  readonly attachment_name: string;
  readonly attachment_mime: string;
  readonly aging_days: number;
}

interface TargetIssueRow {
  readonly entry_id: string;
  readonly issue_key: string;
  readonly site_name: string;
  readonly issue: string;
  readonly timeline: string | null;
  readonly responsibility: string;
  readonly opened_on: string;
  readonly criticality: "" | "High" | "Medium" | "Low";
  readonly impact: string;
  readonly current_status: string;
  readonly action_required: string;
  readonly ceo_name: string;
  readonly gm_planning: string;
  readonly resolved: 0 | 1;
  readonly photo_key: string;
  readonly client_hold: 0 | 1;
  readonly attachment_name: string;
  readonly attachment_mime: string;
  readonly start_date_unset?: number;
  readonly deleted: number;
  readonly replaced_by: string | null;
}

export function agingDays(openedOn: string, asOnIso: string): number {
  const diff = daysBetween(openedOn, asOnIso);
  return diff === null || diff < 0 ? 0 : diff;
}

export interface SiteIssueQueryFilter {
  readonly criticality?: string;
  readonly minAging?: number;
  readonly search?: string;
}

interface SiteRankStats {
  high: number;
  maxAging: number;
  count: number;
}

function siteRankMap<T extends { readonly site_name?: string; readonly criticality: string; readonly aging_days: number; readonly resolved?: number }>(
  rows: readonly T[],
): Map<string, SiteRankStats> {
  const map = new Map<string, SiteRankStats>();
  for (const r of rows) {
    if (r.resolved === 1) continue;
    const key = (r.site_name ?? "").trim().toLowerCase();
    const cur = map.get(key) ?? { high: 0, maxAging: 0, count: 0 };
    if (r.criticality === "High") cur.high += 1;
    if (r.aging_days > cur.maxAging) cur.maxAging = r.aging_days;
    cur.count += 1;
    map.set(key, cur);
  }
  return map;
}

function compareSiteRank(ranks: Map<string, SiteRankStats>, siteA: string, siteB: string): number {
  if (siteA === siteB) return 0;
  const ra = ranks.get(siteA) ?? { high: 0, maxAging: 0, count: 0 };
  const rb = ranks.get(siteB) ?? { high: 0, maxAging: 0, count: 0 };
  return rb.high - ra.high || rb.maxAging - ra.maxAging || rb.count - ra.count || siteA.localeCompare(siteB);
}

export function sortSiteIssues<
  T extends { readonly site_name?: string; readonly criticality: string; readonly aging_days: number; readonly resolved?: number; readonly entry_id: string },
>(rows: readonly T[]): T[] {
  const ranks = siteRankMap(rows);
  return [...rows].sort((a, b) => {
    const resDiff = (a.resolved ?? 0) - (b.resolved ?? 0);
    if (resDiff !== 0) return resDiff;
    const siteDiff = compareSiteRank(ranks, (a.site_name ?? "").trim().toLowerCase(), (b.site_name ?? "").trim().toLowerCase());
    if (siteDiff !== 0) return siteDiff;
    const critDiff = (CRIT_ORDER[a.criticality] ?? 3) - (CRIT_ORDER[b.criticality] ?? 3);
    return critDiff !== 0 ? critDiff : b.aging_days - a.aging_days || a.entry_id.localeCompare(b.entry_id);
  });
}

function applyQueryFilters(rows: readonly SiteIssueRow[], query?: SiteIssueQueryFilter): SiteIssueRow[] {
  if (query === undefined) return [...rows];
  const crit = (query.criticality ?? "").trim().toLowerCase();
  const minAging = query.minAging ?? 0;
  const q = (query.search ?? "").trim().toLowerCase();
  if (crit === "" && minAging <= 0 && q === "") return [...rows];
  return rows.filter((r) => {
    if (crit !== "" && r.criticality.trim().toLowerCase() !== crit) return false;
    if (minAging > 0 && r.aging_days < minAging) return false;
    if (q !== "") {
      const hay = `${r.site_name} ${r.issue} ${r.action_required} ${r.current_status} ${r.responsibility} ${r.impact} ${r.ceo_name}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function newEntryId(prefix: string, now: Date): string {
  const stamp = now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15).replace("T", "");
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  return `${prefix}${stamp}${suffix}`;
}

function findAssignedSite(allowedSites: readonly string[], requested: string): string | null {
  const key = requested.trim().toLowerCase();
  return allowedSites.find((s) => s.trim().toLowerCase() === key) ?? null;
}

function normalizeRow(
  row: Omit<SiteIssueRow, "aging_days"> & { readonly start_date_unset?: number },
  asOn: string,
): SiteIssueRow {
  const { start_date_unset: unsetFlag, ...rest } = row;
  const unset = unsetFlag === 1;
  const openedOn = unset ? "" : rest.opened_on;
  return {
    ...rest,
    timeline: unset ? null : rest.timeline,
    opened_on: openedOn,
    action_required: rest.action_required ?? "",
    client_hold: rest.client_hold === 1 ? 1 : 0,
    attachment_name: rest.attachment_name ?? "",
    attachment_mime: rest.attachment_mime ?? "",
    aging_days: unset ? 0 : agingDays(openedOn, asOn),
  };
}

export async function listSiteIssues(
  db: D1Database,
  siteFilter: string | null,
  includeResolved: boolean,
  now: Date,
): Promise<{ readonly as_on: string; readonly site_filter: string | null; readonly rows: SiteIssueRow[] }> {
  const asOn = istToday(now);
  const flags: readonly number[] = includeResolved ? [0, 1] : [0];
  const collected: SiteIssueRow[] = [];

  for (const flag of flags) {
    const stmt =
      siteFilter === null
        ? db.prepare(siteIssuesCurrentPageSql).bind(flag, "", SITE_ISSUE_MAX_ROWS + 1)
        : db.prepare(siteIssuesBySitePageSql).bind(flag, siteFilter, "", SITE_ISSUE_MAX_ROWS + 1);
    const result = await stmt.all<Omit<SiteIssueRow, "aging_days"> & { readonly start_date_unset?: number }>();
    if (result.results.length > SITE_ISSUE_MAX_ROWS) {
      throw new HttpError(500, "too_many_rows", "site_issue_updates exceeds page limit");
    }
    for (const row of result.results) {
      collected.push(normalizeRow(row, asOn));
    }
  }
  return { as_on: asOn, site_filter: siteFilter, rows: sortSiteIssues(collected) };
}

async function listActorIssues(
  db: D1Database,
  actorEmail: string,
  siteFilter: string | null,
  includeResolved: boolean,
  asOn: string,
): Promise<SiteIssueRow[]> {
  const flags: readonly number[] = includeResolved ? [0, 1] : [0];
  const out: SiteIssueRow[] = [];
  for (const flag of flags) {
    const res = await db.prepare(siteIssuesByActorPageSql).bind(actorEmail, flag, "", SITE_ISSUE_MAX_ROWS).all<Omit<SiteIssueRow, "aging_days"> & { readonly start_date_unset?: number }>();
    for (const row of res.results) {
      if (siteFilter !== null && row.site_name.trim().toLowerCase() !== siteFilter.trim().toLowerCase()) {
        continue;
      }
      out.push(normalizeRow(row, asOn));
    }
  }
  return out;
}

export async function listSiteIssuesForMember(
  db: D1Database,
  member: TeamMember,
  siteFilter: string | null,
  includeResolved: boolean,
  now: Date,
  query?: SiteIssueQueryFilter,
): Promise<{
  readonly as_on: string;
  readonly site_filter: string | null;
  readonly allowed_sites: readonly string[] | null;
  readonly rows: SiteIssueRow[];
}> {
  const asOn = istToday(now);
  if (hasAllSiteReadScope(member.role)) {
    const res = await listSiteIssues(db, siteFilter, includeResolved, now);
    return { ...res, allowed_sites: null, rows: sortSiteIssues(applyQueryFilters(res.rows, query)) };
  }
  const actorRows = await listActorIssues(db, member.email, siteFilter, includeResolved, asOn);
  let targetSites: readonly string[] = member.allowedSites;
  let canonicalFilter: string | null = null;
  if (siteFilter !== null) {
    const matched = findAssignedSite(member.allowedSites, siteFilter);
    if (matched === null && actorRows.length === 0) {
      throw new HttpError(403, "forbidden", `You are only authorized for your assigned site(s), not '${siteFilter}'`);
    }
    targetSites = matched !== null ? [matched] : [];
    canonicalFilter = matched ?? siteFilter;
  }
  const byId = new Map<string, SiteIssueRow>();
  for (const site of targetSites) {
    const part = await listSiteIssues(db, site, includeResolved, now);
    for (const r of part.rows) byId.set(r.entry_id, r);
  }
  for (const r of actorRows) byId.set(r.entry_id, r);
  const visibleSites = [...new Set([...member.allowedSites, ...actorRows.map((r) => r.site_name)])];
  return { as_on: asOn, site_filter: canonicalFilter, allowed_sites: visibleSites, rows: sortSiteIssues(applyQueryFilters([...byId.values()], query)) };
}

async function resolveAttachmentMeta(
  db: D1Database,
  photoKey: string,
  explicitName: string,
  explicitMime: string,
): Promise<{ readonly name: string; readonly mime: string }> {
  if (photoKey === "") return { name: "", mime: "" };
  if (explicitName !== "" && explicitMime !== "") return { name: explicitName, mime: explicitMime };
  const meta = await db.prepare(photoByKeySql).bind(photoKey).first<{ original_name?: string; content_type?: string }>();
  return {
    name: explicitName || meta?.original_name || "",
    mime: explicitMime || meta?.content_type || "",
  };
}

async function resolveSupersededAttachment(
  db: D1Database,
  prev: TargetIssueRow,
  entry: SiteIssueEntryInput,
): Promise<{ readonly photoKey: string; readonly name: string; readonly mime: string }> {
  const photoKey = entry.photoKeyExplicit ? entry.photoKey : prev.photo_key;
  if (photoKey === prev.photo_key && !entry.photoKeyExplicit) {
    return { photoKey, name: entry.attachmentName || prev.attachment_name, mime: entry.attachmentMime || prev.attachment_mime };
  }
  const att = await resolveAttachmentMeta(db, photoKey, entry.attachmentName, entry.attachmentMime);
  return { photoKey, name: att.name, mime: att.mime };
}

async function resolveSupersedesMeta(
  db: D1Database,
  member: TeamMember,
  entry: SiteIssueEntryInput,
  supersedesId: string,
): Promise<{
  readonly issueKey: string;
  readonly openedOn: string;
  readonly startDateUnset: 0 | 1;
  readonly photoKey: string;
  readonly clientHold: 0 | 1;
  readonly attachmentName: string;
  readonly attachmentMime: string;
  readonly prev: SiteIssueSnapshot | null;
}> {
  const prev = await db.prepare(siteIssuesTargetSql).bind(supersedesId).first<TargetIssueRow>();
  if (prev === null) throw new HttpError(404, "entry_not_found");
  if (member.role !== "admin" && findAssignedSite(member.allowedSites, prev.site_name) === null) {
    throw new HttpError(403, "forbidden", "Cannot update or resolve another site's issue");
  }
  if (member.role !== "admin" && member.allowedSites.length > 0 && findAssignedSite(member.allowedSites, entry.siteName) === null) {
    throw new HttpError(403, "forbidden", "Cannot move issue to an unassigned site");
  }
  if (prev.replaced_by !== null || prev.deleted === 1) {
    throw new HttpError(409, "not_current", "the issue was already updated or deleted; reload and try again");
  }
  const att = await resolveSupersededAttachment(db, prev, entry);
  const prevHold: 0 | 1 = prev.client_hold === 1 ? 1 : 0;
  const clientHold: 0 | 1 = member.role === "admin" && entry.clientHold !== null ? entry.clientHold : prevHold;
  const dateMeta = resolveSupersededStartDate(prev, entry);
  return {
    issueKey: prev.issue_key,
    openedOn: dateMeta.openedOn,
    startDateUnset: dateMeta.startDateUnset,
    photoKey: att.photoKey,
    clientHold,
    attachmentName: att.name,
    attachmentMime: att.mime,
    prev: snapshotFromFields(prev),
  };
}

async function resolveIssueMeta(
  db: D1Database,
  member: TeamMember,
  entry: SiteIssueEntryInput,
  now: Date,
): Promise<{
  readonly issueKey: string;
  readonly openedOn: string;
  readonly startDateUnset: 0 | 1;
  readonly photoKey: string;
  readonly clientHold: 0 | 1;
  readonly attachmentName: string;
  readonly attachmentMime: string;
  readonly prev: SiteIssueSnapshot | null;
}> {
  if (entry.supersedes !== null) {
    return resolveSupersedesMeta(db, member, entry, entry.supersedes);
  }
  const hold: 0 | 1 = member.role === "admin" && entry.clientHold === 1 ? 1 : 0;
  const att = await resolveAttachmentMeta(db, entry.photoKey, entry.attachmentName, entry.attachmentMime);
  return { issueKey: newEntryId("IK", now), openedOn: entry.openedOn, startDateUnset: entry.startDateUnset, photoKey: entry.photoKey, clientHold: hold, attachmentName: att.name, attachmentMime: att.mime, prev: null };
}

function assertWriteSite(member: TeamMember, siteName: string): string {
  if (member.role !== "admin" && member.role !== "editor") {
    throw new HttpError(403, "forbidden", "editor or admin role required to submit site issues");
  }
  if (member.role === "admin") {
    return siteName;
  }
  return findAssignedSite(member.allowedSites, siteName) ?? siteName;
}

async function recordIssueAudit(opts: {
  readonly db: D1Database;
  readonly actorEmail: string;
  readonly targetSite: string;
  readonly entryId: string;
  readonly issueKey: string;
  readonly openedOn: string;
  readonly photoKey: string;
  readonly clientHold: 0 | 1;
  readonly prev: SiteIssueSnapshot | null;
  readonly entry: SiteIssueEntryInput;
  readonly nowUtc: string;
}): Promise<void> {
  const { db, actorEmail, targetSite, entryId, issueKey, openedOn, photoKey, clientHold, prev, entry, nowUtc } = opts;
  const nextSnap: SiteIssueSnapshot = {
    site_name: targetSite,
    issue: entry.issue,
    timeline: entry.timeline,
    responsibility: entry.responsibility,
    opened_on: openedOn,
    criticality: entry.criticality,
    impact: entry.impact,
    current_status: entry.currentStatus,
    action_required: entry.actionRequired,
    ceo_name: entry.ceoName,
    gm_planning: entry.gmPlanning,
    resolved: entry.resolved,
    photo_key: photoKey,
    client_hold: clientHold,
  };
  const auditAction = resolveIssueAuditAction(prev, entry.resolved);
  const auditDetail = buildIssueAuditDetail({ issueKey, supersedes: entry.supersedes, prev, next: nextSnap });
  await db.prepare(auditLogInsertSql).bind(nowUtc, actorEmail, auditAction, `${targetSite}/${entryId}`, auditDetail).run();
}

function buildSavedIssueRow(
  entryId: string,
  targetSite: string,
  entry: SiteIssueEntryInput,
  meta: { readonly issueKey: string; readonly openedOn: string; readonly startDateUnset: 0 | 1; readonly photoKey: string; readonly clientHold: 0 | 1; readonly attachmentName: string; readonly attachmentMime: string },
  actorEmail: string,
  nowUtc: string,
  now: Date,
): SiteIssueRow {
  const unset = meta.startDateUnset === 1;
  const openedOn = unset ? "" : meta.openedOn;
  return {
    entry_id: entryId,
    issue_key: meta.issueKey,
    site_name: targetSite,
    issue: entry.issue,
    timeline: unset ? null : entry.timeline,
    responsibility: entry.responsibility,
    opened_on: openedOn,
    criticality: entry.criticality,
    impact: entry.impact,
    current_status: entry.currentStatus,
    action_required: entry.actionRequired,
    ceo_name: entry.ceoName,
    gm_planning: entry.gmPlanning,
    resolved: entry.resolved,
    supersedes: entry.supersedes,
    entered_by: actorEmail,
    entered_utc: nowUtc,
    photo_key: meta.photoKey,
    client_hold: meta.clientHold,
    attachment_name: meta.attachmentName,
    attachment_mime: meta.attachmentMime,
    aging_days: unset ? 0 : agingDays(openedOn, istToday(now)),
  };
}

export async function saveSiteIssue(
  db: D1Database,
  member: TeamMember,
  rawBody: string,
  now: Date,
): Promise<{ readonly status: "saved"; readonly entry: SiteIssueRow }> {
  const entry = parseSiteIssueEntry(rawBody, now);
  const targetSite = assertWriteSite(member, entry.siteName);
  const meta = await resolveIssueMeta(db, member, entry, now);
  const entryId = newEntryId("SI", now);
  const nowUtc = now.toISOString();
  try {
    await db
      .prepare(siteIssuesInsertSql)
      .bind(
        entryId, meta.issueKey, targetSite, entry.issue, entry.timeline, entry.responsibility,
        meta.openedOn, entry.criticality, entry.impact, entry.currentStatus, entry.ceoName, entry.gmPlanning,
        entry.resolved, entry.supersedes, member.email, nowUtc, meta.photoKey, meta.clientHold,
        meta.attachmentName, meta.attachmentMime, meta.startDateUnset, entry.actionRequired,
      )
      .run();
  } catch (err) {
    if (err instanceof Error && err.message.includes("UNIQUE constraint failed")) {
      throw new HttpError(409, "not_current", "another edit of this entry was saved first; reload it");
    }
    throw err;
  }
  await recordIssueAudit({ db, actorEmail: member.email, targetSite, entryId, issueKey: meta.issueKey, openedOn: meta.startDateUnset === 1 ? "" : meta.openedOn, photoKey: meta.photoKey, clientHold: meta.clientHold, prev: meta.prev, entry, nowUtc });
  await db.prepare(siteIssueApprovalInvalidateSql).bind(targetSite, istToday(now)).run();
  return { status: "saved", entry: buildSavedIssueRow(entryId, targetSite, entry, meta, member.email, nowUtc, now) };
}

export async function toggleIssueHold(
  db: D1Database,
  member: TeamMember,
  rawBody: string,
  now: Date,
): Promise<{ readonly status: "saved"; readonly entry: SiteIssueRow }> {
  if (member.role !== "admin") throw new HttpError(403, "forbidden", "admin role required to hold or release client issues");
  const { targetId, hold } = parseHoldRequest(rawBody);
  const prev = await db.prepare(siteIssuesTargetSql).bind(targetId).first<TargetIssueRow>();
  if (prev === null) throw new HttpError(404, "entry_not_found");
  if (prev.replaced_by !== null || prev.deleted === 1) {
    throw new HttpError(409, "not_current", "the issue was already updated or deleted; reload and try again");
  }
  const entryId = newEntryId("SI", now);
  const nowUtc = now.toISOString();
  const unset = prev.start_date_unset === 1;
  const actionReq = prev.action_required ?? "";
  await db.batch([
    db.prepare(siteIssuesInsertSql).bind(entryId, prev.issue_key, prev.site_name, prev.issue, prev.timeline, prev.responsibility, prev.opened_on, prev.criticality, prev.impact, prev.current_status, prev.ceo_name, prev.gm_planning, prev.resolved, prev.entry_id, member.email, nowUtc, prev.photo_key, hold, prev.attachment_name, prev.attachment_mime, unset ? 1 : 0, actionReq),
    db.prepare(auditLogInsertSql).bind(nowUtc, member.email, hold === 1 ? "issue_held" : "issue_released", `${prev.site_name}/${entryId}`, JSON.stringify({ issue_key: prev.issue_key, issue: prev.issue, client_hold: hold })),
    db.prepare(siteIssueApprovalInvalidateSql).bind(prev.site_name, istToday(now)),
  ]);
  const openedOn = unset ? "" : prev.opened_on;
  return {
    status: "saved",
    entry: {
      entry_id: entryId,
      issue_key: prev.issue_key,
      site_name: prev.site_name,
      issue: prev.issue,
      timeline: unset ? null : prev.timeline,
      responsibility: prev.responsibility,
      opened_on: openedOn,
      criticality: prev.criticality,
      impact: prev.impact,
      current_status: prev.current_status,
      action_required: actionReq,
      ceo_name: prev.ceo_name,
      gm_planning: prev.gm_planning,
      resolved: prev.resolved,
      supersedes: prev.entry_id,
      entered_by: member.email,
      entered_utc: nowUtc,
      photo_key: prev.photo_key,
      client_hold: hold,
      attachment_name: prev.attachment_name,
      attachment_mime: prev.attachment_mime,
      aging_days: unset ? 0 : agingDays(openedOn, istToday(now)),
    },
  };
}
