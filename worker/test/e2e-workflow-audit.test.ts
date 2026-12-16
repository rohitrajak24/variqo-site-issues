// Complete end-to-end audit test suite: Web <-> WhatsApp sync, site picker + pagination, feedback loop, CEO calls & Manager guard.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { KeyFetcher, WorkerEnv } from "../src/auth";
import { handleRequest } from "../src/index";
import { dispatchMetaTemplate } from "../src/whatsapp-meta";
import { sendSmartWhatsapp } from "../src/whatsapp-session";

const TEST_ENV = env as unknown as WorkerEnv;
const NOW = new Date("2026-12-16T05:30:00Z");

const PHONES = {
  vinay: "+919822200001",
  prasoon: "+919822200002",
  prince: "+919822200003",
  rohit: "+919822200004",
  siteSab: "+919822200005",
  manager: "+919822200006",
  ceoSab: "+919822200091",
  gm: "+919822200099",
} as const;

interface CapturedWa {
  readonly to: string;
  readonly type: string;
  readonly textBody: string;
  readonly buttonIds: readonly string[];
  readonly listIds: readonly string[];
  readonly listTitles: readonly string[];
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
      components?: Array<{ type?: string; parameters?: Array<{ type?: string; text?: string }> }>;
    };
    interactive?: {
      body?: { text?: string };
      action?: {
        buttons?: Array<{ reply?: { id?: string } }>;
        sections?: Array<{ rows?: Array<{ id?: string; title?: string }> }>;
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
  const rows = (b.interactive?.action?.sections ?? []).flatMap((s) => s.rows ?? []);
  return {
    to: b.to,
    type: b.type,
    textBody,
    buttonIds,
    listIds: rows.map((r) => r.id ?? ""),
    listTitles: rows.map((r) => r.title ?? ""),
    hasDoc: b.type === "document" || tplHasDoc,
  };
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

async function seedAuditFixture(): Promise<void> {
  const nowUtc = NOW.toISOString();
  const members: Array<readonly [string, string, "admin" | "editor" | "manager", string, string[]]> = [
    ["partner@variqo.in", "Vinay Sir", "admin", PHONES.vinay, []],
    ["ed@variqo.in", "Prasoon Sir", "admin", PHONES.prasoon, []],
    ["projects@variqo.in", "Prince Sir", "admin", PHONES.prince, []],
    ["rohit.rajak@variqo.in", "Rohit Rajak", "admin", PHONES.rohit, []],
    ["sab.site@variqo.in", "SAB Engineer", "editor", PHONES.siteSab, ["SAB"]],
    ["lbg.site@variqo.in", "LBG Engineer", "editor", "+919822200007", ["LBG"]],
    ["viewer.mgr@variqo.in", "QA Manager", "manager", PHONES.manager, []],
  ];
  await TEST_ENV.DB_ISSUES.batch([
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM site_issue_approvals"),
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM whatsapp_sessions"),
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM whatsapp_site_routes"),
    TEST_ENV.DB_ISSUES.prepare("DELETE FROM whatsapp_channels"),
  ]);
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
      "INSERT INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES ('ceo_sab_audit', 'Mr. CEO SAB', ?1, '', '[]', 1, ?2, 'partner@variqo.in')",
    ).bind(PHONES.ceoSab, nowUtc),
    TEST_ENV.DB_ISSUES.prepare(
      "INSERT INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES ('ceo_dbk_audit', 'Mr. CEO DBK', '', '', '[]', 1, ?1, 'partner@variqo.in')",
    ).bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare(
      "INSERT INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES ('ceo_lbg_audit', 'Mr. CEO LBG', '+919822200092', '', '[]', 1, ?1, 'partner@variqo.in')",
    ).bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('SAB', 'ceo_sab_audit', ?1)").bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('LBG', 'ceo_lbg_audit', ?1)").bind(nowUtc),
    TEST_ENV.DB_ISSUES.prepare("INSERT INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES ('DBK', 'ceo_dbk_audit', ?1)").bind(nowUtc),
  ]);
}

