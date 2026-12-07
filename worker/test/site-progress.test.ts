// End-to-end Worker + D1 tests for Daily Site Progress, Visual PNG Scorecard & Meta WhatsApp dispatch.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { WorkerEnv } from "../src/auth";
import { handleRequest } from "../src/index";
import { calcProgressPct } from "../src/progress-card-svg";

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

    // 4. GET /api/v2/progress/card?id=... returns real PNG signature bytes
    const cardRes = await handleRequest(
      new Request(`http://localhost/api/v2/progress/card?id=${encodeURIComponent(saved2.report.report_id)}`),
      localEnv("lead@variqo.in"),
      { now: () => NOW },
    );
    expect(cardRes.status).toBe(200);
    expect(cardRes.headers.get("content-type")).toBe("image/png");
    const pngBytes = new Uint8Array(await cardRes.arrayBuffer());
    expect(Array.from(pngBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    // 4b. GET /api/v2/progress/pdf (single & combined) returns valid Variqo PDF 1.4
    const pdfSingleRes = await handleRequest(
      new Request(`http://localhost/api/v2/progress/pdf?id=${encodeURIComponent(saved2.report.report_id)}`),
      localEnv("lead@variqo.in"),
      { now: () => NOW },
    );
    expect(pdfSingleRes.status).toBe(200);
    expect(pdfSingleRes.headers.get("content-type")).toBe("application/pdf");
    const pdfRaw = new TextDecoder("latin1").decode(await pdfSingleRes.arrayBuffer());
    expect(pdfRaw.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfRaw).toContain("SAB - DAILY SITE PROGRESS");
    expect(pdfRaw).toContain("31%");
    expect(pdfRaw.trimEnd().endsWith("%%EOF")).toBe(true);

    const pdfAllRes = await handleRequest(new Request("http://localhost/api/v2/progress/pdf"), localEnv("lead@variqo.in"), { now: () => NOW });
    expect(pdfAllRes.status).toBe(200);
    expect(pdfAllRes.headers.get("content-type")).toBe("application/pdf");

    // 5. POST /api/v2/progress/send uploads image & dispatches variqo_ceo_card_v4 via Meta Graph API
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
      template: { name: string; components: Array<{ type: string }> };
    };
    expect(msgPayload.template.name).toBe("variqo_ceo_card_v4");
    expect(msgPayload.template.components[0]?.type).toBe("header");
  });
});
