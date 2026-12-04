// Cloudflare Access JWT authentication & timing-safe Runner authentication.
import { HttpError } from "./http";
import memberByEmailSql from "./sql/member_by_email.sql";

export type MemberRole = "admin" | "editor" | "viewer";

export interface TeamMember {
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
}

export type KeyFetcher = (url: string) => Promise<Response>;

export interface WorkerRuntimeSecrets {
  readonly ACCESS_TEAM_DOMAIN?: string;
  readonly ACCESS_AUD?: string;
  readonly RUNNER_TOKEN?: string;
  readonly ACCESS_RUNNER_CLIENT_ID?: string;
  readonly LOCAL_DEV_EMAIL?: string;
}

export type WorkerEnv = Omit<Env, "ACCESS_TEAM_DOMAIN" | "ACCESS_AUD"> & WorkerRuntimeSecrets;

export const RUNNER_TOKEN_HEADER = "x-variqo-runner-token";
const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";
const ACCESS_CLIENT_ID_HEADER = "cf-access-client-id";
const RSA_SHA256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;
const JOSE_ALG = "RS256";
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const KEYS_MAX_AGE_MS = 3_600_000;
const KEYS_MIN_REFETCH_MS = 30_000;

interface CachedKeys {
  readonly keys: ReadonlyMap<string, CryptoKey>;
  readonly fetchedMs: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeBase64Url(part: string): Uint8Array<ArrayBuffer> {
  if (!BASE64URL.test(part)) {
    throw new HttpError(401, "unauthorized", undefined, "malformed_jwt");
  }
  const padded = part.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  try {
    const binary = atob(padded);
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    throw new HttpError(401, "unauthorized", undefined, "malformed_jwt");
  }
}

function parseJsonPart(part: string): Record<string, unknown> {
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(decodeBase64Url(part));
    const parsed: unknown = JSON.parse(decoded);
    if (!isRecord(parsed)) {
      throw new HttpError(401, "unauthorized", undefined, "malformed_jwt");
    }
    return parsed;
  } catch (err) {
    throw err instanceof HttpError ? err : new HttpError(401, "unauthorized", undefined, "malformed_jwt");
  }
}

export class AccessKeyRing {
  private cached: CachedKeys | null = null;
  private inflight: Promise<CachedKeys> | null = null;

  constructor(
    private readonly fetcher: KeyFetcher,
    private readonly teamDomain: string,
  ) {}

  async keyFor(kid: string, nowMs: number): Promise<CryptoKey> {
    const kept = this.cached;
    const fresh = kept !== null && nowMs - kept.fetchedMs < KEYS_MAX_AGE_MS;
    const known = fresh ? kept.keys.get(kid) : undefined;
    if (known !== undefined) {
      return known;
    }
    const mayRefetch = kept === null || !fresh || nowMs - kept.fetchedMs >= KEYS_MIN_REFETCH_MS;
    const set = mayRefetch ? await this.refetch(nowMs) : kept;
    const found = set?.keys.get(kid);
    if (found === undefined) {
      throw new HttpError(401, "unauthorized", undefined, "unknown_key");
    }
    return found;
  }

  private async refetch(nowMs: number): Promise<CachedKeys> {
    this.inflight ??= this.loadKeys().then((keys) => ({ keys, fetchedMs: nowMs }));
    try {
      this.cached = await this.inflight;
      return this.cached;
    } finally {
      this.inflight = null;
    }
  }

  private async loadKeys(): Promise<Map<string, CryptoKey>> {
    const res = await this.fetcher(`${this.teamDomain}/cdn-cgi/access/certs`);
    if (!res.ok) {
      throw new HttpError(401, "unauthorized", undefined, "keys_unavailable");
    }
    const body: unknown = await res.json();
    const rawKeys = isRecord(body) && Array.isArray(body["keys"]) ? body["keys"] : [];
    const out = new Map<string, CryptoKey>();
    for (const item of rawKeys) {
      const imported = await importSigningJwk(item);
      if (imported !== null) {
        out.set(imported.kid, imported.key);
      }
    }
    if (out.size === 0) {
      throw new HttpError(401, "unauthorized", undefined, "keys_unusable");
    }
    return out;
  }
}

async function importSigningJwk(raw: unknown): Promise<{ readonly kid: string; readonly key: CryptoKey } | null> {
  if (!isRecord(raw)) {
    return null;
  }
  const { kty, kid, n, e, alg, use } = raw;
  if (kty !== "RSA" || typeof kid !== "string" || kid === "" || typeof n !== "string" || typeof e !== "string") {
    return null;
  }
  if ((alg !== undefined && alg !== JOSE_ALG) || (use !== undefined && use !== "sig")) {
    return null;
  }
  try {
    const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n, e, alg: JOSE_ALG, ext: true }, RSA_SHA256, false, ["verify"]);
    return { kid, key };
  } catch {
    return null;
  }
}

