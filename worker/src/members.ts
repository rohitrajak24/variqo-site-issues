// Admin team-member directory endpoints backed by D1 team_members + audit_log.
import type { MemberRole, TeamMember } from "./auth";
import { HttpError } from "./http";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import membersByActiveSql from "./sql/members_by_active.sql";
import memberUpsertSql from "./sql/member_upsert.sql";

const VALID_ROLES = new Set<string>(["admin", "editor", "viewer"]);
const MEMBERS_LIMIT = 200;

export interface MemberRow {
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly active: number;
}

function assertAdmin(actor: TeamMember): void {
  if (actor.role !== "admin") {
    throw new HttpError(403, "forbidden", "admin role required");
  }
}

export async function listActiveMembers(db: D1Database, actor: TeamMember): Promise<{ readonly rows: MemberRow[] }> {
  assertAdmin(actor);
  const res = await db.prepare(membersByActiveSql).bind(1, MEMBERS_LIMIT).all<MemberRow>();
  return { rows: res.results };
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
  const rawActive = body["active"];
  if (typeof rawEmail !== "string" || !rawEmail.includes("@") || rawEmail.trim().length > 120) {
    throw new HttpError(400, "bad_entry", "Valid email is required");
  }
  if (typeof rawName !== "string" || rawName.trim() === "" || rawName.trim().length > 120) {
    throw new HttpError(400, "bad_entry", "Name is required");
  }
  if (typeof rawRole !== "string" || !VALID_ROLES.has(rawRole)) {
    throw new HttpError(400, "bad_entry", "role must be admin, editor, or viewer");
  }
  const active = rawActive === 0 || rawActive === false ? 0 : 1;
  const email = rawEmail.trim().toLowerCase();
  const name = rawName.trim();
  const role = rawRole as MemberRole;
  const nowUtc = now.toISOString();

  await db.prepare(memberUpsertSql).bind(email, name, role, active, nowUtc).run();
  await db
    .prepare(auditLogInsertSql)
    .bind(nowUtc, actor.email, "member_saved", email, JSON.stringify({ role, active }))
    .run();

  return { status: "saved", member: { email, name, role, active } };
}
