// Tests for A4 Portrait Mobile-First Cards PDF, 48h recently-closed inclusion, and 1-tap CEO Quick-Reply webhook handling.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { runDailyClientBriefJob } from "../src/automation";
import { handleRequest } from "../src/index";
import { buildVariqoIssuesPdfBytes } from "../src/pdf-generator";
import type { SiteIssueRow } from "../src/site-issues";
import type { WorkerEnv } from "../src/auth";

const TEST_ENV = env as unknown as WorkerEnv;
const NOW = new Date("2026-12-07T05:41:00Z");

const SAMPLE_OPEN_HIGH: SiteIssueRow = {
  entry_id: "SI_HIGH_1",
  issue_key: "IK_HIGH_1",
  site_name: "SLB",
  issue: "Pier P14 reinforcement drawing approval pending with design consultant",
  timeline: "2026-12-10",
  responsibility: "R. Sharma",
  opened_on: "2026-11-20",
  criticality: "High",
  impact: "2 days concreting delay on Pier P14",
  current_status: "Awaiting signed IFC revision",
  action_required: "Approve drawing today",
  ceo_name: "Mr. Pawan Saluja",
  gm_planning: "Mr. Rakesh More",
  resolved: 0,
  supersedes: null,
  entered_by: "site.slb@variqo.in",
  entered_utc: "2026-12-07T04:00:00Z",
  photo_key: "att_slb_pdf_1",
  client_hold: 0,
  attachment_name: "pier_p14_rfi.pdf",
  attachment_mime: "application/pdf",
  aging_days: 17,
};

const SAMPLE_MED: SiteIssueRow = {
  ...SAMPLE_OPEN_HIGH,
  entry_id: "SI_MED_1",
  issue_key: "IK_MED_1",
  site_name: "LBG",
  issue: "Batching plant sensor calibration follow-up",
  criticality: "Medium",
  impact: "Minor morning batch delay",
  current_status: "Technician scheduled tomorrow",
  photo_key: "",
  attachment_name: "",
  attachment_mime: "",
  aging_days: 4,
};

const SAMPLE_CLOSED_RECENT: SiteIssueRow = {
  ...SAMPLE_OPEN_HIGH,
  entry_id: "SI_CLOSED_1",
  issue_key: "IK_CLOSED_1",
  site_name: "SAB",
  issue: "Aggregate testing clearance received from lab",
  criticality: "High",
  impact: "Unblocked PQC pour batch",
  current_status: "Lab report signed and closed",
  resolved: 1,
  entered_utc: "2026-12-06T12:00:00Z",
  photo_key: "",
  attachment_name: "",
  attachment_mime: "",
  aging_days: 3,
};

