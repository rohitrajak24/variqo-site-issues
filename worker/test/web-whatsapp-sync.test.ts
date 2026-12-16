// End-to-end bidirectional Web <-> WhatsApp cross-sync tests across Site Team, Admins, Final Approvers & CEO/GM.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { KeyFetcher, WorkerEnv } from "../src/auth";
import { handleScheduledCron } from "../src/automation";
import { handleRequest } from "../src/index";

const TEST_ENV = env as unknown as WorkerEnv;
const NOW = new Date("2026-12-09T04:15:00Z");

const PHONES = {
  vinay: "+919811100001",
  prasoon: "+919811100002",
  rohit: "+919811100003",
  niyati: "+919811100004",
  amitSlb: "+919811100005",
  nehaSlb: "+919811100006",
  ceoSaravanan: "+919811100091",
  gm: "+919811100099",
} as const;

interface CapturedWa {
  readonly to: string;
  readonly type: string;
  readonly textBody: string;
  readonly buttonIds: readonly string[];
  readonly listIds: readonly string[];
  readonly hasDoc: boolean;
}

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
    GM_PLANNING_TARGET: PHONES.gm,
    GM_PLANNING_NAME: "Mr. Rakesh More",
    ...overrides,
  };
}

function parseCapturedWa(rawBody: string): CapturedWa {
  const b = JSON.parse(rawBody) as {
    to: string;
    type: string;
    text?: { body?: string };
    document?: { caption?: string };
    template?: {
      components?: Array<{
        type?: string;
        parameters?: Array<{ type?: string; text?: string }>;
      }>;
    };
    interactive?: {
      body?: { text?: string };
      action?: {
        buttons?: Array<{ reply?: { id?: string } }>;
        sections?: Array<{ rows?: Array<{ id?: string }> }>;
      };
    };
  };
  const tplParams = (b.template?.components ?? [])
    .flatMap((c) => c.parameters ?? [])
    .map((p) => p.text ?? "")
    .filter((t) => t !== "");
  const tplHasDoc = (b.template?.components ?? []).some(
    (c) => c.type === "header" && (c.parameters ?? []).some((p) => p.type === "document"),
  );
  const textBody = b.text?.body ?? b.document?.caption ?? b.interactive?.body?.text ?? tplParams.join(" | ");
  const buttonIds = (b.interactive?.action?.buttons ?? []).map((x) => x.reply?.id ?? "");
  const listIds = (b.interactive?.action?.sections ?? []).flatMap((s) => (s.rows ?? []).map((r) => r.id ?? ""));
  return { to: b.to, type: b.type, textBody, buttonIds, listIds, hasDoc: b.type === "document" || tplHasDoc };
}

function makeWaCapture() {
  const sent: CapturedWa[] = [];
  const fetcher: KeyFetcher = async (url: string, init?: RequestInit): Promise<Response> => {
    if (url.endsWith("/media")) {
      return new Response(JSON.stringify({ id: `media_${sent.length}` }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.endsWith("/messages")) {
      sent.push(parseCapturedWa(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ messages: [{ id: `wamid_${sent.length}` }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200 });
  };
  return { sent, fetcher };
}

async function seedRoster(): Promise<void> {
  const nowUtc = NOW.toISOString();
  const members: Array<readonly [string, string, "admin" | "editor", string, string[]]> = [
    ["partner@variqo.in", "Vinay Sir", "admin", PHONES.vinay, []],
    ["ed@variqo.in", "Prasoon Sir", "admin", PHONES.prasoon, []],
    ["rohit.rajak@variqo.in", "Rohit Rajak", "admin", PHONES.rohit, []],
    ["niyati.malhotra@variqo.in", "Niyati Malhotra", "admin", PHONES.niyati, []],
    ["amit.slb@variqo.in", "Amit Sharma", "editor", PHONES.amitSlb, ["SLB"]],
    ["neha.slb@variqo.in", "Neha Verma", "editor", PHONES.nehaSlb, ["SLB"]],
  ];
  for (const [email, name, role, phone, sites] of members) {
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
  await TEST_ENV.DB_ISSUES.batch([
    TEST_ENV.DB_ISSUES.prepare(
      "INSERT INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES ('ceo_slb_sync', 'Mr. A. Saravanan', ?1, '', '[]', 1, ?2, 'partner@variqo.in') ON CONFLICT(channel_key) DO UPDATE SET ceo_name = excluded.ceo_name, ceo_target = excluded.ceo_target, active = 1",
    ).bind(PHONES.ceoSaravanan, nowUtc),
    TEST_ENV.DB_ISSUES.prepare(
      "INSERT INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES ('ceo_dbk_blank', 'Mr. Veerendra Singh', '', '', '[]', 1, ?1, 'partner@variqo.in') ON CONFLICT(channel_key) DO UPDATE SET ceo_target = '', active = 1",
    ).bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM whatsapp_site_routes WHERE site_name IN ('SLB', 'DBK')"),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('SLB', 'ceo_slb_sync', ?1)").bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('DBK', 'ceo_dbk_blank', ?1)").bind(nowUtc),
  ]);
}

async function resetMutableSyncTables(): Promise<void> {
  await TEST_ENV.DB_ISSUES.batch([
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM site_issue_approvals"),
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM site_progress_reports"),
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM progress_review_messages"),
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM whatsapp_sessions"),
  ]);
}

async function postWa(envObj: WorkerEnv, fetcher: KeyFetcher, phone: string, msg: Record<string, unknown>, at = NOW): Promise<Response> {
  const digits = phone.replace(/^\+/, "");
  return handleRequest(
    new Request("https://issues.example/api/v2/whatsapp/webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        entry: [{ changes: [{ value: { contacts: [{ profile: { name: "User" } }], messages: [{ id: `w_${Math.random()}`, from: digits, ...msg }] } }] }],
      }),
    }),
    envObj,
    { now: () => at, keyFetcher: fetcher },
  );
}

function waBtn(id: string, title: string): Record<string, unknown> {
  return { type: "interactive", interactive: { type: "button_reply", button_reply: { id, title } } };
}

function waList(id: string, title: string): Record<string, unknown> {
  return { type: "interactive", interactive: { type: "list_reply", list_reply: { id, title } } };
}

function waTxt(body: string): Record<string, unknown> {
  return { type: "text", text: { body } };
}

async function apiJson(
  path: string,
  email: string,
  opts: { readonly method?: string; readonly body?: unknown; readonly fetcher?: KeyFetcher; readonly env?: WorkerEnv } = {},
): Promise<Response> {
  return handleRequest(
    new Request(`http://localhost${path}`, {
      method: opts.method ?? "GET",
      ...(opts.body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(opts.body) }),
    }),
    opts.env ?? localEnv(email),
    opts.fetcher === undefined ? { now: () => NOW } : { now: () => NOW, keyFetcher: opts.fetcher },
  );
}

