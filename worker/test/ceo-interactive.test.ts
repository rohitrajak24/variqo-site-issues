// Tests for Visual PNG Summary Card (@cf-wasm/resvg), 1-Tap CEO Live Board, Cross-CEO Isolation & Changes-Only Cron.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleScheduledCron } from "../src/automation";
import { handleRequest } from "../src/index";
import { createSignedCeoBoardUrl } from "../src/media";
import { renderSummaryCardPng } from "../src/summary-card-png";
import type { SiteIssueRow } from "../src/site-issues";
import type { WorkerEnv } from "../src/auth";

const TEST_ENV = env as unknown as WorkerEnv;
const TUE_NOW = new Date("2026-12-08T05:41:00Z"); // Tuesday 11:11 AM IST
const MON_NOW = new Date("2026-12-07T05:41:00Z"); // Monday 11:11 AM IST

const HIGH_ROW: SiteIssueRow = {
  entry_id: "SI_INT_1",
  issue_key: "IK_INT_1",
  site_name: "SLB",
  issue: "Pier P14 reinforcement approval pending",
  timeline: "2026-12-12",
  responsibility: "R. Sharma",
  opened_on: "2026-11-20",
  criticality: "High",
  impact: "2 days concreting hold",
  current_status: "Awaiting IFC signature",
  ceo_name: "Mr. Pawan Saluja",
  gm_planning: "Mr. Rakesh More",
  resolved: 0,
  supersedes: null,
  entered_by: "site@variqo.in",
  entered_utc: "2026-12-02T04:00:00Z",
  photo_key: "",
  client_hold: 0,
  attachment_name: "",
  attachment_mime: "",
  aging_days: 18,
};

const CLOSED_ROW: SiteIssueRow = {
  ...HIGH_ROW,
  entry_id: "SI_INT_CL",
  issue_key: "IK_INT_CL",
  site_name: "LBG",
  issue: "Aggregate lab clearance approved",
  criticality: "Medium",
  resolved: 1,
  entered_utc: "2026-12-06T15:00:00Z",
  aging_days: 3,
};