function validateAccessClaims(payload: Readonly<Record<string, unknown>>, issuer: string, audience: string, nowSec: number): string {
  const { iss, aud, exp, nbf, type, email } = payload;
  if (iss !== issuer || type !== "app") {
    throw new HttpError(401, "unauthorized", undefined, "bad_claims");
  }
  const hasAud = Array.isArray(aud) ? aud.includes(audience) : aud === audience;
  if (!hasAud) {
    throw new HttpError(401, "unauthorized", undefined, "bad_audience");
  }
  if (typeof exp !== "number" || nowSec >= exp) {
    throw new HttpError(401, "unauthorized", undefined, "expired");
  }
  if (nbf !== undefined && (typeof nbf !== "number" || nowSec < nbf)) {
    throw new HttpError(401, "unauthorized", undefined, "not_yet_valid");
  }
  if (typeof email !== "string" || email.trim() === "") {
    throw new HttpError(401, "unauthorized", undefined, "missing_email");
  }
  return email.trim().toLowerCase();
}

async function verifyAccessJwt(
  token: string,
  teamDomain: string,
  audience: string,
  keyRing: AccessKeyRing,
  now: Date,
): Promise<string> {
  const parts = token.split(".");
  const [head, body, sig] = parts;
  if (parts.length !== 3 || head === undefined || body === undefined || sig === undefined) {
    throw new HttpError(401, "unauthorized", undefined, "malformed_jwt");
  }
  const header = parseJsonPart(head);
  if (header["alg"] !== JOSE_ALG || typeof header["kid"] !== "string" || header["kid"] === "") {
    throw new HttpError(401, "unauthorized", undefined, "bad_header");
  }
  const key = await keyRing.keyFor(header["kid"], now.getTime());
  const signedBytes = new TextEncoder().encode(`${head}.${body}`);
  const ok = await crypto.subtle.verify(RSA_SHA256, key, decodeBase64Url(sig), signedBytes);
  if (!ok) {
    throw new HttpError(401, "unauthorized", undefined, "bad_signature");
  }
  return validateAccessClaims(parseJsonPart(body), teamDomain, audience, Math.floor(now.getTime() / 1000));
}

function localDevEmailFor(request: Request, env: WorkerEnv, teamDomain: string, audience: string): string | null {
  if (teamDomain !== "" || audience !== "") {
    return null;
  }
  const devEmail = (env.LOCAL_DEV_EMAIL ?? "").trim().toLowerCase();
  if (devEmail === "") {
    return null;
  }
  const host = new URL(request.url).hostname;
  return host === "127.0.0.1" || host === "localhost" ? devEmail : null;
}

export async function authenticatePerson(
  request: Request,
  env: WorkerEnv,
  keyRing: AccessKeyRing,
  now: Date,
): Promise<TeamMember> {
  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? "").replace(/\/+$/, "");
  const audience = env.ACCESS_AUD ?? "";
  let email = localDevEmailFor(request, env, teamDomain, audience);
  if (email === null) {
    if (teamDomain === "" || audience === "") {
      throw new HttpError(401, "unauthorized", undefined, "access_not_configured");
    }
    const token = request.headers.get(ACCESS_JWT_HEADER);
    if (token === null || token === "") {
      throw new HttpError(401, "unauthorized", undefined, "missing_jwt");
    }
    email = await verifyAccessJwt(token, teamDomain, audience, keyRing, now);
  }
  const row = await env.DB_ISSUES.prepare(memberByEmailSql)
    .bind(email)
    .first<{ email: string; name: string; role: MemberRole; active: number }>();
  if (row === null || row.active !== 1) {
    throw new HttpError(403, "forbidden", "email is not an active team member", "unknown_member");
  }
  return { email: row.email, name: row.name, role: row.role };
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(da, db);
}

export async function authenticateRunner(request: Request, env: WorkerEnv): Promise<void> {
  const expectedToken = env.RUNNER_TOKEN;
  const givenToken = request.headers.get(RUNNER_TOKEN_HEADER);
  if (expectedToken === undefined || expectedToken === "" || givenToken === null) {
    throw new HttpError(401, "unauthorized", undefined, "missing_runner_token");
  }
  if (!(await constantTimeEqual(givenToken, expectedToken))) {
    throw new HttpError(401, "unauthorized", undefined, "bad_runner_token");
  }
  const expectedClientId = env.ACCESS_RUNNER_CLIENT_ID;
  if (expectedClientId !== undefined && expectedClientId !== "") {
    const givenClientId = request.headers.get(ACCESS_CLIENT_ID_HEADER);
    if (givenClientId === null || !(await constantTimeEqual(givenClientId, expectedClientId))) {
      throw new HttpError(401, "unauthorized", undefined, "bad_runner_client_id");
    }
  }
}
