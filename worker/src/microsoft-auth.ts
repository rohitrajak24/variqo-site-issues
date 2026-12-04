// Microsoft Entra ID (Azure AD) OIDC Authorization Code + PKCE (S256) flow (zero OTP).
import {
  JOSE_ALG,
  JwksKeyRing,
  RSA_SHA256,
  constantTimeEqual,
  decodeBase64Url,
  encodeBase64Url,
  isMicrosoftAuthEnabled,
  isRecord,
  loadMemberWithSites,
  parseJsonPart,
  readCookie,
  sessionCookieHeader,
  signHmacPayload,
  signSessionToken,
  verifyHmacToken,
  type KeyFetcher,
  type WorkerEnv,
} from "./auth";
import { HttpError } from "./http";
import auditLogInsertSql from "./sql/audit_log_insert.sql";

const OAUTH_COOKIE_NAME = "vsi_ms_oauth";
const OAUTH_TTL_SECONDS = 600;
const CALLBACK_PATH = "/api/v2/auth/microsoft/callback";
const MS_KEY_RINGS = new Map<string, JwksKeyRing>();

function msKeyRing(tenantId: string, fetcher: KeyFetcher): JwksKeyRing {
  let ring = MS_KEY_RINGS.get(tenantId);
  if (ring === undefined) {
    ring = new JwksKeyRing(fetcher, `https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`);
    MS_KEY_RINGS.set(tenantId, ring);
  }
  return ring;
}

function randomBase64Url(byteLen: number): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

function oauthCookieHeader(value: string, secure: boolean, maxAge: number): string {
  const secFlag = secure ? "; Secure" : "";
  return `${OAUTH_COOKIE_NAME}=${value}; HttpOnly; SameSite=Lax; Path=${CALLBACK_PATH}; Max-Age=${maxAge}${secFlag}`;
}

function redirectResponse(location: string, cookies: readonly string[]): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const cookie of cookies) {
    headers.append("set-cookie", cookie);
  }
  return new Response(null, { status: 302, headers });
}

export async function startMicrosoftLogin(request: Request, env: WorkerEnv, now: Date): Promise<Response> {
  if (!isMicrosoftAuthEnabled(env)) {
    throw new HttpError(503, "microsoft_not_configured", "Microsoft sign-in is not configured");
  }
  const url = new URL(request.url);
  const tenantId = (env.MICROSOFT_TENANT_ID ?? "").trim();
  const clientId = (env.MICROSOFT_CLIENT_ID ?? "").trim();
  const secret = env.SESSION_SECRET ?? "";
  const state = randomBase64Url(24);
  const nonce = randomBase64Url(24);
  const codeVerifier = randomBase64Url(32);
  const challengeBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
  const codeChallenge = encodeBase64Url(new Uint8Array(challengeBytes));

  const signedState = await signHmacPayload(
    { state, nonce, codeVerifier, exp: Math.floor(now.getTime() / 1000) + OAUTH_TTL_SECONDS },
    secret,
  );
  const authUrl = new URL(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize`);
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("redirect_uri", `${url.origin}${CALLBACK_PATH}`);
  authUrl.searchParams.set("response_mode", "query");
  authUrl.searchParams.set("scope", "openid profile email");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("nonce", nonce);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("prompt", "select_account");

  return redirectResponse(authUrl.toString(), [
    oauthCookieHeader(signedState, url.protocol === "https:", OAUTH_TTL_SECONDS),
  ]);
}

async function exchangeCodeForIdToken(
  code: string,
  redirectUri: string,
  codeVerifier: string,
  env: WorkerEnv,
  fetcher: KeyFetcher,
): Promise<string> {
  const tenantId = (env.MICROSOFT_TENANT_ID ?? "").trim();
  const form = new URLSearchParams({
    client_id: (env.MICROSOFT_CLIENT_ID ?? "").trim(),
    client_secret: (env.MICROSOFT_CLIENT_SECRET ?? "").trim(),
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });
  const tokenRes = await fetcher(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (!tokenRes.ok) {
    throw new HttpError(401, "microsoft_token_failed", undefined, `token_http_${tokenRes.status}`);
  }
  const tokenJson: unknown = await tokenRes.json();
  if (!isRecord(tokenJson) || typeof tokenJson["id_token"] !== "string" || tokenJson["id_token"] === "") {
    throw new HttpError(401, "microsoft_token_failed", undefined, "missing_id_token");
  }
  return tokenJson["id_token"];
}

async function validateMsClaims(
  payload: Readonly<Record<string, unknown>>,
  expectedNonce: string,
  tenantId: string,
  clientId: string,
  nowSec: number,
): Promise<string> {
  const { iss, aud, exp, nonce } = payload;
  if (iss !== `https://login.microsoftonline.com/${tenantId}/v2.0` && iss !== `https://sts.windows.net/${tenantId}/`) {
    throw new HttpError(401, "unauthorized", undefined, "ms_bad_issuer");
  }
  const hasAud = Array.isArray(aud) ? aud.includes(clientId) : aud === clientId;
  if (!hasAud || typeof exp !== "number" || nowSec >= exp) {
    throw new HttpError(401, "unauthorized", undefined, "ms_bad_claims");
  }
  if (typeof nonce !== "string" || !(await constantTimeEqual(nonce, expectedNonce))) {
    throw new HttpError(401, "unauthorized", undefined, "ms_bad_nonce");
  }
  const emailRaw = payload["email"] ?? payload["preferred_username"] ?? payload["upn"];
  if (typeof emailRaw !== "string" || !emailRaw.includes("@")) {
    throw new HttpError(401, "unauthorized", undefined, "ms_missing_email");
  }
  return emailRaw.trim().toLowerCase();
}