async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("Portrait Mobile-First PDF, 48h Closed Inclusion & 1-Tap CEO Quick-Replies", () => {
  it("renders A4 Portrait cards with High Red, Medium Amber, Green Closed sections & clickable link", () => {
    const bytes = buildVariqoIssuesPdfBytes({
      scopeLabel: "Mr. Pawan Saluja (SLB, LBG, SAB)",
      asOn: "2026-12-07",
      rows: [SAMPLE_MED, SAMPLE_OPEN_HIGH],
      closedRows: [SAMPLE_CLOSED_RECENT],
      showCeoCol: false,
      attachmentUrls: new Map([["att_slb_pdf_1", "https://tools.variqo.in/api/issues/attachments/att_slb_pdf_1?sig=abc"]]),
    });
    const pdf = new TextDecoder("latin1").decode(bytes);
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("/MediaBox [0 0 595.28 841.89]");
    expect(pdf).toContain("HIGH PRIORITY");
    expect(pdf).toContain("MEDIUM PRIORITY");
    expect(pdf).toContain("CLOSED / RESOLVED");
    expect(pdf).toContain("0.106 0.686 0.478 rg");
    expect(pdf).toContain("1 0.220 0.361 rg");
    expect(pdf).toContain("/Subtype /Link");
    expect(pdf).toContain("pier_p14_rfi.pdf");
    expect(pdf).toContain("(Impact)");
    expect(pdf).toContain("(Current status)");
    expect(pdf).toContain("(Action required)");
    expect(pdf).toContain("(Approve drawing today)");
    expect(pdf).toContain("(Responsibility)");
    expect(pdf).toContain("(Start date)");
    expect(pdf).toContain("(Monday, 7 December 2026)");
    expect(pdf).toContain("(20 Nov'26)");
    expect(pdf).not.toContain("2026-12-07");
    expect(pdf).not.toContain("Owner:");
    expect(pdf).not.toContain("Opened:");
    expect(pdf).not.toContain("Target:");
    expect(pdf).not.toContain("CEO:");
    expect(pdf).not.toContain("Where the issues are");
    expect(pdf).not.toContain("(Open issues)");
    // High priority sorts before Medium inside Active section
    expect(pdf.indexOf("Pier P14 reinforcement")).toBeLessThan(pdf.indexOf("Batching plant sensor"));
  });

  it("includes <=48h closed issues in 10:00 AM PDF/message and excludes >48h stale closed issues", async () => {
    const v2Env: WorkerEnv = {
      ...TEST_ENV,
      WHATSAPP_TRANSPORT: "meta",
      EMAIL_TRANSPORT: "queue",
      META_WHATSAPP_ACCESS_TOKEN: "meta_tok",
      META_WHATSAPP_PHONE_NUMBER_ID: "1480332428497806",
      META_APP_SECRET: "sec_123",
    };
    await env.DB_ISSUES.batch([
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, '[]', 1, ?5, ?6)").bind("ceo_pawan_c", "Mr. Pawan Saluja", "+919822200011", "pawan@client.invalid", NOW.toISOString(), "rohit@variqo.in"),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES (?1, ?2, ?3)").bind("SLB", "ceo_pawan_c", NOW.toISOString()),
      env.DB_ISSUES.prepare(
        "INSERT OR REPLACE INTO site_issue_updates (entry_id, issue_key, site_name, issue, timeline, responsibility, opened_on, criticality, impact, current_status, ceo_name, gm_planning, resolved, supersedes, entered_by, entered_utc, photo_key, client_hold, attachment_name, attachment_mime) VALUES (?1, ?2, ?3, ?4, NULL, 'R. Sharma', '2026-12-06', 'High', 'Test', 'Closed yesterday', 'Mr. Pawan Saluja', 'Mr. Rakesh More', 1, NULL, 'site@variqo.in', '2026-12-06T12:00:00Z', '', 0, '', '')",
      ).bind("SI_CL_48H", "IK_CL_48H", "SLB", "Recent green closed issue"),
      env.DB_ISSUES.prepare(
        "INSERT OR REPLACE INTO site_issue_updates (entry_id, issue_key, site_name, issue, timeline, responsibility, opened_on, criticality, impact, current_status, ceo_name, gm_planning, resolved, supersedes, entered_by, entered_utc, photo_key, client_hold, attachment_name, attachment_mime) VALUES (?1, ?2, ?3, ?4, NULL, 'R. Sharma', '2026-12-01', 'Medium', 'Test', 'Closed last week', 'Mr. Pawan Saluja', 'Mr. Rakesh More', 1, NULL, 'site@variqo.in', '2026-12-02T00:00:00Z', '', 0, '', '')",
      ).bind("SI_CL_OLD", "IK_CL_OLD", "SLB", "Very old closed issue"),
      env.DB_ISSUES.prepare(
        "INSERT OR REPLACE INTO site_issue_approvals (site_name, approval_date, status, approved_by, approved_by_name, approved_utc, last_sent_utc, last_sent_by) VALUES ('SLB', '2026-12-07', 'approved', 'partner@variqo.in', 'Partner', ?1, '', '')",
      ).bind(NOW.toISOString()),
    ]);

    const sentTexts: Array<{ to: string; summary: string }> = [];
    const fetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/media")) return new Response(JSON.stringify({ id: "m_1" }), { status: 200 });
      if (url.endsWith("/messages")) {
        const b = JSON.parse(String(init?.body ?? "{}")) as { to: string; template?: { components?: Array<{ type?: string; parameters?: Array<{ text?: string }> }> } };
        const bodyComp = b.template?.components?.find((c) => c.type === "body");
        sentTexts.push({ to: b.to, summary: bodyComp?.parameters?.map((p) => p.text ?? "").join(" | ") ?? "" });
        return new Response(JSON.stringify({ messages: [{ id: "wamid_cl_1" }] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const { run } = await runDailyClientBriefJob(v2Env, "manual", NOW, fetcher);
    const summary = JSON.parse(run.summary_json) as { closed_48h: number };
    expect(summary.closed_48h).toBeGreaterThanOrEqual(1);
    const pawanMsg = sentTexts.find((m) => m.to === "919822200011");
    expect(pawanMsg?.summary).toContain("All clear (1 closed recently).");
    expect(pawanMsg?.summary).toContain("SLB — Weekly Site Issue Sheet");
    expect(pawanMsg?.summary).toContain("PDF attached above.");
    expect(pawanMsg?.summary).not.toContain("Mr. Pawan Saluja");

    const r2Pdf = await env.MEDIA_BUCKET.get(`briefs/2026-12-07/ceo_pawan_c_slb.pdf`);
    expect(r2Pdf).not.toBeNull();
    const pdfStr = new TextDecoder("latin1").decode(await (r2Pdf as R2ObjectBody).arrayBuffer());
    expect(pdfStr).toContain("Recent green closed issue");
    expect(pdfStr).toContain("Site Issue Sheet");
    expect(pdfStr).not.toContain("Mr. Pawan Saluja");
    expect(pdfStr).not.toContain("Very old closed issue");

    // Incoming 1-tap button webhook: both "Call me on top issue" and "Noted - All clear" send polite confirmation back
    await env.DB_ISSUES.prepare("INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)").bind("rohit@variqo.in", "Rohit", "admin", "+919811199999", NOW.toISOString()).run();
    const repliesToCeo: string[] = [];
    const leaderAlerts: string[] = [];
    const replyFetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/messages")) {
        const b = JSON.parse(String(init?.body ?? "{}")) as { to: string; type: string; text?: { body?: string }; template?: { components?: Array<{ parameters?: Array<{ text?: string }> }> } };
        if (b.type === "text" && b.to === "919822200011") repliesToCeo.push(b.text?.body ?? "");
        if (b.type === "template" && b.to === "919811199999") {
          const p0 = b.template?.components?.[0]?.parameters?.[0]?.text ?? "";
          leaderAlerts.push(p0);
        }
        return new Response(JSON.stringify({ messages: [{ id: "wamid_btn_1" }] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    for (const btnSpec of [
      { id: "w_btn_1", type: "button", button: { text: "Call me on top issue" } },
      { id: "w_btn_2", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "noted", title: "Noted - All clear" } } },
    ]) {
      const raw = JSON.stringify({
        entry: [{ changes: [{ value: { contacts: [{ profile: { name: "Mr. Pawan Saluja" } }], messages: [{ from: "919822200011", ...btnSpec }] } }] }],
      });
      const sig = await hmacSha256Hex("sec_123", raw);
      const res = await handleRequest(
        new Request("https://issues.example/api/v2/whatsapp/webhook", {
          method: "POST",
          headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` },
          body: raw,
        }),
        v2Env,
        { now: () => NOW, keyFetcher: replyFetcher },
      );
      expect(res.status).toBe(200);
    }

    expect(repliesToCeo).toEqual([
      "Noted sir — Partner & ED will call you shortly.",
      "Thank you sir.",
    ]);
    expect(leaderAlerts[0]).toContain("Call request from Pawan sir");
    expect(leaderAlerts[1]).toContain("Pawan sir reviewed");
  });
});
