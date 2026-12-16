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
    expect(sent.at(-1)?.textBody).toContain("Checked — SLB updated for today.");
    const comp = await computeSiteCompliance(TEST_ENV.DB_ISSUES, NOW);
    expect(comp.sites.find((s) => s.site_name === "SLB")?.updated_today).toBe(true);

    // 2. Site engineer pastes raw WhatsApp progress text -> auto-parsed + [Confirm & Submit] -> saved in D1!
    const rawProg = `SLB site progress 08.12.2026
SLB (Cr): 30 / 10 / 9 / 1.2
DBM (MT): 4000 / 1500 / 200`;
    await postWa(waEnv, fetcher, "919800002003", { type: "text", text: { body: rawProg } });
    const confirmPrompt = sent.at(-1);
    expect(confirmPrompt?.buttonIds).toEqual(["prog_ok", "site:cancel"]);
    expect(confirmPrompt?.textBody).toContain("SLB (2026-12-08)");

    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "prog_ok", title: "Confirm & Submit" } } });
    expect(sent.at(-1)?.textBody).toContain("Submitted SLB progress for approval");

    // Seed a second pending sheet (LBG) so site picker list triggers cleanly
    await seedMember("ravi.lbg@variqo.in", "Ravi", "editor", "+919800002005", ["LBG"]);
    await seedChannel("ceo_pawan_ux", "Mr. Pawan Saluja", "+919800002099", ["SLB", "LBG"]);
    const beforeLbgSave = sent.length;
    const lbgSaveRes = await handleRequest(
      new Request("http://localhost/api/v2/progress", {
        method: "POST",
        body: JSON.stringify({ site_name: "LBG", report_date: "2026-12-08", plan_month_cr: 10, plan_till_date_cr: 3, achieved_till_date_cr: 2, achieved_day_cr: 0.2, activities: [{ name: "EW", unit: "Cum Lacs", plan_ftm: 5, ach_ftm: 2, ach_day: 0.2 }] }),
      }),
      localEnv("ravi.lbg@variqo.in"),
      { now: () => NOW, keyFetcher: fetcher },
    );
    expect(lbgSaveRes.status).toBe(200);
    expect(sent.slice(beforeLbgSave).some((m) => m.to === "919800002001")).toBe(true);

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
    expect(fbOut.some((m) => m.to === "919800002003" && m.textBody.includes("Vinay Sir on SLB progress:") && m.buttonIds.includes("site:prog_menu"))).toBe(true);

    // 5. Amit taps [Fix a Number] -> picks DBM -> sends "240" -> auto-resubmits & notifies Vinay Sir with [Approve SLB]!
    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "site:prog_menu", title: "Fix a Number" } } });
    const dbmFixId = sent.at(-1)?.listIds.find((id) => id.includes(":act:0"));
    expect(dbmFixId).toBeDefined();
    await postWa(waEnv, fetcher, "919800002003", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: dbmFixId!, title: "DBM" } } });
    const beforeFixSave = sent.length;
    await postWa(waEnv, fetcher, "919800002003", { type: "text", text: { body: "240" } });
    expect(sent.slice(beforeFixSave).some((m) => m.to === "919800002001" && m.textBody.includes("SLB — Progress updated by Amit Sharma") && m.buttonIds.some((b) => b.startsWith("adm:approve:")))).toBe(true);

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
    await postWa(waEnv, fetcher, "919800002004", { type: "text", text: { body: "Hi" } });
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

  it("supports full-field API issue editing, audit_log before/after diffs, reopen, and deleted-row guard", async () => {
    await seedMember("vinay.audit@variqo.in", "Vinay", "admin", "+919800003001", []);
    await seedMember("amit.audit@variqo.in", "Amit", "editor", "+919800003002", ["SLB"]);
    await TEST_ENV.DB_ISSUES.prepare(
      "INSERT OR IGNORE INTO site_issue_photos (photo_key, site_name, original_name, content_type, byte_size, uploaded_by, uploaded_at) VALUES (?1, ?2, ?3, ?4, 128, ?5, ?6)",
    ).bind("PK_TEST_1234", "SLB", "site.jpg", "image/jpeg", "amit.audit@variqo.in", NOW.toISOString()).run();

    const createdRes = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues", {
        method: "POST",
        body: JSON.stringify({
          site_name: "SLB",
          issue: "Batching plant sensor typo",
          criticality: "Medium",
          responsibility: "Old Owner",
          impact: "Delay 1d",
          current_status: "Checking",
          opened_on: "2026-12-04",
          photo_key: "PK_TEST_1234",
        }),
      }),
      localEnv("amit.audit@variqo.in"),
      { now: () => NOW },
    );
    expect(createdRes.status).toBe(200);
    const v1 = ((await createdRes.json()) as { entry: { entry_id: string } }).entry.entry_id;

    // Full-field edit including clearing attachment photo_key: ""
    const editRes = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues", {
        method: "POST",
        body: JSON.stringify({
          site_name: "SLB",
          issue: "Batching plant load cell faulty",
          criticality: "High",
          responsibility: "R. Sharma",
          impact: "Concreting halted",
          current_status: "Vendor arriving today",
          action_required: "Deploy standby batching unit",
          opened_on: "2026-12-03",
          photo_key: "",
          resolved: 0,
          supersedes: v1,
        }),
      }),
      localEnv("amit.audit@variqo.in"),
      { now: () => NOW },
    );
    expect(editRes.status).toBe(200);
    const v2Json = (await editRes.json()) as { entry: { entry_id: string; issue: string; criticality: string; photo_key: string; opened_on: string } };
    expect(v2Json.entry).toMatchObject({ issue: "Batching plant load cell faulty", criticality: "High", photo_key: "", opened_on: "2026-12-03" });

    // Audit log must contain exact before -> after changes diff
    const updLog = await TEST_ENV.DB_ISSUES.prepare(
      "SELECT action, actor, detail FROM audit_log WHERE entry_id = ?1",
    ).bind(`SLB/${v2Json.entry.entry_id}`).first<{ action: string; actor: string; detail: string }>();
    expect(updLog?.action).toBe("issue_updated");
    expect(updLog?.actor).toBe("amit.audit@variqo.in");
    const updDetail = JSON.parse(updLog?.detail ?? "{}") as { changes: Record<string, { from: unknown; to: unknown }> };
    expect(updDetail.changes["issue"]).toEqual({ from: "Batching plant sensor typo", to: "Batching plant load cell faulty" });
    expect(updDetail.changes["criticality"]).toEqual({ from: "Medium", to: "High" });
    expect(updDetail.changes["responsibility"]).toEqual({ from: "Old Owner", to: "R. Sharma" });
    expect(updDetail.changes["action_required"]).toEqual({ from: "", to: "Deploy standby batching unit" });
    expect(updDetail.changes["photo_key"]).toEqual({ from: "PK_TEST_1234", to: "" });

    // Resolve -> Reopen -> audit actions verified
    const resRes = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues", {
        method: "POST",
        body: JSON.stringify({ site_name: "SLB", issue: "Batching plant load cell faulty", criticality: "High", resolved: 1, supersedes: v2Json.entry.entry_id }),
      }),
      localEnv("vinay.audit@variqo.in"),
      { now: () => NOW },
    );
    const v3Id = ((await resRes.json()) as { entry: { entry_id: string } }).entry.entry_id;
    const reopenRes = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues", {
        method: "POST",
        body: JSON.stringify({ site_name: "SLB", issue: "Batching plant load cell faulty", criticality: "High", current_status: "Rechecking calibration", resolved: 0, supersedes: v3Id }),
      }),
      localEnv("vinay.audit@variqo.in"),
      { now: () => NOW },
    );
    expect(reopenRes.status).toBe(200);
    const v4Id = ((await reopenRes.json()) as { entry: { entry_id: string } }).entry.entry_id;
    const reopenAudit = await TEST_ENV.DB_ISSUES.prepare("SELECT action FROM audit_log WHERE entry_id = ?1").bind(`SLB/${v4Id}`).first<{ action: string }>();
    expect(reopenAudit?.action).toBe("issue_reopened");

    // Soft-delete blocks subsequent edits with 409
    const delRes = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues/delete", { method: "POST", body: JSON.stringify({ entry_id: v4Id, reason: "Resolved permanently" }) }),
      localEnv("vinay.audit@variqo.in"),
      { now: () => NOW },
    );
    const delId = ((await delRes.json()) as { entry_id: string }).entry_id;
    const editDeleted = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues", {
        method: "POST",
        body: JSON.stringify({ site_name: "SLB", issue: "Should fail", criticality: "High", supersedes: delId }),
      }),
      localEnv("vinay.audit@variqo.in"),
      { now: () => NOW },
    );
    expect(editDeleted.status).toBe(409);
  });

  it("supports full-field WhatsApp issue editing for Site Team and Admin CRUD with audit_log diffs", async () => {
    await seedMember("vinay.wa@variqo.in", "Vinay Sir", "admin", "+919800004001", []);
    await seedMember("amit.wa@variqo.in", "Amit", "editor", "+919800004002", ["SLB"]);
    await seedChannel("ceo_pawan_edit", "Mr. Pawan Saluja", "+919800004099", ["SLB", "LBG"]);

    const { sent, fetcher } = makeWaCapture();
    const waEnv = localEnv("vinay.wa@variqo.in");

    // Site Team creates SLB issue
    await postWa(waEnv, fetcher, "919800004002", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "site:issues", title: "Update Issues" } } });
    await postWa(waEnv, fetcher, "919800004002", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: "iss_new:SLB", title: "+ Add New Issue" } } });
    await postWa(waEnv, fetcher, "919800004002", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "iss_new_p:High", title: "High" } } });
    await postWa(waEnv, fetcher, "919800004002", { type: "text", text: { body: "WMM conveyor typoo" } });
    const editMenuBtn = sent.at(-1)?.buttonIds.find((b) => b.startsWith("iss_edit_menu:"));
    expect(editMenuBtn).toBeDefined();
    let curId = editMenuBtn!.slice(14);

    // Edit issue text via WhatsApp field picker
    await postWa(waEnv, fetcher, "919800004002", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: `iss_edit_menu:${curId}`, title: "Edit Issue" } } });
    expect(sent.at(-1)?.listIds).toEqual(expect.arrayContaining([`iss_fld:${curId}:issue`, `iss_fld:${curId}:criticality`, `iss_fld:${curId}:responsibility`, `iss_fld:${curId}:opened_on`]));
    await postWa(waEnv, fetcher, "919800004002", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: `iss_fld:${curId}:issue`, title: "Issue Text" } } });
    await postWa(waEnv, fetcher, "919800004002", { type: "text", text: { body: "WMM conveyor motor burnt" } });
    expect(sent.at(-1)?.textBody).toContain("Updated Issue Text on SLB.");
    curId = sent.at(-1)!.buttonIds.find((b) => b.startsWith("iss_edit_menu:"))!.slice(14);

    // Edit Priority -> Medium & Start Date -> 05.12.2026 & Responsibility -> R. Sharma
    await postWa(waEnv, fetcher, "919800004002", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: `iss_fld:${curId}:criticality`, title: "Priority" } } });
    await postWa(waEnv, fetcher, "919800004002", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: `iss_set_p:${curId}:Medium`, title: "Medium" } } });
    curId = sent.at(-1)!.buttonIds.find((b) => b.startsWith("iss_edit_menu:"))!.slice(14);
    await postWa(waEnv, fetcher, "919800004002", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: `iss_fld:${curId}:opened_on`, title: "Start Date" } } });
    await postWa(waEnv, fetcher, "919800004002", { type: "text", text: { body: "05.12.2026" } });
    curId = sent.at(-1)!.buttonIds.find((b) => b.startsWith("iss_edit_menu:"))!.slice(14);

    // Admin manages issues via WhatsApp ("issues") -> edits Responsibility on SLB & adds LBG issue!
    await postWa(waEnv, fetcher, "919800004001", { type: "text", text: { body: "issues" } });
    expect(sent.at(-1)?.listIds[0]).toBe("iss_new_pick");
    expect(sent.at(-1)?.listIds).toContain(`iss_pick:${curId}`);

    await postWa(waEnv, fetcher, "919800004001", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: `iss_fld:${curId}:responsibility`, title: "Responsibility" } } });
    await postWa(waEnv, fetcher, "919800004001", { type: "text", text: { body: "R. Sharma" } });
    expect(sent.at(-1)?.textBody).toContain("Updated Responsibility on SLB.");

    await postWa(waEnv, fetcher, "919800004001", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: "iss_new_pick", title: "+ Add New Issue" } } });
    await postWa(waEnv, fetcher, "919800004001", { type: "interactive", interactive: { type: "list_reply", list_reply: { id: "iss_new:LBG", title: "LBG" } } });
    await postWa(waEnv, fetcher, "919800004001", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "iss_new_p:High", title: "High" } } });
    await postWa(waEnv, fetcher, "919800004001", { type: "text", text: { body: "Aggregate stock low at LBG" } });
    expect(sent.at(-1)?.textBody).toBe("Added to LBG issues.");

    const respAudit = await TEST_ENV.DB_ISSUES.prepare(
      "SELECT actor, detail FROM audit_log WHERE actor = 'vinay.wa@variqo.in' AND action = 'issue_updated' ORDER BY audit_id DESC LIMIT 1",
    ).first<{ actor: string; detail: string }>();
    expect(respAudit?.actor).toBe("vinay.wa@variqo.in");
    expect(respAudit?.detail).toContain('"responsibility":{"from":"","to":"R. Sharma"}');

    // EMAIL_TRANSPORT=off records 0 email dispatches across all 3 daily jobs
    await handleScheduledCron("30 3 * * *", waEnv, NOW, fetcher);
    await handleScheduledCron("0 4 * * *", waEnv, NOW, fetcher);
    await handleScheduledCron("30 4 * * *", waEnv, NOW, fetcher);
    const emailRows = await TEST_ENV.DB_ISSUES.prepare("SELECT count(*) as cnt FROM daily_brief_dispatches WHERE channel = 'email'").first<{ cnt: number }>();
    expect(emailRows?.cnt ?? 0).toBe(0);
  });

  it("supports WhatsApp site:submit_issues button and preserves blank optional criticality on WhatsApp edits", async () => {
    await seedMember("partner@variqo.in", "Vinay Sir", "admin", "+919800005001", []);
    await seedMember("ed@variqo.in", "Prasoon Sir", "admin", "+919800005002", []);
    await seedMember("amit.blank@variqo.in", "Amit", "editor", "+919800005003", ["SLB"]);

    const blankCreate = await handleRequest(
      new Request("http://localhost/api/v2/forms/site_issues", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ site_name: "SLB", issue: "Blank priority WA preserve test" }),
      }),
      localEnv("amit.blank@variqo.in"),
      { now: () => NOW },
    );
    expect(blankCreate.status).toBe(200);
    const blankEntryId = ((await blankCreate.json()) as { entry: { entry_id: string; criticality: string } }).entry.entry_id;

    const { sent, fetcher } = makeWaCapture();
    const waEnv = localEnv("partner@variqo.in");

    // 1. WhatsApp site:submit_issues:SLB notifies BOTH Vinay Sir & Prasoon Sir with PDF and confirms to site team
    await postWa(waEnv, fetcher, "919800005003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "site:submit_issues:SLB", title: "Send for Approval" } } });
    expect(sent.some((m) => m.to === "919800005001")).toBe(true);
    expect(sent.some((m) => m.to === "919800005002")).toBe(true);
    expect(sent.at(-1)?.textBody).toContain("Sent SLB Site Issue Sheet for approval");

    // 2. Updating status on WhatsApp preserves blank optional criticality: ""
    await postWa(waEnv, fetcher, "919800005003", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: `iss_upd:${blankEntryId}`, title: "Update Status" } } });
    await postWa(waEnv, fetcher, "919800005003", { type: "text", text: { body: "Checked on site today" } });
    expect(sent.at(-1)?.textBody).toBe("Updated on SLB.");

    const updatedRow = await TEST_ENV.DB_ISSUES.prepare(
      "SELECT criticality, current_status FROM site_issue_updates WHERE current_status = 'Checked on site today' ORDER BY entered_utc DESC LIMIT 1",
    ).first<{ criticality: string; current_status: string }>();
    expect(updatedRow).toEqual({ criticality: "", current_status: "Checked on site today" });
  });
});
