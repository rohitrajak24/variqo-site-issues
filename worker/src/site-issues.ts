// Validation, append-only versioning (`supersedes`), aging math, and D1 queries for site issues.
import { daysBetween, isRealDate, istToday } from "./dates";
import { HttpError } from "./http";
import type { TeamMember } from "./auth";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import siteIssuesBySitePageSql from "./sql/site_issues_by_site_page.sql";
import siteIssuesCurrentPageSql from "./sql/site_issues_current_page.sql";
import siteIssuesInsertSql from "./sql/site_issues_insert.sql";
import siteIssuesTargetSql from "./sql/site_issues_target.sql";

export const SITE_ISSUE_MAX_ROWS = 500;
export const DEFAULT_GM_PLANNING = "Mr. Rakesh More";
const SHORT_TEXT_MAX = 120;
const LONG_TEXT_MAX = 400;
const ALLOWED_FIELDS = new Set([
  "site_name",
  "issue",
  "timeline",
  "responsibility",
  "opened_on",
  "criticality",
  "impact",
  "current_status",
  "ceo_name",
  "gm_planning",
  "resolved",
  "supersedes",
  "photo_key",
]);
const PHOTO_KEY_RE = /^[A-Za-z0-9_-]{4,64}$/;
const VALID_CRIT = new Set(["", "High", "Medium", "Low"]);
const CRIT_ORDER: Readonly<Record<string, number>> = { High: 0, Medium: 1, Low: 2, "": 3 };
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

export const SITE_ISSUE_SQL = {
  currentPage: siteIssuesCurrentPageSql,
  bySitePage: siteIssuesBySitePageSql,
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
  readonly ceo_name: string;
  readonly gm_planning: string;
  readonly resolved: 0 | 1;
  readonly supersedes: string | null;
  readonly entered_by: string;
  readonly entered_utc: string;
  readonly photo_key: string;
  readonly aging_days: number;
}

export interface SiteIssueEntryInput {
  readonly siteName: string;
  readonly issue: string;
  readonly timeline: string | null;
  readonly responsibility: string;
  readonly openedOn: string;
  readonly openedOnExplicit: boolean;
  readonly criticality: "" | "High" | "Medium" | "Low";
  readonly impact: string;
  readonly currentStatus: string;
  readonly ceoName: string;
  readonly gmPlanning: string;
  readonly resolved: 0 | 1;
  readonly supersedes: string | null;
  readonly photoKey: string;
  readonly photoKeyExplicit: boolean;
}

function bad(detail: string): HttpError {
  return new HttpError(400, "bad_entry", detail);
}

function requiredOneLine(body: Record<string, unknown>, name: string, max: number): string {
  const raw = body[name];
  if (typeof raw !== "string" || raw.trim() === "") {
    throw bad(`${name} is required`);
  }
  const text = raw.trim();
  if (text.length > max) {
    throw bad(`${name} exceeds ${max} characters`);
  }
  if (CONTROL.test(text)) {
    throw bad(`${name} must be single-line plain text`);
  }
  return text;
}

function optionalPlainText(body: Record<string, unknown>, name: string, max: number): string {
  const raw = body[name];
  if (raw === undefined || raw === null) {
    return "";
  }
  if (typeof raw !== "string") {
    throw bad(`${name} must be a string`);
  }
  const text = raw.trim();
  if (text.length > max) {
    throw bad(`${name} exceeds ${max} characters`);
  }
  if (CONTROL.test(text)) {
    throw bad(`${name} must be single-line plain text`);
  }
  return text;
}

function optionalDate(body: Record<string, unknown>, name: string): string | null {
  const raw = body[name];
  if (raw === undefined || raw === null || raw === "") {
    return null;
  }
  if (typeof raw !== "string" || !isRealDate(raw.trim())) {
    throw bad(`${name} must be YYYY-MM-DD`);
  }
  return raw.trim();
}

function optionalId(body: Record<string, unknown>, name: string): string | null {
  const raw = body[name];
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "string" || raw.trim() === "" || raw.length > SHORT_TEXT_MAX) {
    throw bad(`${name} must be a valid entry_id or omitted`);
  }
  return raw.trim();
}

function optionalPhotoKey(body: Record<string, unknown>): { readonly key: string; readonly explicit: boolean } {
  if (!Object.hasOwn(body, "photo_key") || body["photo_key"] === undefined) {
    return { key: "", explicit: false };
  }
  const raw = body["photo_key"];
  if (raw === null || raw === "") {
    return { key: "", explicit: true };
  }
  if (typeof raw !== "string" || !PHOTO_KEY_RE.test(raw.trim())) {
    throw bad("photo_key must be a valid photo token or empty");
  }
  return { key: raw.trim(), explicit: true };
}

