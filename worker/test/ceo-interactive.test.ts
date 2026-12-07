// Tests for 100% WhatsApp-Native CEO experience (Zero Web URLs): Visual PNG Card, View Full PDF, Site-Name Lookup & Changes-Only Cron.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleScheduledCron } from "../src/automation";
import { formatExecutiveClientBrief } from "../src/brief-formatter";
import { handleRequest } from "../src/index";
import { renderSummaryCardPng } from "../src/summary-card-png";
import { buildSummaryCardSvg } from "../src/summary-card-svg";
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

describe("100% WhatsApp-Native CEO & GM Experience (Zero Web URLs)", () => {
  it("renders Visual PNG Card (>10KB) and concise CEO brief with ZERO web links", async () => {
    const svg = buildSummaryCardSvg({
      recipientName: "Mr. Pawan Saluja",
      scopeLabel: "SLB, LBG",
      asOn: "2026-12-08",
      rows: [HIGH_ROW],
      closedRows: [CLOSED_ROW],
    });
    expect(svg).not.toContain("tools.variqo.in");
    expect(svg).not.toContain("/ceo/");
    expect(svg).not.toContain("/api/");

    const png = await renderSummaryCardPng({
      recipientName: "Mr. Pawan Saluja",
      scopeLabel: "SLB, LBG",
      asOn: "2026-12-08",
      rows: [HIGH_ROW],
      closedRows: [CLOSED_ROW],
    });
    expect(png.byteLength).toBeGreaterThan(10_000);
    expect(Array.from(png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    const fmt = formatExecutiveClientBrief({
      recipientName: "Mr. Pawan Saluja",
      scopeTitle: "SLB, LBG",
      rows: [HIGH_ROW],
      closedRows: [CLOSED_ROW],
      asOn: "2026-12-08",
      pdfUrl: "",
      gmName: "Mr. Rakesh More",
      attachments: [],
    });
    expect(fmt.messageText).not.toMatch(/https?:\/\//i);
    expect(fmt.templateParams.join(" ")).not.toMatch(/https?:\/\//i);
  });

  it("removes public CEO web route and serves scoped PDF & site lookup directly inside WhatsApp", async () => {
    const waEnv: WorkerEnv = {
      ...TEST_ENV,
      WHATSAPP_TRANSPORT: "meta",
      EMAIL_TRANSPORT: "queue",
      META_APP_SECRET: "meta_app_sec_wa",
      META_WHATSAPP_ACCESS_TOKEN: "meta_tok",
      META_WHATSAPP_PHONE_NUMBER_ID: "1480332428497806",
      LEADERSHIP_EMAILS: "rohit@variqo.in",
    };
    await env.DB_ISSUES.batch([
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)").bind("rohit@variqo.in", "Rohit", "admin", "+917903377519", TUE_NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, '[]', 1, ?5, ?6)").bind("ceo_pawan_int", "Mr. Pawan Saluja", "+919822200021", "pawan@client.invalid", TUE_NOW.toISOString(), "rohit@variqo.in"),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, '[]', 1, ?5, ?6)").bind("ceo_other_int", "Other CEO", "+919822200022", "other@client.invalid", TUE_NOW.toISOString(), "rohit@variqo.in"),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES (?1, ?2, ?3)").bind("SLB", "ceo_pawan_int", TUE_NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES (?1, ?2, ?3)").bind("DBK", "ceo_other_int", TUE_NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO site_issue_updates (entry_id, issue_key, site_name, issue, timeline, responsibility, opened_on, criticality, impact, current_status, ceo_name, gm_planning, resolved, supersedes, entered_by, entered_utc, photo_key, client_hold, attachment_name, attachment_mime) VALUES (?1, ?2, ?3, ?4, NULL, 'R. Sharma', '2026-12-03', 'High', 'Crane wait', 'Pending client signoff', 'Mr. Pawan Saluja', 'Mr. Rakesh More', 0, NULL, 'site@variqo.in', '2026-12-03T04:00:00Z', '', 0, '', '')").bind("SI_BOARD_1", "IK_BOARD_1", "SLB", "Visible Pawan SLB issue"),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO site_issue_updates (entry_id, issue_key, site_name, issue, timeline, responsibility, opened_on, criticality, impact, current_status, ceo_name, gm_planning, resolved, supersedes, entered_by, entered_utc, photo_key, client_hold, attachment_name, attachment_mime) VALUES (?1, ?2, ?3, ?4, NULL, 'A. Singh', '2026-12-03', 'High', 'Secret delay', 'Secret', 'Other CEO', 'Mr. Rakesh More', 0, NULL, 'site@variqo.in', '2026-12-03T04:00:00Z', '', 0, '', '')").bind("SI_BOARD_2", "IK_BOARD_2", "DBK", "Isolated DBK Secret Issue"),
    ]);

    // Web /api/v2/ceo/brief route no longer bypasses auth
    const noCeoWeb = await handleRequest(new Request("https://issues.example/api/v2/ceo/brief?scope=ceo_pawan_int"), waEnv, { now: () => TUE_NOW });
    expect(noCeoWeb.status).toBe(401);

    const waSent: Array<{ to: string; type: string; textBody: string; docName: string; imgCaption: string }> = [];
    const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/media")) return new Response(JSON.stringify({ id: "wa_med_1" }), { status: 200 });
      if (url.endsWith("/messages")) {
        const b = JSON.parse(String(init?.body ?? "{}")) as { to: string; type: string; text?: { body?: string }; document?: { filename?: string }; image?: { caption?: string } };
        waSent.push({ to: b.to, type: b.type, textBody: b.text?.body ?? "", docName: b.document?.filename ?? "", imgCaption: b.image?.caption ?? "" });
        return new Response(JSON.stringify({ messages: [{ id: "wamid_1" }] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const postHook = async (from: string, msg: Record<string, unknown>): Promise<Response> => {
      const raw = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ profile: { name: "User" } }], messages: [{ id: `w_${from}_${waSent.length}`, from, ...msg }] } }] }] });
      const sig = await hmacHex("meta_app_sec_wa", raw);
      return handleRequest(
        new Request("https://issues.example/api/v2/whatsapp/webhook", { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` }, body: raw }),
        waEnv,
        { now: () => TUE_NOW, keyFetcher: mockFetch },
      );
    };

    // 1) CEO taps "View Full PDF" -> receives Portrait PDF document right inside WhatsApp
    expect((await postHook("919822200021", { type: "button", button: { text: "View Full PDF" } })).status).toBe(200);
    expect(waSent.some((m) => m.to === "919822200021" && m.type === "document" && m.docName.endsWith(".pdf"))).toBe(true);

    // 2) CEO texts their own site "SLB" -> receives live site breakdown right inside WhatsApp (never sees DBK!)
    expect((await postHook("919822200021", { type: "text", text: { body: "SLB" } })).status).toBe(200);
    const slbReply = waSent.find((m) => m.to === "919822200021" && m.type === "text");
    expect(slbReply?.textBody).toContain("Visible Pawan SLB issue");
    expect(slbReply?.textBody).not.toContain("DBK");

    // 3) CEO texting another CEO's site "DBK" NEVER receives DBK details back
    const beforeDbkCount = waSent.filter((m) => m.to === "919822200021").length;
    await postHook("919822200021", { type: "text", text: { body: "DBK" } });
    const afterDbkMsgs = waSent.filter((m) => m.to === "919822200021").slice(beforeDbkCount);
    expect(afterDbkMsgs.every((m) => !m.textBody.includes("Isolated DBK Secret Issue"))).toBe(true);

    // 4) Admin texts "preview" -> receives zero-URL Visual PNG Card on WhatsApp
    expect((await postHook("917903377519", { type: "text", text: { body: "preview" } })).status).toBe(200);
    const adminCard = waSent.find((m) => m.to === "917903377519" && m.type === "image");
    expect(adminCard).toBeDefined();
    expect(adminCard?.imgCaption).not.toMatch(/https?:\/\//i);
  });

  it("enforces Smart Changes-Only cron rule on Tuesday vs Monday Weekly Roll-Up + Image Card template", async () => {
    const cardEnv: WorkerEnv = {
      ...TEST_ENV,
      WHATSAPP_TRANSPORT: "meta",
      EMAIL_TRANSPORT: "queue",
      META_WHATSAPP_ACCESS_TOKEN: "meta_tok",
      META_WHATSAPP_PHONE_NUMBER_ID: "1480332428497806",
      META_WHATSAPP_BRIEF_TEMPLATE_NAME: "variqo_ceo_card_v4",
    };

    const tueWa: string[] = [];
    const tueFetcher = async (url: string): Promise<Response> => {
      if (url.endsWith("/messages")) tueWa.push(url);
      return new Response(JSON.stringify({ id: "m_ok", messages: [{ id: "w_ok" }] }), { status: 200 });
    };
    await handleScheduledCron("41 5 * * *", cardEnv, TUE_NOW, tueFetcher);
    expect(tueWa.length).toBe(0);

    const monBodies: string[] = [];
    const monFetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/media")) return new Response(JSON.stringify({ id: "img_media_1" }), { status: 200 });
      if (url.endsWith("/messages")) {
        monBodies.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ messages: [{ id: "wamid_mon_1" }] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };
    await handleScheduledCron("41 5 * * *", cardEnv, MON_NOW, monFetcher);
    expect(monBodies.length).toBeGreaterThanOrEqual(1);
    expect(monBodies[0]).toContain('"type":"image"');
    expect(monBodies[0]).toContain("variqo_ceo_card_v4");
    expect(monBodies[0]).not.toMatch(/https?:\/\//i);
  });
});
