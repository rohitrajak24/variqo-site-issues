// Authentication: Microsoft Entra ID OIDC session, Cloudflare Access RS256 JWT,
// HMAC-SHA256 session cookies, fail-closed localhost dev override, and Runner token auth.
import { HttpError } from "./http";
import memberByEmailSql from "./sql/member_by_email.sql";
import memberSitesByEmailSql from "./sql/member_sites_by_email.sql";

export type MemberRole = "admin" | "manager" | "editor" | "viewer";

export function hasAllSiteReadScope(role: MemberRole): boolean {
  return role === "admin" || role === "manager";
}

export function canWriteSiteData(role: MemberRole): boolean {
  return role === "admin" || role === "editor";
}

export interface TeamMember {
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly allowedSites: readonly string[];
  readonly whatsappPhone?: string;
}

export type KeyFetcher = (url: string, init?: RequestInit) => Promise<Response>;

export interface WorkerRuntimeSecrets {
  readonly ACCESS_TEAM_DOMAIN?: string;
  readonly ACCESS_AUD?: string;
  readonly RUNNER_TOKEN?: string;
  readonly ACCESS_RUNNER_CLIENT_ID?: string;
  readonly LOCAL_DEV_EMAIL?: string;
  readonly APP_PASSCODE?: string;
  readonly SESSION_SECRET?: string;
  readonly MICROSOFT_TENANT_ID?: string;
  readonly MICROSOFT_CLIENT_ID?: string;
  readonly MICROSOFT_CLIENT_SECRET?: string;
  readonly WHATSAPP_TRANSPORT?: string;
  readonly WHATSAPP_BRIDGE_URL?: string;
  readonly WHATSAPP_BRIDGE_TOKEN?: string;
  readonly META_WHATSAPP_ACCESS_TOKEN?: string;
  readonly META_WHATSAPP_PHONE_NUMBER_ID?: string;
  readonly META_WHATSAPP_API_VERSION?: string;
  readonly META_WHATSAPP_TEMPLATE_NAME?: string;
  readonly META_WHATSAPP_TEMPLATE_LANG?: string;
  readonly META_WHATSAPP_BRIEF_TEMPLATE_NAME?: string;
  readonly META_WHATSAPP_NUDGE_TEMPLATE_NAME?: string;
  readonly META_WHATSAPP_URGENT_TEMPLATE_NAME?: string;
  readonly META_WHATSAPP_ATTACHMENT_TEMPLATE_NAME?: string;
  readonly META_WHATSAPP_APPROVAL_TEMPLATE_NAME?: string;
  readonly META_APP_SECRET?: string;
  readonly META_WHATSAPP_VERIFY_TOKEN?: string;
  readonly MEDIA_BUCKET?: R2Bucket;
  readonly PUBLIC_BASE_URL?: string;
  readonly PUBLIC_API_BASE_URL?: string;
  readonly EMAIL_TRANSPORT?: string;
  readonly EMAIL_FROM?: string;
  readonly RESEND_API_KEY?: string;
  readonly EMAIL_WEBHOOK_URL?: string;
  readonly EMAIL_WEBHOOK_TOKEN?: string;
  readonly GM_PLANNING_NAME?: string;
  readonly GM_PLANNING_TARGET?: string;
  readonly GM_PLANNING_EMAIL?: string;
  readonly LEADERSHIP_EMAILS?: string;
  readonly LEADERSHIP_WHATSAPP_TARGETS?: string;
}

export type WorkerEnv = Omit<
  Env,
  | "ACCESS_TEAM_DOMAIN"
  | "ACCESS_AUD"
  | "MICROSOFT_TENANT_ID"
  | "MICROSOFT_CLIENT_ID"
  | "WHATSAPP_TRANSPORT"
  | "META_WHATSAPP_API_VERSION"
  | "META_WHATSAPP_TEMPLATE_NAME"
  | "META_WHATSAPP_TEMPLATE_LANG"
  | "META_WHATSAPP_BRIEF_TEMPLATE_NAME"
  | "META_WHATSAPP_NUDGE_TEMPLATE_NAME"
  | "META_WHATSAPP_URGENT_TEMPLATE_NAME"
  | "META_WHATSAPP_ATTACHMENT_TEMPLATE_NAME"
  | "META_WHATSAPP_APPROVAL_TEMPLATE_NAME"
  | "MEDIA_BUCKET"
  | "PUBLIC_BASE_URL"
  | "PUBLIC_API_BASE_URL"
  | "EMAIL_TRANSPORT"
  | "EMAIL_FROM"
  | "GM_PLANNING_NAME"
  | "GM_PLANNING_TARGET"
  | "GM_PLANNING_EMAIL"
  | "LEADERSHIP_EMAILS"
  | "LEADERSHIP_WHATSAPP_TARGETS"
