// End-to-end tests for v2 09:00 / 09:30 / 10:00 AM IST workflow, holdbacks, universal files, Meta Media PDFs & incoming CEO/GM replies.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { handleScheduledCron } from "../src/automation";
import { handleRequest } from "../src/index";
import type { WorkerEnv } from "../src/auth";

interface TestBindings extends WorkerEnv {
  readonly TEST_SQL_FILES: Record<string, string>;
}

const TEST_ENV = env as unknown as TestBindings;
const NOW = new Date("2026-12-06T05:00:00Z");
const TEAM_DOMAIN = "https://test-v2.invalid";
const AUD = "test-v2-aud";
const KID = "test-v2-key";

let privateKey: CryptoKey;
let publicJwk: JsonWebKey;

function b64url(bytes: Uint8Array): string {
  const bin = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function signJwt(email: string): Promise<string> {
  const nowSec = Math.floor(NOW.getTime() / 1000);
  const head = b64url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid: KID, typ: "JWT" })));
  const body = b64url(new TextEncoder().encode(JSON.stringify({ iss: TEAM_DOMAIN, aud: [AUD], type: "app", email, iat: nowSec - 60, exp: nowSec + 3600 })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, privateKey, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}

async function fakeKeyFetcher(): Promise<Response> {
  return new Response(JSON.stringify({ keys: [{ ...publicJwk, kid: KID, alg: "RS256", use: "sig" }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("v2 10:00 AM automation, holdbacks, universal files & urgent CEO replies", () => {
  beforeAll(async () => {
    const pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    privateKey = pair.privateKey;
    publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  });

  it("supports universal PDF upload, hold/release toggle, 09:00/09:30/10:00 Meta media crons, and incoming urgent webhook", async () => {
    const v2Env: WorkerEnv = {
      ...TEST_ENV,
      ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      ACCESS_AUD: AUD,
      WHATSAPP_TRANSPORT: "meta",
      EMAIL_TRANSPORT: "resend",
      RESEND_API_KEY: "re_v2_key",
      META_WHATSAPP_ACCESS_TOKEN: "meta_v2_tok",
      META_WHATSAPP_PHONE_NUMBER_ID: "99887766",
      META_APP_SECRET: "meta_app_sec_123",
      META_WHATSAPP_VERIFY_TOKEN: "verify_tok_xyz",
      GM_PLANNING_TARGET: "+919800000099",
      GM_PLANNING_EMAIL: "gm@client.example",
      LEADERSHIP_EMAILS: "partner@variqo.in,ed@variqo.in,projects@variqo.in,rohit.rajak@variqo.in",
    };

    // Seed Admin (Partner + Rohit), Site Editors under ceo_pawan (SLB + LBG), and Site Editor under ceo_other (DBK)
    await env.DB_ISSUES.batch([
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)").bind("partner@variqo.in", "Partner", "admin", "+919811100001", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)").bind("site.slb@variqo.in", "Site SLB", "editor", "+919811100002", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)").bind("site.lbg@variqo.in", "Site LBG", "editor", "+919811100003", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)").bind("site.dbk@variqo.in", "Site DBK", "editor", "+919811100004", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR IGNORE INTO member_sites (email, site_name, created_at) VALUES (?1, ?2, ?3)").bind("site.slb@variqo.in", "SLB", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR IGNORE INTO member_sites (email, site_name, created_at) VALUES (?1, ?2, ?3)").bind("site.lbg@variqo.in", "LBG", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR IGNORE INTO member_sites (email, site_name, created_at) VALUES (?1, ?2, ?3)").bind("site.dbk@variqo.in", "DBK", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, '[]', 1, ?5, ?6)").bind("ceo_pawan", "Mr. Pawan Saluja", "+919822200001", "pawan@client.example", NOW.toISOString(), "partner@variqo.in"),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, '[]', 1, ?5, ?6)").bind("ceo_other", "Other CEO", "+919822200002", "other@client.example", NOW.toISOString(), "partner@variqo.in"),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES (?1, ?2, ?3)").bind("SLB", "ceo_pawan", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES (?1, ?2, ?3)").bind("LBG", "ceo_pawan", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES (?1, ?2, ?3)").bind("DBK", "ceo_other", NOW.toISOString()),
    ]);

    const partnerJwt = await signJwt("partner@variqo.in");
    const siteJwt = await signJwt("site.slb@variqo.in");

    // 1) Universal PDF attachment upload
    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF");
    const upRes = await handleRequest(
      new Request("https://issues.example/api/v2/attachments?site=SLB", {
        method: "POST",
        headers: { "Cf-Access-Jwt-Assertion": siteJwt, "content-type": "application/pdf", "x-variqo-filename": "girder_rfi_12.pdf" },
        body: pdfBytes,
      }),
      v2Env,
      { now: () => NOW, keyFetcher: fakeKeyFetcher },
    );
    expect(upRes.status).toBe(200);
    const upJson = (await upRes.json()) as { photo_key: string; attachment_name: string };
    expect(upJson.attachment_name).toBe("girder_rfi_12.pdf");

    // Fetch attachment back with Content-Disposition filename
    const getAtt = await handleRequest(
      new Request(`https://issues.example/api/v2/attachments/${upJson.photo_key}`, {
        headers: { "Cf-Access-Jwt-Assertion": partnerJwt },
      }),
      v2Env,
      { now: () => NOW, keyFetcher: fakeKeyFetcher },
    );
    expect(getAtt.status).toBe(200);
    expect(getAtt.headers.get("content-type")).toBe("application/pdf");
    expect(getAtt.headers.get("content-disposition")).toContain("girder_rfi_12.pdf");

    // 2) Site Editor logs 2 issues: one complete + attached PDF, one held back by Partner
    const save1 = await handleRequest(
      new Request("https://issues.example/api/v2/forms/site_issues", {
        method: "POST",
        headers: { "Cf-Access-Jwt-Assertion": siteJwt, "content-type": "application/json" },
        body: JSON.stringify({
          site_name: "SLB",
          issue: "Pier P12 shuttering alignment",
          criticality: "High",
          responsibility: "R. Sharma",
          impact: "2 days delay",
          current_status: "Checking survey coordinates",
          photo_key: upJson.photo_key,
        }),
      }),
      v2Env,
      { now: () => NOW, keyFetcher: fakeKeyFetcher },
    );
    expect(save1.status).toBe(200);

    const save2 = await handleRequest(
      new Request("https://issues.example/api/v2/forms/site_issues", {
        method: "POST",
        headers: { "Cf-Access-Jwt-Assertion": siteJwt, "content-type": "application/json" },
        body: JSON.stringify({
          site_name: "SLB",
          issue: "Internal QS rate verification",
          criticality: "Medium",
          responsibility: "",
          impact: "",
          current_status: "",
        }),
      }),
      v2Env,
      { now: () => NOW, keyFetcher: fakeKeyFetcher },
    );
    const entry2 = ((await save2.json()) as { entry: { entry_id: string } }).entry;

    // Editor cannot toggle hold (403); Partner can hold issue 2 from 11:11 AM brief
    const editorHold = await handleRequest(
      new Request("https://issues.example/api/v2/admin/issues/hold", {
        method: "POST",
        headers: { "Cf-Access-Jwt-Assertion": siteJwt, "content-type": "application/json" },
        body: JSON.stringify({ entry_id: entry2.entry_id, client_hold: 1 }),
      }),
      v2Env,
      { now: () => NOW, keyFetcher: fakeKeyFetcher },
    );
    expect(editorHold.status).toBe(403);

    const adminHold = await handleRequest(
      new Request("https://issues.example/api/v2/admin/issues/hold", {
        method: "POST",
        headers: { "Cf-Access-Jwt-Assertion": partnerJwt, "content-type": "application/json" },
        body: JSON.stringify({ entry_id: entry2.entry_id, client_hold: 1 }),
      }),
      v2Env,
      { now: () => NOW, keyFetcher: fakeKeyFetcher },
    );
    expect(adminHold.status).toBe(200);
    expect(((await adminHold.json()) as { entry: { client_hold: number } }).entry.client_hold).toBe(1);

    // 3) Run 09:00 AM Nudge, 09:30 AM Leadership Review, and 10:00 AM Client Brief with Meta Media API + Resend mocks
    const metaUploads: string[] = [];
    const metaMsgs: Array<{ to: string; template: string; wamid: string }> = [];
    const resendEmails: Array<{ to: string[]; subject: string; highPriority: boolean; attachmentCount: number }> = [];

    const mockFetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/cdn-cgi/access/certs")) return fakeKeyFetcher();
      if (url.endsWith("/99887766/media")) {
        metaUploads.push(url);
        return new Response(JSON.stringify({ id: `media_${metaUploads.length}` }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/99887766/messages")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { to: string; template: { name: string } };
        const wamid = `wamid_${metaMsgs.length + 1}`;
        metaMsgs.push({ to: body.to, template: body.template.name, wamid });
        return new Response(JSON.stringify({ messages: [{ id: wamid }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "https://api.resend.com/emails") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { to: string[]; subject: string; headers?: Record<string, string>; attachments?: unknown[] };
        resendEmails.push({ to: body.to, subject: body.subject, highPriority: body.headers?.["X-Priority"] === "1", attachmentCount: body.attachments?.length ?? 0 });
        return new Response(JSON.stringify({ id: `em_${resendEmails.length}` }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "https://graph.facebook.com/v21.0/inbound_media_99") {
        return new Response(JSON.stringify({ url: "https://lookaside.invalid/client_reply.png" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "https://lookaside.invalid/client_reply.png") {
        return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("{}", { status: 200 });
    };

    // 09:00 AM Nudge: SLB has 1 incomplete row + LBG not updated today -> notifies BOTH site team (+919811100002) and Partner (+919811100001)
    await handleScheduledCron("30 3 * * *", v2Env, NOW, mockFetcher);
    expect(metaMsgs.some((m) => m.to === "919811100002" && m.template === "variqo_site_nudge_v1")).toBe(true);
    expect(metaMsgs.some((m) => m.to === "919811100001" && m.template === "variqo_site_nudge_v1")).toBe(true);

    // 09:30 AM Leadership Review: sends separate site-wise PDFs to Partner on WhatsApp + Email
    await handleScheduledCron("0 4 * * *", v2Env, NOW, mockFetcher);
    expect(metaMsgs.some((m) => m.to === "919811100001" && m.template === "variqo_daily_brief_pdf_v1")).toBe(true);
    expect(resendEmails.some((e) => e.subject.includes("09:30 AM Pre-Send Review") && e.attachmentCount >= 2)).toBe(true);

    // 10:00 AM Client Brief: does NOT send unapproved sites!
    const beforeUnapproved = metaMsgs.length;
    await handleScheduledCron("30 4 * * *", v2Env, NOW, mockFetcher);
    expect(metaMsgs.slice(beforeUnapproved).filter((m) => m.to === "919822200001" || m.to === "919800000099")).toEqual([]);

    // Once Partner approves SLB for 2026-12-06, 10:00 AM cron uploads PDFs + girder_rfi_12.pdf to CEO & GM; skips held issue
    await env.DB_ISSUES.prepare(
      "INSERT OR REPLACE INTO site_issue_approvals (site_name, approval_date, status, approved_by, approved_by_name, approved_utc, last_sent_utc, last_sent_by) VALUES ('SLB', '2026-12-06', 'approved', 'partner@variqo.in', 'Partner', ?1, '', '')",
    )
      .bind(NOW.toISOString())
      .run();
    await handleScheduledCron("30 4 * * *", v2Env, NOW, mockFetcher);
    expect(metaUploads.length).toBeGreaterThanOrEqual(4);
    expect(metaMsgs.some((m) => m.to === "919822200001" && m.template === "variqo_daily_brief_pdf_v1")).toBe(true);
    expect(metaMsgs.some((m) => m.to === "919822200001" && m.template === "variqo_site_attachment_v1")).toBe(true);
    expect(metaMsgs.some((m) => m.to === "919800000099" && m.template === "variqo_daily_brief_pdf_v1")).toBe(true);
    expect(resendEmails.some((e) => e.to.includes("pawan@client.example") && e.attachmentCount === 2)).toBe(true);

    // Running 10:00 AM cron a second time skips SLB because last_sent_utc is already stamped (no double-send!)
    const beforeRepeat = metaMsgs.length;
    await handleScheduledCron("30 4 * * *", v2Env, NOW, mockFetcher);
    expect(metaMsgs.slice(beforeRepeat).filter((m) => m.to === "919822200001" || m.to === "919800000099")).toEqual([]);

    // Verify archived PDF contains clickable /Subtype /Link annotation for girder_rfi_12.pdf and excludes held issue
    const dashRes = await handleRequest(
      new Request("https://issues.example/api/v2/admin/automation", { headers: { "Cf-Access-Jwt-Assertion": partnerJwt } }),
      v2Env,
      { now: () => NOW, keyFetcher: mockFetcher },
    );
    const dashJson = (await dashRes.json()) as {
      schedule: { site_nudge_ist: string; leadership_digest_ist: string; daily_client_brief_ist: string };
      recent_dispatches: Array<{ scope_key: string; pdf_url?: string }>;
    };
    expect(dashJson.schedule.site_nudge_ist).toContain("09:00 IST");
    expect(dashJson.schedule.leadership_digest_ist).toContain("09:30 IST");
    expect(dashJson.schedule.daily_client_brief_ist).toContain("10:00 IST");
    const ceoPdfUrl = dashJson.recent_dispatches.find((d) => d.scope_key === "ceo_pawan_slb")?.pdf_url;
    expect(ceoPdfUrl).toBeDefined();
    const parsedUrl = new URL(ceoPdfUrl as string);
    const pdfStream = await handleRequest(
      new Request(`https://issues.example${parsedUrl.pathname}${parsedUrl.search}`),
      v2Env,
      { now: () => NOW, keyFetcher: mockFetcher },
    );
    const pdfText = new TextDecoder("latin1").decode(await pdfStream.arrayBuffer());
    expect(pdfText).toContain("/Subtype /Link");
    expect(pdfText).toContain("girder_rfi_12.pdf");
    expect(pdfText).not.toContain("Internal QS rate verification");

    // 4) Incoming Meta Webhook: GET verify + signed POST from CEO Mr. Pawan Saluja triggers URGENT high-priority WA + Email
    const verifyRes = await handleRequest(
      new Request("https://issues.example/api/v2/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify_tok_xyz&hub.challenge=chal_999"),
      v2Env,
      { now: () => NOW, keyFetcher: mockFetcher },
    );
    expect(verifyRes.status).toBe(200);
    expect(await verifyRes.text()).toBe("chal_999");

    const webhookBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ profile: { name: "Pawan Saluja" } }],
                messages: [
                  {
                    id: "wamid.inbound_1",
                    from: "919822200001",
                    type: "image",
                    image: { id: "inbound_media_99", mime_type: "image/png", caption: "Urgent: Stop girder casting until survey signed off" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const sigHex = await hmacSha256Hex("meta_app_sec_123", webhookBody);
    const postWebhook = await handleRequest(
      new Request("https://issues.example/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sigHex}` },
        body: webhookBody,
      }),
      v2Env,
      { now: () => NOW, keyFetcher: mockFetcher },
    );
    expect(postWebhook.status).toBe(200);
    // General CEO reply (no swipe, no site named) alerts Leadership + all engineers under that CEO (SLB + LBG), never DBK
    expect(metaMsgs.some((m) => m.to === "919811100001" && m.template === "variqo_client_reply_urgent_v1")).toBe(true);
    expect(metaMsgs.some((m) => m.to === "919811100002" && m.template === "variqo_client_reply_urgent_v1")).toBe(true);
    expect(metaMsgs.some((m) => m.to === "919811100003" && m.template === "variqo_client_reply_urgent_v1")).toBe(true);
    expect(metaMsgs.some((m) => m.to === "919811100004" && m.template === "variqo_client_reply_urgent_v1")).toBe(false);
    const firstReplyEmail = resendEmails.find((e) => e.subject.includes("Reply from Mr. Pawan Saluja"));
    expect(firstReplyEmail?.highPriority).toBe(true);
    expect(firstReplyEmail?.attachmentCount).toBe(1);
    expect(firstReplyEmail?.to).toEqual(expect.arrayContaining(["partner@variqo.in", "site.slb@variqo.in", "site.lbg@variqo.in"]));
    expect(firstReplyEmail?.to).not.toContain("site.dbk@variqo.in");

    // Helper for remaining 3-step reply routing scenarios
    const sendSignedWebhookMsg = async (msg: Record<string, unknown>, contactName: string): Promise<{ waTo: string[]; emailTo: string[] }> => {
      const startWa = metaMsgs.length;
      const startEm = resendEmails.length;
      const payload = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ profile: { name: contactName } }], messages: [msg] } }] }] });
      const res = await handleRequest(
        new Request("https://issues.example/api/v2/whatsapp/webhook", {
          method: "POST",
          headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${await hmacSha256Hex("meta_app_sec_123", payload)}` },
          body: payload,
        }),
        v2Env,
        { now: () => NOW, keyFetcher: mockFetcher },
      );
      expect(res.status).toBe(200);
      return {
        waTo: metaMsgs.slice(startWa).filter((m) => m.template === "variqo_client_reply_urgent_v1").map((m) => m.to),
        emailTo: resendEmails.slice(startEm).flatMap((e) => e.to),
      };
    };

    // Priority 1: CEO swipes to reply on SLB attachment -> Leadership + ONLY SLB engineer
    const slbAttWamid = metaMsgs.find((m) => m.to === "919822200001" && m.template === "variqo_site_attachment_v1")?.wamid;
    expect(slbAttWamid).toBeDefined();
    const swipeOut = await sendSignedWebhookMsg(
      { id: "wamid.inbound_swipe_slb", from: "919822200001", type: "text", context: { id: slbAttWamid }, text: { body: "Check this photo" } },
      "Pawan Saluja",
    );
    expect(swipeOut.waTo).toEqual(expect.arrayContaining(["919811100001", "919811100002"]));
    expect(swipeOut.waTo).not.toContain("919811100003");
    expect(swipeOut.waTo).not.toContain("919811100004");
    expect(swipeOut.emailTo).toContain("site.slb@variqo.in");
    expect(swipeOut.emailTo).not.toContain("site.lbg@variqo.in");

    // Priority 2: CEO text explicitly mentions LBG -> Leadership + ONLY LBG engineer
    const mentionOut = await sendSignedWebhookMsg(
      { id: "wamid.inbound_mention_lbg", from: "919822200001", type: "text", text: { body: "Share LBG progress before 4 PM" } },
      "Pawan Saluja",
    );
    expect(mentionOut.waTo).toEqual(expect.arrayContaining(["919811100001", "919811100003"]));
    expect(mentionOut.waTo).not.toContain("919811100002");
    expect(mentionOut.waTo).not.toContain("919811100004");

    // GM Planning mentions SLB -> Leadership + SLB engineer; general GM message -> Leadership only
    const gmMentionOut = await sendSignedWebhookMsg(
      { id: "wamid.inbound_gm_slb", from: "919800000099", type: "text", text: { body: "Expedite SLB slab clearance" } },
      "Mr. Rakesh More",
    );
    expect(gmMentionOut.waTo).toEqual(expect.arrayContaining(["919811100001", "919811100002"]));
    expect(gmMentionOut.waTo).not.toContain("919811100003");

    const gmGeneralOut = await sendSignedWebhookMsg(
      { id: "wamid.inbound_gm_general", from: "919800000099", type: "text", text: { body: "Noted, thank you" } },
      "Mr. Rakesh More",
    );
    expect(gmGeneralOut.waTo).toEqual(["919811100001"]);

    const clientMsgsRes = await handleRequest(
      new Request("https://issues.example/api/v2/admin/client-messages", { headers: { "Cf-Access-Jwt-Assertion": partnerJwt } }),
      v2Env,
      { now: () => NOW, keyFetcher: mockFetcher },
    );
    expect(clientMsgsRes.status).toBe(200);
    const msgRows = ((await clientMsgsRes.json()) as { rows: Array<{ wa_message_id: string; sender_role: string; sites_csv: string; message_text: string; media_url?: string }> }).rows;
    const imgRow = msgRows.find((r) => r.wa_message_id === "wamid.inbound_1");
    expect(imgRow?.sender_role).toBe("ceo");
    expect(imgRow?.message_text).toContain("Stop girder casting");
    expect(imgRow?.media_url).toContain("sig=");
    expect(msgRows.find((r) => r.wa_message_id === "wamid.inbound_swipe_slb")?.sites_csv).toBe("SLB");
    expect(msgRows.find((r) => r.wa_message_id === "wamid.inbound_mention_lbg")?.sites_csv).toBe("LBG");
  });
});
