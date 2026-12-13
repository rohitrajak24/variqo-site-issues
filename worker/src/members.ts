// Admin team-member & per-site assignment directory backed by D1 + audit_log.
import { hasAllSiteReadScope, type MemberRole, type TeamMember } from "./auth";
import { HttpError } from "./http";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import auditLogRecentSql from "./sql/audit_log_recent.sql";
import memberSiteInsertSql from "./sql/member_site_insert.sql";
import memberSitesByEmailSql from "./sql/member_sites_by_email.sql";
import memberSitesDeleteByEmailSql from "./sql/member_sites_delete_by_email.sql";
import membersByActiveSql from "./sql/members_by_active.sql";
import memberUpsertSql from "./sql/member_upsert.sql";

const VALID_ROLES = new Set<string>(["admin", "manager", "editor", "viewer"]);
const E164_PHONE_RE = /^\+[1-9]\d{7,14}$/;
const MEMBERS_LIMIT = 200;
const AUDIT_LIMIT = 200;

export interface AuditLogRow {
  readonly audit_id: number;
  readonly occurred_at: string;
  readonly actor: string;
  readonly action: string;
  readonly entry_id: string;
  readonly detail: string;
}

export interface MemberRow {
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly active: number;
  readonly whatsapp_phone: string;
  readonly allowed_sites: readonly string[];
}

function assertAdmin(actor: TeamMember): void {
  if (actor.role !== "admin") {
    throw new HttpError(403, "forbidden", "admin role required");
  }
}

function assertAdminOrManager(actor: TeamMember): void {
  if (!hasAllSiteReadScope(actor.role)) {
    throw new HttpError(403, "forbidden", "admin or manager role required");
  }
}

function parseSites(raw: unknown): readonly string[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new HttpError(400, "bad_entry", "allowed_sites must be an array of site names");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new HttpError(400, "bad_entry", "Each assigned site must be a string");
    }
    const clean = item.trim();
    if (clean === "" || clean.length > 120) {
      continue;
    }
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function parseOptionalPhone(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") {
    return "";
  }
  if (typeof raw !== "string") {
    throw new HttpError(400, "bad_entry", "whatsapp_phone must be a string");
  }
  const clean = raw.trim().replaceAll(/[\s()-]+/g, "");
  if (clean === "") {
    return "";
  }
  if (!E164_PHONE_RE.test(clean)) {
    throw new HttpError(400, "bad_entry", "whatsapp_phone must be in E.164 format (e.g. +9198...)");
  }
  return clean;
}

export async function listActiveMemberContacts(db: D1Database): Promise<MemberRow[]> {
  const res = await db.prepare(membersByActiveSql).bind(1, MEMBERS_LIMIT).all<Omit<MemberRow, "allowed_sites">>();
  if (res.results.length === 0) {
    return [];
  }
  const siteQueries = await db.batch(res.results.map((m) => db.prepare(memberSitesByEmailSql).bind(m.email)));
  return res.results.map((m, idx) => {
    const sites = ((siteQueries[idx]?.results ?? []) as Array<{ site_name: string }>).map((s) => s.site_name);
    return { ...m, whatsapp_phone: m.whatsapp_phone ?? "", allowed_sites: sites };
  });
}

export async function listActiveMembers(db: D1Database, actor: TeamMember): Promise<{ readonly rows: MemberRow[] }> {
  assertAdminOrManager(actor);
  return { rows: await listActiveMemberContacts(db) };
}

export async function saveMember(
  db: D1Database,
  actor: TeamMember,
  rawBody: string,
  now: Date,
): Promise<{ readonly status: "saved"; readonly member: MemberRow }> {
  assertAdmin(actor);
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
  const rawEmail = body["email"];
  const rawName = body["name"];
  const rawRole = body["role"];
  if (typeof rawEmail !== "string" || !rawEmail.includes("@") || rawEmail.trim().length > 120) {
    throw new HttpError(400, "bad_entry", "Valid email is required");
  }
  if (typeof rawName !== "string" || rawName.trim() === "" || rawName.trim().length > 120) {
    throw new HttpError(400, "bad_entry", "Name is required");
  }
  if (typeof rawRole !== "string" || !VALID_ROLES.has(rawRole)) {
    throw new HttpError(400, "bad_entry", "role must be admin, manager, editor, or viewer");
  }
  const active = body["active"] === 0 || body["active"] === false ? 0 : 1;
  const email = rawEmail.trim().toLowerCase();
  const name = rawName.trim();
  const role = rawRole as MemberRole;
  const whatsappPhone = parseOptionalPhone(body["whatsapp_phone"]);
  const allowedSites = parseSites(body["allowed_sites"]);
  const nowUtc = now.toISOString();

  const stmts = [
    db.prepare(memberUpsertSql).bind(email, name, role, active, whatsappPhone, nowUtc),
    db.prepare(memberSitesDeleteByEmailSql).bind(email),
    ...allowedSites.map((s) => db.prepare(memberSiteInsertSql).bind(email, s, nowUtc)),
    db
      .prepare(auditLogInsertSql)
      .bind(nowUtc, actor.email, "member_saved", email, JSON.stringify({ role, active, whatsapp_phone: whatsappPhone, allowed_sites: allowedSites })),
  ];
  await db.batch(stmts);
  return { status: "saved", member: { email, name, role, active, whatsapp_phone: whatsappPhone, allowed_sites: allowedSites } };
}

export async function listAuditLogs(db: D1Database, actor: TeamMember): Promise<{ readonly rows: AuditLogRow[] }> {
  assertAdminOrManager(actor);
  const res = await db.prepare(auditLogRecentSql).bind(0, AUDIT_LIMIT).all<AuditLogRow>();
  return { rows: res.results };
}