> &
  WorkerRuntimeSecrets;

export const RUNNER_TOKEN_HEADER = "x-variqo-runner-token";
const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";
const ACCESS_CLIENT_ID_HEADER = "cf-access-client-id";
const SESSION_COOKIE_NAME = "vsi_session";
const SESSION_TTL_SECONDS = 7 * 24 * 3600;
export const RSA_SHA256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;
const HMAC_SHA256 = { name: "HMAC", hash: "SHA-256" } as const;
export const JOSE_ALG = "RS256";
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const KEYS_MAX_AGE_MS = 3_600_000;
const KEYS_MIN_REFETCH_MS = 30_000;

interface CachedKeys {
  readonly keys: ReadonlyMap<string, CryptoKey>;
  readonly fetchedMs: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function encodeBase64Url(bytes: Uint8Array): string {
  const bin = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function decodeBase64Url(part: string): Uint8Array<ArrayBuffer> {
  if (!BASE64URL.test(part)) {
    throw new HttpError(401, "unauthorized", undefined, "malformed_token");
  }
  const padded = part.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  try {
    const binary = atob(padded);
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    throw new HttpError(401, "unauthorized", undefined, "malformed_token");
  }
}

export function parseJsonPart(part: string): Record<string, unknown> {
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(decodeBase64Url(part));
    const parsed: unknown = JSON.parse(decoded);
    if (!isRecord(parsed)) {
      throw new HttpError(401, "unauthorized", undefined, "malformed_token");
    }
    return parsed;
  } catch (err) {
    throw err instanceof HttpError ? err : new HttpError(401, "unauthorized", undefined, "malformed_token");
  }
}

export async function importSigningJwk(raw: unknown): Promise<{ readonly kid: string; readonly key: CryptoKey } | null> {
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

export class JwksKeyRing {
  private cached: CachedKeys | null = null;
  private inflight: Promise<CachedKeys> | null = null;

  constructor(
    private readonly fetcher: KeyFetcher,
    private readonly certsUrl: string,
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
    const res = await this.fetcher(this.certsUrl);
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

function validateAccessClaims(
  payload: Readonly<Record<string, unknown>>,
  issuer: string,
  audience: string,
  nowSec: number,
): Readonly<Record<string, unknown>> {
  const { iss, aud, exp, nbf, type } = payload;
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
  return payload;
}

async function verifyAccessPayload(
  token: string,
  teamDomain: string,
  audience: string,
  keyRing: JwksKeyRing,
  now: Date,
): Promise<Readonly<Record<string, unknown>>> {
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
  const ok = await crypto.subtle.verify(RSA_SHA256, key, decodeBase64Url(sig), new TextEncoder().encode(`${head}.${body}`));
  if (!ok) {
    throw new HttpError(401, "unauthorized", undefined, "bad_signature");
  }
  return validateAccessClaims(parseJsonPart(body), teamDomain, audience, Math.floor(now.getTime() / 1000));
}

async function verifyAccessEmail(
  token: string,
  teamDomain: string,
  audience: string,
  keyRing: JwksKeyRing,
  now: Date,
): Promise<string> {
  const payload = await verifyAccessPayload(token, teamDomain, audience, keyRing, now);
  const email = payload["email"];
  if (typeof email !== "string" || email.trim() === "") {
    throw new HttpError(401, "unauthorized", undefined, "missing_email");
  }
  return email.trim().toLowerCase();
}

async function verifyAccessServiceClientId(
  token: string,
  teamDomain: string,
  audience: string,
  keyRing: JwksKeyRing,
  now: Date,
): Promise<string> {
  const payload = await verifyAccessPayload(token, teamDomain, audience, keyRing, now);
  const commonName = payload["common_name"];
  if (typeof commonName !== "string" || commonName.trim() === "") {
    throw new HttpError(401, "unauthorized", undefined, "missing_common_name");
  }
  return commonName.trim();
}

async function importHmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), HMAC_SHA256, false, [usage]);
}

export async function signHmacPayload(payload: unknown, secret: string): Promise<string> {
  const payloadB64 = encodeBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret, "sign");
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)));
  return `${payloadB64}.${encodeBase64Url(sig)}`;
}