export function parseSiteIssueEntry(textBody: string, now: Date): SiteIssueEntryInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(textBody);
  } catch {
    throw bad("body is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw bad("body must be a JSON object");
  }
  const body = parsed as Record<string, unknown>;
  if (Object.keys(body).some((k) => !ALLOWED_FIELDS.has(k))) {
    throw bad("body contains an undeclared field");
  }
  const crit = optionalPlainText(body, "criticality", 16);
  if (!VALID_CRIT.has(crit)) {
    throw bad("criticality must be High, Medium, Low, or blank");
  }
  const rawRes = body["resolved"];
  const resolved: 0 | 1 = rawRes === undefined || rawRes === false || rawRes === 0 ? 0 : rawRes === true || rawRes === 1 ? 1 : (() => { throw bad("resolved must be boolean or 0/1"); })();
  const timeline = optionalDate(body, "timeline");
  const openedExplicit = optionalDate(body, "opened_on");
  const photo = optionalPhotoKey(body);
  return {
    siteName: requiredOneLine(body, "site_name", SHORT_TEXT_MAX),
    issue: requiredOneLine(body, "issue", LONG_TEXT_MAX),
    timeline,
    responsibility: optionalPlainText(body, "responsibility", SHORT_TEXT_MAX),
    // Timeline = date the issue started; aging is counted from it when opened_on is not sent explicitly.
    openedOn: openedExplicit ?? timeline ?? istToday(now),
    openedOnExplicit: openedExplicit !== null,
    criticality: crit as "" | "High" | "Medium" | "Low",
    impact: optionalPlainText(body, "impact", LONG_TEXT_MAX),
    currentStatus: optionalPlainText(body, "current_status", LONG_TEXT_MAX),
    ceoName: optionalPlainText(body, "ceo_name", SHORT_TEXT_MAX),
    gmPlanning: optionalPlainText(body, "gm_planning", SHORT_TEXT_MAX) || DEFAULT_GM_PLANNING,
    resolved,
    supersedes: optionalId(body, "supersedes"),
    photoKey: photo.key,
    photoKeyExplicit: photo.explicit,
  };
}

export function agingDays(openedOn: string, asOnIso: string): number {
  const diff = daysBetween(openedOn, asOnIso);
  return diff === null || diff < 0 ? 0 : diff;
}

