// Validation, append-only versioning (`supersedes`), holdback toggle, aging math, and D1 queries for site issues.
import { daysBetween, isRealDate, istToday } from "./dates";
import { HttpError } from "./http";
import type { TeamMember } from "./auth";
import {
  buildIssueAuditDetail,
  resolveIssueAuditAction,
  snapshotFromFields,
  type SiteIssueSnapshot,
} from "./site-issues-audit";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import photoByKeySql from "./sql/photo_by_key.sql";
import siteIssuesByActorPageSql from "./sql/site_issues_by_actor_page.sql";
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
  "client_hold",
  "attachment_name",
  "attachment_mime",
]);
const PHOTO_KEY_RE = /^[A-Za-z0-9_-]{4,64}$/;
const VALID_CRIT = new Set(["", "High", "Medium", "Low"]);
const CRIT_ORDER: Readonly<Record<string, number>> = { High: 0, Medium: 1, Low: 2, "": 3 };
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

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
  readonly clientHold: 0 | 1 | null;
  readonly attachmentName: string;
  readonly attachmentMime: string;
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
  readonly ceo_name: string;
  readonly gm_planning: string;
  readonly resolved: 0 | 1;
  readonly photo_key: string;
  readonly client_hold: 0 | 1;
  readonly attachment_name: string;
  readonly attachment_mime: string;
  readonly deleted: number;
  readonly replaced_by: string | null;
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
    throw bad("photo_key must be a valid attachment token or empty");
  }
  return { key: raw.trim(), explicit: true };
}

function parseBoolFlag(raw: unknown, fieldName: string): 0 | 1 | null {
  if (raw === undefined || raw === null) return null;
  if (raw === false || raw === 0) return 0;
  if (raw === true || raw === 1) return 1;
  throw bad(`${fieldName} must be boolean or 0/1`);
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
  const resolved = parseBoolFlag(body["resolved"], "resolved") ?? 0;
  const clientHold = parseBoolFlag(body["client_hold"], "client_hold");
  const timeline = optionalDate(body, "timeline");
  const openedExplicit = optionalDate(body, "opened_on");
  const photo = optionalPhotoKey(body);
  return {
    siteName: requiredOneLine(body, "site_name", SHORT_TEXT_MAX),
    issue: requiredOneLine(body, "issue", LONG_TEXT_MAX),
    timeline,
    responsibility: optionalPlainText(body, "responsibility", SHORT_TEXT_MAX),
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
    clientHold,
    attachmentName: optionalPlainText(body, "attachment_name", SHORT_TEXT_MAX),
    attachmentMime: optionalPlainText(body, "attachment_mime", SHORT_TEXT_MAX),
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
    if (ca !== cb) return ca - cb;
    if (b.aging_days !== a.aging_days) return b.aging_days - a.aging_days;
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

function normalizeRow(row: Omit<SiteIssueRow, "aging_days">, asOn: string): SiteIssueRow {
  return {
    ...row,
    client_hold: row.client_hold === 1 ? 1 : 0,
    attachment_name: row.attachment_name ?? "",
    attachment_mime: row.attachment_mime ?? "",
    aging_days: agingDays(row.opened_on, asOn),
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
    const result = await stmt.all<Omit<SiteIssueRow, "aging_days">>();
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
    const res = await db.prepare(siteIssuesByActorPageSql).bind(actorEmail, flag, "", SITE_ISSUE_MAX_ROWS).all<Omit<SiteIssueRow, "aging_days">>();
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
  return { as_on: asOn, site_filter: canonicalFilter, allowed_sites: visibleSites, rows: sortSiteIssues([...byId.values()]) };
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
  return {
    issueKey: prev.issue_key,
    openedOn: entry.openedOnExplicit ? entry.openedOn : prev.opened_on,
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
  return { issueKey: newEntryId("IK", now), openedOn: entry.openedOn, photoKey: entry.photoKey, clientHold: hold, attachmentName: att.name, attachmentMime: att.mime, prev: null };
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
  meta: { readonly issueKey: string; readonly openedOn: string; readonly photoKey: string; readonly clientHold: 0 | 1; readonly attachmentName: string; readonly attachmentMime: string },
  actorEmail: string,
  nowUtc: string,
  now: Date,
): SiteIssueRow {
  return {
    entry_id: entryId,
    issue_key: meta.issueKey,
    site_name: targetSite,
    issue: entry.issue,
    timeline: entry.timeline,
    responsibility: entry.responsibility,
    opened_on: meta.openedOn,
    criticality: entry.criticality,
    impact: entry.impact,
    current_status: entry.currentStatus,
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
    aging_days: agingDays(meta.openedOn, istToday(now)),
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
        meta.attachmentName, meta.attachmentMime,
      )
      .run();
  } catch (err) {
    if (err instanceof Error && err.message.includes("UNIQUE constraint failed")) {
      throw new HttpError(409, "not_current", "another edit of this entry was saved first; reload it");
    }
    throw err;
  }
  await recordIssueAudit({ db, actorEmail: member.email, targetSite, entryId, issueKey: meta.issueKey, openedOn: meta.openedOn, photoKey: meta.photoKey, clientHold: meta.clientHold, prev: meta.prev, entry, nowUtc });
  return { status: "saved", entry: buildSavedIssueRow(entryId, targetSite, entry, meta, member.email, nowUtc, now) };
}

function parseHoldRequest(rawBody: string): { readonly targetId: string; readonly hold: 0 | 1 } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw bad("Invalid JSON payload");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw bad("Body must be a JSON object");
  }
  const body = parsed as Record<string, unknown>;
  const targetId = optionalId(body, "entry_id");
  const hold = parseBoolFlag(body["client_hold"], "client_hold");
  if (targetId === null || hold === null) {
    throw bad("entry_id and client_hold (0 or 1) are required");
  }
  return { targetId, hold };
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
  await db.batch([
    db.prepare(siteIssuesInsertSql).bind(entryId, prev.issue_key, prev.site_name, prev.issue, prev.timeline, prev.responsibility, prev.opened_on, prev.criticality, prev.impact, prev.current_status, prev.ceo_name, prev.gm_planning, prev.resolved, prev.entry_id, member.email, nowUtc, prev.photo_key, hold, prev.attachment_name, prev.attachment_mime),
    db.prepare(auditLogInsertSql).bind(nowUtc, member.email, hold === 1 ? "issue_held" : "issue_released", `${prev.site_name}/${entryId}`, JSON.stringify({ issue_key: prev.issue_key, issue: prev.issue, client_hold: hold })),
  ]);
  return {
    status: "saved",
    entry: {
      ...prev,
      entry_id: entryId,
      supersedes: prev.entry_id,
      entered_by: member.email,
      entered_utc: nowUtc,
      client_hold: hold,
      aging_days: agingDays(prev.opened_on, istToday(now)),
    },
  };
}