export async function verifyHmacToken(rawToken: string, secret: string, nowSec: number): Promise<Record<string, unknown> | null> {
  const dot = rawToken.indexOf(".");
  if (secret === "" || dot <= 0) {
    return null;
  }
  const payloadB64 = rawToken.slice(0, dot);
  const sigB64 = rawToken.slice(dot + 1);
  if (sigB64 === "" || !BASE64URL.test(payloadB64) || !BASE64URL.test(sigB64)) {
    return null;
  }
  const key = await importHmacKey(secret, "verify");
  const ok = await crypto.subtle.verify("HMAC", key, decodeBase64Url(sigB64), new TextEncoder().encode(payloadB64));
  if (!ok) {
    return null;
  }
  const parsed = parseJsonPart(payloadB64);
  const exp = parsed["exp"];
  return typeof exp === "number" && nowSec < exp ? parsed : null;
}

export function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie");
  if (raw === null || raw === "") {
    return null;
  }
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

export async function signSessionToken(email: string, secret: string, now: Date): Promise<string> {
  const exp = Math.floor(now.getTime() / 1000) + SESSION_TTL_SECONDS;
  return signHmacPayload({ email: email.trim().toLowerCase(), exp }, secret);
}

export async function verifySessionCookie(request: Request, secret: string, now: Date): Promise<string | null> {
  const rawToken = readCookie(request, SESSION_COOKIE_NAME);
  if (rawToken === null) {
    return null;
  }
  const parsed = await verifyHmacToken(rawToken, secret, Math.floor(now.getTime() / 1000));
  const email = parsed?.["email"];
  return typeof email === "string" && email.trim() !== "" ? email.trim().toLowerCase() : null;
}

export function sessionCookieHeader(token: string, secure: boolean): string {
  const secFlag = secure ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_SECONDS}${secFlag}`;
}

export function clearSessionCookieHeader(secure: boolean): string {
  const secFlag = secure ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secFlag}`;
}

export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(da, db);
}

export function isMicrosoftAuthEnabled(env: WorkerEnv): boolean {
  return (
    (env.MICROSOFT_TENANT_ID ?? "").trim() !== "" &&
    (env.MICROSOFT_CLIENT_ID ?? "").trim() !== "" &&
    (env.MICROSOFT_CLIENT_SECRET ?? "").trim() !== "" &&
    (env.SESSION_SECRET ?? "").trim() !== ""
  );
}

export async function loadMemberWithSites(db: D1Database, email: string): Promise<TeamMember | null> {
  const normalized = email.trim().toLowerCase();
  const [row, sitesRes] = await db.batch([
    db.prepare(memberByEmailSql).bind(normalized),
    db.prepare(memberSitesByEmailSql).bind(normalized),
  ]);
  const member = (row?.results?.[0] ?? null) as { email: string; name: string; role: MemberRole; active: number; whatsapp_phone?: string } | null;
  if (member === null || member.active !== 1) {
    return null;
  }
  const allowedSites = ((sitesRes?.results ?? []) as Array<{ site_name: string }>).map((s) => s.site_name);
  return { email: member.email, name: member.name, role: member.role, allowedSites, whatsappPhone: member.whatsapp_phone ?? "" };
}

function parsePasscodePayload(rawBody: string): { readonly email: string; readonly passcode: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, "bad_entry", "Invalid JSON login payload");
  }
  if (!isRecord(parsed) || typeof parsed["email"] !== "string" || typeof parsed["passcode"] !== "string") {
    throw new HttpError(400, "bad_entry", "Email and passcode are required");
  }
  return { email: parsed["email"].trim().toLowerCase(), passcode: parsed["passcode"].trim() };
}

