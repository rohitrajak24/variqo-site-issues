// End-to-end tests for Soft-Delete CRUD, 1-tap check-in, Tap-only Admin Review,
// Site-Team WhatsApp Issues/Progress CRUD, and Zero-DB-Bloat Virtual Site Group Relay.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleScheduledCron } from "../src/automation";
import type { KeyFetcher, WorkerEnv } from "../src/auth";
import { computeSiteCompliance } from "../src/compliance";
import { handleRequest } from "../src/index";

const TEST_ENV = env as unknown as WorkerEnv;
const NOW = new Date("2026-12-09T04:30:00Z");

function localEnv(email: string, overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    ...TEST_ENV,
    ACCESS_TEAM_DOMAIN: "",
    ACCESS_AUD: "",
    LOCAL_DEV_EMAIL: email,
    WHATSAPP_TRANSPORT: "meta",
    META_WHATSAPP_ACCESS_TOKEN: "tok",
    META_WHATSAPP_PHONE_NUMBER_ID: "123456",
    EMAIL_TRANSPORT: "off",
    ...overrides,
  };
}

async function seedMember(email: string, name: string, role: "admin" | "editor" | "viewer", phone: string, sites: string[]): Promise<void> {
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

async function seedChannel(key: string, ceoName: string, phone: string, sites: string[]): Promise<void> {
  const nowUtc = NOW.toISOString();
  await TEST_ENV.DB_ISSUES.batch([
    TEST_ENV.DB_ISSUES.prepare(
      "INSERT INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES (?1, ?2, ?3, '', '[]', 1, ?4, 'admin@variqo.in') ON CONFLICT(channel_key) DO UPDATE SET ceo_name = excluded.ceo_name, ceo_target = excluded.ceo_target, active = 1",
    ).bind(key, ceoName, phone, nowUtc),
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM whatsapp_site_routes WHERE channel_key = ?1").bind(key),
    ...sites.map((s) =>
      TEST_ENV.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES (?1, ?2, ?3)").bind(s, key, nowUtc),
    ),
  ]);
}

interface CapturedWa {
  readonly to: string;
  readonly type: string;
  readonly textBody: string;
  readonly buttonIds: readonly string[];
  readonly listIds: readonly string[];
  readonly audioId: string;
}

function parseCapturedPayload(rawBody: string): CapturedWa {
  const b = JSON.parse(rawBody) as {
    to: string;
    type: string;
    text?: { body?: string };
    audio?: { id?: string };
    interactive?: {
      body?: { text?: string };
      action?: {
        buttons?: Array<{ reply?: { id?: string } }>;
        sections?: Array<{ rows?: Array<{ id?: string }> }>;
      };
    };
  };
  const textBody = b.text?.body ?? b.interactive?.body?.text ?? "";
  const buttonIds = (b.interactive?.action?.buttons ?? []).map((x) => x.reply?.id ?? "");
  const listIds = (b.interactive?.action?.sections ?? []).flatMap((s) => (s.rows ?? []).map((r) => r.id ?? ""));
  return { to: b.to, type: b.type, textBody, buttonIds, listIds, audioId: b.audio?.id ?? "" };
}

function makeWaCapture() {
  const sent: CapturedWa[] = [];
  const fetcher = async (url: string, init?: RequestInit): Promise<Response> => {
    if (url.endsWith("/media")) {
      return new Response(JSON.stringify({ id: `media_${sent.length}` }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("graph.facebook.com") && !url.endsWith("/messages")) {
      return new Response(JSON.stringify({ url: "https://lookaside.invalid/voice.ogg" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url === "https://lookaside.invalid/voice.ogg") {
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "content-type": "audio/ogg" } });
    }
    if (url.endsWith("/messages")) {
      sent.push(parseCapturedPayload(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ messages: [{ id: `wamid_${sent.length}` }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200 });
  };
  return { sent, fetcher };
}

async function postWa(envObj: WorkerEnv, fetcher: KeyFetcher, from: string, msg: Record<string, unknown>, at = NOW): Promise<Response> {
  return handleRequest(
    new Request("https://issues.example/api/v2/whatsapp/webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        entry: [{ changes: [{ value: { contacts: [{ profile: { name: "User" } }], messages: [{ id: `w_${Math.random()}`, from, ...msg }] } }] }],
      }),
    }),
    envObj,
    { now: () => at, keyFetcher: fetcher },
  );
}

describe("Soft-Delete CRUD, Tap-Only Admin Review, Direct Site WhatsApp CRUD & Virtual Group", () => {
  it("supports soft-delete for site issues and daily progress with role/dispatch guards and audit logs", async () => {
    await seedMember("vinay@variqo.in", "Vinay", "admin", "+919800001001", []);
    await seedMember("amit.slb@variqo.in", "Amit", "editor", "+919800001002", ["SLB"]);
    await seedMember("ravi.lbg@variqo.in", "Ravi", "editor", "+919800001003", ["LBG"]);

    // 1. Create SLB issue and test editor delete guards (other site 403, own site 200, double delete 409)
    const createIss = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues", {
        method: "POST",
        body: JSON.stringify({ site_name: "SLB", issue: "Duplicate test issue", criticality: "Low", current_status: "Open" }),
      }),
      localEnv("amit.slb@variqo.in"),
      { now: () => NOW },
    );
    expect(createIss.status).toBe(200);
    const createdId = ((await createIss.json()) as { entry: { entry_id: string } }).entry.entry_id;

    const otherDel = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues/delete", {
        method: "POST",
        body: JSON.stringify({ entry_id: createdId }),
      }),
      localEnv("ravi.lbg@variqo.in"),
      { now: () => NOW },
    );
    expect(otherDel.status).toBe(403);

    const ownDel = await handleRequest(
      new Request(`http://localhost/api/v2/forms/site_issues?entry_id=${createdId}`, { method: "DELETE" }),
      localEnv("amit.slb@variqo.in"),
      { now: () => NOW },
    );
    expect(ownDel.status).toBe(200);

    const doubleDel = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues/delete", {
        method: "POST",
        body: JSON.stringify({ entry_id: createdId }),
      }),
      localEnv("vinay@variqo.in"),
      { now: () => NOW },
    );
    expect(doubleDel.status).toBe(409);

    const listRes = await handleRequest(new Request("http://localhost/api/v2/forms/site_issues?include_resolved=1"), localEnv("vinay@variqo.in"), { now: () => NOW });
    const listJson = (await listRes.json()) as { rows: Array<{ issue: string }> };
    expect(listJson.rows.some((r) => r.issue === "Duplicate test issue")).toBe(false);

    // 2. Progress soft-delete: editor allowed before CEO dispatch, 403 after dispatch; admin allowed anytime
    const saveProg = async (site: string, email: string) => {
      const r = await handleRequest(
        new Request("http://localhost/api/v2/progress", {
          method: "POST",
          body: JSON.stringify({
            site_name: site,
            report_date: "2026-12-08",
            plan_month_cr: 20,
            plan_till_date_cr: 6,
            achieved_till_date_cr: 5,
            achieved_day_cr: 0.5,
            activities: [{ name: "WMM", unit: "MT", plan_ftm: 1000, ach_ftm: 500, ach_day: 50 }],
          }),
        }),
        localEnv(email),
        { now: () => NOW },
      );
      return ((await r.json()) as { report: { report_id: string } }).report.report_id;
    };
    const lbgProgId = await saveProg("LBG", "ravi.lbg@variqo.in");
    expect((await handleRequest(new Request(`http://localhost/api/v2/progress?report_id=${lbgProgId}`, { method: "DELETE" }), localEnv("ravi.lbg@variqo.in"), { now: () => NOW })).status).toBe(200);

    const slbProgId = await saveProg("SLB", "amit.slb@variqo.in");
    await TEST_ENV.DB_ISSUES.prepare("UPDATE site_progress_reports SET dispatched_to_ceo_at = ?1 WHERE report_id = ?2").bind(NOW.toISOString(), slbProgId).run();

    const edBlocked = await handleRequest(
      new Request("http://localhost/api/v2/progress/delete", { method: "POST", body: JSON.stringify({ report_id: slbProgId }) }),
      localEnv("amit.slb@variqo.in"),
      { now: () => NOW },
    );
    expect(edBlocked.status).toBe(403);

    const admOk = await handleRequest(
      new Request("http://localhost/api/v2/progress/delete", { method: "POST", body: JSON.stringify({ report_id: slbProgId, reason: "Wrong date" }) }),
      localEnv("vinay@variqo.in"),
      { now: () => NOW },
    );
    expect(admOk.status).toBe(200);

    const audit = await TEST_ENV.DB_ISSUES.prepare("SELECT action, actor FROM audit_log WHERE action IN ('issue_deleted', 'progress_deleted')").all<{ action: string; actor: string }>();
    expect(audit.results).toEqual(expect.arrayContaining([
      { action: "issue_deleted", actor: "amit.slb@variqo.in" },
      { action: "progress_deleted", actor: "ravi.lbg@variqo.in" },
      { action: "progress_deleted", actor: "vinay@variqo.in" },
    ]));
  });

  it("runs 1-tap check-in, tap-only Admin Hold/Reply, Site WhatsApp CRUD/Progress & Virtual Group with zero DB chat bloat", async () => {
    await seedMember("partner@variqo.in", "Vinay Sir", "admin", "+919800002001", []);
    await seedMember("ed@variqo.in", "Prasoon Sir", "admin", "+919800002002", []);
    await seedMember("amit.slb@variqo.in", "Amit Sharma", "editor", "+919800002003", ["SLB"]);
    await seedMember("neha.slb@variqo.in", "Neha", "editor", "+919800002004", ["SLB"]);
    await seedChannel("ceo_pawan_ux", "Mr. Pawan Saluja", "+919800002099", ["SLB"]);

    const { sent, fetcher } = makeWaCapture();
    const waEnv = localEnv("partner@variqo.in");

    // 1. 1-tap [No New Issues Today] marks SLB updated_today = true in compliance & skips issue nudge
    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "site:no_issues", title: "No New Issues Today" } } });
    expect(sent.at(-1)?.textBody).toContain("Got it Amit, SLB marked checked for today.");
    const comp = await computeSiteCompliance(TEST_ENV.DB_ISSUES, NOW);
    expect(comp.sites.find((s) => s.site_name === "SLB")?.updated_today).toBe(true);

    // 2. Site engineer pastes raw WhatsApp progress text -> auto-parsed + [Confirm & Submit] -> saved in D1!
    const rawProg = `SLB site progress 08.12.2026
SLB (Cr): 30 / 10 / 9 / 1.2
DBM (MT): 4000 / 1500 / 200`;
    await postWa(waEnv, fetcher, "919800002003", { type: "text", text: { body: rawProg } });
    const confirmPrompt = sent.at(-1);
    expect(confirmPrompt?.buttonIds).toEqual(["prog_ok", "site:cancel"]);
    expect(confirmPrompt?.textBody).toContain("Got SLB (2026-12-08)");

    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "prog_ok", title: "Confirm & Submit" } } });
    expect(sent.at(-1)?.textBody).toContain("Submitted SLB progress for review");

    // Seed a second pending sheet (LBG) so site picker list triggers cleanly
    await seedMember("ravi.lbg@variqo.in", "Ravi", "editor", "+919800002005", ["LBG"]);
    await seedChannel("ceo_pawan_ux", "Mr. Pawan Saluja", "+919800002099", ["SLB", "LBG"]);
    const lbgSaveRes = await handleRequest(
      new Request("http://localhost/api/v2/progress", {
        method: "POST",
        body: JSON.stringify({ site_name: "LBG", report_date: "2026-12-08", plan_month_cr: 10, plan_till_date_cr: 3, achieved_till_date_cr: 2, achieved_day_cr: 0.2, activities: [{ name: "EW", unit: "Cum Lacs", plan_ftm: 5, ach_ftm: 2, ach_day: 0.2 }] }),
      }),
      localEnv("ravi.lbg@variqo.in"),
      { now: () => NOW },
    );
    expect(lbgSaveRes.status).toBe(200);

    // 3. 09:30 AM cron sends Partner/ED review inside 24h free window -> interactive buttons!
    await postWa(waEnv, fetcher, "919800002001", { type: "text", text: { body: "hi" } });
    const before0930 = sent.length;
    await handleScheduledCron("0 4 * * *", waEnv, NOW, fetcher);
    const revMsgs = sent.slice(before0930);
    expect(revMsgs.some((m) => m.to === "919800002001" && m.buttonIds.includes("adm:approve_all") && m.buttonIds.includes("adm:hold_pick"))).toBe(true);

    // 4. Vinay Sir taps [Hold / Reject Site] -> picks SLB from list -> taps quick reason "Check Quantities" -> Amit receives human 1-line buttons!
    await postWa(waEnv, fetcher, "919800002001", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "adm:hold_pick", title: "Hold / Reject Site" } } });
    const sitePicker = sent.at(-1);
    const slbListId = sitePicker?.listIds.find((id) => id.startsWith("adm_site_hold:"));
    expect(slbListId).toBeDefined();

    await postWa(waEnv, fetcher, "919800002001", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: slbListId!, title: "SLB" } } });
    expect(sent.at(-1)?.buttonIds).toContain("adm_fb:Check quantities please");

    const beforeFb = sent.length;
    await postWa(waEnv, fetcher, "919800002001", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "adm_fb:Check quantities please", title: "Check Quantities" } } });
    const fbOut = sent.slice(beforeFb);
    expect(fbOut.some((m) => m.to === "919800002003" && m.textBody.includes("Hi Amit,") && m.buttonIds.includes("site:prog_menu"))).toBe(true);

    // 5. Amit taps [Fix a Number] -> picks DBM -> sends "240" -> auto-resubmits & notifies Vinay Sir with [Approve SLB]!
    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "site:prog_menu", title: "Fix a Number" } } });
    const dbmFixId = sent.at(-1)?.listIds.find((id) => id.includes(":act:0"));
    expect(dbmFixId).toBeDefined();
    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: dbmFixId!, title: "DBM" } } });
    const beforeFixSave = sent.length;
    await postWa(waEnv, fetcher, "919800002003", { type: "text", text: { body: "240" } });
    expect(sent.slice(beforeFixSave).some((m) => m.to === "919800002001" && m.textBody.includes("updated today's progress sheet") && m.buttonIds.some((b) => b.startsWith("adm:approve:")))).toBe(true);

    // 6. Direct Site Issues CRUD via WhatsApp: Add new High issue -> pick it -> Update Status -> Mark Resolved -> Add another & Delete
    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "site:issues", title: "Update Issues" } } });
    expect(sent.at(-1)?.listIds[0]).toBe("iss_new:SLB");
    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: "iss_new:SLB", title: "+ Add New Issue" } } });
    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "iss_new_p:High", title: "High" } } });
    await postWa(waEnv, fetcher, "919800002003", { type: "text", text: { body: "WMM plant conveyor belt torn" } });
    expect(sent.at(-1)?.textBody).toBe("Added to SLB issues.");

    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "site:issues", title: "Update Issues" } } });
    const issPickId = sent.at(-1)?.listIds.find((id) => id.startsWith("iss_pick:"));
    expect(issPickId).toBeDefined();
    const issId = issPickId!.slice(9);
    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: `iss_del_ask:${issId}`, title: "Delete Issue" } } });
    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: `iss_del_ok:${issId}`, title: "Confirm Delete" } } });
    expect(sent.at(-1)?.textBody).toBe("Deleted from SLB.");

    // 7. Virtual Site Group Relay + Voice Note + Zero DB Chat Bloat
    const beforeRelay = sent.length;
    await postWa(waEnv, fetcher, "919800002003", { type: "text", text: { body: "Belt spare arriving by 4 PM" } });
    const relayMsgs = sent.slice(beforeRelay);
    expect(relayMsgs.some((m) => m.to === "919800002001" && m.textBody.includes('Amit (SLB): "Belt spare arriving by 4 PM"') && m.buttonIds.includes("adm:reply_site:SLB"))).toBe(true);
    expect(relayMsgs.some((m) => m.to === "919800002004" && m.textBody.includes("Amit (SLB):"))).toBe(true);

    // Vinay Sir taps [Reply to SLB] and sends a voice note -> relayed as native audio to SLB team
    await postWa(waEnv, fetcher, "919800002001", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "adm:reply_site:SLB", title: "Reply to SLB" } } });
    const beforeVoice = sent.length;
    await postWa(waEnv, fetcher, "919800002001", { type: "audio", audio: { id: "voice_123", mime_type: "audio/ogg" } });
    const voiceMsgs = sent.slice(beforeVoice);
    expect(voiceMsgs.some((m) => m.to === "919800002003" && m.type === "audio" && m.audioId !== "")).toBe(true);

    // Casual site/admin Virtual Group chatter MUST NOT bloat client_whatsapp_messages!
    const dbChats = await TEST_ENV.DB_ISSUES.prepare("SELECT COUNT(*) AS cnt FROM client_whatsapp_messages").first<{ cnt: number }>();
    expect(dbChats?.cnt).toBe(0);
  });
});