async function verifyMicrosoftIdToken(
  idToken: string,
  expectedNonce: string,
  env: WorkerEnv,
  fetcher: KeyFetcher,
  now: Date,
): Promise<string> {
  const parts = idToken.split(".");
  const [head, body, sig] = parts;
  if (parts.length !== 3 || head === undefined || body === undefined || sig === undefined) {
    throw new HttpError(401, "unauthorized", undefined, "ms_malformed_jwt");
  }
  const header = parseJsonPart(head);
  if (header["alg"] !== JOSE_ALG || typeof header["kid"] !== "string" || header["kid"] === "") {
    throw new HttpError(401, "unauthorized", undefined, "ms_bad_header");
  }
  const tenantId = (env.MICROSOFT_TENANT_ID ?? "").trim();
  const clientId = (env.MICROSOFT_CLIENT_ID ?? "").trim();
  const key = await msKeyRing(tenantId, fetcher).keyFor(header["kid"], now.getTime());
  const ok = await crypto.subtle.verify(RSA_SHA256, key, decodeBase64Url(sig), new TextEncoder().encode(`${head}.${body}`));
  if (!ok) {
    throw new HttpError(401, "unauthorized", undefined, "ms_bad_signature");
  }
  return validateMsClaims(parseJsonPart(body), expectedNonce, tenantId, clientId, Math.floor(now.getTime() / 1000));
}

export async function handleMicrosoftCallback(
  request: Request,
  env: WorkerEnv,
  now: Date,
  fetcher: KeyFetcher,
): Promise<Response> {
  if (!isMicrosoftAuthEnabled(env)) {
    throw new HttpError(503, "microsoft_not_configured", "Microsoft sign-in is not configured");
  }
  const url = new URL(request.url);
  const secure = url.protocol === "https:";
  const clearOauth = oauthCookieHeader("", secure, 0);
  if (url.searchParams.get("error")) {
    return redirectResponse("/?auth_error=microsoft_denied", [clearOauth]);
  }
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const secret = env.SESSION_SECRET ?? "";
  const rawOauth = readCookie(request, OAUTH_COOKIE_NAME);
  const saved = rawOauth === null ? null : await verifyHmacToken(rawOauth, secret, Math.floor(now.getTime() / 1000));
  if (
    code === "" ||
    state === "" ||
    saved === null ||
    typeof saved["state"] !== "string" ||
    typeof saved["nonce"] !== "string" ||
    typeof saved["codeVerifier"] !== "string" ||
    !(await constantTimeEqual(state, saved["state"]))
  ) {
    return redirectResponse("/?auth_error=invalid_state", [clearOauth]);
  }

  const idToken = await exchangeCodeForIdToken(code, `${url.origin}${CALLBACK_PATH}`, saved["codeVerifier"], env, fetcher);
  const email = await verifyMicrosoftIdToken(idToken, saved["nonce"], env, fetcher, now);
  const member = await loadMemberWithSites(env.DB_ISSUES, email);
  if (member === null) {
    return redirectResponse("/?auth_error=unauthorized_email", [clearOauth]);
  }
  const sessionToken = await signSessionToken(member.email, secret, now);
  await env.DB_ISSUES.prepare(auditLogInsertSql)
    .bind(now.toISOString(), member.email, "microsoft_login", member.email, "{}")
    .run();
  return redirectResponse("/", [clearOauth, sessionCookieHeader(sessionToken, secure)]);
}