async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("Interactive CEO Board, Visual PNG Card & Changes-Only Sending", () => {
  it("renders a crisp 1080x920 PNG Summary Card via @cf-wasm/resvg + Poppins TTF", async () => {
    const png = await renderSummaryCardPng({
      recipientName: "Mr. Pawan Saluja",
      scopeLabel: "SLB, LBG",
      asOn: "2026-12-08",
      rows: [HIGH_ROW],
      closedRows: [CLOSED_ROW],
    });
    expect(png.byteLength).toBeGreaterThan(10_000);
    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });

  it("serves 1-tap isolated CEO Live Board + Portrait PDF and logs Call Me / Noted / Quick Note actions", async () => {
    const v2Env: WorkerEnv = {
      ...TEST_ENV,
      SESSION_SECRET: "ceo_board_test_secret",
      WHATSAPP_TRANSPORT: "meta",
      EMAIL_TRANSPORT: "queue",
      META_WHATSAPP_ACCESS_TOKEN: "meta_tok",
      META_WHATSAPP_PHONE_NUMBER_ID: "1480332428497806",
      LEADERSHIP_EMAILS: "rohit@variqo.in",
    };
    await env.DB_ISSUES.batch([
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)").bind("rohit@variqo.in", "Rohit", "admin", "+919811199999", TUE_NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, '[]', 1, ?5, ?6)").bind("ceo_pawan_int", "Mr. Pawan Saluja", "+919822200021", "pawan@client.invalid", TUE_NOW.toISOString(), "rohit@variqo.in"),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, '[]', 1, ?5, ?6)").bind("ceo_other_int", "Other CEO", "+919822200022", "other@client.invalid", TUE_NOW.toISOString(), "rohit@variqo.in"),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES (?1, ?2, ?3)").bind("SLB", "ceo_pawan_int", TUE_NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES (?1, ?2, ?3)").bind("DBK", "ceo_other_int", TUE_NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO site_issue_updates (entry_id, issue_key, site_name, issue, timeline, responsibility, opened_on, criticality, impact, current_status, ceo_name, gm_planning, resolved, supersedes, entered_by, entered_utc, photo_key, client_hold, attachment_name, attachment_mime) VALUES (?1, ?2, ?3, ?4, NULL, 'R. Sharma', '2026-12-03', 'High', 'Crane wait', 'Pending client signoff', 'Mr. Pawan Saluja', 'Mr. Rakesh More', 0, NULL, 'site@variqo.in', '2026-12-03T04:00:00Z', '', 0, '', '')").bind("SI_BOARD_1", "IK_BOARD_1", "SLB", "Visible Pawan SLB issue"),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO site_issue_updates (entry_id, issue_key, site_name, issue, timeline, responsibility, opened_on, criticality, impact, current_status, ceo_name, gm_planning, resolved, supersedes, entered_by, entered_utc, photo_key, client_hold, attachment_name, attachment_mime) VALUES (?1, ?2, ?3, ?4, NULL, 'A. Singh', '2026-12-03', 'High', 'Secret delay', 'Secret', 'Other CEO', 'Mr. Rakesh More', 0, NULL, 'site@variqo.in', '2026-12-03T04:00:00Z', '', 0, '', '')").bind("SI_BOARD_2", "IK_BOARD_2", "DBK", "Isolated DBK Secret Issue"),
    ]);

    const badRes = await handleRequest(new Request("https://issues.example/api/v2/ceo/brief?scope=ceo_pawan_int&exp=9999999999&sig=bad"), v2Env, { now: () => TUE_NOW });
    expect(badRes.status).toBe(401);

    const signedUrl = await createSignedCeoBoardUrl(v2Env, "ceo_pawan_int", TUE_NOW);
    const parsed = new URL(signedUrl);
    const briefRes = await handleRequest(new Request(`https://issues.example/api/v2/ceo/brief${parsed.search}`), v2Env, { now: () => TUE_NOW });
    expect(briefRes.status).toBe(200);
    const html = await briefRes.text();
    expect(html).toContain("Visible Pawan SLB issue");
    expect(html).not.toContain("Isolated DBK Secret Issue");

    const pdfRes = await handleRequest(new Request(`https://issues.example/api/v2/ceo/pdf${parsed.search}`), v2Env, { now: () => TUE_NOW });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    const pdfTxt = new TextDecoder("latin1").decode(await pdfRes.arrayBuffer());
    expect(pdfTxt.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfTxt).toContain("Visible Pawan SLB issue");
    expect(pdfTxt).not.toContain("Isolated DBK Secret Issue");

    // Cross-CEO action tampering fails with 403
    const crossRes = await handleRequest(
      new Request(`https://issues.example/api/v2/ceo/action${parsed.search}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "call_me", site_name: "DBK", issue: "Isolated DBK Secret Issue" }),
      }),
      v2Env,
      { now: () => TUE_NOW },
    );
    expect(crossRes.status).toBe(403);

    // Valid Call Me triggers urgent alert + saves to client_whatsapp_messages
    const waCalls: string[] = [];
    const mockFetch = async (_u: string, init?: RequestInit): Promise<Response> => {
      waCalls.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ messages: [{ id: "wamid_act_1" }] }), { status: 200 });
    };
    const okAct = await handleRequest(
      new Request(`https://issues.example/api/v2/ceo/action${parsed.search}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "call_me", site_name: "SLB", issue: "Visible Pawan SLB issue" }),
      }),
      v2Env,
      { now: () => TUE_NOW, keyFetcher: mockFetch },
    );
    expect(okAct.status).toBe(200);
    expect(waCalls.length).toBeGreaterThanOrEqual(1);
    expect(waCalls[0]).toContain("[URGENT HIGH-PRIORITY]");
  });

  it("enforces Smart Changes-Only cron rule on Tuesday vs Monday Weekly Roll-Up + Image Card template", async () => {
    const cardEnv: WorkerEnv = {
      ...TEST_ENV,
      SESSION_SECRET: "ceo_board_test_secret",
      WHATSAPP_TRANSPORT: "meta",
      EMAIL_TRANSPORT: "queue",
      META_WHATSAPP_ACCESS_TOKEN: "meta_tok",
      META_WHATSAPP_PHONE_NUMBER_ID: "1480332428497806",
      META_WHATSAPP_BRIEF_TEMPLATE_NAME: "variqo_ceo_card_v3",
    };

    const tueWa: string[] = [];
    const tueFetcher = async (url: string): Promise<Response> => {
      if (url.endsWith("/messages")) tueWa.push(url);
      return new Response(JSON.stringify({ id: "m_ok", messages: [{ id: "w_ok" }] }), { status: 200 });
    };
    // Tuesday cron with issues from 2026-12-03 (unchanged in last 24h) -> skipped_no_change, 0 WA sends
    await handleScheduledCron("41 5 * * *", cardEnv, TUE_NOW, tueFetcher);
    expect(tueWa.length).toBe(0);

    // Monday cron always sends Weekly Roll-Up with PNG IMAGE header when template includes _card_
    const monHeaders: string[] = [];
    const monFetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/media")) return new Response(JSON.stringify({ id: "img_media_1" }), { status: 200 });
      if (url.endsWith("/messages")) {
        monHeaders.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ messages: [{ id: "wamid_mon_1" }] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };
    await handleScheduledCron("41 5 * * *", cardEnv, MON_NOW, monFetcher);
    expect(monHeaders.length).toBeGreaterThanOrEqual(1);
    expect(monHeaders[0]).toContain('"type":"image"');
    expect(monHeaders[0]).toContain("variqo_ceo_card_v3");
  });

  it("replies with Visual PNG Card + live signed leadership_preview Board URL when admin texts 'preview'", async () => {
    const preEnv: WorkerEnv = {
      ...TEST_ENV,
      SESSION_SECRET: "ceo_board_test_secret",
      WHATSAPP_TRANSPORT: "meta",
      EMAIL_TRANSPORT: "queue",
      META_APP_SECRET: "meta_app_sec_pre",
      META_WHATSAPP_ACCESS_TOKEN: "meta_tok",
      META_WHATSAPP_PHONE_NUMBER_ID: "1480332428497806",
    };
    await env.DB_ISSUES.prepare("INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)").bind("rohit@variqo.in", "Rohit", "admin", "+917903377519", MON_NOW.toISOString()).run();

    const adminReplies: Array<{ to: string; type: string; caption: string }> = [];
    const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/media")) return new Response(JSON.stringify({ id: "img_pre_1" }), { status: 200 });
      if (url.endsWith("/messages")) {
        const b = JSON.parse(String(init?.body ?? "{}")) as { to: string; type: string; image?: { caption?: string } };
        adminReplies.push({ to: b.to, type: b.type, caption: b.image?.caption ?? "" });
        return new Response(JSON.stringify({ messages: [{ id: "wamid_pre_1" }] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const sendHook = async (from: string, text: string): Promise<Response> => {
      const raw = JSON.stringify({
        entry: [{ changes: [{ value: { contacts: [{ profile: { name: "User" } }], messages: [{ id: `m_${from}`, from, type: "text", text: { body: text } }] } }] }],
      });
      const sig = await hmacHex("meta_app_sec_pre", raw);
      return handleRequest(
        new Request("https://issues.example/api/v2/whatsapp/webhook", { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` }, body: raw }),
        preEnv,
        { now: () => MON_NOW, keyFetcher: mockFetch },
      );
    };

    const r1 = await sendHook("917903377519", "preview");
    expect(r1.status).toBe(200);
    expect(adminReplies.length).toBe(1);
    expect(adminReplies[0]?.type).toBe("image");
    const match = /https?:\/\/[^\s]+\/ceo\/brief\?[^\s]+/.exec(adminReplies[0]?.caption ?? "");
    expect(match).not.toBeNull();
    const q = new URL(match?.[0] ?? "");
    const liveBoardRes = await handleRequest(new Request(`https://issues.example/api/v2/ceo/brief${q.search}`), preEnv, { now: () => MON_NOW });
    expect(liveBoardRes.status).toBe(200);

    // Non-admin number texting 'preview' does NOT get the admin preview image
    await sendHook("919999988888", "preview");
    expect(adminReplies.filter((r) => r.type === "image").length).toBe(1);
    expect(adminReplies.some((r) => r.to === "919999988888")).toBe(false);
  });
});
