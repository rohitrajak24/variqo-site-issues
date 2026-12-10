// End-to-end Worker + D1 tests for standalone variqo-site-issues.
// Synthetic sites and names only; tests RS256 Access JWT verification, runner token auth,
// append-only supersedes, 409 conflicts, aging math, and EXPLAIN QUERY PLAN zero table scans.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { handleScheduledCron } from "../src/automation";
import { handleRequest } from "../src/index";
import type { WorkerEnv } from "../src/auth";

interface TestBindings extends WorkerEnv {
  readonly TEST_SQL_FILES: Record<string, string>;
}

const TEST_ENV = env as unknown as TestBindings;
const NOW = new Date("2026-12-04T06:00:00Z");
const TEAM_DOMAIN = "https://test-team.invalid";
const AUD = "test-audience-tag";
const KID = "test-key-1";

let privateKey: CryptoKey;
let publicJwk: JsonWebKey;

function b64url(bytes: Uint8Array): string {
  const bin = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function b64urlJson(value: unknown): string {
  return b64url(new TextEncoder().encode(JSON.stringify(value)));
}

async function signAccessClaims(claims: Record<string, unknown>): Promise<string> {
  const head = b64urlJson({ alg: "RS256", kid: KID, typ: "JWT" });
  const body = b64urlJson(claims);
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      privateKey,
      new TextEncoder().encode(`${head}.${body}`),
    ),
  );
  return `${head}.${body}.${b64url(sig)}`;
}

async function signAccessJwt(email: string): Promise<string> {
  const nowSec = Math.floor(NOW.getTime() / 1000);
  return signAccessClaims({
    iss: TEAM_DOMAIN,
    aud: [AUD],
    type: "app",
    email,
    iat: nowSec - 60,
    exp: nowSec + 3600,
  });
}

async function signServiceAccessJwt(commonName: string): Promise<string> {
  const nowSec = Math.floor(NOW.getTime() / 1000);
  return signAccessClaims({
    iss: TEAM_DOMAIN,
    aud: [AUD],
    type: "app",
    common_name: commonName,
    iat: nowSec - 60,
    exp: nowSec + 3600,
  });
}