function stripPhone(p: string): string {
  return p.replace(/^\+/, "");
}

describe("Web <-> WhatsApp End-to-End Cross-Sync", () => {
  it("keeps Site Issues CRUD, optional start date, admin submit, Web Hold/Feedback, WhatsApp Approve & cron anti-double-send in full sync", async () => {
    await resetMutableSyncTables();
    await seedRoster();
    const { sent, fetcher } = makeWaCapture();
    const waEnv = localEnv("partner@variqo.in");

    // 1. Site editor creates an issue on WhatsApp and clears opened_on with "none"
    await postWa(waEnv, fetcher, PHONES.amitSlb, waBtn("site:issues", "Update Issues"));
    await postWa(waEnv, fetcher, PHONES.amitSlb, waList("iss_new:SLB", "+ Add New Issue"));
    await postWa(waEnv, fetcher, PHONES.amitSlb, waBtn("iss_new_p:High", "High"));
    await postWa(waEnv, fetcher, PHONES.amitSlb, waTxt("Girder bolt delay"));
    const afterCreateBtns = sent.at(-1)?.buttonIds ?? [];
    expect(afterCreateBtns.some((b) => b.startsWith("iss_edit_menu:"))).toBe(true);
    expect(afterCreateBtns).toContain("site:submit_issues:SLB");
    const createdId = afterCreateBtns.find((b) => b.startsWith("iss_edit_menu:"))!.slice(14);

    // Clear Start Date with "none" & edit Status via WhatsApp
    await postWa(waEnv, fetcher, PHONES.amitSlb, waBtn(`iss_edit_menu:${createdId}`, "Add Details / Edit"));
    await postWa(waEnv, fetcher, PHONES.amitSlb, waList(`iss_fld:${createdId}:opened_on`, "Start Date"));
    await postWa(waEnv, fetcher, PHONES.amitSlb, waTxt("none"));
    expect(sent.at(-1)?.textBody).toContain("Updated Start Date on SLB");
    expect(sent.at(-1)?.buttonIds).toContain("site:submit_issues:SLB");

    // Editor opens Issues menu -> "Send for Approval" is directly available inside list
    await postWa(waEnv, fetcher, PHONES.amitSlb, waBtn("site:issues", "Update Issues"));
    expect(sent.at(-1)?.listIds).toContain("site:submit_issues:SLB");

    // Verify Web GET immediately sees identical issue & blank opened_on
    const webListRes = await apiJson("/api/v2/forms/site_issues?site=SLB", "rohit.rajak@variqo.in");
    const webList = (await webListRes.json()) as { rows: Array<{ entry_id: string; issue: string; opened_on: string; aging_days: number }> };
    expect(webList.rows).toHaveLength(1);
    expect(webList.rows[0]?.issue).toBe("Girder bolt delay");
    expect(webList.rows[0]?.opened_on).toBe("");
    expect(webList.rows[0]?.aging_days).toBe(0);

    // 2. Non-final admin (Rohit) edits on Web -> visible in WhatsApp Manage Issues & submits for approval on WhatsApp
    const latestId = webList.rows[0]!.entry_id;
    const webEditRes = await apiJson("/api/v2/forms/site_issues", "rohit.rajak@variqo.in", {
      method: "POST",
      body: { site_name: "SLB", issue: "Girder bolt delay", current_status: "Bolt batch arriving tomorrow", opened_on: "", supersedes: latestId, resolved: 0 },
    });
    expect(webEditRes.status).toBe(200);

    // Open 24h free window for Vinay & Prasoon while leaving Niyati on template fallback
    await postWa(waEnv, fetcher, PHONES.vinay, waTxt("Hi"));
    await postWa(waEnv, fetcher, PHONES.prasoon, waTxt("Hi"));

    const beforeAdminSubmit = sent.length;
    await postWa(waEnv, fetcher, PHONES.rohit, waBtn("site:submit_issues:SLB", "Send for Approval"));
    const submitBatch = sent.slice(beforeAdminSubmit);
    // All 4 admins get the PDF with concise changes-today + total-issues copy; ONLY Vinay & Prasoon receive Approve + Hold / Feedback buttons
    for (const phone of [PHONES.vinay, PHONES.prasoon, PHONES.rohit, PHONES.niyati]) {
      expect(submitBatch.some((m) => m.to === stripPhone(phone) && m.hasDoc && m.textBody.includes("1 change today · 1 total issue"))).toBe(true);
    }
    const vinayBtns = submitBatch.filter((m) => m.to === stripPhone(PHONES.vinay)).flatMap((m) => m.buttonIds);
    const rohitBtns = submitBatch.filter((m) => m.to === stripPhone(PHONES.rohit)).flatMap((m) => m.buttonIds);
    expect(vinayBtns).toEqual(expect.arrayContaining(["adm:approve_issue:SLB", "adm:changes_issue:SLB"]));
    expect(rohitBtns).not.toContain("adm:approve_issue:SLB");

    // 3. Vinay Sir clicks "Hold / Feedback" on Web -> revokes approval, notifies SLB site team + all other 3 admins on WhatsApp
    const beforeWebFb = sent.length;
    const webFbRes = await apiJson("/api/v2/admin/issues/approve", "partner@variqo.in", {
      method: "POST",
      fetcher,
      body: { site_name: "SLB", decision: "feedback", feedback: "Add bolt supplier ETA" },
    });
    expect(webFbRes.status).toBe(200);
    const webFbJson = (await webFbRes.json()) as { approval: { status: string }; feedback_notified: number };
    expect(webFbJson.feedback_notified).toBe(2);
    const fbBatch = sent.slice(beforeWebFb);
    expect(fbBatch.filter((m) => m.to === stripPhone(PHONES.amitSlb) && m.textBody.includes("Add bolt supplier ETA")).length).toBeGreaterThanOrEqual(1);
    for (const adminPhone of [PHONES.prasoon, PHONES.rohit, PHONES.niyati]) {
      expect(fbBatch.some((m) => m.to === stripPhone(adminPhone) && m.textBody.includes("Add bolt supplier ETA"))).toBe(true);
    }

    // 4. Prasoon Sir taps Approve on WhatsApp -> CEO + GM + all other admins get PDF, Web badge updates & 10 AM cron does not double-send
    const beforeWaApprove = sent.length;
    await postWa(waEnv, fetcher, PHONES.prasoon, waBtn("adm:approve_issue:SLB", "Approve"));
    const appBatch = sent.slice(beforeWaApprove);
    expect(appBatch.some((m) => m.to === stripPhone(PHONES.ceoSaravanan) && m.hasDoc)).toBe(true);
    expect(appBatch.some((m) => m.to === stripPhone(PHONES.gm) && m.hasDoc)).toBe(true);
    expect(appBatch.some((m) => m.to === stripPhone(PHONES.vinay) && m.hasDoc)).toBe(true);
    expect(appBatch.some((m) => m.to === stripPhone(PHONES.rohit) && m.hasDoc)).toBe(true);

    const webApprovalsRes = await apiJson("/api/v2/admin/issues/approvals", "rohit.rajak@variqo.in");
    const webApprovals = (await webApprovalsRes.json()) as { approvals: Array<{ site_name: string; status: string; approved_by_name: string; last_sent_utc: string }> };
    const slbApp = webApprovals.approvals.find((a) => a.site_name === "SLB");
    expect(slbApp?.status).toBe("approved");
    expect(slbApp?.approved_by_name).toBe("Prasoon Sir");
    expect(slbApp?.last_sent_utc).not.toBe("");

    // Pending Approvals menu on WhatsApp now reports no pending items
    await postWa(waEnv, fetcher, PHONES.vinay, waBtn("adm:pending_approvals", "Pending Approvals"));
    expect(sent.at(-1)?.textBody).toContain("No pending approvals right now");

    // 10:00 AM cron skips SLB because Prasoon's WhatsApp approval already sent it
    const beforeCron = sent.length;
    await handleScheduledCron("0 10 * * *", waEnv, new Date("2026-12-09T04:30:00Z"), fetcher);
    const cronToSlbCeo = sent.slice(beforeCron).filter((m) => m.to === stripPhone(PHONES.ceoSaravanan) || m.to === stripPhone(PHONES.gm));
    expect(cronToSlbCeo).toHaveLength(0);

    // 5. Web approval/revocation on a site with blank CEO/GM (DBK) still syncs to all other admins on WhatsApp
    await apiJson("/api/v2/forms/site_issues", "rohit.rajak@variqo.in", {
      method: "POST",
      body: { site_name: "DBK", issue: "Survey peg check" },
    });
    const beforeDbkApp = sent.length;
    await apiJson("/api/v2/admin/issues/approve", "partner@variqo.in", {
      method: "POST",
      fetcher,
      env: localEnv("partner@variqo.in", { GM_PLANNING_TARGET: "" }),
      body: { site_name: "DBK", decision: "approved" },
    });
    const dbkAppBatch = sent.slice(beforeDbkApp);
    expect(dbkAppBatch.some((m) => m.to === stripPhone(PHONES.rohit) && m.textBody.includes("approved DBK"))).toBe(true);

    const beforeDbkRev = sent.length;
    await apiJson("/api/v2/admin/issues/approve", "partner@variqo.in", {
      method: "POST",
      fetcher,
      body: { site_name: "DBK", decision: "revoked" },
    });
    expect(sent.slice(beforeDbkRev).some((m) => m.to === stripPhone(PHONES.prasoon) && m.textBody.includes("revoked"))).toBe(true);
  });

  it("keeps Daily Progress WhatsApp/Web entry, Admin WhatsApp fix, Web Hold sync, WhatsApp Approve & Virtual Group in full sync", async () => {
    await resetMutableSyncTables();
    await seedRoster();
    const { sent, fetcher } = makeWaCapture();
    const waEnv = localEnv("partner@variqo.in");

    // 1. Non-final Admin (Rohit) pastes raw Daily Progress on WhatsApp & confirms
    const rawProg = `SLB site progress 08.12.2026
SLB (Cr): 30 / 10 / 6 / 0.5
DBM (MT): 4000 / 1500 / 200`;
    await postWa(waEnv, fetcher, PHONES.rohit, waTxt(rawProg));
    expect(sent.at(-1)?.buttonIds).toEqual(["prog_ok", "site:cancel"]);
    await postWa(waEnv, fetcher, PHONES.rohit, waBtn("prog_ok", "Confirm & Submit"));

    const webProg1 = (await (await apiJson("/api/v2/progress", "rohit.rajak@variqo.in")).json()) as {
      rows: Array<{ report_id: string; achieved_till_date_cr: number; financial_pct: number; approval_status: string }>;
    };
    expect(webProg1.rows).toHaveLength(1);
    const rid = webProg1.rows[0]!.report_id;
    expect(webProg1.rows[0]?.achieved_till_date_cr).toBe(6);

    // 2. Non-final Admin (Rohit) fixes financial figure from WhatsApp -> Web immediately updates
    await postWa(waEnv, fetcher, PHONES.rohit, waTxt("Fix Progress"));
    await postWa(waEnv, fetcher, PHONES.rohit, waBtn(`prog_fix:${rid}:financial`, "Financial"));
    await postWa(waEnv, fetcher, PHONES.rohit, waTxt("30 / 9 / 0.8"));
    const webProg2 = (await (await apiJson("/api/v2/progress", "rohit.rajak@variqo.in")).json()) as {
      rows: Array<{ report_id: string; achieved_till_date_cr: number; financial_pct: number }>;
    };
    const rid2 = webProg2.rows[0]!.report_id;
    expect(webProg2.rows[0]?.achieved_till_date_cr).toBe(9);
    expect(webProg2.rows[0]?.financial_pct).toBe(30);

    // 3. Vinay Sir puts SLB Progress on Hold on Web with feedback -> Site team AND other 3 admins receive WhatsApp update
    const beforeHold = sent.length;
    const holdRes = await apiJson("/api/v2/progress/review", "partner@variqo.in", {
      method: "POST",
      fetcher,
      body: { report_id: rid2, decision: "held", feedback: "Recheck DBM weighbridge slip" },
    });
    expect(holdRes.status).toBe(200);
    const holdBatch = sent.slice(beforeHold);
    expect(holdBatch.some((m) => m.to === stripPhone(PHONES.amitSlb) && m.textBody.includes("Recheck DBM weighbridge slip"))).toBe(true);
    for (const adminPhone of [PHONES.prasoon, PHONES.rohit, PHONES.niyati]) {
      expect(holdBatch.some((m) => m.to === stripPhone(adminPhone) && m.textBody.includes("Recheck DBM weighbridge slip"))).toBe(true);
    }

    // 4. Virtual site group message from Neha -> Non-final admin Rohit does NOT get Approve button; Vinay & Prasoon DO
    await postWa(waEnv, fetcher, PHONES.vinay, waTxt("Hi"));
    const beforeRelay = sent.length;
    await postWa(waEnv, fetcher, PHONES.nehaSlb, waTxt("Need 2nd weighbridge verification"));
    const relayBatch = sent.slice(beforeRelay);
    const rohitRelayBtns = relayBatch.filter((m) => m.to === stripPhone(PHONES.rohit)).flatMap((m) => m.buttonIds);
    const vinayRelayBtns = relayBatch.filter((m) => m.to === stripPhone(PHONES.vinay)).flatMap((m) => m.buttonIds);
    expect(rohitRelayBtns).toEqual(["adm:reply_site:SLB"]);
    expect(vinayRelayBtns).toEqual(["adm:reply_site:SLB", `adm:approve:${rid2}`]);
    expect(sent.at(-1)?.textBody).toBe("Shared with the admin team.");

    // 5. Prasoon Sir approves Progress on WhatsApp -> CEO + GM + all other admins notified, Web shows approved + dispatched_to_ceo_at
    const beforeProgApp = sent.length;
    await postWa(waEnv, fetcher, PHONES.prasoon, waBtn(`adm:approve:${rid2}`, "Approve"));
    const progAppBatch = sent.slice(beforeProgApp);
    expect(progAppBatch.some((m) => m.to === stripPhone(PHONES.ceoSaravanan) && m.hasDoc)).toBe(true);
    expect(progAppBatch.some((m) => m.to === stripPhone(PHONES.gm) && m.hasDoc)).toBe(true);
    expect(progAppBatch.some((m) => m.to === stripPhone(PHONES.vinay) && m.hasDoc)).toBe(true);
    expect(progAppBatch.some((m) => m.to === stripPhone(PHONES.niyati) && m.hasDoc)).toBe(true);

    const webProg3 = (await (await apiJson("/api/v2/progress", "rohit.rajak@variqo.in")).json()) as {
      rows: Array<{ approval_status: string; reviewed_by: string; dispatched_to_ceo_at: string }>;
    };
    expect(webProg3.rows[0]?.approval_status).toBe("approved");
    expect(webProg3.rows[0]?.reviewed_by).toBe("Prasoon Sir");
    expect(webProg3.rows[0]?.dispatched_to_ceo_at).not.toBe("");
  });

async function seedMultiSiteCronRoster(): Promise<string> {
  const nowUtc = NOW.toISOString();
  const princePhone = "+919811100007";
  await TEST_ENV.DB_ISSUES.batch([
    TEST_ENV.DB_ISSUES.prepare(
      "INSERT INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES ('projects@variqo.in', 'Prince Sir', 'editor', 1, ?1, ?2) ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = 'editor', active = 1, whatsapp_phone = excluded.whatsapp_phone",
    ).bind(princePhone, nowUtc),
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM member_sites WHERE email IN ('projects@variqo.in', 'rohit.rajak@variqo.in')"),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO member_sites (email, site_name, created_at) VALUES ('projects@variqo.in', 'NAB', ?1)").bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO member_sites (email, site_name, created_at) VALUES ('projects@variqo.in', 'SAB', ?1)").bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO member_sites (email, site_name, created_at) VALUES ('rohit.rajak@variqo.in', 'LBG', ?1)").bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES ('ceo_pawan_multi', 'Mr. Pawan Saluja', '', '', '[]', 1, ?1, 'partner@variqo.in') ON CONFLICT(channel_key) DO UPDATE SET active = 1").bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM whatsapp_site_routes WHERE site_name IN ('NAB', 'SAB', 'LBG')"),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('NAB', 'ceo_pawan_multi', ?1)").bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('SAB', 'ceo_pawan_multi', ?1)").bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('LBG', 'ceo_pawan_multi', ?1)").bind(nowUtc),
  ]);
  return princePhone;
}

  it("supports multi-site editors on WhatsApp, protects admin issue sessions from review hijack, and eliminates 09:00/09:30 cron spam", async () => {
    await resetMutableSyncTables();
    await seedRoster();
    const princePhone = await seedMultiSiteCronRoster();
    const { sent, fetcher } = makeWaCapture();
    const waEnv = localEnv("partner@variqo.in");

    // 1. Multi-site editor (Prince Sir: NAB & SAB) sees iss_new_pick, adds an issue on SAB, and uses site:submit_pick to submit SAB
    await postWa(waEnv, fetcher, princePhone, waBtn("site:issues", "Update Issues"));
    expect(sent.at(-1)?.listIds[0]).toBe("iss_new_pick");
    await postWa(waEnv, fetcher, princePhone, waList("iss_new_pick", "+ Add New Issue"));
    expect(sent.at(-1)?.listIds).toEqual(expect.arrayContaining(["iss_new:NAB", "iss_new:SAB"]));
    await postWa(waEnv, fetcher, princePhone, waList("iss_new:SAB", "SAB"));
    await postWa(waEnv, fetcher, princePhone, waBtn("iss_new_p:High", "High"));
    await postWa(waEnv, fetcher, princePhone, waTxt("SAB batching plant calibration"));

    await postWa(waEnv, fetcher, princePhone, waBtn("site:issues", "Update Issues"));
    expect(sent.at(-1)?.listIds).toContain("site:submit_pick");
    await postWa(waEnv, fetcher, princePhone, waList("site:submit_pick", "Send for Approval"));
    expect(sent.at(-1)?.listIds).toContain("site:submit_issues:SAB");
    await postWa(waEnv, fetcher, princePhone, waList("site:submit_issues:SAB", "SAB"));
    expect(sent.at(-1)?.textBody).toContain("Sent SAB Site Issue Sheet for approval");

    // 2. Multi-site editor with progress sheets on BOTH NAB & SAB sees interactive sheet picker on Fix Progress
    const saveProg = (site: string) =>
      apiJson("/api/v2/progress", "projects@variqo.in", {
        method: "POST",
        body: { site_name: site, report_date: "2026-12-08", plan_month_cr: 20, plan_till_date_cr: 6, achieved_till_date_cr: 5, achieved_day_cr: 0.4, activities: [{ name: "WMM", unit: "MT", plan_ftm: 500, ach_ftm: 200, ach_day: 20 }] },
      });
    const nabProgId = ((await (await saveProg("NAB")).json()) as { report: { report_id: string } }).report.report_id;
    const sabProgId = ((await (await saveProg("SAB")).json()) as { report: { report_id: string } }).report.report_id;
    await postWa(waEnv, fetcher, princePhone, waBtn("site:prog_menu", "Fix Progress"));
    expect(sent.at(-1)?.listIds).toEqual(expect.arrayContaining([`prog_pick:${nabProgId}`, `prog_pick:${sabProgId}`]));

    // 3. Vinay Sir starting an issue on WhatsApp typing "Hold crane..." is NOT hijacked by parseReviewCommand
    await postWa(waEnv, fetcher, PHONES.vinay, waBtn("adm:issues_menu", "Manage Issues"));
    await postWa(waEnv, fetcher, PHONES.vinay, waList("iss_new_pick", "+ Add New Issue"));
    await postWa(waEnv, fetcher, PHONES.vinay, waList("iss_new:SLB", "SLB"));
    await postWa(waEnv, fetcher, PHONES.vinay, waBtn("iss_new_p:High", "High"));
    await postWa(waEnv, fetcher, PHONES.vinay, waTxt("Hold crane shifting due to rain"));
    const slbAfter = (await (await apiJson("/api/v2/forms/site_issues?site=SLB", "partner@variqo.in")).json()) as { rows: Array<{ issue: string }> };
    expect(slbAfter.rows.some((r) => r.issue === "Hold crane shifting due to rain")).toBe(true);
    const nabAfter = (await (await apiJson("/api/v2/progress", "partner@variqo.in")).json()) as { rows: Array<{ report_id: string; approval_status: string }> };
    expect(nabAfter.rows.find((r) => r.report_id === nabProgId)?.approval_status).toBe("pending");

    // 4. 09:00 AM cron skips per-site nudges to Rohit (admin in member_sites) and sends leadership_nudge only
    const before0900 = sent.length;
    await handleScheduledCron("30 3 * * *", waEnv, NOW, fetcher);
    const batch0900 = sent.slice(before0900).filter((m) => m.to === stripPhone(PHONES.rohit));
    expect(batch0900.some((m) => m.textBody.includes("Pending today's update") || m.textBody.includes("Pending updates"))).toBe(true);
    expect(batch0900.some((m) => m.textBody.includes("LBG update due"))).toBe(false);

    // 5. 09:30 AM cron skips 0-issue sites (LBG, NAB) & already-approved sites (SAB), sending only active unapproved sites (SLB)
    await apiJson("/api/v2/admin/issues/approve", "partner@variqo.in", {
      method: "POST",
      fetcher,
      env: localEnv("partner@variqo.in", { GM_PLANNING_TARGET: "" }),
      body: { site_name: "SAB", decision: "approved" },
    });
    await postWa(waEnv, fetcher, PHONES.rohit, waTxt("Hi"));
    const before0930 = sent.length;
    await handleScheduledCron("0 4 * * *", waEnv, new Date(NOW.getTime() + 60_000), fetcher);
    const slice0930 = sent.slice(before0930);
    const vinay0930 = slice0930.filter((m) => m.to === stripPhone(PHONES.vinay)).map((m) => m.textBody).join("\n");
    const rohit0930Doc = slice0930.find((m) => m.to === stripPhone(PHONES.rohit) && m.type === "document" && m.textBody.includes("SLB"));
    expect(rohit0930Doc?.textBody).toContain("SLB — Site Issue Sheet");
    expect(rohit0930Doc?.textBody).not.toContain("Executive Summary");
    expect(vinay0930).toContain("SLB");
    expect(vinay0930).not.toContain("LBG");
    expect(vinay0930).not.toContain("SAB — Site Issue Sheet");
  });

  it("syncs optional action_required bidirectionally across Web, WhatsApp, status update & resolve", async () => {
    await resetMutableSyncTables();
    await seedRoster();
    const { sent, fetcher } = makeWaCapture();
    const waEnv = localEnv("partner@variqo.in");

    // 1. Web creates issue WITHOUT action_required (not compulsory)
    const createRes = await apiJson("/api/v2/forms/site_issues", "amit.slb@variqo.in", {
      method: "POST",
      body: { site_name: "SLB", issue: "Steel bar testing pending" },
    });
    expect(createRes.status).toBe(200);
    const id1 = ((await createRes.json()) as { entry: { entry_id: string } }).entry.entry_id;

    // 2. Site team edits Action Required via WhatsApp (list length <= 10)
    await postWa(waEnv, fetcher, PHONES.amitSlb, waBtn(`iss_edit_menu:${id1}`, "Edit Issue"));
    const editRows = sent.at(-1)?.listIds ?? [];
    expect(editRows.length).toBeLessThanOrEqual(10);
    expect(editRows).toContain(`iss_fld:${id1}:action_required`);
    await postWa(waEnv, fetcher, PHONES.amitSlb, waList(`iss_fld:${id1}:action_required`, "Action Required"));
    await postWa(waEnv, fetcher, PHONES.amitSlb, waTxt("Release bolt batch today"));
    expect(sent.at(-1)?.textBody).toContain("Updated Action Required on SLB");

    // 3. Picking issue on WhatsApp displays Action Required & Web GET reflects it immediately
    const id2 = sent.at(-1)?.buttonIds.find((b) => b.startsWith("iss_edit_menu:"))?.slice(14) ?? "";
    await postWa(waEnv, fetcher, PHONES.amitSlb, waList(`iss_pick:${id2}`, "SLB: Steel bar testing pending"));
    expect(sent.at(-1)?.textBody).toContain("Action Required: Release bolt batch today");
    const web1 = (await (await apiJson("/api/v2/forms/site_issues?site=SLB", "rohit.rajak@variqo.in")).json()) as {
      rows: Array<{ entry_id: string; action_required: string }>;
    };
    expect(web1.rows.find((r) => r.entry_id === id2)?.action_required).toBe("Release bolt batch today");

    // 4. WhatsApp Status Update preserves action_required
    await postWa(waEnv, fetcher, PHONES.amitSlb, waBtn(`iss_upd:${id2}`, "Update Status"));
    await postWa(waEnv, fetcher, PHONES.amitSlb, waTxt("Dispatched from vendor"));
    const web2 = (await (await apiJson("/api/v2/forms/site_issues?site=SLB", "rohit.rajak@variqo.in")).json()) as {
      rows: Array<{ entry_id: string; issue: string; action_required: string; current_status: string }>;
    };
    const row2 = web2.rows.find((r) => r.issue === "Steel bar testing pending");
    expect(row2?.current_status).toBe("Dispatched from vendor");
    expect(row2?.action_required).toBe("Release bolt batch today");

    // 5. 'none' clears Action Required cleanly, and WhatsApp Resolve preserves action_required
    const id3 = row2!.entry_id;
    await postWa(waEnv, fetcher, PHONES.amitSlb, waList(`iss_fld:${id3}:action_required`, "Action Required"));
    await postWa(waEnv, fetcher, PHONES.amitSlb, waTxt("none"));
    const web3 = (await (await apiJson("/api/v2/forms/site_issues?site=SLB", "rohit.rajak@variqo.in")).json()) as {
      rows: Array<{ entry_id: string; issue: string; action_required: string }>;
    };
    const row3 = web3.rows.find((r) => r.issue === "Steel bar testing pending")!;
    expect(row3.action_required).toBe("");

    // Re-add on Web and resolve on WhatsApp -> resolved row keeps action_required
    const id4Res = await apiJson("/api/v2/forms/site_issues", "amit.slb@variqo.in", {
      method: "POST",
      body: { site_name: "SLB", issue: "Steel bar testing pending", action_required: "Close gate pass", supersedes: row3.entry_id },
    });
    const id4 = ((await id4Res.json()) as { entry: { entry_id: string } }).entry.entry_id;
    await postWa(waEnv, fetcher, PHONES.amitSlb, waBtn(`iss_res:${id4}`, "Mark Resolved"));
    const webResolved = (await (await apiJson("/api/v2/forms/site_issues?site=SLB&include_resolved=1", "rohit.rajak@variqo.in")).json()) as {
      rows: Array<{ issue: string; resolved: number; action_required: string }>;
    };
    const resolvedRow = webResolved.rows.find((r) => r.issue === "Steel bar testing pending");
    expect(resolvedRow?.resolved).toBe(1);
    expect(resolvedRow?.action_required).toBe("Close gate pass");
  });

  it("supports admin manual site PDF actions, WhatsApp resend, Web approve with ceo_only audience, and Meta status failure audit", async () => {
    await resetMutableSyncTables();
    await seedRoster();
    const { sent, fetcher } = makeWaCapture();
    const waEnv = localEnv("partner@variqo.in");

    await apiJson("/api/v2/forms/site_issues", "amit.slb@variqo.in", {
      method: "POST",
      body: { site_name: "SLB", issue: "Subgrade compaction test pending", criticality: "High" },
    });

    // 1. Final approver picks SLB PDF on WhatsApp before approval -> gets PDF + Approve & Send button
    const beforePickPending = sent.length;
    await postWa(waEnv, fetcher, PHONES.vinay, waTxt("SLB"));
    const pickPendingSlice = sent.slice(beforePickPending).filter((m) => m.to === stripPhone(PHONES.vinay));
    expect(pickPendingSlice.some((m) => m.hasDoc)).toBe(true);
    expect(pickPendingSlice.flatMap((m) => m.buttonIds)).toContain("adm:approve_issue:SLB");

    // 2. Web Approve with audience="ceo_only" sends ONLY to CEO (not GM)
    const beforeCeoOnlyApp = sent.length;
    const ceoOnlyAppRes = await apiJson("/api/v2/admin/issues/approve", "partner@variqo.in", {
      method: "POST",
      fetcher,
      body: { site_name: "SLB", decision: "approved", audience: "ceo_only" },
    });
    expect(ceoOnlyAppRes.status).toBe(200);
    const ceoOnlySlice = sent.slice(beforeCeoOnlyApp);
    expect(ceoOnlySlice.some((m) => m.to === stripPhone(PHONES.ceoSaravanan) && m.hasDoc)).toBe(true);
    expect(ceoOnlySlice.some((m) => m.to === stripPhone(PHONES.gm))).toBe(false);

    // 3. Admin picks SLB PDF after approval -> gets Resend to CEO & GM button and can resend anytime via WhatsApp
    const beforePickApproved = sent.length;
    await postWa(waEnv, fetcher, PHONES.rohit, waTxt("SLB"));
    const pickAppSlice = sent.slice(beforePickApproved).filter((m) => m.to === stripPhone(PHONES.rohit));
    expect(pickAppSlice.some((m) => m.hasDoc)).toBe(true);
    expect(pickAppSlice.flatMap((m) => m.buttonIds)).toContain("adm:resend_issue:SLB");

    const beforeResend = sent.length;
    await postWa(waEnv, fetcher, PHONES.rohit, waBtn("adm:resend_issue:SLB", "Resend to CEO & GM"));
    const resendSlice = sent.slice(beforeResend);
    expect(resendSlice.some((m) => m.to === stripPhone(PHONES.ceoSaravanan) && m.hasDoc)).toBe(true);
    expect(resendSlice.some((m) => m.to === stripPhone(PHONES.gm) && m.hasDoc)).toBe(true);
    expect(sent.at(-1)?.textBody).toContain("Done — SLB Site Issue Sheet sent to CEO & GM");

    // 4. Meta webhook statuses[] failure payload records whatsapp_delivery_failed in audit_log
    const statusHookRes = await handleRequest(
      new Request("https://issues.example/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entry: [{
            changes: [{
              value: {
                statuses: [{
                  id: "wamid.fail_123",
                  status: "failed",
                  recipient_id: "919811100091",
                  errors: [{ code: 131042, title: "Business eligibility payment issue" }],
                }],
              },
            }],
          }],
        }),
      }),
      waEnv,
      { now: () => NOW, keyFetcher: fetcher },
    );
    expect(statusHookRes.status).toBe(200);
    const failAudit = await TEST_ENV.DB_ISSUES.prepare(
      "SELECT actor, action, entry_id, detail FROM audit_log WHERE action = 'whatsapp_delivery_failed' ORDER BY audit_id DESC LIMIT 1",
    ).first<{ actor: string; action: string; entry_id: string; detail: string }>();
    expect(failAudit?.action).toBe("whatsapp_delivery_failed");
    expect(failAudit?.detail).toContain("131042");
  });
});