export async function loginWithPasscode(
  request: Request,
  env: WorkerEnv,
  rawBody: string,
  now: Date,
): Promise<{ readonly member: TeamMember; readonly setCookie: string }> {
  if (isMicrosoftAuthEnabled(env)) {
    throw new HttpError(403, "passcode_disabled", "Use Microsoft Sign-In");
  }
  if ((env.ACCESS_TEAM_DOMAIN ?? "") !== "" && (env.ACCESS_AUD ?? "") !== "") {
    throw new HttpError(403, "passcode_disabled", "Use Cloudflare Access Sign-In");
  }
  const expectedPass = env.APP_PASSCODE ?? "";
  const secret = env.SESSION_SECRET ?? "";
  if (expectedPass === "" || secret === "") {
    throw new HttpError(401, "passcode_disabled", "Team passcode login is not configured");
  }
  const { email, passcode } = parsePasscodePayload(rawBody);
  if (email === "" || passcode === "" || !(await constantTimeEqual(passcode, expectedPass))) {
    throw new HttpError(401, "invalid_credentials", "Invalid email or team passcode");
  }
  const member = await loadMemberWithSites(env.DB_ISSUES, email);
  if (member === null) {
    throw new HttpError(401, "invalid_credentials", "Invalid email or team passcode");
  }
  const token = await signSessionToken(member.email, secret, now);
  return { member, setCookie: sessionCookieHeader(token, new URL(request.url).protocol === "https:") };
}

function localDevEmailFor(request: Request, env: WorkerEnv, teamDomain: string, audience: string): string | null {
  if (teamDomain !== "" || audience !== "" || isMicrosoftAuthEnabled(env)) {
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
  keyRing: JwksKeyRing,
  now: Date,
): Promise<TeamMember> {
  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? "").replace(/\/+$/, "");
  const audience = env.ACCESS_AUD ?? "";
  let email: string | null;
  if (teamDomain !== "" && audience !== "") {
    const token = request.headers.get(ACCESS_JWT_HEADER);
    if (token === null || token === "") {
      throw new HttpError(401, "unauthorized", undefined, "missing_jwt");
    }
    email = await verifyAccessEmail(token, teamDomain, audience, keyRing, now);
  } else {
    email = (await verifySessionCookie(request, env.SESSION_SECRET ?? "", now)) ?? localDevEmailFor(request, env, teamDomain, audience);
    if (email === null) {
      throw new HttpError(401, "unauthorized", "Authentication required", "missing_session");
    }
  }
  const member = await loadMemberWithSites(env.DB_ISSUES, email);
  if (member === null) {
    throw new HttpError(403, "forbidden", "email is not an active team member", "unknown_member");
  }
  return member;
}

async function verifyRunnerClientId(
  request: Request,
  env: WorkerEnv,
  expectedClientId: string,
  keyRing: JwksKeyRing,
  now: Date,
): Promise<void> {
  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? "").replace(/\/+$/, "");
  const audience = env.ACCESS_AUD ?? "";
  if (teamDomain !== "" && audience !== "") {
    const token = request.headers.get(ACCESS_JWT_HEADER);
    if (token === null || token === "") {
      throw new HttpError(401, "unauthorized", undefined, "missing_runner_jwt");
    }
    const commonName = await verifyAccessServiceClientId(token, teamDomain, audience, keyRing, now);
    if (!(await constantTimeEqual(commonName, expectedClientId))) {
      throw new HttpError(401, "unauthorized", undefined, "bad_runner_client_id");
    }
    return;
  }
  const givenClientId = request.headers.get(ACCESS_CLIENT_ID_HEADER);
  if (givenClientId === null || !(await constantTimeEqual(givenClientId, expectedClientId))) {
    throw new HttpError(401, "unauthorized", undefined, "bad_runner_client_id");
  }
}

export async function authenticateRunner(
  request: Request,
  env: WorkerEnv,
  keyRing: JwksKeyRing,
  now: Date,
): Promise<void> {
  const expectedToken = env.RUNNER_TOKEN;
  const givenToken = request.headers.get(RUNNER_TOKEN_HEADER);
  if (expectedToken === undefined || expectedToken === "" || givenToken === null) {
    throw new HttpError(401, "unauthorized", undefined, "missing_runner_token");
  }
  if (!(await constantTimeEqual(givenToken, expectedToken))) {
    throw new HttpError(401, "unauthorized", undefined, "bad_runner_token");
  }
  const expectedClientId = (env.ACCESS_RUNNER_CLIENT_ID ?? "").trim();
  if (expectedClientId !== "") {
    await verifyRunnerClientId(request, env, expectedClientId, keyRing, now);
  }
}