async function fakeKeyFetcher(): Promise<Response> {
  return new Response(JSON.stringify({ keys: [{ ...publicJwk, kid: KID, alg: "RS256", use: "sig" }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function apiCall(
  method: string,
  path: string,
  opts: {
    email?: string;
    body?: unknown;
    runnerToken?: string;
    runnerClientId?: string;
    rawRunnerClientIdHeader?: string;
    envOverride?: WorkerEnv;
    extraFetcher?: (url: string, init?: RequestInit) => Promise<Response>;
  } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers = new Headers();
  if (opts.email !== undefined) {
    headers.set("Cf-Access-Jwt-Assertion", await signAccessJwt(opts.email));
  } else if (opts.runnerClientId !== undefined) {
    headers.set("Cf-Access-Jwt-Assertion", await signServiceAccessJwt(opts.runnerClientId));
  }
  if (opts.runnerToken !== undefined) {
    headers.set("x-variqo-runner-token", opts.runnerToken);
  }
  if (opts.rawRunnerClientIdHeader !== undefined) {
    headers.set("CF-Access-Client-Id", opts.rawRunnerClientIdHeader);
  }
  if (opts.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  const req = new Request(`https://issues.example${path}`, {
    method,
    headers,
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const pending: Promise<unknown>[] = [];
  const fetcher = async (targetUrl: string, init?: RequestInit): Promise<Response> => {
    if (targetUrl.endsWith("/cdn-cgi/access/certs")) {
      return fakeKeyFetcher();
    }
    if (opts.extraFetcher !== undefined) {
      return opts.extraFetcher(targetUrl, init);
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const res = await handleRequest(req, opts.envOverride ?? TEST_ENV, {
    now: () => NOW,
    keyFetcher: fetcher,
    waitUntil: (p) => {
      pending.push(p);
    },
  });
  await Promise.all(pending);
  const parsed = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body: parsed };
}

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  privateKey = pair.privateKey;
  publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;

  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(
      "INSERT INTO team_members (email, name, role, active, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
    ).bind("admin@example.com", "Admin User", "admin", 1, "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT INTO team_members (email, name, role, active, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
    ).bind("lead.alpha@example.com", "Lead Alpha", "editor", 1, "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT INTO team_members (email, name, role, active, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
    ).bind("lead.jaipur@example.com", "Lead Jaipur", "editor", 1, "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT INTO team_members (email, name, role, active, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
    ).bind("viewer.alpha@example.com", "Viewer Alpha", "viewer", 1, "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT INTO team_members (email, name, role, active, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
    ).bind("inactive@example.com", "Inactive User", "editor", 0, "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT INTO member_sites (email, site_name, created_at) VALUES (?1, ?2, ?3)",
    ).bind("lead.alpha@example.com", "Site Alpha", "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT INTO member_sites (email, site_name, created_at) VALUES (?1, ?2, ?3)",
    ).bind("lead.jaipur@example.com", "Jaipur Corridor", "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT INTO member_sites (email, site_name, created_at) VALUES (?1, ?2, ?3)",
    ).bind("viewer.alpha@example.com", "Site Alpha", "2026-12-01T00:00:00Z"),
  ]);
});

describe("standalone variqo-site-issues worker", () => {
  it("reports healthy D1 readiness on /api/v2/health", async () => {
    const res = await apiCall("GET", "/api/v2/health");
    expect(res.status).toBe(200);
    expect(res.body["status"]).toBe("ok");
    expect(res.body["db"]).toBe("ready");
  });

  it("creates, supersedes with aging preserved, filters by site, resolves, and serves runner pull", async () => {
    const created = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "lead.alpha@example.com",
      body: {
        site_name: "Site Alpha",
        issue: "Foundation piling slow",
        timeline: "2026-12-11",
        responsibility: "Lead Alpha",
        opened_on: "2026-11-24",
        criticality: "High",
        impact: "Milestone 2 risk",
        current_status: "10 piles/day",
        ceo_name: "CEO West",
        gm_planning: "GM Planning",
      },
    });
    expect(created.status).toBe(200);
    const e1 = created.body["entry"] as Record<string, unknown>;
    expect(e1["aging_days"]).toBe(10);
    expect(e1["entered_by"]).toBe("lead.alpha@example.com");

    const updated = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "lead.alpha@example.com",
      body: {
        site_name: "Site Alpha",
        issue: "Foundation piling slow",
        timeline: "2026-12-12",
        responsibility: "Lead Alpha",
        criticality: "High",
        impact: "Milestone 2 risk",
        current_status: "18 piles/day",
        ceo_name: "CEO West",
        gm_planning: "GM Planning",
        supersedes: e1["entry_id"],
      },
    });
    expect(updated.status).toBe(200);
    const e2 = updated.body["entry"] as Record<string, unknown>;
    expect(e2["issue_key"]).toBe(e1["issue_key"]);
    expect(e2["opened_on"]).toBe("2026-11-24");
    expect(e2["entered_by"]).toBe("lead.alpha@example.com");

    const stale = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "lead.alpha@example.com",
      body: { site_name: "Site Alpha", issue: "Stale edit", supersedes: e1["entry_id"] },
    });
    expect(stale.status).toBe(409);
    expect(stale.body["error"]).toBe("not_current");

    const second = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "lead.jaipur@example.com",
      body: {
        site_name: "Jaipur Corridor",
        issue: "Night shift permit awaited",
        criticality: "Medium",
        opened_on: "2026-12-01",
        ceo_name: "CEO Jaipur",
        gm_planning: "GM Planning",
      },
    });
    expect(second.status).toBe(200);
    const j1 = second.body["entry"] as Record<string, unknown>;

    // Per-site read/supersede isolation: lead.alpha sees ONLY Site Alpha and gets 403 reading or superseding Jaipur Corridor,
    // while still allowed to log a new issue if they intentionally switch the site
    const alphaView = await apiCall("GET", "/api/v2/forms/site_issues", { email: "lead.alpha@example.com" });
    expect(alphaView.status).toBe(200);
    expect((alphaView.body["rows"] as Array<Record<string, unknown>>).map((r) => r["site_name"])).toEqual(["Site Alpha"]);
    expect((await apiCall("GET", "/api/v2/forms/site_issues?site=Jaipur%20Corridor", { email: "lead.alpha@example.com" })).status).toBe(403);
    expect(
      (
        await apiCall("POST", "/api/v2/forms/site_issues", {
          email: "lead.alpha@example.com",
          body: { site_name: "Site Alpha", issue: "Supersede tamper", supersedes: j1["entry_id"] },
        })
      ).status,
    ).toBe(403);
    const switchedSiteSave = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "lead.alpha@example.com",
      body: { site_name: "SLB", issue: "Cross-site helper log" },
    });
    expect(switchedSiteSave.status).toBe(200);
    const switchedEntry = switchedSiteSave.body["entry"] as Record<string, unknown>;
    expect(switchedEntry["site_name"]).toBe("SLB");
    // Clean up switched-site test entry as admin so downstream open counts stay unchanged
    expect(
      (
        await apiCall("POST", "/api/v2/forms/site_issues", {
          email: "admin@example.com",
          body: { site_name: "SLB", issue: "Cross-site helper log", resolved: 1, supersedes: switchedEntry["entry_id"] },
        })
      ).status,
    ).toBe(200);

    const filtered = await apiCall("GET", "/api/v2/forms/site_issues?site=Jaipur%20Corridor", {
      email: "admin@example.com",
    });
    expect(filtered.status).toBe(200);
    expect((filtered.body["rows"] as Array<Record<string, unknown>>).map((r) => r["site_name"])).toEqual(["Jaipur Corridor"]);

    const runnerOk = await apiCall("GET", "/api/v2/runner/site_issues", {
      runnerToken: "test-runner-token-not-a-secret",
      runnerClientId: "test-runner-client.access",
    });
    expect(runnerOk.status).toBe(200);
    expect((runnerOk.body["rows"] as unknown[]).length).toBe(2);

    const resolved = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "lead.alpha@example.com",
      body: {
        site_name: "Site Alpha",
        issue: "Foundation piling slow",
        criticality: "High",
        current_status: "Closed",
        ceo_name: "CEO West",
        gm_planning: "GM Planning",
        resolved: 1,
        supersedes: e2["entry_id"],
      },
    });
    expect(resolved.status).toBe(200);

    const alphaOpenAfter = await apiCall("GET", "/api/v2/forms/site_issues", { email: "viewer.alpha@example.com" });
    expect((alphaOpenAfter.body["rows"] as unknown[]).length).toBe(0);

    const openAfter = await apiCall("GET", "/api/v2/forms/site_issues", { email: "admin@example.com" });
    expect((openAfter.body["rows"] as Array<Record<string, unknown>>).map((r) => r["site_name"])).toEqual(["Jaipur Corridor"]);

    const withResolved = await apiCall("GET", "/api/v2/forms/site_issues?include_resolved=1", {
      email: "admin@example.com",
    });
    expect((withResolved.body["rows"] as unknown[]).length).toBe(3);

    const auditAdmin = await apiCall("GET", "/api/v2/admin/audit", { email: "admin@example.com" });
    expect(auditAdmin.status).toBe(200);
    const auditRows = auditAdmin.body["rows"] as Array<{ actor: string; action: string; entry_id: string }>;
    expect(auditRows.map((r) => r.action)).toEqual(
      expect.arrayContaining(["issue_created", "issue_updated", "issue_resolved"]),
    );
    expect(auditRows.some((r) => r.actor === "lead.alpha@example.com" && r.action === "issue_resolved")).toBe(true);
    expect((await apiCall("GET", "/api/v2/admin/audit", { email: "lead.alpha@example.com" })).status).toBe(403);
    expect((await apiCall("GET", "/api/v2/admin/audit", { email: "viewer.alpha@example.com" })).status).toBe(403);
  });

  it("enforces Access auth, viewer read-only 403, inactive member 403, and runner token auth", async () => {
    const noAuth = await apiCall("GET", "/api/v2/forms/site_issues");
    expect(noAuth.status).toBe(401);

    const inactive = await apiCall("GET", "/api/v2/forms/site_issues", { email: "inactive@example.com" });
    expect(inactive.status).toBe(403);

    const viewerPost = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "viewer.alpha@example.com",
      body: { site_name: "Site Alpha", issue: "Blocked" },
    });
    expect(viewerPost.status).toBe(403);

    const badRunner = await apiCall("GET", "/api/v2/runner/site_issues", {
      runnerToken: "wrong-token",
      runnerClientId: "test-runner-client.access",
    });
    expect(badRunner.status).toBe(401);

    const unsignedHeaderOnly = await apiCall("GET", "/api/v2/runner/site_issues", {
      runnerToken: "test-runner-token-not-a-secret",
      rawRunnerClientIdHeader: "test-runner-client.access",
    });
    expect(unsignedHeaderOnly.status).toBe(401);

    const wrongServiceJwt = await apiCall("GET", "/api/v2/runner/site_issues", {
      runnerToken: "test-runner-token-not-a-secret",
      runnerClientId: "wrong-runner-client.access",
    });
    expect(wrongServiceJwt.status).toBe(401);
  });

  it("allows LOCAL_DEV_EMAIL only on localhost without Access config and blocks non-local or configured hosts", async () => {
    const localUnconfiguredEnv: WorkerEnv = {
      ...TEST_ENV,
      ACCESS_TEAM_DOMAIN: "",
      ACCESS_AUD: "",
      LOCAL_DEV_EMAIL: "lead.alpha@example.com",
    };
    const okReq = new Request("http://127.0.0.1:8787/api/v2/forms/site_issues");
    const okRes = await handleRequest(okReq, localUnconfiguredEnv, { now: () => NOW });
    expect(okRes.status).toBe(200);

    const remoteHostReq = new Request("https://issues.example/api/v2/forms/site_issues");
    const remoteRes = await handleRequest(remoteHostReq, localUnconfiguredEnv, { now: () => NOW });
    expect(remoteRes.status).toBe(401);

    const configuredLocalEnv: WorkerEnv = {
      ...TEST_ENV,
      LOCAL_DEV_EMAIL: "lead.alpha@example.com",
    };
    const configuredRes = await handleRequest(new Request("http://127.0.0.1:8787/api/v2/forms/site_issues"), configuredLocalEnv, {
      now: () => NOW,
      keyFetcher: fakeKeyFetcher,
    });
    expect(configuredRes.status).toBe(401);
  });

  it("supports passcode login, signed HttpOnly session cookie, logout, and admin member management", async () => {
    const publicEnv: WorkerEnv = { ...TEST_ENV, ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" };

    const badPass = await handleRequest(
      new Request("https://issues.example/api/v2/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "admin@example.com", passcode: "wrong-code" }),
      }),
      publicEnv,
      { now: () => NOW },
    );
    expect(badPass.status).toBe(401);

    const loginRes = await handleRequest(
      new Request("https://issues.example/api/v2/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "admin@example.com", passcode: "test-passcode-1234" }),
      }),
      publicEnv,
      { now: () => NOW },
    );
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("vsi_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    const cookiePair = setCookie.split(";")[0] ?? "";

    const meRes = await handleRequest(
      new Request("https://issues.example/api/v2/auth/me", { headers: { cookie: cookiePair } }),
      publicEnv,
      { now: () => NOW },
    );
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as Record<string, unknown>;
    expect(meBody["auth_mode"]).toBe("passcode");
    expect((meBody["member"] as Record<string, unknown>)["role"]).toBe("admin");

    const accessMe = await apiCall("GET", "/api/v2/auth/me", { email: "admin@example.com" });
    expect(accessMe.status).toBe(200);
    expect(accessMe.body["auth_mode"]).toBe("access");

    const addMemberRes = await handleRequest(
      new Request("https://issues.example/api/v2/admin/members", {
        method: "POST",
        headers: { cookie: cookiePair, "content-type": "application/json" },
        body: JSON.stringify({
          email: "site.jaipur@example.com",
          name: "Jaipur Lead",
          role: "editor",
          allowed_sites: ["Jaipur Corridor"],
        }),
      }),
      publicEnv,
      { now: () => NOW },
    );
    expect(addMemberRes.status).toBe(200);

    const listMembersRes = await handleRequest(
      new Request("https://issues.example/api/v2/admin/members", { headers: { cookie: cookiePair } }),
      publicEnv,
      { now: () => NOW },
    );
    expect(listMembersRes.status).toBe(200);
    const membersBody = (await listMembersRes.json()) as { rows: Array<{ email: string; allowed_sites: string[] }> };
    const added = membersBody.rows.find((r) => r.email === "site.jaipur@example.com");
    expect(added?.allowed_sites).toEqual(["Jaipur Corridor"]);

    const editorAdminForbidden = await apiCall("GET", "/api/v2/admin/members", { email: "lead.alpha@example.com" });
    expect(editorAdminForbidden.status).toBe(403);

    const auditAfterMember = await handleRequest(
      new Request("https://issues.example/api/v2/admin/audit", { headers: { cookie: cookiePair } }),
      publicEnv,
      { now: () => NOW },
    );
    expect(auditAfterMember.status).toBe(200);
    const memberAuditBody = (await auditAfterMember.json()) as { rows: Array<{ action: string; entry_id: string }> };
    expect(memberAuditBody.rows.some((r) => r.action === "member_saved" && r.entry_id === "site.jaipur@example.com")).toBe(true);

    const logoutRes = await handleRequest(
      new Request("https://issues.example/api/v2/auth/logout", { method: "POST" }),
      publicEnv,
      { now: () => NOW },
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("supports Microsoft Entra ID OIDC flow without OTP/passcode and verifies assigned-site session", async () => {
    const msEnv: WorkerEnv = {
      ...TEST_ENV,
      ACCESS_TEAM_DOMAIN: "",
      ACCESS_AUD: "",
      MICROSOFT_TENANT_ID: "tenant-123",
      MICROSOFT_CLIENT_ID: "client-456",
      MICROSOFT_CLIENT_SECRET: "secret-789",
    };

    const cfgRes = await handleRequest(new Request("https://issues.variqo.in/api/v2/auth/config"), msEnv, { now: () => NOW });
    expect(cfgRes.status).toBe(200);
    expect(await cfgRes.json()).toEqual({ microsoft_enabled: true, passcode_enabled: false, access_enabled: false });

    const passDisabled = await handleRequest(
      new Request("https://issues.variqo.in/api/v2/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "admin@example.com", passcode: "test-passcode-1234" }),
      }),
      msEnv,
      { now: () => NOW },
    );
    expect(passDisabled.status).toBe(403);

    const startRes = await handleRequest(
      new Request("https://issues.variqo.in/api/v2/auth/microsoft/start"),
      msEnv,
      { now: () => NOW },
    );
    expect(startRes.status).toBe(302);
    const authRedirect = new URL(startRes.headers.get("location") ?? "");
    expect(authRedirect.origin).toBe("https://login.microsoftonline.com");
    expect(authRedirect.searchParams.get("code_challenge_method")).toBe("S256");
    const state = authRedirect.searchParams.get("state") ?? "";
    const nonce = authRedirect.searchParams.get("nonce") ?? "";
    const oauthCookie = (startRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const signMsIdToken = async (email: string, tokNonce: string): Promise<string> => {
      const nowSec = Math.floor(NOW.getTime() / 1000);
      const head = b64urlJson({ alg: "RS256", kid: KID, typ: "JWT" });
      const body = b64urlJson({
        iss: "https://login.microsoftonline.com/tenant-123/v2.0",
        aud: "client-456",
        email,
        nonce: tokNonce,
        iat: nowSec - 10,
        exp: nowSec + 3600,
      });
      const sig = new Uint8Array(
        await crypto.subtle.sign(
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          privateKey,
          new TextEncoder().encode(`${head}.${body}`),
        ),
      );
      return `${head}.${body}.${b64url(sig)}`;
    };

    const msFetcher = async (targetUrl: string): Promise<Response> => {
      if (targetUrl.endsWith("/discovery/v2.0/keys")) {
        return fakeKeyFetcher();
      }
      const idTok = await signMsIdToken("lead.jaipur@example.com", nonce);
      return new Response(JSON.stringify({ id_token: idTok }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const cbRes = await handleRequest(
      new Request(`https://issues.variqo.in/api/v2/auth/microsoft/callback?code=auth-code-1&state=${encodeURIComponent(state)}`, {
        headers: { cookie: oauthCookie },
      }),
      msEnv,
      { now: () => NOW, keyFetcher: msFetcher },
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("/");
    const cookies = cbRes.headers.getSetCookie();
    const sessPair = cookies.find((c) => c.startsWith("vsi_session="))?.split(";")[0] ?? "";
    expect(sessPair).toContain("vsi_session=");

    const meRes = await handleRequest(
      new Request("https://issues.variqo.in/api/v2/auth/me", { headers: { cookie: sessPair } }),
      msEnv,
      { now: () => NOW },
    );
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as { auth_mode: string; member: { email: string; allowed_sites: string[] } };
    expect(meJson.auth_mode).toBe("microsoft");
    expect(meJson.member.email).toBe("lead.jaipur@example.com");
    expect(meJson.member.allowed_sites).toEqual(["Jaipur Corridor"]);

    // Unknown Microsoft user is rejected cleanly back to /?auth_error=unauthorized_email
    const start2 = await handleRequest(new Request("https://issues.variqo.in/api/v2/auth/microsoft/start"), msEnv, { now: () => NOW });
    const u2 = new URL(start2.headers.get("location") ?? "");
    const nonce2 = u2.searchParams.get("nonce") ?? "";
    const badFetcher = async (targetUrl: string): Promise<Response> => {
      if (targetUrl.endsWith("/discovery/v2.0/keys")) {
        return fakeKeyFetcher();
      }
      return new Response(JSON.stringify({ id_token: await signMsIdToken("stranger@variqo.in", nonce2) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const cbBad = await handleRequest(
      new Request(
        `https://issues.variqo.in/api/v2/auth/microsoft/callback?code=auth-code-2&state=${encodeURIComponent(u2.searchParams.get("state") ?? "")}`,
        { headers: { cookie: (start2.headers.get("set-cookie") ?? "").split(";")[0] ?? "" } },
      ),
      msEnv,
      { now: () => NOW, keyFetcher: badFetcher },
    );
    expect(cbBad.status).toBe(302);
    expect(cbBad.headers.get("location")).toBe("/?auth_error=unauthorized_email");
  });

  it("enforces cross-CEO WhatsApp isolation and dispatches via queue, bridge, and meta transports", async () => {
    expect((await apiCall("GET", "/api/v2/admin/whatsapp/routes", { email: "lead.alpha@example.com" })).status).toBe(403);
    expect((await apiCall("POST", "/api/v2/admin/whatsapp/test", { email: "lead.alpha@example.com", body: { channel_key: "ceo_alpha" } })).status).toBe(403);

    const saveAlpha = await apiCall("POST", "/api/v2/admin/whatsapp/routes", {
      email: "admin@example.com",
      body: {
        channel_key: "ceo_alpha",
        ceo_name: "CEO Alpha",
        ceo_target: "+919811110001",
        cc_targets: [{ name: "GM Sir", target: "+919811110099" }],
        allowed_sites: ["Site Alpha"],
        active: 1,
      },
    });
    expect(saveAlpha.status).toBe(200);

    const saveJaipur = await apiCall("POST", "/api/v2/admin/whatsapp/routes", {
      email: "admin@example.com",
      body: {
        channel_key: "ceo_jaipur",
        ceo_name: "CEO Jaipur",
        ceo_target: "120363000000000001@g.us",
        cc_targets: [{ name: "GM Sir", target: "+919811110099" }],
        allowed_sites: ["Jaipur Corridor"],
        active: 1,
      },
    });
    expect(saveJaipur.status).toBe(200);

    // Cross-CEO isolation conflicts (overlapping site, duplicate CEO target, CC'ing another CEO's exclusive target)
    expect(
      (
        await apiCall("POST", "/api/v2/admin/whatsapp/routes", {
          email: "admin@example.com",
          body: { channel_key: "ceo_jaipur", ceo_name: "CEO Jaipur", ceo_target: "120363000000000001@g.us", allowed_sites: ["Site Alpha"] },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await apiCall("POST", "/api/v2/admin/whatsapp/routes", {
          email: "admin@example.com",
          body: { channel_key: "ceo_jaipur", ceo_name: "CEO Jaipur", ceo_target: "+919811110001", allowed_sites: ["Jaipur Corridor"] },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await apiCall("POST", "/api/v2/admin/whatsapp/routes", {
          email: "admin@example.com",
          body: {
            channel_key: "ceo_jaipur",
            ceo_name: "CEO Jaipur",
            ceo_target: "120363000000000001@g.us",
            cc_targets: [{ name: "Leak", target: "+919811110001" }],
            allowed_sites: ["Jaipur Corridor"],
          },
        })
      ).status,
    ).toBe(409);

    // 1) Saving an issue does NOT fire an instant WhatsApp alert; gm_planning defaults to Mr. Rakesh More
    const queueEnv: WorkerEnv = { ...TEST_ENV, WHATSAPP_TRANSPORT: "queue" };
    const queuedSave = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "lead.alpha@example.com",
      envOverride: queueEnv,
      body: { site_name: "Site Alpha", issue: "Concrete slump variance", criticality: "High", current_status: "Re-testing batch" },
    });
    expect(queuedSave.status).toBe(200);
    expect((queuedSave.body["entry"] as Record<string, unknown>)["gm_planning"]).toBe("Mr. Rakesh More");

    const outboxAfterSave = await apiCall("GET", "/api/v2/runner/outbox", {
      runnerToken: "test-runner-token-not-a-secret",
      runnerClientId: "test-runner-client.access",
    });
    expect((outboxAfterSave.body["items"] as unknown[]).length).toBe(0);

    // Admin Test Ping still dispatches through queue -> runner outbox & ack
    const testPingQueue = await apiCall("POST", "/api/v2/admin/whatsapp/test", {
      email: "admin@example.com",
      envOverride: queueEnv,
      body: { channel_key: "ceo_alpha" },
    });
    expect(testPingQueue.status).toBe(200);

    const outboxRes = await apiCall("GET", "/api/v2/runner/outbox", {
      runnerToken: "test-runner-token-not-a-secret",
      runnerClientId: "test-runner-client.access",
    });
    expect(outboxRes.status).toBe(200);
    const items = outboxRes.body["items"] as Array<{ outbox_id: string; target: string; message_text: string }>;
    expect(items.length).toBe(2);
    expect(items.map((i) => i.target).sort()).toEqual(["+919811110001", "+919811110099"]);
    expect(items[0]?.message_text).toContain("Site Alpha");

    for (const item of items) {
      const ack = await apiCall("POST", "/api/v2/runner/outbox/ack", {
        runnerToken: "test-runner-token-not-a-secret",
        runnerClientId: "test-runner-client.access",
        body: { outbox_id: item.outbox_id, status: "sent", provider_msg_id: `msg_${item.outbox_id}` },
      });
      expect(ack.status).toBe(200);
      expect(ack.body["event_status"]).toBe("sent");
    }
    const outboxAfterAck = await apiCall("GET", "/api/v2/runner/outbox", {
      runnerToken: "test-runner-token-not-a-secret",
      runnerClientId: "test-runner-client.access",
    });
    expect((outboxAfterAck.body["items"] as unknown[]).length).toBe(0);

    // 2) Bridge mode + Cross-CEO leak guard on scheduled 11:11 AM dispatch: mentioning Jaipur Corridor on Site Alpha blocks CEO Alpha send
    const bridgeCalls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
    const bridgeEnv: WorkerEnv = {
      ...TEST_ENV,
      WHATSAPP_TRANSPORT: "bridge",
      WHATSAPP_BRIDGE_URL: "https://bridge.example",
      WHATSAPP_BRIDGE_TOKEN: "bridge-secret",
    };
    const leakSave = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "lead.alpha@example.com",
      envOverride: bridgeEnv,
      body: { site_name: "Site Alpha", issue: "Crane moved from Jaipur Corridor", criticality: "Medium" },
    });
    expect(leakSave.status).toBe(200);
    const bridgeFetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/cdn-cgi/access/certs")) return fakeKeyFetcher();
      bridgeCalls.push({
        url,
        auth: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ message_id: "br-1" }), { status: 200, headers: { "content-type": "application/json" } });
    };
    await env.DB_ISSUES.prepare(
      "INSERT OR REPLACE INTO site_issue_approvals (site_name, approval_date, status, approved_by, approved_by_name, approved_utc, last_sent_utc, last_sent_by) VALUES ('Site Alpha', '2026-12-04', 'approved', 'partner@variqo.in', 'Partner', ?1, '', '')",
    )
      .bind(NOW.toISOString())
      .run();
    await handleScheduledCron("30 4 * * *", bridgeEnv, NOW, bridgeFetcher);
    // CEO Alpha (+919811110001) is blocked from external send; GM Sir (+919811110099) receives without CEO leak
    expect(bridgeCalls.some((c) => c.body["target"] === "+919811110001")).toBe(false);
    expect(bridgeCalls.some((c) => c.body["target"] === "+919811110099")).toBe(true);
    expect(bridgeCalls[0]?.auth).toBe("Bearer bridge-secret");

    // 3) Meta Cloud API mode: sends template to E.164 phone and fails cleanly for @g.us group JID
    const metaCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const metaEnv: WorkerEnv = {
      ...TEST_ENV,
      WHATSAPP_TRANSPORT: "meta",
      META_WHATSAPP_ACCESS_TOKEN: "meta-tok",
      META_WHATSAPP_PHONE_NUMBER_ID: "1234567890",
    };
    const metaTest = await apiCall("POST", "/api/v2/admin/whatsapp/test", {
      email: "admin@example.com",
      envOverride: metaEnv,
      extraFetcher: async (url, init) => {
        metaCalls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
        return new Response(JSON.stringify({ messages: [{ id: "wamid.test1" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      body: { channel_key: "ceo_jaipur" },
    });
    expect(metaTest.status).toBe(200);
    const metaResults = metaTest.body["results"] as Array<{ recipient_role: string; status: string }>;
    expect(metaResults.find((r) => r.recipient_role === "ceo")?.status).toBe("failed");
    expect(metaResults.find((r) => r.recipient_role === "cc")?.status).toBe("sent");
    expect(metaCalls.length).toBe(1);
    expect(metaCalls[0]?.url).toContain("/1234567890/messages");

    const routesView = await apiCall("GET", "/api/v2/admin/whatsapp/routes", { email: "admin@example.com", envOverride: metaEnv });
    expect(routesView.status).toBe(200);
    const events = routesView.body["recent_events"] as Array<{ status: string }>;
    expect(events.some((e) => e.status === "sent")).toBe(true);
    expect(events.some((e) => e.status === "failed")).toBe(true);

    // Timeline = date the issue started: aging counts from it when opened_on is not sent
    const startedSave = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "lead.alpha@example.com",
      body: { site_name: "Site Alpha", issue: "Formwork shortage", criticality: "Medium", timeline: "2026-11-20" },
    });
    expect(startedSave.status).toBe(200);
    const startedEntry = startedSave.body["entry"] as Record<string, unknown>;
    expect(startedEntry["opened_on"]).toBe("2026-11-20");
    expect(startedEntry["aging_days"]).toBe(14);
  });

  it("supports 1-tap R2 site photos, signed links, Resend email PDF, and 9:00 / 9:30 / 10:00 AM cron automation", async () => {
    const adminJwt = await signAccessJwt("admin@example.com");
    const uploadReq = new Request("https://issues.example/api/v2/photos?site=Site%20Alpha", {
      method: "POST",
      headers: {
        "Cf-Access-Jwt-Assertion": adminJwt,
        "content-type": "image/png",
      },
      body: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]),
    });
    const uploadRes = await handleRequest(uploadReq, TEST_ENV, { now: () => NOW, keyFetcher: fakeKeyFetcher });
    expect(uploadRes.status).toBe(200);
    const uploadJson = (await uploadRes.json()) as { photo_key: string; photo_url: string };
    expect(uploadJson.photo_key).toMatch(/^PH_/);

    const savedPhotoIssue = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "admin@example.com",
      body: {
        site_name: "Site Alpha",
        issue: "Anchor bolt alignment check",
        criticality: "High",
        photo_key: uploadJson.photo_key,
      },
    });
    expect(savedPhotoIssue.status).toBe(200);
    const savedEntry = savedPhotoIssue.body["entry"] as Record<string, unknown>;
    expect(savedEntry["photo_key"]).toBe(uploadJson.photo_key);

    // Fetch photo with Access auth
    const fetchPhotoRes = await handleRequest(
      new Request(`https://issues.example${uploadJson.photo_url}`, {
        headers: { "Cf-Access-Jwt-Assertion": adminJwt },
      }),
      TEST_ENV,
      { now: () => NOW, keyFetcher: fakeKeyFetcher },
    );
    expect(fetchPhotoRes.status).toBe(200);
    expect(fetchPhotoRes.headers.get("content-type")).toBe("image/png");

    // Update existing CEO channel (ceo_alpha -> Site Alpha) with ceo_email and trigger 10:30 AM cron with Resend email transport
    const chSave = await apiCall("POST", "/api/v2/admin/whatsapp/routes", {
      email: "admin@example.com",
      body: {
        channel_key: "ceo_alpha",
        ceo_name: "CEO Alpha",
        ceo_target: "+919811110055",
        ceo_email: "ceo.alpha@client.example",
        allowed_sites: ["Site Alpha"],
        active: 1,
      },
    });
    expect(chSave.status).toBe(200);

    const resendCalls: Array<{ to: unknown; subject: string; attachments: unknown }> = [];
    const autoEnv: WorkerEnv = {
      ...TEST_ENV,
      WHATSAPP_TRANSPORT: "queue",
      EMAIL_TRANSPORT: "resend",
      RESEND_API_KEY: "re_test_123",
      GM_PLANNING_EMAIL: "gm.planning@client.example",
      LEADERSHIP_EMAILS: "partner@example.com,ed@example.com",
    };
    const autoFetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url === "https://api.resend.com/emails") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { to: unknown; subject: string; attachments?: unknown };
        resendCalls.push({ to: parsed.to, subject: parsed.subject, attachments: parsed.attachments ?? null });
        return new Response(JSON.stringify({ id: "email_msg_1" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return fakeKeyFetcher();
    };

    await handleScheduledCron("30 3 * * *", autoEnv, NOW, autoFetcher);
    await handleScheduledCron("0 4 * * *", autoEnv, NOW, autoFetcher);
    await env.DB_ISSUES.prepare(
      "INSERT OR REPLACE INTO site_issue_approvals (site_name, approval_date, status, approved_by, approved_by_name, approved_utc, last_sent_utc, last_sent_by) VALUES ('Site Alpha', '2026-12-04', 'approved', 'partner@variqo.in', 'Partner', ?1, '', '')",
    )
      .bind(NOW.toISOString())
      .run();
    await handleScheduledCron("30 4 * * *", autoEnv, NOW, autoFetcher);

    expect(resendCalls.some((c) => JSON.stringify(c.to).includes("ceo.alpha@client.example") && Array.isArray(c.attachments))).toBe(true);
    expect(resendCalls.some((c) => JSON.stringify(c.to).includes("gm.planning@client.example") && Array.isArray(c.attachments))).toBe(true);
    expect(resendCalls.some((c) => JSON.stringify(c.to).includes("partner@example.com"))).toBe(true);

    // Dashboard returns compliance, recent_runs, and signed PDF archive link that streams %PDF-1.4
    const dash = await apiCall("GET", "/api/v2/admin/automation", { email: "admin@example.com", envOverride: autoEnv });
    expect(dash.status).toBe(200);
    const runs = dash.body["recent_runs"] as Array<{ run_type: string; status: string }>;
    expect(runs.map((r) => r.run_type)).toEqual(expect.arrayContaining(["site_nudge", "leadership_digest", "daily_client_brief"]));
    const dispatches = dash.body["recent_dispatches"] as Array<{ pdf_url?: string }>;
    const signedUrl = dispatches.find((d) => typeof d.pdf_url === "string" && d.pdf_url.includes("sig="))?.pdf_url;
    expect(signedUrl).toBeDefined();

    const pdfPath = new URL(signedUrl as string);
    const pdfRes = await handleRequest(
      new Request(`https://issues.example${pdfPath.pathname}${pdfPath.search}`),
      autoEnv,
      { now: () => NOW, keyFetcher: autoFetcher },
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    const pdfHead = new TextDecoder().decode((await pdfRes.arrayBuffer()).slice(0, 8));
    expect(pdfHead).toContain("%PDF-1.4");
  });

  it("saves issues with only site + issue (all optional fields & start date blank), clears dates on edit, and renders blank fields in PDF", async () => {
    const adminJwt = await signAccessJwt("admin@example.com");
    const created = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "admin@example.com",
      body: {
        site_name: "Site BlankCheck",
        issue: "Culvert slab reinforcement detail awaited",
        criticality: "",
        timeline: null,
        opened_on: "",
        responsibility: "",
        impact: "",
        current_status: "",
        action_required: "",
      },
    });
    expect(created.status).toBe(200);
    const saved = created.body["entry"] as Record<string, unknown>;
    expect(saved["criticality"]).toBe("");
    expect(saved["timeline"]).toBeNull();
    expect(saved["opened_on"]).toBe("");
    expect(saved["responsibility"]).toBe("");
    expect(saved["impact"]).toBe("");
    expect(saved["current_status"]).toBe("");
    expect(saved["action_required"]).toBe("");
    expect(saved["aging_days"]).toBe(0);

    const fetched = await apiCall("GET", "/api/v2/forms/site_issues?site=Site%20BlankCheck", { email: "admin@example.com" });
    expect(fetched.status).toBe(200);
    const listedRows = fetched.body["rows"] as Array<Record<string, unknown>>;
    const blankListed = listedRows.find((r) => r["entry_id"] === saved["entry_id"]);
    expect(blankListed).toBeDefined();
    expect(blankListed?.["opened_on"]).toBe("");
    expect(blankListed?.["timeline"]).toBeNull();
    expect(blankListed?.["start_date_unset"]).toBeUndefined();

    const pdfRes = await handleRequest(
      new Request("https://issues.example/api/v2/forms/site_issues/pdf?site=Site%20BlankCheck", {
        headers: { "Cf-Access-Jwt-Assertion": adminJwt },
      }),
      TEST_ENV,
      { now: () => NOW, keyFetcher: fakeKeyFetcher },
    );
    expect(pdfRes.status).toBe(200);
    const pdfRaw = new TextDecoder("latin1").decode(await pdfRes.arrayBuffer());
    expect(pdfRaw.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfRaw).toContain("(Culvert slab reinforcement detail awaited)");
    expect(pdfRaw).toContain("(Current status)");
    expect(pdfRaw).not.toContain("(Action required)");
    expect(pdfRaw).toContain("(Responsibility)");
    expect(pdfRaw).toContain("(Start date)");
    expect(pdfRaw).not.toContain("PRIORITY NOT SET");
    expect(pdfRaw).not.toContain("Waiting for an update from site");
    expect(pdfRaw).not.toContain("Not assigned yet");
    expect(pdfRaw).not.toContain("Opened today");

    // Edit an existing dated issue and clear its start date
    const dated = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "admin@example.com",
      body: { site_name: "Site BlankCheck", issue: "Dated issue", opened_on: "2026-11-25", timeline: "2026-11-25" },
    });
    expect(dated.status).toBe(200);
    const datedEntry = dated.body["entry"] as Record<string, unknown>;
    expect(datedEntry["opened_on"]).toBe("2026-11-25");

    const cleared = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "admin@example.com",
      body: {
        site_name: "Site BlankCheck",
        issue: "Dated issue",
        opened_on: "",
        timeline: null,
        supersedes: datedEntry["entry_id"],
      },
    });
    expect(cleared.status).toBe(200);
    const clearedEntry = cleared.body["entry"] as Record<string, unknown>;
    expect(clearedEntry["opened_on"]).toBe("");
    expect(clearedEntry["timeline"]).toBeNull();
    expect(clearedEntry["aging_days"]).toBe(0);

    // Save optional action_required and verify it persists and renders in PDF
    const withAction = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "admin@example.com",
      body: {
        site_name: "Site BlankCheck",
        issue: "Dated issue",
        action_required: "Issue revised BBS by Friday",
        supersedes: clearedEntry["entry_id"],
      },
    });
    expect(withAction.status).toBe(200);
    expect((withAction.body["entry"] as Record<string, unknown>)["action_required"]).toBe("Issue revised BBS by Friday");

    const pdfWithActionRes = await handleRequest(
      new Request("https://issues.example/api/v2/forms/site_issues/pdf?site=Site%20BlankCheck", {
        headers: { "Cf-Access-Jwt-Assertion": adminJwt },
      }),
      TEST_ENV,
      { now: () => NOW, keyFetcher: fakeKeyFetcher },
    );
    const pdfWithActionRaw = new TextDecoder("latin1").decode(await pdfWithActionRes.arrayBuffer());
    expect(pdfWithActionRaw).toContain("(Action required)");
    expect(pdfWithActionRaw).toContain("(Issue revised BBS by Friday)");
  });

  it("sorts issues site-wise (High+oldest -> Medium) and supports backend site, priority, min_aging, and search filters", async () => {
    const create = (body: Record<string, unknown>) =>
      apiCall("POST", "/api/v2/forms/site_issues", { email: "admin@example.com", body });
    await create({ site_name: "SortSiteA", issue: "A medium old", criticality: "Medium", opened_on: "2026-11-01", timeline: "2026-11-01" });
    await create({ site_name: "SortSiteA", issue: "A high recent", criticality: "High", opened_on: "2026-12-01", timeline: "2026-12-01" });
    await create({ site_name: "SortSiteA", issue: "A high oldest", criticality: "High", opened_on: "2026-11-10", timeline: "2026-11-10" });
    await create({ site_name: "SortSiteB", issue: "B high single", criticality: "High", opened_on: "2026-11-05", timeline: "2026-11-05" });

    const allRes = await apiCall("GET", "/api/v2/forms/site_issues", { email: "admin@example.com" });
    expect(allRes.status).toBe(200);
    const allRows = (allRes.body["rows"] as Array<Record<string, unknown>>).filter(
      (r) => r["site_name"] === "SortSiteA" || r["site_name"] === "SortSiteB",
    );
    expect(allRows.map((r) => r["issue"])).toEqual(["A high oldest", "A high recent", "A medium old", "B high single"]);

    // Case-insensitive site filter + criticality + min_aging + search query
    const filtered = await apiCall(
      "GET",
      "/api/v2/forms/site_issues?site=sortsitea&criticality=High&min_aging=14&q=oldest",
      { email: "admin@example.com" },
    );
    expect(filtered.status).toBe(200);
    const filteredRows = filtered.body["rows"] as Array<Record<string, unknown>>;
    expect(filteredRows.map((r) => r["issue"])).toEqual(["A high oldest"]);
  });

  it("uses indexed query plans with zero full table scans across all SQL queries", async () => {
    for (const [name, sql] of Object.entries(TEST_ENV.TEST_SQL_FILES)) {
      if (sql.trimStart().toUpperCase().startsWith("INSERT")) {
        continue;
      }
      const paramMatches = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
      const count = Math.max(0, ...paramMatches);
      const params = Array.from({ length: count }, () => "x");
      const plan = await env.DB_ISSUES.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all<{ detail: string }>();
      const scans = plan.results
        .map((r) => r.detail)
        .filter((d) => /^\s*SCAN\b/.test(d) && d.trim() !== "SCAN CONSTANT ROW");
      expect(scans, `${name}: ${plan.results.map((r) => r.detail).join(" | ")}`).toEqual([]);
    }
  });
});