async function apiJson(
  path: string,
  email: string,
  opts: { readonly method?: string; readonly body?: unknown; readonly fetcher?: KeyFetcher } = {},
): Promise<Response> {
  return handleRequest(
    new Request(`http://localhost${path}`, {
      method: opts.method ?? "GET",
      ...(opts.body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(opts.body) }),
    }),
    localEnv(email),
    { now: () => NOW, ...(opts.fetcher === undefined ? {} : { keyFetcher: opts.fetcher }) },
  );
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

const waBtn = (id: string, title: string): Record<string, unknown> => ({ type: "interactive", interactive: { type: "button_reply", button_reply: { id, title } } });
const waList = (id: string, title: string): Record<string, unknown> => ({ type: "interactive", interactive: { type: "list_reply", list_reply: { id, title } } });
const waTxt = (body: string): Record<string, unknown> => ({ type: "text", text: { body } });
const strip = (p: string): string => p.replace(/^\+/, "");

async function openWaSession(envObj: WorkerEnv, fetcher: KeyFetcher, phone: string): Promise<void> {
  await postWa(envObj, fetcher, phone, waTxt("Hi"), new Date(NOW.getTime() - 120_000));
}

describe("Complete Web <-> WhatsApp system workflow audit", () => {
  it("supports admin site picker, >8 issue pagination, and post-edit/delete buttons without progress hijack", async () => {
    await seedAuditFixture();
    for (let i = 1; i <= 9; i += 1) {
      await apiJson("/api/v2/forms/site_issues", "sab.site@variqo.in", {
        method: "POST",
        body: { site_name: "SAB", issue: `SAB Issue #${i}`, criticality: i <= 2 ? "High" : "Medium", opened_on: "2026-12-01", current_status: "Open", resolved: 0 },
      });
    }
    await apiJson("/api/v2/forms/site_issues", "partner@variqo.in", {
      method: "POST",
      body: { site_name: "DBK", issue: "DBK Girder curing delayed", criticality: "High", opened_on: "2026-12-02", current_status: "Pending", resolved: 0 },
    });

    const { sent, fetcher } = makeWaCapture();
    const waEnv = localEnv("partner@variqo.in");

    // 1. Admin taps Manage Issues -> sees Site Picker (SAB 9 open, DBK 1 open) under 10 rows
    await postWa(waEnv, fetcher, PHONES.vinay, waBtn("adm:issues_menu", "Manage Issues"));
    const sitePicker = sent.at(-1)!;
    expect(sitePicker.listIds[0]).toBe("iss_new_pick");
    expect(sitePicker.listIds).toEqual(expect.arrayContaining(["iss_site:SAB", "iss_site:DBK"]));
    expect(sitePicker.listIds.length).toBeLessThanOrEqual(10);

    // 2. Admin picks SAB -> page 1 has <= 10 rows + More Issues ->
    await postWa(waEnv, fetcher, PHONES.vinay, waList("iss_site:SAB", "SAB"));
    const page1 = sent.at(-1)!;
    expect(page1.listIds.length).toBeLessThanOrEqual(10);
    const moreId = page1.listIds.find((id) => id.startsWith("iss_page:SAB:"));
    expect(moreId).toBeDefined();

    // 3. Tapping More Issues reaches remaining SAB issues + Back to First
    await postWa(waEnv, fetcher, PHONES.vinay, waList(moreId!, "More Issues ->"));
    const page2 = sent.at(-1)!;
    expect(page2.listIds).toContain("iss_page:SAB:0");
    const pickedId = page2.listIds.find((id) => id.startsWith("iss_pick:"))!;
    expect(pickedId).toBeDefined();

    // 4. Direct site-PDF Edit Issues shortcut (adm:site_issues:SAB) scopes straight to SAB
    await postWa(waEnv, fetcher, PHONES.vinay, waBtn("adm:site_issues:SAB", "Edit Issues"));
    expect(sent.at(-1)?.listIds).toContain("iss_new:SAB");

    // 5. Pending field edit with slash-numbers ("535 / 5465 sqm remaining") is NOT hijacked by looksLikeProgressText and offers Approve & Send + SAB Issues
    await postWa(waEnv, fetcher, PHONES.vinay, waList(`iss_fld:${pickedId.slice(9)}:current_status`, "Status"));
    await postWa(waEnv, fetcher, PHONES.vinay, waTxt("535 / 5465 sqm remaining"));
    const afterEdit = sent.at(-1)!;
    expect(afterEdit.textBody).toContain("Updated Status on SAB.");
    expect(afterEdit.buttonIds).toContain("adm:approve_issue:SAB");
    expect(afterEdit.buttonIds).toContain("iss_site:SAB");
    const sabRow = (await (await apiJson("/api/v2/forms/site_issues?site=SAB", "partner@variqo.in")).json()) as { rows: Array<{ current_status: string }> };
    expect(sabRow.rows.some((r) => r.current_status === "535 / 5465 sqm remaining")).toBe(true);

    // 6. Site team in site_reply_admin sending numbers + slashes relays to admins cleanly
    await postWa(waEnv, fetcher, PHONES.siteSab, waBtn("site:reply_admin", "Reply"));
    await postWa(waEnv, fetcher, PHONES.siteSab, waTxt("535 / 5465 update for sir"));
    expect(sent.at(-1)?.textBody).toBe("Shared with the admin team.");
    expect(sent.some((m) => m.to === strip(PHONES.vinay) && m.textBody.includes("535 / 5465 update for sir"))).toBe(true);

    // 7. Site team deletes an issue on WhatsApp -> receives Send for Approval + SAB Issues follow-up buttons
    const delTargetId = (await (await apiJson("/api/v2/forms/site_issues?site=SAB", "sab.site@variqo.in")).json() as { rows: Array<{ entry_id: string }> }).rows[0]!.entry_id;
    await postWa(waEnv, fetcher, PHONES.siteSab, waBtn(`iss_del_ok:${delTargetId}`, "Confirm Delete"));
    const afterDel = sent.at(-1)!;
    expect(afterDel.textBody).toContain("Deleted from SAB.");
    expect(afterDel.buttonIds).toEqual(expect.arrayContaining(["site:submit_issues:SAB", "iss_site:SAB"]));
  });

  it("syncs Web/WhatsApp submission -> ultra-short admin summary -> feedback/approval -> manual resend -> short CEO/GM brief & Call Leadership", async () => {
    await seedAuditFixture();
    await apiJson("/api/v2/forms/site_issues", "lbg.site@variqo.in", {
      method: "POST",
      body: { site_name: "LBG", issue: "Subgrade compaction pending", criticality: "High", opened_on: "2026-12-05", current_status: "Open", resolved: 0 },
    });

    const { sent, fetcher } = makeWaCapture();
    const waEnv = localEnv("partner@variqo.in");
    for (const phone of [PHONES.vinay, PHONES.prasoon, PHONES.prince, PHONES.rohit, "+919822200007", "+919822200092", PHONES.gm]) {
      await openWaSession(waEnv, fetcher, phone);
    }

    // 1. Site team submits LBG via Web -> admins receive ultra-short summary (site + today changes + total open)
    const beforeSub = sent.length;
    const subRes = await apiJson("/api/v2/forms/site_issues/submit-review", "lbg.site@variqo.in", { method: "POST", body: { site_name: "LBG" }, fetcher });
    expect(subRes.status).toBe(200);
    const adminNotifs = sent.slice(beforeSub).filter((m) => m.to === strip(PHONES.vinay));
    expect(adminNotifs.some((m) => m.textBody.includes("LBG") && m.textBody.includes("1 change today") && m.textBody.includes("1 total issue"))).toBe(true);

    // 2. Final approver requests feedback via WhatsApp (adm:changes_issue:LBG) -> site team notified
    const beforeFb = sent.length;
    await postWa(waEnv, fetcher, PHONES.prince, waBtn("adm:changes_issue:LBG", "Hold / Feedback"));
    await postWa(waEnv, fetcher, PHONES.prince, waTxt("Add roller breakdown count"));
    expect(sent.slice(beforeFb).some((m) => m.to === "919822200007" && m.textBody.includes("Add roller breakdown count"))).toBe(true);

    // 3. Final approver approves & sends via Web (ceo_only) -> CEO receives short PDF brief + quick buttons (Noted, Check a Site, Call Leadership)
    const beforeCeoOnly = sent.length;
    const appRes = await apiJson("/api/v2/admin/issues/approve", "projects@variqo.in", {
      method: "POST",
      body: { site_name: "LBG", decision: "approved", audience: "ceo_only" },
      fetcher,
    });
    expect(appRes.status).toBe(200);
    const ceoMsgs = sent.slice(beforeCeoOnly).filter((m) => m.to === "919822200092");
    expect(ceoMsgs.some((m) => m.hasDoc && m.textBody.includes("Site Issue Sheet for LBG"))).toBe(true);
    expect(ceoMsgs.some((m) => m.buttonIds.includes("ceo:call_menu"))).toBe(true);
    expect(sent.slice(beforeCeoOnly).some((m) => m.to === strip(PHONES.gm))).toBe(false);

    // 4. Admin manually resends LBG via WhatsApp text ("resend LBG") -> BOTH CEO & GM get PDF + free-window quick buttons
    const beforeResend = sent.length;
    await postWa(waEnv, fetcher, PHONES.rohit, waTxt("resend LBG"));
    const gmResendMsgs = sent.slice(beforeResend).filter((m) => m.to === strip(PHONES.gm));
    expect(gmResendMsgs.some((m) => m.hasDoc)).toBe(true);
    expect(gmResendMsgs.some((m) => m.buttonIds.includes("ceo:call_menu"))).toBe(true);

    // 5. CEO opens Call Leadership menu -> lists Vinay, Prasoon, Prince Sir -> calls Prince Sir (Projects)
    await postWa(waEnv, fetcher, "+919822200092", waBtn("ceo:call_menu", "Call Leadership"));
    expect(sent.at(-1)?.buttonIds).toEqual(["ceo:call:partner", "ceo:call:ed", "ceo:call:projects"]);
    const beforeCall = sent.length;
    await postWa(waEnv, fetcher, "+919822200092", waBtn("ceo:call:projects", "Call Prince Sir"));
    expect(sent.slice(beforeCall).some((m) => m.to === strip(PHONES.prince) && m.textBody.includes("Prince Sir"))).toBe(true);

    // 6. Manager read-only blocks resend commands
    const beforeMgr = sent.length;
    await postWa(waEnv, fetcher, PHONES.manager, waTxt("resend LBG"));
    expect(sent.slice(beforeMgr).some((m) => m.to === strip(PHONES.manager) && m.textBody.includes("Read-only access"))).toBe(true);
    expect(sent.slice(beforeMgr).some((m) => m.to === "919822200092")).toBe(false);
  });

  it("retries transient Meta 429/500 errors and isolates per-message webhook failures cleanly", async () => {
    await seedAuditFixture();
    // 1. Meta retry: 429 -> 500 -> 200 succeeds automatically
    let attempts = 0;
    const retryFetcher: KeyFetcher = async () => {
      attempts += 1;
      if (attempts === 1) return new Response(JSON.stringify({ error: { message: "rate_limited" } }), { status: 429 });
      if (attempts === 2) return new Response(JSON.stringify({ error: { message: "server_err" } }), { status: 500 });
      return new Response(JSON.stringify({ messages: [{ id: "wamid_retry_ok" }] }), { status: 200 });
    };
    const outcome = await dispatchMetaTemplate(
      localEnv("partner@variqo.in"),
      { target: PHONES.vinay, templateParams: ["LBG", "1 change today", "Send Hi", "https://tools.variqo.in/issues"] },
      retryFetcher,
    );
    expect(attempts).toBe(3);
    expect(outcome.ok).toBe(true);
    expect(outcome.providerMsgId).toBe("wamid_retry_ok");

    // 2. Webhook batch: message 1 throws during media fetch, error is audited, message 2 still replies
    const { sent, fetcher: capFetcher } = makeWaCapture();
    const batchFetcher: KeyFetcher = async (url, init) => {
      if (url.includes("media_boom_1")) throw new Error("boom_meta_media");
      return capFetcher(url, init);
    };
    const batchRes = await handleRequest(
      new Request("https://issues.example/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entry: [{
            changes: [{
              value: {
                contacts: [{ profile: { name: "Test" } }],
                messages: [
                  { id: "w_fail_1", from: strip(PHONES.gm), type: "image", image: { id: "media_boom_1", mime_type: "image/jpeg" } },
                  { id: "w_ok_2", from: strip(PHONES.vinay), type: "text", text: { body: "Hi" } },
                ],
              },
            }],
          }],
        }),
      }),
      localEnv("partner@variqo.in"),
      { now: () => NOW, keyFetcher: batchFetcher },
    );
    expect(batchRes.status).toBe(200);
    const body = (await batchRes.json()) as { status: string; count: number; failed: number };
    expect(body).toEqual({ status: "processed", count: 2, failed: 1 });
    expect(sent.some((m) => m.to === strip(PHONES.vinay) && m.buttonIds.includes("adm:issues_menu"))).toBe(true);
    const errRow = await TEST_ENV.DB_ISSUES.prepare(
      "SELECT action, entry_id, detail FROM audit_log WHERE action = 'whatsapp_webhook_error' ORDER BY audit_id DESC LIMIT 1",
    ).first<{ action: string; entry_id: string; detail: string }>();
    expect(errRow?.entry_id).toBe("w_fail_1");
    expect(errRow?.detail).toContain("boom_meta_media");
  });

  it("ignores unsupported/reaction events, auto-expires 131047 session windows, and uses template fallback on relays", async () => {
    await seedAuditFixture();
    const { sent, fetcher } = makeWaCapture();
    const waEnv = localEnv("partner@variqo.in");

    // 1. Unsupported & reaction events are ignored without creating sessions or urgent client messages
    const beforeIgn = sent.length;
    const ignRes = await handleRequest(
      new Request("https://issues.example/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entry: [{
            changes: [{
              value: {
                contacts: [{ profile: { name: "Stranger" } }],
                messages: [
                  { id: "w_unsup_1", from: "919966022292", type: "unsupported" },
                  { id: "w_react_1", from: strip(PHONES.prasoon), type: "reaction", reaction: { message_id: "w_x", emoji: "👍" } },
                ],
              },
            }],
          }],
        }),
      }),
      waEnv,
      { now: () => NOW, keyFetcher: fetcher },
    );
    expect(ignRes.status).toBe(200);
    expect(sent.length).toBe(beforeIgn);
    const unsupSess = await TEST_ENV.DB_ISSUES.prepare("SELECT phone FROM whatsapp_sessions WHERE phone IN ('+919966022292', ?1)").bind(PHONES.prasoon).first();
    expect(unsupSess).toBeNull();
    const reactAudit = await TEST_ENV.DB_ISSUES.prepare("SELECT action FROM audit_log WHERE entry_id = 'w_react_1'").first<{ action: string }>();
    expect(reactAudit?.action).toBe("whatsapp_unsupported_ignored");

    // 2. Meta status webhook with code 131047 clears open 24h window so next send uses template
    await openWaSession(waEnv, fetcher, PHONES.prasoon);
    const stRes = await handleRequest(
      new Request("https://issues.example/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entry: [{
            changes: [{
              value: {
                statuses: [{ id: "wamid_old", status: "failed", recipient_id: strip(PHONES.prasoon), errors: [{ code: 131047, title: "Re-engagement message" }] }],
              },
            }],
          }],
        }),
      }),
      waEnv,
      { now: () => NOW, keyFetcher: fetcher },
    );
    expect(stRes.status).toBe(200);
    const sessAfter = await TEST_ENV.DB_ISSUES.prepare("SELECT last_inbound_utc FROM whatsapp_sessions WHERE phone = ?1").bind(PHONES.prasoon).first<{ last_inbound_utc: string }>();
    expect(sessAfter?.last_inbound_utc).toBe("");
    const smartOut = await sendSmartWhatsapp(
      waEnv,
      { refId: "R_131047", siteName: "SAB", channelKey: "test", recipientName: "Prasoon Sir", recipientRole: "internal", target: PHONES.prasoon, messageText: "Check", templateParams: ["SAB", "Check", "Note", "https://tools.variqo.in/issues"], templateName: "variqo_daily_brief_pdf_v1" },
      fetcher,
      NOW,
    );
    expect(smartOut.usedFreeWindow).toBe(false);

    // 3. Site-team relay to admin outside 24h window falls back to approved template instead of free-form buttons
    const beforeRelay = sent.length;
    await postWa(waEnv, fetcher, PHONES.siteSab, waTxt("Cement tanker arrived at gate"));
    const prasoonRelay = sent.slice(beforeRelay).find((m) => m.to === strip(PHONES.prasoon));
    expect(prasoonRelay?.type).toBe("template");
    expect(prasoonRelay?.textBody).toContain("Cement tanker arrived at gate");
  });
});
