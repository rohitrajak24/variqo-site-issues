// End-to-end Worker + D1 tests for Daily Site Progress, Visual PNG Scorecard & Meta WhatsApp dispatch.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleScheduledCron } from "../src/automation";
import type { WorkerEnv } from "../src/auth";
import { handleRequest } from "../src/index";
import { buildProgressCardSvg, calcProgressPct } from "../src/progress-card-svg";

const TEST_ENV = env as unknown as WorkerEnv;
const NOW = new Date("2026-12-07T06:00:00Z");

function localEnv(email: string, overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    ...TEST_ENV,
    ACCESS_TEAM_DOMAIN: "",
    ACCESS_AUD: "",
    LOCAL_DEV_EMAIL: email,
    ...overrides,
  };
}

async function seedTestMember(email: string, name: string, role: "admin" | "editor" | "viewer", phone: string, sites: string[]): Promise<void> {
  const nowUtc = NOW.toISOString();
  await TEST_ENV.DB_ISSUES.batch([
    TEST_ENV.DB_ISSUES.prepare(
      "INSERT INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5) ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = excluded.role, active = 1, whatsapp_phone = excluded.whatsapp_phone",
    ).bind(email, name, role, phone, nowUtc),
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM member_sites WHERE email = ?1").bind(email),
    ...sites.map((s) =>
      TEST_ENV.DB_ISSUES.prepare("INSERT OR IGNORE INTO member_sites (email, site_name, created_at) VALUES (?1, ?2, ?3)").bind(email, s, nowUtc),
    ),
  ]);
}

const SAMPLE_PROGRESS = {
  site_name: "SAB",
  report_date: "2026-12-06",
  greeting: "Jai Suraksha, Jai Gunvatta",
  plan_month_cr: 52.07,
  plan_till_date_cr: 52.07,
  achieved_till_date_cr: 18.39,
  achieved_day_cr: 0.01,
  activities: [
    { name: "EW", unit: "Cum Lacs", plan_ftm: 1.76, ach_ftm: 1.07, ach_day: 0 },
    { name: "CTSB", unit: "MT", plan_ftm: 12191, ach_ftm: 0, ach_day: 0 },
    { name: "WMM", unit: "MT", plan_ftm: 10951, ach_ftm: 4175, ach_day: 0 },
    { name: "DBM", unit: "MT", plan_ftm: 6754, ach_ftm: 2087, ach_day: 0 },
    { name: "Segment casting", unit: "Nos", plan_ftm: 155, ach_ftm: 122, ach_day: 0 },
    { name: "Segment erection", unit: "Span", plan_ftm: 8, ach_ftm: 4, ach_day: 0 },
    { name: "Re-wall erection", unit: "Sqm", plan_ftm: 6000, ach_ftm: 3035.04, ach_day: 0 },
  ],
  remarks: "Progress verified",
};

