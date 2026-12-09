// Live site update compliance, incomplete-field checks, held count, 14d+ aging, and >=3d staleness roll-ups.
import { daysBetween, istToday } from "./dates";
import { listSiteIssues, type SiteIssueRow } from "./site-issues";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import memberSitesAllSql from "./sql/member_sites_all.sql";
import siteCheckinUpsertSql from "./sql/site_checkin_upsert.sql";
import siteCheckinsByDateSql from "./sql/site_checkins_by_date.sql";
import { fetchAllChannels } from "./whatsapp-routes";

export const STALE_DAYS = 3;
export const ESCALATION_AGING_DAYS = 14;

export interface SiteComplianceItem {
  readonly site_name: string;
  readonly open_count: number;
  readonly high_count: number;
  readonly aged_14_count: number;
  readonly stale_count: number;
  readonly incomplete_count: number;
  readonly held_count: number;
  readonly ready_count: number;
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
  readonly total_incomplete: number;
  readonly total_held: number;
  readonly total_ready: number;
  readonly sites: readonly SiteComplianceItem[];
}

export function isIncompleteRow(row: SiteIssueRow): boolean {
  return (
    row.criticality.trim() === "" ||
    row.responsibility.trim() === "" ||
    row.current_status.trim() === "" ||
    row.impact.trim() === ""
  );
}

function isStaleRow(row: SiteIssueRow, asOn: string): boolean {
  const updatedIst = istToday(new Date(row.entered_utc));
  const diff = daysBetween(updatedIst, asOn);
  return diff !== null && diff >= STALE_DAYS;
}

function updatedTodayRow(row: SiteIssueRow, asOn: string): boolean {
  return istToday(new Date(row.entered_utc)) === asOn;
}

function ensureSiteBucket(
  map: Map<string, { name: string; rows: SiteIssueRow[]; emails: Set<string> }>,
  siteName: string,
): { name: string; rows: SiteIssueRow[]; emails: Set<string> } {
  const clean = siteName.trim();
  const key = clean.toLowerCase();
  const existing = map.get(key);
  if (existing !== undefined) return existing;
  const fresh = { name: clean, rows: [] as SiteIssueRow[], emails: new Set<string>() };
  map.set(key, fresh);
  return fresh;
}

function buildComplianceItem(
  siteName: string,
  rows: readonly SiteIssueRow[],
  emails: readonly string[],
  asOn: string,
  checkinUtc: string,
): SiteComplianceItem {
  let highCount = 0;
  let aged14 = 0;
  let staleCount = 0;
  let incompleteCount = 0;
  let heldCount = 0;
  let updatedToday = checkinUtc !== "";
  let lastUtc = checkinUtc;
  for (const r of rows) {
    if (r.criticality === "High") highCount += 1;
    if (r.aging_days >= ESCALATION_AGING_DAYS) aged14 += 1;
    if (isStaleRow(r, asOn)) staleCount += 1;
    if (isIncompleteRow(r)) incompleteCount += 1;
    if (r.client_hold === 1) heldCount += 1;
    if (updatedTodayRow(r, asOn)) updatedToday = true;
    if (r.entered_utc > lastUtc) lastUtc = r.entered_utc;
  }
  return {
    site_name: siteName,
    open_count: rows.length,
    high_count: highCount,
    aged_14_count: aged14,
    stale_count: staleCount,
    incomplete_count: incompleteCount,
    held_count: heldCount,
    ready_count: rows.length - heldCount,
    updated_today: updatedToday,
    last_updated_utc: lastUtc,
    site_team_emails: emails,
  };
}

function summarizeCompliance(asOn: string, sites: readonly SiteComplianceItem[]): SiteComplianceSummary {
  let updatedTodayCount = 0;
  let totalOpen = 0;
  let totalHigh = 0;
  let totalAged14 = 0;
  let totalStale = 0;
  let totalIncomplete = 0;
  let totalHeld = 0;
  let totalReady = 0;
  for (const s of sites) {
    if (s.updated_today) updatedTodayCount += 1;
    totalOpen += s.open_count;
    totalHigh += s.high_count;
    totalAged14 += s.aged_14_count;
    totalStale += s.stale_count;
    totalIncomplete += s.incomplete_count;
    totalHeld += s.held_count;
    totalReady += s.ready_count;
  }
  return {
    as_on: asOn,
    total_sites: sites.length,
    updated_today_count: updatedTodayCount,
    pending_today_count: sites.filter((s) => !s.updated_today).length,
    total_open: totalOpen,
    total_high: totalHigh,
    total_aged_14: totalAged14,
    total_stale: totalStale,
    total_incomplete: totalIncomplete,
    total_held: totalHeld,
    total_ready: totalReady,
    sites,
  };
}

export async function recordSiteNoIssuesCheckin(
  db: D1Database,
  siteName: string,
  actorEmail: string,
  now: Date,
): Promise<void> {
  const cleanSite = siteName.trim();
  if (cleanSite === "") return;
  const asOn = istToday(now);
  const nowUtc = now.toISOString();
  await db.batch([
    db.prepare(siteCheckinUpsertSql).bind(cleanSite, asOn, actorEmail, nowUtc),
    db.prepare(auditLogInsertSql).bind(nowUtc, actorEmail, "site_checkin_no_issues", `${cleanSite}/${asOn}`, JSON.stringify({ site_name: cleanSite, as_on: asOn })),
  ]);
}

export async function computeSiteCompliance(db: D1Database, now: Date): Promise<SiteComplianceSummary> {
  const asOn = istToday(now);
  const [issuesRes, memberSitesRes, channels, checkinsRes] = await Promise.all([
    listSiteIssues(db, null, false, now),
    db.prepare(memberSitesAllSql).bind("", 500).all<{ email: string; site_name: string }>(),
    fetchAllChannels(db),
    db.prepare(siteCheckinsByDateSql).bind(asOn).all<{ site_name: string; checked_by: string; checked_utc: string }>(),
  ]);
  const checkinBySite = new Map<string, string>();
  for (const c of checkinsRes.results) {
    checkinBySite.set(c.site_name.trim().toLowerCase(), c.checked_utc);
  }
  const buckets = new Map<string, { name: string; rows: SiteIssueRow[]; emails: Set<string> }>();
  for (const ch of channels) {
    for (const s of ch.allowed_sites) ensureSiteBucket(buckets, s);
  }
  for (const ms of memberSitesRes.results) {
    ensureSiteBucket(buckets, ms.site_name).emails.add(ms.email.toLowerCase());
  }
  for (const r of issuesRes.rows) {
    ensureSiteBucket(buckets, r.site_name).rows.push(r);
  }

  const sites: SiteComplianceItem[] = [...buckets.values()]
    .map((b) => buildComplianceItem(b.name, b.rows, [...b.emails].sort(), asOn, checkinBySite.get(b.name.trim().toLowerCase()) ?? ""))
    .sort((a, b) => Number(a.updated_today) - Number(b.updated_today) || b.high_count - a.high_count || a.site_name.localeCompare(b.site_name));

  return summarizeCompliance(asOn, sites);
}