export function sortSiteIssues<T extends { readonly criticality: string; readonly aging_days: number; readonly entry_id: string }>(
  rows: readonly T[],
): T[] {
  return [...rows].sort((a, b) => {
    const ca = CRIT_ORDER[a.criticality] ?? 3;
    const cb = CRIT_ORDER[b.criticality] ?? 3;
    if (ca !== cb) {
      return ca - cb;
    }
    if (b.aging_days !== a.aging_days) {
      return b.aging_days - a.aging_days;
    }
    return a.entry_id.localeCompare(b.entry_id);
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
    const result = await stmt.all<Omit<SiteIssueRow, "aging_days">>();
    if (result.results.length > SITE_ISSUE_MAX_ROWS) {
      throw new HttpError(500, "too_many_rows", "site_issue_updates exceeds page limit");
    }
    for (const row of result.results) {
      collected.push({ ...row, aging_days: agingDays(row.opened_on, asOn) });
    }
  }
  return { as_on: asOn, site_filter: siteFilter, rows: sortSiteIssues(collected) };
}

export async function listSiteIssuesForMember(
  db: D1Database,
  member: TeamMember,
  siteFilter: string | null,
  includeResolved: boolean,
  now: Date,
): Promise<{
  readonly as_on: string;
  readonly site_filter: string | null;
  readonly allowed_sites: readonly string[] | null;
  readonly rows: SiteIssueRow[];
}> {
  const asOn = istToday(now);
  if (member.role === "admin") {
    const res = await listSiteIssues(db, siteFilter, includeResolved, now);
    return { ...res, allowed_sites: null };
  }
  let targetSites: readonly string[];
  let canonicalFilter: string | null = null;
  if (siteFilter !== null) {
    const matched = findAssignedSite(member.allowedSites, siteFilter);
    if (matched === null) {
      throw new HttpError(403, "forbidden", `You are only authorized for your assigned site(s), not '${siteFilter}'`);
    }
    targetSites = [matched];
    canonicalFilter = matched;
  } else {
    targetSites = member.allowedSites;
  }
  if (targetSites.length === 0) {
    return { as_on: asOn, site_filter: canonicalFilter, allowed_sites: [], rows: [] };
  }
  const merged: SiteIssueRow[] = [];
  for (const site of targetSites) {
    const part = await listSiteIssues(db, site, includeResolved, now);
    merged.push(...part.rows);
  }
  return { as_on: asOn, site_filter: canonicalFilter, allowed_sites: member.allowedSites, rows: sortSiteIssues(merged) };
}

async function resolveIssueMeta(
  db: D1Database,
  member: TeamMember,
  entry: SiteIssueEntryInput,
  now: Date,
): Promise<{ readonly issueKey: string; readonly openedOn: string; readonly photoKey: string }> {
  if (entry.supersedes === null) {
    return { issueKey: newEntryId("IK", now), openedOn: entry.openedOn, photoKey: entry.photoKey };
  }
  const prev = await db
    .prepare(siteIssuesTargetSql)
    .bind(entry.supersedes)
    .first<{ entry_id: string; issue_key: string; site_name: string; opened_on: string; photo_key: string; replaced_by: string | null }>();
  if (prev === null) {
    throw new HttpError(404, "entry_not_found");
  }
  if (member.role !== "admin" && findAssignedSite(member.allowedSites, prev.site_name) === null) {
    throw new HttpError(403, "forbidden", "Cannot update or resolve another site's issue");
  }
  if (prev.replaced_by !== null) {
    throw new HttpError(409, "not_current", "the issue was already updated; reload and try again");
  }
  return {
    issueKey: prev.issue_key,
    openedOn: entry.openedOnExplicit ? entry.openedOn : prev.opened_on,
    photoKey: entry.photoKeyExplicit ? entry.photoKey : prev.photo_key,
  };
}

function assertWriteSite(member: TeamMember, siteName: string): string {
  if (member.role !== "admin" && member.role !== "editor") {
    throw new HttpError(403, "forbidden", "editor or admin role required to submit site issues");
  }
  if (member.role === "admin") {
    return siteName;
  }
  const matched = findAssignedSite(member.allowedSites, siteName);
  return matched ?? siteName;
}

async function recordIssueAudit(
  db: D1Database,
  actorEmail: string,
  targetSite: string,
  entryId: string,
  issueKey: string,
  entry: SiteIssueEntryInput,
  nowUtc: string,
): Promise<void> {
  const auditAction = entry.resolved === 1 ? "issue_resolved" : entry.supersedes !== null ? "issue_updated" : "issue_created";
  const auditDetail = JSON.stringify({
    site_name: targetSite,
    issue_key: issueKey,
    issue: entry.issue,
    criticality: entry.criticality,
    current_status: entry.currentStatus,
    responsibility: entry.responsibility,
    timeline: entry.timeline,
    supersedes: entry.supersedes,
    resolved: entry.resolved,
  });
  await db
    .prepare(auditLogInsertSql)
    .bind(nowUtc, actorEmail, auditAction, `${targetSite}/${entryId}`, auditDetail)
    .run();
}

export async function saveSiteIssue(
  db: D1Database,
  member: TeamMember,
  rawBody: string,
  now: Date,
): Promise<{ readonly status: "saved"; readonly entry: SiteIssueRow }> {
  const entry = parseSiteIssueEntry(rawBody, now);
  const targetSite = assertWriteSite(member, entry.siteName);
  const { issueKey, openedOn, photoKey } = await resolveIssueMeta(db, member, entry, now);
  const entryId = newEntryId("SI", now);
  const nowUtc = now.toISOString();
  try {
    await db
      .prepare(siteIssuesInsertSql)
      .bind(
        entryId,
        issueKey,
        targetSite,
        entry.issue,
        entry.timeline,
        entry.responsibility,
        openedOn,
        entry.criticality,
        entry.impact,
        entry.currentStatus,
        entry.ceoName,
        entry.gmPlanning,
        entry.resolved,
        entry.supersedes,
        member.email,
        nowUtc,
        photoKey,
      )
      .run();
  } catch (err) {
    if (err instanceof Error && err.message.includes("UNIQUE constraint failed")) {
      throw new HttpError(409, "not_current", "another edit of this entry was saved first; reload it");
    }
    throw err;
  }

  await recordIssueAudit(db, member.email, targetSite, entryId, issueKey, entry, nowUtc);

  return {
    status: "saved",
    entry: {
      entry_id: entryId,
      issue_key: issueKey,
      site_name: targetSite,
      issue: entry.issue,
      timeline: entry.timeline,
      responsibility: entry.responsibility,
      opened_on: openedOn,
      criticality: entry.criticality,
      impact: entry.impact,
      current_status: entry.currentStatus,
      ceo_name: entry.ceoName,
      gm_planning: entry.gmPlanning,
      resolved: entry.resolved,
      supersedes: entry.supersedes,
      entered_by: member.email,
      entered_utc: nowUtc,
      photo_key: photoKey,
      aging_days: agingDays(openedOn, istToday(now)),
    },
  };
}