describe("Daily Site Progress API, PNG Scorecard & Meta WhatsApp Dispatch", () => {
  it("saves progress with auto-corrected %, supersedes same site+date, renders PNG card & dispatches WhatsApp image", async () => {
    expect(calcProgressPct(2087, 6754)).toBe(31);
    expect(calcProgressPct(1.07, 1.76)).toBe(61);
    expect(calcProgressPct(122, 155)).toBe(79);

    await seedTestMember("lead@variqo.in", "Lead Admin", "admin", "+919800001111", []);
    await seedTestMember("sab.eng@variqo.in", "SAB Engineer", "editor", "+919800002222", ["SAB"]);
    await seedTestMember("slb.eng@variqo.in", "SLB Engineer", "editor", "+919800003333", ["SLB"]);

    // 1. SAB Engineer saves SAB progress
    const saveRes = await handleRequest(
      new Request("http://localhost/api/v2/progress", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(SAMPLE_PROGRESS),
      }),
      localEnv("sab.eng@variqo.in"),
      { now: () => NOW },
    );
    expect(saveRes.status).toBe(200);
    const savedBody = (await saveRes.json()) as { status: string; report: { report_id: string; financial_pct: number; whatsapp_text: string; card_url: string } };
    expect(savedBody.status).toBe("saved");
    expect(savedBody.report.financial_pct).toBe(35);
    expect(savedBody.report.whatsapp_text).toContain("*DBM (MT):* 2,087 / 6,754 · Today: 0 · *31%*");
    expect(savedBody.report.whatsapp_text).not.toContain("Jai Suraksha");
    expect(buildProgressCardSvg({ ...SAMPLE_PROGRESS, report_id: "PR_SVG", entered_by: "sab.eng@variqo.in", entered_utc: NOW.toISOString() })).not.toContain("Jai Suraksha");

    // 2. Saving again for SAB + 2026-12-06 supersedes the previous report cleanly
    const res2 = await handleRequest(
      new Request("http://localhost/api/v2/progress", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...SAMPLE_PROGRESS, achieved_day_cr: 0.05 }),
      }),
      localEnv("sab.eng@variqo.in"),
      { now: () => new Date(NOW.getTime() + 5000) },
    );
    expect(res2.status).toBe(200);
    const saved2 = (await res2.json()) as { report: { report_id: string; achieved_day_cr: number } };
    expect(saved2.report.achieved_day_cr).toBe(0.05);

    // 3. Site-scoped GET /api/v2/progress isolates SLB engineer away from SAB
    const slbListRes = await handleRequest(new Request("http://localhost/api/v2/progress"), localEnv("slb.eng@variqo.in"), { now: () => NOW });
    const slbList = (await slbListRes.json()) as { rows: Array<{ report_id: string }> };
    expect(slbList.rows.length).toBe(0);

    const adminListRes = await handleRequest(new Request("http://localhost/api/v2/progress"), localEnv("lead@variqo.in"), { now: () => NOW });
    const adminList = (await adminListRes.json()) as { rows: Array<{ report_id: string }> };
    expect(adminList.rows.length).toBe(1);
    expect(adminList.rows[0]?.report_id).toBe(saved2.report.report_id);

    // 4. GET /api/v2/progress/card is disabled (PDF-only mode -> 404)
    const cardRes = await handleRequest(
      new Request(`http://localhost/api/v2/progress/card?id=${encodeURIComponent(saved2.report.report_id)}`),
      localEnv("lead@variqo.in"),
      { now: () => NOW },
    );
    expect(cardRes.status).toBe(404);

    // 4b. GET /api/v2/progress/pdf requires report id (no combined PDF) and returns valid single-site Variqo PDF 1.4
    const pdfSingleRes = await handleRequest(
      new Request(`http://localhost/api/v2/progress/pdf?id=${encodeURIComponent(saved2.report.report_id)}`),
      localEnv("lead@variqo.in"),
      { now: () => NOW },
    );
    expect(pdfSingleRes.status).toBe(200);
    expect(pdfSingleRes.headers.get("content-type")).toBe("application/pdf");
    const pdfRaw = new TextDecoder("latin1").decode(await pdfSingleRes.arrayBuffer());
    expect(pdfRaw.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfRaw).toContain("(Daily Progress)");
    expect(pdfRaw).toContain("(SAB | December plan)");
    expect(pdfRaw).toContain("31%");
    expect(pdfRaw).not.toContain("Jai Suraksha");
    expect(pdfRaw.trimEnd().endsWith("%%EOF")).toBe(true);

    const pdfAllRes = await handleRequest(new Request("http://localhost/api/v2/progress/pdf"), localEnv("lead@variqo.in"), { now: () => NOW });
    expect(pdfAllRes.status).toBe(400);

    // 5. POST /api/v2/progress/send uploads single-site PDF & dispatches variqo_daily_brief_pdf_v1 via Meta Graph API (never PNG)
    const metaCalls: Array<{ url: string; body: unknown }> = [];
    const sendRes = await handleRequest(
      new Request("http://localhost/api/v2/progress/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ report_id: saved2.report.report_id, audience: "self" }),
      }),
      localEnv("lead@variqo.in", {
        WHATSAPP_TRANSPORT: "meta",
        META_WHATSAPP_ACCESS_TOKEN: "test-meta-token",
        META_WHATSAPP_PHONE_NUMBER_ID: "1234567890",
      }),
      {
        now: () => NOW,
        keyFetcher: async (url, init) => {
          metaCalls.push({ url, body: init?.body });
          if (url.endsWith("/media")) {
            return new Response(JSON.stringify({ id: "media-prog-123" }), { status: 200, headers: { "content-type": "application/json" } });
          }
          return new Response(JSON.stringify({ messages: [{ id: "wamid.prog.123" }] }), { status: 200, headers: { "content-type": "application/json" } });
        },
      },
    );
    expect(sendRes.status).toBe(200);
    const sendBody = (await sendRes.json()) as { results: Array<{ status: string }> };
    expect(sendBody.results[0]?.status).toBe("sent");
    expect(metaCalls.some((c) => c.url.endsWith("/media"))).toBe(true);
    const msgPayload = JSON.parse(String(metaCalls.find((c) => c.url.endsWith("/messages"))?.body)) as {
      template: { name: string; components: Array<{ type: string; parameters?: Array<{ type: string }> }> };
    };
    expect(msgPayload.template.name).toBe("variqo_daily_brief_pdf_v1");
    expect(msgPayload.template.components[0]?.type).toBe("header");
    expect(msgPayload.template.components[0]?.parameters?.[0]?.type).toBe("document");
  });

  it("runs 09:00 AM progress-missing nudge, 09:30 AM Partner/ED WhatsApp approval, free 24h feedback, resubmission & 10:00 AM approved CEO/GM dispatch", async () => {
    await seedTestMember("partner@variqo.in", "Partner", "admin", "+919800008801", []);
    await seedTestMember("ed@variqo.in", "ED", "admin", "+919800008802", []);
    await seedTestMember("sab.eng@variqo.in", "SAB Engineer", "editor", "+919800008803", ["SAB"]);
    await seedTestMember("slb.eng@variqo.in", "SLB Engineer", "editor", "+919800008804", ["SLB"]);
    await TEST_ENV.DB_ISSUES.batch([
      TEST_ENV.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES ('ceo_pawan', 'Mr. Pawan Saluja', '+919800009901', '', '[]', 1, ?1, 'partner@variqo.in')").bind(NOW.toISOString()),
      TEST_ENV.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('SAB', 'ceo_pawan', ?1)").bind(NOW.toISOString()),
      TEST_ENV.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('SLB', 'ceo_pawan', ?1)").bind(NOW.toISOString()),
    ]);

    // 1. Live site_exec_map returned in /api/v2/auth/me
    const meRes = await handleRequest(new Request("http://localhost/api/v2/auth/me"), localEnv("sab.eng@variqo.in", { GM_PLANNING_NAME: "Mr. Rakesh More" }), { now: () => NOW });
    const meBody = (await meRes.json()) as { default_gm_planning: string; site_exec_map: Record<string, { ceo: string; gm: string }> };
    expect(meBody.default_gm_planning).toBe("Mr. Rakesh More");
    expect(meBody.site_exec_map["sab"]?.ceo).toBe("Mr. Pawan Saluja");

    // 1b. Omitting report_date defaults to istYesterday(NOW) = 2026-12-06
    const defaultDateRes = await handleRequest(
      new Request("http://localhost/api/v2/progress", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...SAMPLE_PROGRESS, site_name: "SAB", report_date: "", greeting: "" }),
      }),
      localEnv("sab.eng@variqo.in"),
      { now: () => NOW },
    );
    expect(defaultDateRes.status).toBe(200);
    const defaultDateBody = (await defaultDateRes.json()) as { report: { report_date: string } };
    expect(defaultDateBody.report.report_date).toBe("2026-12-06");

    // 2. Save SAB and SLB progress for 2026-12-07 -> both start pending
    const saveProgress = async (email: string, site: string) => {
      const r = await handleRequest(
        new Request("http://localhost/api/v2/progress", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...SAMPLE_PROGRESS, site_name: site, report_date: "2026-12-07", greeting: "" }),
        }),
        localEnv(email),
        { now: () => NOW },
      );
      expect(r.status).toBe(200);
      return ((await r.json()) as { report: { report_id: string; approval_status: string } }).report;
    };
    const sabRep = await saveProgress("sab.eng@variqo.in", "SAB");
    const slbRep = await saveProgress("slb.eng@variqo.in", "SLB");
    expect(sabRep.approval_status).toBe("pending");
    expect(slbRep.approval_status).toBe("pending");

    const sentPayloads: Array<{ to: string; type: string; template?: string; textBody?: string; rawBody: string }> = [];
    const waFetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/media")) return new Response(JSON.stringify({ id: "m_batch_1" }), { status: 200, headers: { "content-type": "application/json" } });
      if (url.endsWith("/messages")) {
        const rawBody = String(init?.body ?? "{}");
        const b = JSON.parse(rawBody) as { to: string; type: string; template?: { name: string }; text?: { body: string }; interactive?: { body?: { text?: string } } };
        const txt = b.text?.body ?? b.interactive?.body?.text;
        sentPayloads.push({ to: b.to, type: b.type, rawBody, ...(b.template?.name === undefined ? {} : { template: b.template.name }), ...(txt === undefined ? {} : { textBody: txt }) });
        return new Response(JSON.stringify({ messages: [{ id: `wamid.${sentPayloads.length}` }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 200 });
    };
    const metaEnv = localEnv("partner@variqo.in", {
      WHATSAPP_TRANSPORT: "meta",
      META_WHATSAPP_ACCESS_TOKEN: "tok",
      META_WHATSAPP_PHONE_NUMBER_ID: "123456",
      GM_PLANNING_TARGET: "+919800009999",
    });

    // 2b. 09:00 AM cron (30 3 * * *) nudges site team when daily progress is missing (seed an extra site NAB with no progress)
    await seedTestMember("nab.eng@variqo.in", "NAB Engineer", "editor", "+919800008805", ["NAB"]);
    const beforeNudge = sentPayloads.length;
    await handleScheduledCron("30 3 * * *", metaEnv, NOW, waFetcher);
    const nudgeMsgs = sentPayloads.slice(beforeNudge);
    expect(nudgeMsgs.some((m) => m.to === "919800008805" && m.rawBody.includes("Daily progress missing"))).toBe(true);

    // 3. 09:30 AM cron sends 1 batched PDF review each to Partner & ED
    await handleScheduledCron("0 4 * * *", metaEnv, NOW, waFetcher);
    expect(sentPayloads.some((p) => p.to === "919800008801" && p.template === "variqo_daily_brief_pdf_v1")).toBe(true);
    expect(sentPayloads.some((p) => p.to === "919800008802" && p.template === "variqo_daily_brief_pdf_v1")).toBe(true);

    const postWh = async (from: string, text: string, at = NOW) => {
      const res = await handleRequest(
        new Request("http://localhost/api/v2/whatsapp/webhook", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ profile: { name: "Reviewer" } }], messages: [{ id: `in_${Math.random()}`, from, type: "text", text: { body: text } }] } }] }] }),
        }),
        metaEnv,
        { now: () => at, keyFetcher: waFetcher },
      );
      expect(res.status).toBe(200);
    };

    // 4. Partner approves SAB -> notifies Partner + ED AND immediately auto-sends SAB PDF to BOTH CEO + GM!
    const beforeApprove = sentPayloads.length;
    await postWh("919800008801", "Approve SAB");
    const approveMsgs = sentPayloads.slice(beforeApprove);
    expect(approveMsgs.some((m) => m.to === "919800008801" && m.textBody?.includes("Done — SAB approved & sent to CEO & GM."))).toBe(true);
    expect(approveMsgs.some((m) => m.to === "919800008802")).toBe(true);
    const ceoProgMsg = approveMsgs.find((m) => m.to === "919800009901" && m.template === "variqo_daily_brief_pdf_v1" && m.rawBody.includes("SAB — Daily Progress"));
    const gmProgMsg = approveMsgs.find((m) => m.to === "919800009999" && m.template === "variqo_daily_brief_pdf_v1" && m.rawBody.includes("SAB — Daily Progress"));
    expect(ceoProgMsg?.rawBody).toContain("35% achieved");
    expect(ceoProgMsg?.rawBody).toContain("PDF attached above.");
    expect(ceoProgMsg?.rawBody).not.toContain("Approved by");
    expect(ceoProgMsg?.rawBody).not.toContain("Partner");
    expect(ceoProgMsg?.rawBody).not.toContain("Mr. Pawan Saluja");
    expect(gmProgMsg?.rawBody).toContain("35% achieved");
    expect(gmProgMsg?.rawBody).toContain("PDF attached above.");
    expect(gmProgMsg?.rawBody).not.toContain("Approved by");
    expect(gmProgMsg?.rawBody).not.toContain("Mr. Rakesh More");

    // 5. Site engineer had an inbound ping earlier (24h FREE window open), ED rejects SLB & sends follow-up feedback
    await postWh("919800008804", "hi", NOW);
    await postWh("919800008802", "Reject SLB");
    const beforeFb = sentPayloads.length;
    await postWh("919800008802", "Re-check WMM qty with plant log", new Date(NOW.getTime() + 5000));
    const fbMsgs = sentPayloads.slice(beforeFb);
    expect(fbMsgs.some((m) => m.to === "919800008804" && m.type === "interactive" && m.textBody?.includes("Re-check WMM qty with plant log"))).toBe(true);

    // 6. SLB engineer resubmits -> resets to pending & notifies Partner (FREE 24h window) & ED
    const beforeResubmit = sentPayloads.length;
    const resubRes = await handleRequest(
      new Request("http://localhost/api/v2/progress", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...SAMPLE_PROGRESS, site_name: "SLB", report_date: "2026-12-07", greeting: "" }),
      }),
      { ...metaEnv, LOCAL_DEV_EMAIL: "slb.eng@variqo.in" },
      { now: () => new Date(NOW.getTime() + 10_000), keyFetcher: waFetcher },
    );
    expect(resubRes.status).toBe(200);
    const slbAfter = (await (await handleRequest(new Request("http://localhost/api/v2/progress"), localEnv("slb.eng@variqo.in"), { now: () => NOW })).json()) as { rows: Array<{ report_id: string; approval_status: string }> };
    expect(slbAfter.rows.find((r) => r.report_id !== slbRep.report_id)?.approval_status).toBe("pending");
    expect(sentPayloads.slice(beforeResubmit).some((m) => m.to === "919800008801" && m.type === "interactive" && m.textBody?.includes("SLB — Progress updated by"))).toBe(true);

    // 7. POST /api/v2/progress/review (403 for editor, 200 for Partner/ED)
    const forbidRev = await handleRequest(
      new Request("http://localhost/api/v2/progress/review", { method: "POST", body: JSON.stringify({ report_id: sabRep.report_id, decision: "approved" }) }),
      localEnv("sab.eng@variqo.in"),
      { now: () => NOW },
    );
    expect(forbidRev.status).toBe(403);

    // 8. 10:00 AM cron skips already auto-sent SAB and skips pending SLB (zero double-send!)
    const before1000 = sentPayloads.length;
    await handleScheduledCron("30 4 * * *", metaEnv, NOW, waFetcher);
    const msgs1000 = sentPayloads.slice(before1000);
    expect(msgs1000.some((m) => m.rawBody.includes("SAB 35%"))).toBe(false);
    expect(msgs1000.some((m) => m.rawBody.includes("SLB 35%"))).toBe(false);
    const sabDb = await TEST_ENV.DB_ISSUES.prepare("SELECT approval_status, reviewed_by, dispatched_to_ceo_at FROM site_progress_reports WHERE report_id = ?1").bind(sabRep.report_id).first<{ approval_status: string; reviewed_by: string; dispatched_to_ceo_at: string }>();
    expect(sabDb?.approval_status).toBe("approved");
    expect(sabDb?.reviewed_by).toBe("Partner");
    expect(sabDb?.dispatched_to_ceo_at).not.toBe("");

    const beforeRepeat = sentPayloads.length;
    await handleScheduledCron("30 4 * * *", metaEnv, NOW, waFetcher);
    expect(sentPayloads.slice(beforeRepeat).some((m) => m.rawBody.includes("approved site progress"))).toBe(false);
  });

  it("enforces Vinay Sir / Prasoon Sir final approval and supports manual PDF send anytime for both Issues and Progress", async () => {
    await seedTestMember("partner@variqo.in", "Vinay Sir", "admin", "+919800007701", []);
    await seedTestMember("ed@variqo.in", "Prasoon Sir", "admin", "+919800007702", []);
    await seedTestMember("rohit.rajak@variqo.in", "Rohit Rajak", "admin", "+919800007703", []);
    await seedTestMember("sab.eng@variqo.in", "SAB Engineer", "editor", "+919800007704", ["SAB"]);
    await TEST_ENV.DB_ISSUES.batch([
      TEST_ENV.DB_ISSUES.prepare(
        "INSERT OR REPLACE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES ('ceo_pawan_man', 'Mr. Pawan Saluja', '+919800007799', '', '[]', 1, ?1, 'partner@variqo.in')",
      ).bind(NOW.toISOString()),
      TEST_ENV.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('SAB', 'ceo_pawan_man', ?1)").bind(NOW.toISOString()),
    ]);

    // 1. Seed a SAB site issue & a pending SAB progress report
    const issSave = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ site_name: "SAB", issue: "Subgrade compaction pending Ch 4+100", criticality: "High", current_status: "Roller deployed" }),
      }),
      localEnv("sab.eng@variqo.in"),
      { now: () => NOW },
    );
    expect(issSave.status).toBe(200);

    const progSave = await handleRequest(
      new Request("http://localhost/api/v2/progress", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...SAMPLE_PROGRESS, site_name: "SAB", report_date: "2026-12-07" }),
      }),
      localEnv("sab.eng@variqo.in"),
      { now: () => NOW },
    );
    const reportId = ((await progSave.json()) as { report: { report_id: string } }).report.report_id;

    // 2. GET /api/v2/auth/me exposes is_final_approver only for partner@variqo.in & ed@variqo.in
    const rohitMe = (await (await handleRequest(new Request("http://localhost/api/v2/auth/me"), localEnv("rohit.rajak@variqo.in"), { now: () => NOW })).json()) as { member: { is_final_approver: boolean } };
    const partnerMe = (await (await handleRequest(new Request("http://localhost/api/v2/auth/me"), localEnv("partner@variqo.in"), { now: () => NOW })).json()) as { member: { is_final_approver: boolean } };
    expect(rohitMe.member.is_final_approver).toBe(false);
    expect(partnerMe.member.is_final_approver).toBe(true);

    // 3. GET /api/v2/forms/site_issues/pdf?site=SAB returns new white-canvas PDF
    const issPdfRes = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues/pdf?site=SAB"),
      localEnv("rohit.rajak@variqo.in"),
      { now: () => NOW },
    );
    expect(issPdfRes.status).toBe(200);
    expect(issPdfRes.headers.get("content-type")).toBe("application/pdf");
    const issPdfRaw = new TextDecoder("latin1").decode(await issPdfRes.arrayBuffer());
    expect(issPdfRaw).toContain("Site Issue Sheet");
    expect(issPdfRaw).toContain("Open issues \\(1\\)");

    // 4. Non-Partner/ED admin gets 403 on both progress approval and issue PDF approval
    const nonAppProg = await handleRequest(
      new Request("http://localhost/api/v2/progress/review", { method: "POST", body: JSON.stringify({ report_id: reportId, decision: "approved" }) }),
      localEnv("rohit.rajak@variqo.in"),
      { now: () => NOW },
    );
    expect(nonAppProg.status).toBe(403);
    const nonAppIss = await handleRequest(
      new Request("http://localhost/api/v2/admin/issues/approve", { method: "POST", body: JSON.stringify({ site_name: "SAB", decision: "approved" }) }),
      localEnv("rohit.rajak@variqo.in"),
      { now: () => NOW },
    );
    expect(nonAppIss.status).toBe(403);

    // 5. Sending to CEO before approval fails with 409 for both Issues and Progress
    const waBodies: string[] = [];
    const metaEnvBase = {
      WHATSAPP_TRANSPORT: "meta",
      META_WHATSAPP_ACCESS_TOKEN: "tok",
      META_WHATSAPP_PHONE_NUMBER_ID: "123456",
      EMAIL_TRANSPORT: "off",
    } satisfies Partial<WorkerEnv>;
    const mockMeta = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/media")) return new Response(JSON.stringify({ id: `m_${waBodies.length}` }), { status: 200, headers: { "content-type": "application/json" } });
      if (url.endsWith("/messages")) {
        waBodies.push(String(init?.body ?? "{}"));
        return new Response(JSON.stringify({ messages: [{ id: `wamid.${waBodies.length}` }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 200 });
    };

    const blockedProgSend = await handleRequest(
      new Request("http://localhost/api/v2/progress/send", { method: "POST", body: JSON.stringify({ report_id: reportId, audience: "ceo" }) }),
      localEnv("rohit.rajak@variqo.in", metaEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(blockedProgSend.status).toBe(409);
    const blockedIssSend = await handleRequest(
      new Request("http://localhost/api/v2/admin/issues/send", { method: "POST", body: JSON.stringify({ site_name: "SAB", audience: "ceo" }) }),
      localEnv("rohit.rajak@variqo.in", metaEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(blockedIssSend.status).toBe(409);

    // Self preview PDF works anytime even before approval and goes strictly to caller (not Vinay Sir / Prasoon Sir)
    const beforeSelf = waBodies.length;
    const selfIssSend = await handleRequest(
      new Request("http://localhost/api/v2/admin/issues/send", { method: "POST", body: JSON.stringify({ site_name: "SAB", audience: "self" }) }),
      localEnv("rohit.rajak@variqo.in", metaEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(selfIssSend.status).toBe(200);
    const selfSlice = waBodies.slice(beforeSelf);
    expect(selfSlice.length).toBe(1);
    expect(selfSlice[0]).toContain("919800007703");
    expect(selfSlice[0]).not.toContain("919800007701");
    expect(selfSlice[0]).not.toContain("919800007702");

    // 5b. Site engineer submits Site Issues for approval -> immediately notifies Vinay Sir & Prasoon Sir with PDF (viewer/wrong site get 403)
    await seedTestMember("viewer.sab@variqo.in", "SAB Viewer", "viewer", "", ["SAB"]);
    const viewerSub = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues/submit-review", { method: "POST", body: JSON.stringify({ site_name: "SAB" }) }),
      localEnv("viewer.sab@variqo.in", metaEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(viewerSub.status).toBe(403);
    const wrongSiteSub = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues/submit-review", { method: "POST", body: JSON.stringify({ site_name: "SLB" }) }),
      localEnv("sab.eng@variqo.in", metaEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(wrongSiteSub.status).toBe(403);

    const beforeSub = waBodies.length;
    const engSub = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues/submit-review", { method: "POST", body: JSON.stringify({ site_name: "SAB" }) }),
      localEnv("sab.eng@variqo.in", metaEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(engSub.status).toBe(200);
    const subSlice = waBodies.slice(beforeSub);
    expect(subSlice.some((b) => b.includes("919800007701") && b.includes("SAB — Site Issue Sheet") && /\d+ changes? today/.test(b) && b.includes("total issue"))).toBe(true);
    expect(subSlice.some((b) => b.includes("919800007702") && b.includes("SAB — Site Issue Sheet") && /\d+ changes? today/.test(b) && b.includes("total issue"))).toBe(true);
    expect(subSlice.some((b) => b.includes("919800007703") && b.includes("SAB — Site Issue Sheet") && /\d+ changes? today/.test(b) && b.includes("total issue"))).toBe(true);

    // 5c. Fresh Daily Progress submit from Web immediately notifies ALL admins (Vinay, Prasoon & FYI to Rohit) with PDF
    const beforeFreshProg = waBodies.length;
    const freshProgRes = await handleRequest(
      new Request("http://localhost/api/v2/progress", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...SAMPLE_PROGRESS, site_name: "SAB", report_date: "2026-12-07" }),
      }),
      localEnv("sab.eng@variqo.in", metaEnvBase),
      { now: () => new Date(NOW.getTime() + 1000), keyFetcher: mockMeta },
    );
    expect(freshProgRes.status).toBe(200);
    const freshProgId = ((await freshProgRes.json()) as { report: { report_id: string } }).report.report_id;
    const freshProgSlice = waBodies.slice(beforeFreshProg);
    expect(freshProgSlice.some((b) => b.includes("919800007701") && b.includes("SAB — Daily Progress") && b.includes("Approve / Hold buttons"))).toBe(true);
    expect(freshProgSlice.some((b) => b.includes("919800007702") && b.includes("SAB — Daily Progress") && b.includes("Approve / Hold buttons"))).toBe(true);
    expect(freshProgSlice.some((b) => b.includes("919800007703") && b.includes("SAB — Daily Progress") && b.includes("Pending final approval."))).toBe(true);

    // 6. Prasoon Sir (ED) approves Progress; Vinay Sir (Partner) approves SAB Issue Sheet -> BOTH auto-send to CEO & GM + send copies to ALL admins!
    const gmEnvBase = { ...metaEnvBase, GM_PLANNING_TARGET: "+919800007788" } satisfies Partial<WorkerEnv>;
    const beforeAuto = waBodies.length;
    const edApp = await handleRequest(
      new Request("http://localhost/api/v2/progress/review", { method: "POST", body: JSON.stringify({ report_id: freshProgId, decision: "approved" }) }),
      localEnv("ed@variqo.in", gmEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(edApp.status).toBe(200);
    const edAppJson = (await edApp.json()) as { report: { dispatched_to_ceo_at: string }; dispatch?: { sent_count: number } };
    expect(edAppJson.dispatch?.sent_count).toBeGreaterThanOrEqual(5);
    expect(edAppJson.report.dispatched_to_ceo_at).not.toBe("");

    const vinayApp = await handleRequest(
      new Request("http://localhost/api/v2/admin/issues/approve", { method: "POST", body: JSON.stringify({ site_name: "SAB", decision: "approved" }) }),
      localEnv("partner@variqo.in", gmEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(vinayApp.status).toBe(200);
    const autoSlice = waBodies.slice(beforeAuto);
    expect(autoSlice.filter((b) => b.includes("919800007799")).length).toBe(2);
    expect(autoSlice.filter((b) => b.includes("919800007788")).length).toBe(2);
    expect(autoSlice.filter((b) => b.includes("919800007701") && (b.includes("Copy for records") || b.includes("sent to "))).length).toBe(2);
    expect(autoSlice.filter((b) => b.includes("919800007702") && (b.includes("Copy for records") || b.includes("sent to "))).length).toBe(2);
    expect(autoSlice.filter((b) => b.includes("919800007703") && (b.includes("Copy for records") || b.includes("sent to "))).length).toBe(2);

    // 7. Manual resend supports CEO only, GM only, or Both — and also copies ALL admins
    const beforeOnly = waBodies.length;
    const ceoOnlyRes = await handleRequest(
      new Request("http://localhost/api/v2/admin/issues/send", { method: "POST", body: JSON.stringify({ site_name: "SAB", audience: "ceo_only" }) }),
      localEnv("rohit.rajak@variqo.in", gmEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(ceoOnlyRes.status).toBe(200);
    const onlySlice = waBodies.slice(beforeOnly);
    expect(onlySlice.some((b) => b.includes("919800007799"))).toBe(true);
    expect(onlySlice.some((b) => b.includes("919800007788"))).toBe(false);
    expect(onlySlice.some((b) => b.includes("919800007701") && (b.includes("Copy for records") || b.includes("sent to ")))).toBe(true);
    expect(onlySlice.some((b) => b.includes("919800007702") && (b.includes("Copy for records") || b.includes("sent to ")))).toBe(true);
    expect(onlySlice.some((b) => b.includes("919800007703") && (b.includes("Copy for records") || b.includes("sent to ")))).toBe(true);

    const beforeGmOnly = waBodies.length;
    const gmOnlyRes = await handleRequest(
      new Request("http://localhost/api/v2/progress/send", { method: "POST", body: JSON.stringify({ report_id: freshProgId, audience: "gm_only" }) }),
      localEnv("rohit.rajak@variqo.in", gmEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(gmOnlyRes.status).toBe(200);
    const gmSlice = waBodies.slice(beforeGmOnly);
    expect(gmSlice.some((b) => b.includes("919800007799"))).toBe(false);
    expect(gmSlice.some((b) => b.includes("919800007788"))).toBe(true);
    expect(gmSlice.some((b) => b.includes("919800007701") && (b.includes("Copy for records") || b.includes("sent to ")))).toBe(true);
    expect(gmSlice.some((b) => b.includes("919800007702") && (b.includes("Copy for records") || b.includes("sent to ")))).toBe(true);
    expect(gmSlice.some((b) => b.includes("919800007703") && (b.includes("Copy for records") || b.includes("sent to ")))).toBe(true);

    // 8. Editing an issue on SAB auto-revokes today's Site Issue approval -> manual CEO send is blocked (409) until re-approved,
    // and Vinay Sir can re-approve via WhatsApp button adm:approve_issue:SAB!
    const issAppBeforeEdit = await TEST_ENV.DB_ISSUES.prepare("SELECT status, approved_by, last_sent_by FROM site_issue_approvals WHERE site_name = 'SAB' AND approval_date = '2026-12-07'").first<{ status: string; approved_by: string; last_sent_by: string }>();
    expect(issAppBeforeEdit).toEqual({ status: "approved", approved_by: "partner@variqo.in", last_sent_by: "Rohit Rajak" });

    await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ site_name: "SAB", issue: "Late-afternoon aggregate shortage", criticality: "Medium" }),
      }),
      localEnv("sab.eng@variqo.in"),
      { now: () => NOW },
    );
    const revokedCheck = await handleRequest(
      new Request("http://localhost/api/v2/admin/issues/send", { method: "POST", body: JSON.stringify({ site_name: "SAB", audience: "ceo" }) }),
      localEnv("rohit.rajak@variqo.in", gmEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(revokedCheck.status).toBe(409);

    const beforeWaApprove = waBodies.length;
    const waAppRes = await handleRequest(
      new Request("http://localhost/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entry: [{
            changes: [{
              value: {
                contacts: [{ profile: { name: "Vinay Sir" } }],
                messages: [{ id: "in_app_iss_sab", from: "919800007701", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "adm:approve_issue:SAB", title: "Approve SAB" } } }],
              },
            }],
          }],
        }),
      }),
      localEnv("partner@variqo.in", gmEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(waAppRes.status).toBe(200);
    const waAppSlice = waBodies.slice(beforeWaApprove);
    expect(waAppSlice.some((b) => b.includes("919800007799"))).toBe(true);
    expect(waAppSlice.some((b) => b.includes("919800007788"))).toBe(true);
    expect(waAppSlice.some((b) => b.includes("919800007701") && b.includes("SAB Site Issue Sheet approved"))).toBe(true);
    expect(waAppSlice.some((b) => b.includes("919800007702") && (b.includes("Copy for records") || b.includes("sent to ")))).toBe(true);

    // 9. Site whose CEO has blank ceo_target (only GM configured) sends cleanly with 0 skipped_unconfigured,
    //    AND plain "Approve DBK" via WhatsApp falls back to Site Issue approval when 0 Progress sheets are pending!
    await TEST_ENV.DB_ISSUES.batch([
      TEST_ENV.DB_ISSUES.prepare(
        "INSERT OR REPLACE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES ('ceo_dbk_blank', 'Mr. Empty', '', '', '[]', 1, ?1, 'partner@variqo.in')",
      ).bind(NOW.toISOString()),
      TEST_ENV.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('DBK', 'ceo_dbk_blank', ?1)").bind(NOW.toISOString()),
    ]);
    await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ site_name: "DBK", issue: "Blank CEO phone test", criticality: "High" }),
      }),
      localEnv("ed@variqo.in"),
      { now: () => NOW },
    );

    const beforeDbkWa = waBodies.length;
    const dbkTextApprove = await handleRequest(
      new Request("http://localhost/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entry: [{
            changes: [{
              value: {
                contacts: [{ profile: { name: "Vinay Sir" } }],
                messages: [{ id: "in_approve_dbk_txt", from: "919800007701", type: "text", text: { body: "Approve DBK" } }],
              },
            }],
          }],
        }),
      }),
      localEnv("partner@variqo.in", gmEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(dbkTextApprove.status).toBe(200);
    const dbkWaSlice = waBodies.slice(beforeDbkWa);
    expect(dbkWaSlice.some((b) => b.includes("919800007788"))).toBe(true);
    expect(dbkWaSlice.some((b) => b.includes("919800007702") && (b.includes("Copy for records") || b.includes("sent to ")))).toBe(true);
    expect(dbkWaSlice.some((b) => b.includes("919800007701") && b.includes("DBK Site Issue Sheet approved"))).toBe(true);

    // 10. Unknown site in "Approve Issues UnknownSiteXYZ" does NOT create a bogus site_issue_approvals row
    await handleRequest(
      new Request("http://localhost/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entry: [{
            changes: [{
              value: {
                contacts: [{ profile: { name: "Vinay Sir" } }],
                messages: [{ id: "in_approve_bad_site", from: "919800007701", type: "text", text: { body: "Approve Issues UnknownSiteXYZ" } }],
              },
            }],
          }],
        }),
      }),
      localEnv("partner@variqo.in", gmEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    const badSiteRow = await TEST_ENV.DB_ISSUES.prepare("SELECT status FROM site_issue_approvals WHERE site_name = 'UnknownSiteXYZ'").first<{ status: string }>();
    expect(badSiteRow).toBeNull();
    expect(waBodies.at(-1)).toContain("Could not match site 'UnknownSiteXYZ'");

    // 11. Re-approving when WHATSAPP_TRANSPORT='off' clears stale last_sent_utc / last_sent_by from earlier sends
    const reappOff = await handleRequest(
      new Request("http://localhost/api/v2/admin/issues/approve", { method: "POST", body: JSON.stringify({ site_name: "SAB", decision: "approved" }) }),
      localEnv("partner@variqo.in", { ...gmEnvBase, WHATSAPP_TRANSPORT: "off" }),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    expect(reappOff.status).toBe(200);
    const clearedRow = await TEST_ENV.DB_ISSUES.prepare("SELECT last_sent_utc, last_sent_by FROM site_issue_approvals WHERE site_name = 'SAB' AND approval_date = '2026-12-07'").first<{ last_sent_utc: string; last_sent_by: string }>();
    expect(clearedRow).toEqual({ last_sent_utc: "", last_sent_by: "" });

    // 12. WhatsApp Pending Approvals button + "Approve" / "Changes Required" interactive flow for Vinay Sir & Prasoon Sir + admin visibility
    const sendWh = async (from: string, payload: Record<string, unknown>) => {
      const r = await handleRequest(
        new Request("http://localhost/api/v2/whatsapp/webhook", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ profile: { name: "Admin" } }], messages: [{ id: `wh_${waBodies.length}`, from, ...payload }] } }] }] }),
        }),
        localEnv("partner@variqo.in", gmEnvBase),
        { now: () => NOW, keyFetcher: mockMeta },
      );
      expect(r.status).toBe(200);
    };

    // Vinay Sir sees Pending Approvals as Button #1; Rohit does not
    const beforeMenus = waBodies.length;
    await sendWh("919800007701", { type: "text", text: { body: "hi" } });
    await sendWh("919800007703", { type: "text", text: { body: "hi" } });
    const menuSlice = waBodies.slice(beforeMenus);
    expect(menuSlice.some((b) => b.includes("919800007701") && b.includes("adm:pending_approvals"))).toBe(true);
    expect(menuSlice.some((b) => b.includes("919800007703") && b.includes("adm:pending_approvals"))).toBe(false);

    // Revoke SAB so Pending Approvals contains both SAB Issues and pending Progress; tapping Pending Approvals lists SAB Issues
    await handleRequest(
      new Request("http://localhost/api/v2/admin/issues/approve", { method: "POST", body: JSON.stringify({ site_name: "SAB", decision: "revoked" }) }),
      localEnv("partner@variqo.in", { ...gmEnvBase, WHATSAPP_TRANSPORT: "off" }),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    const beforePend = waBodies.length;
    await sendWh("919800007701", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "adm:pending_approvals", title: "Pending Approvals" } } });
    expect(waBodies.slice(beforePend).some((b) => b.includes("adm:review_issue:SAB"))).toBe(true);

    const beforeCard = waBodies.length;
    await sendWh("919800007701", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: "adm:review_issue:SAB", title: "SAB Issues" } } });
    const cardSlice = waBodies.slice(beforeCard);
    expect(cardSlice.some((b) => b.includes("adm:approve_issue:SAB") && b.includes("adm:changes_issue:SAB"))).toBe(true);

    // Tapping Hold / Feedback prompts to define changes; replying forwards to SAB team & notifies Prasoon Sir + Rohit
    const beforePrompt = waBodies.length;
    await sendWh("919800007701", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "adm:changes_issue:SAB", title: "Hold / Feedback" } } });
    expect(waBodies.slice(beforePrompt).at(-1)).toContain("What should be changed for SAB?");

    const beforeFbText = waBodies.length;
    await sendWh("919800007701", { type: "text", text: { body: "Update Pier P12 date" } });
    const fbSlice = waBodies.slice(beforeFbText);
    expect(fbSlice.some((b) => b.includes("919800007704") && b.includes("Update Pier P12 date"))).toBe(true);
    expect(fbSlice.some((b) => b.includes("919800007702") && b.includes("Update Pier P12 date"))).toBe(true);
    expect(fbSlice.some((b) => b.includes("919800007703") && b.includes("Update Pier P12 date"))).toBe(true);

    // Plain "Approve" after a fresh site submission approves that exact site via progress_review_messages
    const submitLater = new Date(NOW.getTime() + 5000);
    await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues/submit-review", { method: "POST", body: JSON.stringify({ site_name: "SAB" }) }),
      localEnv("sab.eng@variqo.in", metaEnvBase),
      { now: () => submitLater, keyFetcher: mockMeta },
    );
    const beforePlainApp = waBodies.length;
    const plainRes = await handleRequest(
      new Request("http://localhost/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ profile: { name: "Prasoon Sir" } }], messages: [{ id: `wh_${waBodies.length}`, from: "919800007702", type: "text", text: { body: "Approve" } }] } }] }] }),
      }),
      localEnv("ed@variqo.in", gmEnvBase),
      { now: () => new Date(NOW.getTime() + 6000), keyFetcher: mockMeta },
    );
    expect(plainRes.status).toBe(200);
    const plainSlice = waBodies.slice(beforePlainApp);
    expect(plainSlice.some((b) => b.includes("919800007702") && b.includes("SAB Site Issue Sheet approved"))).toBe(true);
    expect(plainSlice.some((b) => b.includes("919800007799"))).toBe(true);

    // Changes Required on a pending Daily Progress report prompts cleanly and notifies site team + all admins
    const p2Save = await handleRequest(
      new Request("http://localhost/api/v2/progress", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...SAMPLE_PROGRESS, site_name: "SAB", report_date: "2026-12-08" }),
      }),
      localEnv("sab.eng@variqo.in", metaEnvBase),
      { now: () => NOW, keyFetcher: mockMeta },
    );
    const p2Id = ((await p2Save.json()) as { report: { report_id: string } }).report.report_id;
    const beforeProgChg = waBodies.length;
    await sendWh("919800007701", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: `adm:changes_prog:${p2Id}`, title: "Hold / Feedback" } } });
    expect(waBodies.slice(beforeProgChg).at(-1)).toContain("What should be changed for SAB Progress?");
    const beforeProgFb = waBodies.length;
    await sendWh("919800007701", { type: "text", text: { body: "Re-check DBM qty" } });
    const progFbSlice = waBodies.slice(beforeProgFb);
    expect(progFbSlice.some((b) => b.includes("919800007704") && b.includes("Re-check DBM qty"))).toBe(true);
    expect(progFbSlice.some((b) => b.includes("919800007702") && b.includes("Re-check DBM qty"))).toBe(true);
    expect(progFbSlice.some((b) => b.includes("919800007703") && b.includes("Re-check DBM qty"))).toBe(true);

    // 13. 09:30 AM cron sends default Approve + Hold / Feedback buttons under Site Issue Review PDFs inside 24h window,
    //     and Meta Template Quick-Reply button taps (type="button" + context.id) resolve the exact PDF with zero typing!
    await handleRequest(
      new Request("http://localhost/api/v2/admin/issues/approve", { method: "POST", body: JSON.stringify({ site_name: "SAB", decision: "revoked" }) }),
      localEnv("partner@variqo.in", metaEnvBase),
      { now: () => new Date(NOW.getTime() + 6500), keyFetcher: mockMeta },
    );
    const before0930 = waBodies.length;
    await handleScheduledCron("0 4 * * *", localEnv("partner@variqo.in", gmEnvBase), new Date(NOW.getTime() + 7000), mockMeta);
    const slice0930 = waBodies.slice(before0930);
    expect(slice0930.some((b) => b.includes("919800007701") && b.includes("adm:approve_issue:SAB") && b.includes("adm:changes_issue:SAB"))).toBe(true);

    // Cold outside-24h Prasoon Sir (after >24h) taps Meta template Quick Reply buttons on a Site Issue submission PDF
    const coldLater = new Date(NOW.getTime() + 26 * 3600 * 1000);
    const beforeColdSub = waBodies.length;
    await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues/submit-review", { method: "POST", body: JSON.stringify({ site_name: "SAB" }) }),
      localEnv("sab.eng@variqo.in", metaEnvBase),
      { now: () => coldLater, keyFetcher: mockMeta },
    );
    const prasoonSubIdx = waBodies.findIndex((b, i) => i >= beforeColdSub && b.includes("919800007702") && b.includes("SAB — Site Issue Sheet"));
    expect(prasoonSubIdx).toBeGreaterThanOrEqual(beforeColdSub);
    const prasoonWamid = `wamid.${prasoonSubIdx + 1}`;

    const beforeTplHold = waBodies.length;
    await handleRequest(
      new Request("http://localhost/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ profile: { name: "Prasoon Sir" } }], messages: [{ id: "wh_tpl_hold", from: "919800007702", type: "button", context: { id: prasoonWamid }, button: { text: "Hold / Feedback" } }] } }] }] }),
      }),
      localEnv("ed@variqo.in", gmEnvBase),
      { now: () => new Date(coldLater.getTime() + 1000), keyFetcher: mockMeta },
    );
    expect(waBodies.slice(beforeTplHold).at(-1)).toContain("What should be changed for SAB?");

    const beforeTplApprove = waBodies.length;
    await handleRequest(
      new Request("http://localhost/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ profile: { name: "Prasoon Sir" } }], messages: [{ id: "wh_tpl_app", from: "919800007702", type: "button", context: { id: prasoonWamid }, button: { text: "Approve" } }] } }] }] }),
      }),
      localEnv("ed@variqo.in", gmEnvBase),
      { now: () => new Date(coldLater.getTime() + 2000), keyFetcher: mockMeta },
    );
    const tplAppSlice = waBodies.slice(beforeTplApprove);
    expect(tplAppSlice.some((b) => b.includes("919800007702") && b.includes("SAB Site Issue Sheet approved"))).toBe(true);
    expect(tplAppSlice.some((b) => b.includes("919800007799"))).toBe(true);
  });
});
