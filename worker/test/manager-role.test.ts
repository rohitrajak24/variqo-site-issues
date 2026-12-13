// Tests for `manager` role: all-sites read-only across Web API, WhatsApp `Hi` + PDFs, and read-only FYIs.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { resolvePartnerEdReviewers } from "../src/approval-gate";
import { handleScheduledCron } from "../src/automation";
import type { WorkerEnv } from "../src/auth";
import { handleRequest } from "../src/index";

const TEST_ENV = env as unknown as WorkerEnv;
const NOW = new Date("2026-12-08T04:00:00Z"); // 09:30 AM IST
const TEAM_DOMAIN = "https://test-team.invalid";
const AUD = "test-audience-tag";
const KID = "test-key-mgr";
const MANAGER_PHONE = "+919900001234";
const ADMIN_PHONE = "+919900001111";
const APPROVER_PHONE = "+919900002222";
const EDITOR_PHONE = "+919900003333";

let privateKey: CryptoKey;
let publicJwk: JsonWebKey;

function b64url(bytes: Uint8Array): string {
  const bin = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function b64urlJson(value: unknown): string {
  return b64url(new TextEncoder().encode(JSON.stringify(value)));
}

async function signAccessJwt(email: string): Promise<string> {
  const nowSec = Math.floor(NOW.getTime() / 1000);
  const head = b64urlJson({ alg: "RS256", kid: KID, typ: "JWT" });
  const body = b64urlJson({ iss: TEAM_DOMAIN, aud: [AUD], type: "app", email, iat: nowSec - 60, exp: nowSec + 3600 });
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, privateKey, new TextEncoder().encode(`${head}.${body}`)),
  );
  return `${head}.${body}.${b64url(sig)}`;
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
  opts: { email?: string; body?: unknown; rawBody?: string; contentType?: string } = {},
): Promise<{ status: number; body: unknown; headers: Headers }> {
  const headers = new Headers();
  if (opts.email !== undefined) headers.set("Cf-Access-Jwt-Assertion", await signAccessJwt(opts.email));
  if (opts.body !== undefined) headers.set("content-type", "application/json");
  if (opts.contentType !== undefined) headers.set("content-type", opts.contentType);
  const req = new Request(`https://issues.example${path}`, {
    method,
    headers,
    ...(opts.rawBody !== undefined ? { body: opts.rawBody } : opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const res = await handleRequest(req, TEST_ENV, { now: () => NOW, keyFetcher: fakeKeyFetcher });
  const ct = res.headers.get("content-type") ?? "";
  const parsed = ct.includes("application/json") ? await res.json() : await res.arrayBuffer();
  return { status: res.status, body: parsed, headers: res.headers };
}

interface OutboundMetaCall {
  readonly url: string;
  readonly payload: Record<string, unknown>;
}

async function sendWaWebhook(
  fromPhone: string,
  opts: { text?: string; buttonId?: string; buttonTitle?: string } = {},
): Promise<{ status: number; calls: OutboundMetaCall[] }> {
  const calls: OutboundMetaCall[] = [];
  const message: Record<string, unknown> = {
    id: `wamid_${crypto.randomUUID()}`,
    from: fromPhone.replace(/^\+/, ""),
    type: opts.buttonId !== undefined ? "interactive" : "text",
    ...(opts.buttonId !== undefined
      ? { interactive: { type: "button_reply", button_reply: { id: opts.buttonId, title: opts.buttonTitle ?? opts.buttonId } } }
      : { text: { body: opts.text ?? "hi" } }),
  };
  const payload = {
    entry: [{ changes: [{ value: { contacts: [{ profile: { name: "Test User" } }], messages: [message] } }] }],
  };
  const req = new Request("https://issues.example/api/v2/whatsapp/webhook", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const fetcher = async (url: string, init?: RequestInit): Promise<Response> => {
    if (url.endsWith("/cdn-cgi/access/certs")) return fakeKeyFetcher();
    if (url.includes("/media")) {
      return new Response(JSON.stringify({ id: "media_1" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const raw = typeof init?.body === "string" ? init.body : "{}";
    calls.push({ url, payload: JSON.parse(raw) as Record<string, unknown> });
    return new Response(JSON.stringify({ messages: [{ id: `out_${calls.length}` }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const metaEnv: WorkerEnv = {
    ...TEST_ENV,
    WHATSAPP_TRANSPORT: "meta",
    META_WHATSAPP_ACCESS_TOKEN: "test-meta-token",
    META_WHATSAPP_PHONE_NUMBER_ID: "123456789",
    META_APP_SECRET: "",
  };
  const res = await handleRequest(req, metaEnv, { now: () => NOW, keyFetcher: fetcher });
  return { status: res.status, calls };
}

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  privateKey = pair.privateKey;
  publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;

  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(
      "INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)",
    ).bind("partner@variqo.in", "Vinay Sir", "admin", APPROVER_PHONE, "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)",
    ).bind("rohit.rajak@variqo.in", "Rohit Rajak", "admin", ADMIN_PHONE, "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)",
    ).bind("manager@variqo.in", "Manager User", "manager", MANAGER_PHONE, "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)",
    ).bind("site.slb@variqo.in", "Site Lead", "editor", EDITOR_PHONE, "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT OR IGNORE INTO member_sites (email, site_name, created_at) VALUES (?1, ?2, ?3)",
    ).bind("site.slb@variqo.in", "SLB", "2026-12-01T00:00:00Z"),
    env.DB_ISSUES.prepare(
      "INSERT OR IGNORE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES ('ceo_alpha', 'CEO Alpha', '+919900009999', '', '[]', 1, '2026-12-01T00:00:00Z', 'rohit.rajak@variqo.in')",
    ),
    env.DB_ISSUES.prepare(
      "INSERT OR IGNORE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('SLB', 'ceo_alpha', '2026-12-01T00:00:00Z')",
    ),
    env.DB_ISSUES.prepare(
      "INSERT OR IGNORE INTO site_issue_updates (entry_id, issue_key, site_name, issue, timeline, responsibility, opened_on, criticality, impact, current_status, ceo_name, gm_planning, resolved, supersedes, entered_by, entered_utc) VALUES ('SI_MGR_1', 'IK_MGR_1', 'SLB', 'Pier P14 drawing awaited', '2026-12-10', 'A. Sharma', '2026-12-01', 'High', 'Delay', 'Pending', 'CEO Alpha', 'Mr. Rakesh More', 0, NULL, 'site.slb@variqo.in', '2026-12-07T06:00:00Z')",
    ),
    env.DB_ISSUES.prepare(
      "INSERT OR IGNORE INTO site_progress_reports (report_id, site_name, report_date, plan_month_cr, plan_till_date_cr, achieved_till_date_cr, achieved_day_cr, activities_json, remarks, card_r2_key, entered_by, entered_utc, is_current, approval_status) VALUES ('PR_MGR_1', 'SLB', '2026-12-07', 50, 25, 20, 1, '[{\"name\":\"Piling\",\"unit\":\"Nos\",\"plan_ftm\":10,\"ach_ftm\":8,\"ach_day\":1}]', 'On track', '', 'site.slb@variqo.in', '2026-12-08T03:00:00Z', 1, 'pending')",
    ),
  ]);
});

describe("manager role (read-only admin scope across Web & WhatsApp)", () => {
  it("allows manager all-sites read access across every GET endpoint", async () => {
    const meRes = await apiCall("GET", "/api/v2/auth/me", { email: "manager@variqo.in" });
    expect(meRes.status).toBe(200);
    const me = (meRes.body as { member: Record<string, unknown> }).member;
    expect(me["role"]).toBe("manager");
    expect(me["allowed_sites"]).toBeNull();
    expect(me["is_final_approver"]).toBe(false);

    const readRoutes = [
      "/api/v2/forms/site_issues",
      "/api/v2/forms/site_issues/pdf?site=SLB",
      "/api/v2/progress",
      "/api/v2/progress/pdf?id=PR_MGR_1",
      "/api/v2/admin/members",
      "/api/v2/admin/audit",
      "/api/v2/admin/whatsapp/routes",
      "/api/v2/admin/automation",
      "/api/v2/admin/client-messages",
      "/api/v2/admin/issues/approvals",
    ];
    for (const path of readRoutes) {
      const res = await apiCall("GET", path, { email: "manager@variqo.in" });
      expect(res.status, `GET ${path} should succeed for manager`).toBe(200);
    }
  });

  it("blocks manager with 403 on every write, delete, hold, approval, send, and admin mutation endpoint", async () => {
    const blockedCalls: Array<{ method: string; path: string; body?: unknown }> = [
      { method: "POST", path: "/api/v2/forms/site_issues", body: { site_name: "SLB", issue: "Attempt", opened_on: "2026-12-08" } },
      { method: "DELETE", path: "/api/v2/forms/site_issues?entry_id=SI_MGR_1" },
      { method: "POST", path: "/api/v2/forms/site_issues/delete", body: { entry_id: "SI_MGR_1" } },
      { method: "POST", path: "/api/v2/forms/site_issues/submit-review", body: { site_name: "SLB" } },
      { method: "POST", path: "/api/v2/admin/issues/hold", body: { entry_id: "SI_MGR_1", client_hold: 1 } },
      { method: "POST", path: "/api/v2/admin/issues/approve", body: { site_name: "SLB", decision: "approved" } },
      { method: "POST", path: "/api/v2/admin/issues/send", body: { site_name: "SLB", audience: "self" } },
      { method: "POST", path: "/api/v2/progress", body: { site_name: "SLB", report_date: "2026-12-07", plan_month_cr: 10, plan_till_date_cr: 5, achieved_till_date_cr: 4, achieved_day_cr: 1, activities: [{ name: "Piling", unit: "Nos", plan_ftm: 10, ach_ftm: 4, ach_day: 1 }] } },
      { method: "DELETE", path: "/api/v2/progress?report_id=PR_MGR_1" },
      { method: "POST", path: "/api/v2/progress/delete", body: { report_id: "PR_MGR_1" } },
      { method: "POST", path: "/api/v2/progress/review", body: { report_id: "PR_MGR_1", decision: "held", feedback: "x" } },
      { method: "POST", path: "/api/v2/progress/send", body: { report_id: "PR_MGR_1", audience: "self" } },
      { method: "POST", path: "/api/v2/admin/members", body: { email: "new@variqo.in", name: "New", role: "viewer" } },
      { method: "POST", path: "/api/v2/admin/whatsapp/routes", body: { channel_key: "ceo_alpha", ceo_name: "X", allowed_sites: ["SLB"] } },
      { method: "POST", path: "/api/v2/admin/whatsapp/test", body: { channel_key: "ceo_alpha" } },
      { method: "POST", path: "/api/v2/admin/automation/run", body: { job: "site_nudge" } },
    ];
    for (const c of blockedCalls) {
      const res = await apiCall(c.method, c.path, { email: "manager@variqo.in", ...(c.body === undefined ? {} : { body: c.body }) });
      expect(res.status, `${c.method} ${c.path} must return 403 for manager`).toBe(403);
    }
    const photoRes = await apiCall("POST", "/api/v2/photos", { email: "manager@variqo.in", rawBody: "abc", contentType: "image/png" });
    expect(photoRes.status).toBe(403);
  });

  it("supports WhatsApp Hi + read-only PDFs for manager while blocking write/approval commands", async () => {
    const hi = await sendWaWebhook(MANAGER_PHONE, { text: "hi" });
    expect(hi.status).toBe(200);
    expect(hi.calls).toHaveLength(1);
    const inter = hi.calls[0]!.payload["interactive"] as { body?: { text?: string }; action?: { buttons?: Array<{ reply: { id: string; title: string } }> } };
    expect(inter.body?.text).toContain("Read-Only");
    expect(inter.action?.buttons?.map((b) => b.reply.id)).toEqual(["mgr:sites_menu", "mgr:full_pdf"]);

    const sites = await sendWaWebhook(MANAGER_PHONE, { buttonId: "mgr:sites_menu", buttonTitle: "Pick a Site PDF" });
    expect(sites.status).toBe(200);
    expect(sites.calls[0]!.payload["type"]).toBe("interactive");

    const sitePdf = await sendWaWebhook(MANAGER_PHONE, { text: "SLB" });
    expect(sitePdf.status).toBe(200);
    expect(sitePdf.calls.some((c) => c.payload["type"] === "document")).toBe(true);

    const beforeIssues = await env.DB_ISSUES.prepare("SELECT COUNT(*) AS cnt FROM site_issue_updates").first<{ cnt: number }>();
    const beforeClientMsgs = await env.DB_ISSUES.prepare("SELECT COUNT(*) AS cnt FROM client_whatsapp_messages").first<{ cnt: number }>();
    for (const writeAttempt of [
      { text: "approve" },
      { text: "issues" },
      { text: "progress" },
      { buttonId: "adm:approve:PR_MGR_1" },
      { buttonId: "iss_new:SLB" },
    ]) {
      const blocked = await sendWaWebhook(MANAGER_PHONE, writeAttempt);
      expect(blocked.status).toBe(200);
      expect(blocked.calls).toHaveLength(1);
      const b = blocked.calls[0]!.payload["interactive"] as { body?: { text?: string }; action?: { buttons?: Array<{ reply: { id: string } }> } };
      expect(b.body?.text).toContain("Read-only access");
      expect(b.action?.buttons?.map((x) => x.reply.id)).toEqual(["mgr:sites_menu", "mgr:full_pdf"]);
    }
    const afterIssues = await env.DB_ISSUES.prepare("SELECT COUNT(*) AS cnt FROM site_issue_updates").first<{ cnt: number }>();
    const afterClientMsgs = await env.DB_ISSUES.prepare("SELECT COUNT(*) AS cnt FROM client_whatsapp_messages").first<{ cnt: number }>();
    expect(afterIssues?.cnt).toBe(beforeIssues?.cnt);
    expect(afterClientMsgs?.cnt).toBe(beforeClientMsgs?.cnt);
  });

  it("sends manager read-only leadership FYI alerts (without approval buttons) and keeps admin/approver roles working", async () => {
    const sentTo: Array<{ to: string; type: string; bodyText: string; hasApproveBtn: boolean }> = [];
    const fetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/cdn-cgi/access/certs")) return fakeKeyFetcher();
      if (url.includes("/media")) return new Response(JSON.stringify({ id: "m_1" }), { status: 200 });
      const p = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        to?: string;
        type?: string;
        text?: { body?: string };
        interactive?: { action?: { buttons?: Array<{ reply?: { id?: string } }> } };
      };
      const btnIds = p.interactive?.action?.buttons?.map((b) => b.reply?.id ?? "") ?? [];
      sentTo.push({ to: p.to ?? "", type: p.type ?? "", bodyText: p.text?.body ?? "", hasApproveBtn: btnIds.some((id) => id.startsWith("adm:approve")) });
      return new Response(JSON.stringify({ messages: [{ id: `m_${sentTo.length}` }] }), { status: 200 });
    };
    const metaEnv: WorkerEnv = {
      ...TEST_ENV,
      WHATSAPP_TRANSPORT: "meta",
      META_WHATSAPP_ACCESS_TOKEN: "test-token",
      META_WHATSAPP_PHONE_NUMBER_ID: "123456789",
      META_APP_SECRET: "",
    };
    await handleScheduledCron("0 4 * * *", metaEnv, NOW, fetcher);
    const mgrMessages = sentTo.filter((m) => `+${m.to}` === MANAGER_PHONE);
    expect(mgrMessages.length).toBeGreaterThan(0);
    expect(mgrMessages.every((m) => !m.hasApproveBtn)).toBe(true);

    // Admin (Rohit) can still save a member as manager; Partner can still approve.
    const adminSave = await apiCall("POST", "/api/v2/admin/members", {
      email: "rohit.rajak@variqo.in",
      body: { email: "manager@variqo.in", name: "Manager User", role: "manager", whatsapp_phone: MANAGER_PHONE, allowed_sites: [] },
    });
    expect(adminSave.status).toBe(200);
    const approveRes = await apiCall("POST", "/api/v2/admin/issues/approve", {
      email: "partner@variqo.in",
      body: { site_name: "SLB", decision: "approved" },
    });
    expect(approveRes.status).toBe(200);
  });

  it("grants projects@variqo.in admin + final approver + all-site update access across Web & WhatsApp", async () => {
    const PROJECTS_PHONE = "+919900004444";
    await env.DB_ISSUES.batch([
      env.DB_ISSUES.prepare(
        "INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)",
      ).bind("projects@variqo.in", "Prince Sir", "admin", PROJECTS_PHONE, "2026-12-01T00:00:00Z"),
      env.DB_ISSUES.prepare(
        "INSERT OR IGNORE INTO member_sites (email, site_name, created_at) VALUES (?1, ?2, ?3)",
      ).bind("projects@variqo.in", "NAB", "2026-12-01T00:00:00Z"),
      env.DB_ISSUES.prepare(
        "INSERT OR IGNORE INTO site_progress_reports (report_id, site_name, report_date, plan_month_cr, plan_till_date_cr, achieved_till_date_cr, achieved_day_cr, activities_json, remarks, card_r2_key, entered_by, entered_utc, is_current, approval_status) VALUES ('PR_PROJ_1', 'SLB', '2026-12-08', 50, 25, 22, 1, '[{\"name\":\"Piling\",\"unit\":\"Nos\",\"plan_ftm\":10,\"ach_ftm\":9,\"ach_day\":1}]', 'Good progress', '', 'site.slb@variqo.in', '2026-12-08T03:00:00Z', 1, 'pending')",
      ),
    ]);

    const reviewers = resolvePartnerEdReviewers([
      { email: "partner@variqo.in", name: "Vinay Sir", role: "admin", active: 1, whatsapp_phone: APPROVER_PHONE, allowed_sites: [] },
      { email: "projects@variqo.in", name: "Prince Sir", role: "admin", active: 1, whatsapp_phone: PROJECTS_PHONE, allowed_sites: ["NAB"] },
    ]);
    expect(reviewers.some((r) => r.email === "projects@variqo.in" && r.phone === PROJECTS_PHONE)).toBe(true);

    const meRes = await apiCall("GET", "/api/v2/auth/me", { email: "projects@variqo.in" });
    expect(meRes.status).toBe(200);
    const me = (meRes.body as { member: Record<string, unknown> }).member;
    expect(me["role"]).toBe("admin");
    expect(me["allowed_sites"]).toBeNull();
    expect(me["is_final_approver"]).toBe(true);

    const waHi = await sendWaWebhook(PROJECTS_PHONE, { text: "Hi" });
    expect(waHi.status).toBe(200);
    expect(waHi.calls).toHaveLength(1);
    const hiInteractive = waHi.calls[0]!.payload["interactive"] as { action?: { buttons?: Array<{ reply: { id: string; title: string } }> } };
    expect(hiInteractive.action?.buttons?.[0]?.reply.id).toBe("adm:pending_approvals");
    expect(hiInteractive.action?.buttons?.[0]?.reply.title).toBe("Pending Approvals");

    const createAnySite = await apiCall("POST", "/api/v2/forms/site_issues", {
      email: "projects@variqo.in",
      body: { site_name: "LBG", issue: "Sub-base aggregate supply check", criticality: "Medium" },
    });
    expect(createAnySite.status).toBe(200);

    const approveIssue = await apiCall("POST", "/api/v2/admin/issues/approve", {
      email: "projects@variqo.in",
      body: { site_name: "SLB", decision: "approved" },
    });
    expect(approveIssue.status).toBe(200);

    const approveProg = await apiCall("POST", "/api/v2/progress/review", {
      email: "projects@variqo.in",
      body: { report_id: "PR_PROJ_1", decision: "approved", feedback: "" },
    });
    expect(approveProg.status).toBe(200);
  });
});
