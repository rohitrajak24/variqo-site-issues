// @vitest-environment happy-dom
// Standalone Mobile Daily Site Escalation Issues web UI tests.
import { beforeEach, describe, expect, it } from "vitest";
import { auditLogCard } from "../src/auth-views";
import { siteComplianceStrip, automationAdminCard } from "../src/automation-view";
import { createSiteIssuesApi } from "../src/client";
import { buildSiteIssuesExportSheet, siteIssuesCard } from "../src/forms-site-issues";
import { mountSiteIssuesApp } from "../src/main";
import { clearOfflineQueue, enqueueOfflineIssue, flushOfflineQueue, loadOfflineQueue } from "../src/offline-queue";
import { buildVariqoIssuesPdfBytes, sanitizePdfText } from "../src/pdf-export";
import type { SiteIssueInput, SiteIssueList, SiteIssueRow } from "../src/site-issues-schema";
import { buildWorkbookZipBytes } from "../src/xlsx-export";

const ROW_1: SiteIssueRow = {
  entry_id: "SI20261204060000aa11bb",
  issue_key: "IK20261124060000112233",
  site_name: "Site Alpha",
  issue: "Foundation piling slow",
  timeline: "2026-12-11",
  responsibility: "Lead Alpha",
  opened_on: "2026-11-24",
  criticality: "High",
  impact: "Milestone 2 risk",
  current_status: "10 piles/day",
  action_required: "Mobilize second rig",
  ceo_name: "CEO West",
  gm_planning: "GM Planning",
  resolved: 0,
  supersedes: null,
  entered_utc: "2026-12-04T06:00:00.000Z",
  aging_days: 10,
};

const ROW_2: SiteIssueRow = {
  ...ROW_1,
  entry_id: "SI20261204060000cc22dd",
  issue_key: "IK20261201060000445566",
  site_name: "Jaipur Corridor",
  issue: "Night permit pending",
  criticality: "Medium",
  opened_on: "2026-12-01",
  ceo_name: "CEO Jaipur",
  aging_days: 3,
};

const LIST: SiteIssueList = {
  as_on: "2026-12-04",
  site_filter: null,
  rows: [ROW_1, ROW_2],
};

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

let root: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById("root") as HTMLElement;
});

describe("standalone mobile daily site escalation issues UI", () => {
  it("renders open issues, filters by site, supports 1-tap update & resolve, and exports 12-column xlsx", async () => {
    const savedPayloads: SiteIssueInput[] = [];
    const exports: string[] = [];
    const pdfExports: Array<{ filename: string; bytes: Uint8Array }> = [];
    let reloaded = 0;

    const card = siteIssuesCard(LIST, true, {
      save: async (entry) => {
        savedPayloads.push(entry);
        return { ...ROW_1, ...entry, entry_id: "SI_NEW" } as SiteIssueRow;
      },
      reload: () => {
        reloaded += 1;
      },
      exportXlsx: (filename, sheets) => {
        exports.push(filename);
        const bytes = buildWorkbookZipBytes(sheets);
        expect(bytes[0]).toBe(0x50); // ZIP 'PK' header
        expect(bytes[1]).toBe(0x4b);
      },
      exportPdf: (filename, bytes) => {
        pdfExports.push({ filename, bytes });
      },
    });
    root.replaceChildren(card);

    expect(root.querySelectorAll("[data-entry]").length).toBe(2);
    expect(root.textContent).toContain("10 days");
    expect(root.querySelector('[data-autofill="summary"]')?.textContent).toContain("Start date not set");
    expect(root.querySelector('[data-entry] [data-label="Issue"]')).not.toBeNull();
    expect(root.querySelector('[data-entry] .issue-action-required')?.textContent).toContain("Mobilize second rig");

    const filter = root.querySelector('select[name="site_filter"]') as HTMLSelectElement;
    filter.value = "Jaipur Corridor";
    filter.dispatchEvent(new Event("change"));
    expect(root.querySelectorAll("[data-entry]").length).toBe(1);
    expect(root.textContent).toContain("Jaipur Corridor");

    filter.value = "";
    filter.dispatchEvent(new Event("change"));

    // 1-tap Criticality pill, +7d quick timeline chip, and Site -> CEO/GM auto-fill (including unlisted sites defaulting GM Planning)
    const form = root.querySelector('form[data-form="site-issues"]') as HTMLFormElement;
    (form.querySelector('input[name="site_name"]') as HTMLInputElement).value = "New Site X";
    form.querySelector('input[name="site_name"]')?.dispatchEvent(new Event("input"));
    expect((form.querySelector('input[name="gm_planning"]') as HTMLInputElement).value).toBe("Mr. Rakesh More");
    (form.querySelector('input[name="site_name"]') as HTMLInputElement).value = "SLB";
    form.querySelector('input[name="site_name"]')?.dispatchEvent(new Event("input"));
    expect((form.querySelector('input[name="ceo_name"]') as HTMLInputElement).value).toBe("Mr. Pawan Saluja");
    expect((form.querySelector('input[name="gm_planning"]') as HTMLInputElement).value).toBe("Mr. Rakesh More");

    expect(form.querySelector('button[data-crit-pill="Low"]')).toBeNull();
    expect(root.querySelector('button[data-crit-filter="Low"]')).toBeNull();
    (form.querySelector('button[data-crit-pill="High"]') as HTMLButtonElement).click();
    expect((form.querySelector('select[name="criticality"]') as HTMLSelectElement).value).toBe("High");

    (form.querySelector('button[data-date-offset="-7"]') as HTMLButtonElement).click();
    expect((form.querySelector('input[name="timeline"]') as HTMLInputElement).value).toBe("2026-11-27");
    expect(root.querySelector('[data-autofill="summary"]')?.textContent).toContain("Open 7 days, since 27 Nov");
    expect(form.querySelector('input[name="opened_on"]')).toBeNull();

    // Search & priority filter chips narrow visible rows
    const searchBox = root.querySelector('input[name="issue_search"]') as HTMLInputElement;
    searchBox.value = "Night permit";
    searchBox.dispatchEvent(new Event("input"));
    expect(root.querySelectorAll("[data-entry]").length).toBe(1);
    searchBox.value = "";
    searchBox.dispatchEvent(new Event("input"));

    (root.querySelector('button[data-crit-filter="High"]') as HTMLButtonElement).click();
    expect(root.querySelectorAll("[data-entry]").length).toBe(1);
    (root.querySelector('button[data-crit-filter="all"]') as HTMLButtonElement).click();
    expect(root.querySelectorAll("[data-entry]").length).toBe(2);

    const updateBtn = root.querySelector('[data-entry="SI20261204060000aa11bb"] button[data-action="update-issue"]') as HTMLButtonElement;
    updateBtn.click();
    const statusInput = form.querySelector('textarea[name="current_status"]') as HTMLTextAreaElement;
    statusInput.value = "18 piles/day after rig 2";
    const actionReqInput = form.querySelector('textarea[name="action_required"]') as HTMLTextAreaElement;
    actionReqInput.value = "Approve concrete pour";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();

    expect(savedPayloads[0]).toMatchObject({
      site_name: "Site Alpha",
      current_status: "18 piles/day after rig 2",
      action_required: "Approve concrete pour",
      supersedes: "SI20261204060000aa11bb",
      resolved: 0,
    });
    expect(reloaded).toBe(1);

    // Clicking "+ Add New Issue" after an Update clears supersedes and lets the user log another issue for the same site
    updateBtn.click();
    const newIssueBtn = root.querySelector('button[data-action="new-issue"]') as HTMLButtonElement;
    newIssueBtn.click();
    (form.querySelector('input[name="site_name"]') as HTMLInputElement).value = "Site Alpha";
    (form.querySelector('button[data-crit-pill="High"]') as HTMLButtonElement).click();
    (form.querySelector('textarea[name="issue"]') as HTMLTextAreaElement).value = "Batching plant sensor fault";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();

    expect(savedPayloads[1]).toMatchObject({
      site_name: "Site Alpha",
      issue: "Batching plant sensor fault",
      resolved: 0,
    });
    expect(savedPayloads[1]?.supersedes).toBeUndefined();

    const resolveBtn = root.querySelector('[data-entry="SI20261204060000cc22dd"] button[data-action="resolve-issue"]') as HTMLButtonElement;
    resolveBtn.click();
    await settle();
    expect(savedPayloads[2]).toMatchObject({
      site_name: "Jaipur Corridor",
      action_required: "Mobilize second rig",
      resolved: 1,
      supersedes: "SI20261204060000cc22dd",
    });

    const exportBtn = root.querySelector('button[data-action="export-xlsx"]') as HTMLButtonElement;
    exportBtn.click();
    expect(exports).toEqual(["Site_Escalation_Tracker_2026-12-04.xlsx"]);
    const sheet = buildSiteIssuesExportSheet(LIST);
    expect(sheet.styledRows?.[3]).toContainEqual({ v: "Action required", s: "vHdr" });
    expect(sheet.styledRows?.[3]).toContainEqual({ v: "CEOs", s: "vHdr" });

    // Download site-wise Executive PDF button
    (root.querySelector('button[data-action="export-pdf"]') as HTMLButtonElement).click();
    expect(pdfExports.length).toBe(1);
    expect(pdfExports[0]?.filename).toBe("Site_Issue_Sheet_Jaipur_Corridor_2026-12-04.pdf");
    const pdfText = new TextDecoder("latin1").decode(pdfExports[0]?.bytes);
    expect(pdfText.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfText.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pdfText).toContain("Site Issue Sheet");
    expect(pdfText).toContain("(Action required)");
    expect(pdfText).toContain("(Mobilize second rig)");
    expect(pdfText).not.toContain("CONFIDENTIAL");
    expect(pdfText).not.toContain("OPEN ISSUES");
  });

  it("generates valid multi-page Variqo PDF with WinAnsi sanitization and CEO isolation", () => {
    expect(sanitizePdfText("Exposure ₹1.8L — urgent (SLB)")).toBe("Exposure Rs.1.8L - urgent \\(SLB\\)");
    const manyRows: SiteIssueRow[] = Array.from({ length: 18 }, (_, i) => ({
      ...ROW_1,
      entry_id: `SI_${i}`,
      site_name: i % 2 === 0 ? "SLB" : "DBK",
      issue: `Pier cap shuttering delay #${i + 1} with ₹1.8L crane mobilization hold`,
      aging_days: i + 5,
    }));
    const bytes = buildVariqoIssuesPdfBytes({
      title: "VARIQO - DAILY SITE ESCALATION BRIEF",
      scopeLabel: "All Sites - Planning GM Roll-Up",
      asOn: "2026-12-05",
      rows: manyRows,
      showCeoCol: true,
    });
    const raw = new TextDecoder("latin1").decode(bytes);
    expect(raw.startsWith("%PDF-1.4")).toBe(true);
    expect(raw).toContain("/MediaBox [0 0 595.28 841.89]");
    expect(raw).toContain("Page 1 of ");
    expect(raw).toContain("Page 2 of ");
    expect(raw).toContain("HIGH PRIORITY");
    expect(raw).toContain("Rs.1.8L");
    expect(raw).toContain("Site Issue Sheet");
    expect(raw).toContain("Open issues \\(18\\)");
    expect(raw).toContain("Variqo Consulting LLP");
    expect(raw).toContain("0.945 0.353 0.133 rg");
    expect(raw).not.toContain("ACTIVE ESCALATIONS");
    expect(raw.trimEnd().endsWith("%%EOF")).toBe(true);

    // Multi-site editor gets 1-tap site chips synced with input[name="site_name"] and can still type/pick another site
    const multiCard = siteIssuesCard(
      LIST,
      true,
      { save: async () => ROW_1, reload: () => {} },
      ["LBG", "SLB"],
    );
    const multiSiteInput = multiCard.querySelector('input[name="site_name"]') as HTMLInputElement;
    expect(multiSiteInput.value).toBe("LBG");
    const chipSlb = multiCard.querySelector('button[data-site-chip="SLB"]') as HTMLButtonElement;
    expect(chipSlb).not.toBeNull();
    chipSlb.click();
    expect(multiSiteInput.value).toBe("SLB");
  });

  it("hides Back to Tools and Team Access for non-admin editors on /issues/", async () => {
    window.history.replaceState({}, "", "/issues/");
    try {
      const api = createSiteIssuesApi(async (url) => {
        if (url === "/api/issues/auth/me") {
          return new Response(
            JSON.stringify({
              authenticated: true,
              auth_mode: "access",
              member: { email: "editor@variqo.in", name: "Site Editor", role: "editor", allowed_sites: ["DBK"] },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify(LIST), { status: 200, headers: { "content-type": "application/json" } });
      });
      await mountSiteIssuesApp(root, api);
      expect(root.querySelector("a.btn-back")).toBeNull();
      expect(root.querySelector('[data-card="admin-members"]')).toBeNull();
      expect(root.querySelector('[data-card="admin-whatsapp"]')).toBeNull();
      expect(root.querySelector('[data-card="admin-audit"]')).toBeNull();
      const siteInput = root.querySelector('input[name="site_name"]') as HTMLInputElement;
      expect(siteInput.value).toBe("DBK");
      expect(root.querySelector('button[data-site-chip="DBK"]')).not.toBeNull();
      expect(root.querySelector('button[data-action="toggle-site-input"]')).not.toBeNull();
      expect(root.querySelector("details.more-details")).toBeNull();
      expect((root.querySelector('select[name="criticality"]') as HTMLSelectElement).value).toBe("");
      siteInput.value = "SLB";
      siteInput.dispatchEvent(new Event("input"));
      expect(siteInput.value).toBe("SLB");
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

function handleMockWaAdmin(
  url: string,
  init: RequestInit | undefined,
  savedWaChannels: unknown[],
  sentWaTests: string[],
): Response | null {
  if (url === "/api/v2/admin/whatsapp/routes" && init?.method === "POST") {
    const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
    savedWaChannels.push(parsed);
    return new Response(
      JSON.stringify({ status: "saved", channel: { ...parsed, updated_at: "2026-12-05T05:00:00Z", updated_by: "admin@variqo.in" } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  if (url === "/api/v2/admin/whatsapp/test" && init?.method === "POST") {
    const parsed = JSON.parse(String(init.body)) as { channel_key: string };
    sentWaTests.push(parsed.channel_key);
    return new Response(
      JSON.stringify({
        status: "dispatched",
        transport: "queue",
        channel_key: parsed.channel_key,
        results: [{ recipient_name: "CEO West", target: "+919811110001", status: "queued", error_detail: "" }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  if (url === "/api/v2/admin/whatsapp/routes") {
    return new Response(
      JSON.stringify({
        transport: "queue",
        channels: [
          {
            channel_key: "ceo_west",
            ceo_name: "CEO West",
            ceo_target: "+919811110001",
            cc_targets: [{ name: "GM Sir", target: "+919811110099" }],
            allowed_sites: ["Site Alpha"],
            active: 1,
            updated_at: "2026-12-05T05:00:00Z",
            updated_by: "admin@variqo.in",
          },
        ],
        recent_events: [
          {
            event_id: 1,
            outbox_id: "WO_1",
            status: "sent",
            transport: "queue",
            provider_msg_id: "wamid-1",
            error_detail: "",
            occurred_at: "2026-12-05T05:01:00Z",
            site_name: "Site Alpha",
            channel_key: "ceo_west",
            recipient_name: "CEO West",
            recipient_role: "ceo",
            target: "+919811110001",
            action_type: "issue_created",
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  return null;
}

  it("renders Sign-In (passcode & Microsoft SSO), locks site dropdown for assigned editors, and shows Team Access", async () => {
    let signedInRole: "admin" | "editor" | "viewer" | null = null;
    const savedMembers: unknown[] = [];
    const savedWaChannels: unknown[] = [];
    const sentWaTests: string[] = [];
    const api = createSiteIssuesApi(async (url, init) => {
      const waRes = handleMockWaAdmin(url, init, savedWaChannels, sentWaTests);
      if (waRes !== null) {
        return waRes;
      }
      if (url === "/api/v2/auth/config") {
        return new Response(JSON.stringify({ microsoft_enabled: false, passcode_enabled: true, access_enabled: false }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "/api/v2/auth/login" && init?.method === "POST") {
        const parsed = JSON.parse(String(init.body)) as { email: string };
        signedInRole = parsed.email.startsWith("viewer") ? "viewer" : "admin";
        return new Response(
          JSON.stringify({
            authenticated: true,
            member: { email: parsed.email, name: "User One", role: signedInRole, allowed_sites: null },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "/api/v2/auth/me") {
        if (signedInRole === null) {
          return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "content-type": "application/json" } });
        }
        return new Response(
          JSON.stringify({
            authenticated: true,
            member: {
              email: "user@variqo.in",
              name: "User One",
              role: signedInRole,
              allowed_sites: signedInRole === "admin" ? null : ["Jaipur Corridor"],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "/api/v2/admin/members" && init?.method === "POST") {
        savedMembers.push(JSON.parse(String(init.body)));
        return new Response(
          JSON.stringify({ authenticated: true, member: { email: "new@variqo.in", name: "New Lead", role: "editor", allowed_sites: ["SLB"] } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "/api/v2/admin/members") {
        return new Response(
          JSON.stringify({ rows: [{ email: "admin@variqo.in", name: "User One", role: "admin", allowed_sites: ["LBG", "SLB"] }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "/api/v2/admin/audit") {
        return new Response(
          JSON.stringify({
            rows: [
              {
                audit_id: 1,
                occurred_at: "2026-12-04T06:00:00.000Z",
                actor: "akash.verma@variqo.in",
                action: "issue_updated",
                entry_id: "SLB/SI_1",
                detail: JSON.stringify({ issue: "Soil test", current_status: "Done" }),
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (init?.method === "POST") {
        return new Response(JSON.stringify({ status: "saved", entry: ROW_1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(LIST), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    await mountSiteIssuesApp(root, api);
    const loginForm = root.querySelector('form[data-form="login"]') as HTMLFormElement;
    expect(loginForm).not.toBeNull();
    (loginForm.querySelector('input[name="email"]') as HTMLInputElement).value = "admin@variqo.in";
    (loginForm.querySelector('input[name="passcode"]') as HTMLInputElement).value = "secret-pass";
    loginForm.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();

    expect(root.querySelector("h1")?.textContent).toBe("Site issues");
    expect(root.querySelectorAll("[data-entry]").length).toBe(2); // 2 issue cards
    expect(root.querySelectorAll("tbody tr").length).toBe(4); // 1 admin member + 1 WA channel + 1 WA event + 1 audit entry
    expect(root.querySelector('[data-card="admin-members"]')).not.toBeNull();
    const waCard = root.querySelector('[data-card="admin-whatsapp"]') as HTMLElement;
    expect(waCard).not.toBeNull();
    expect(waCard.textContent).toContain("CEO West");
    expect(waCard.textContent).toContain("Route A: 1-QR Office-SIM Bridge (Queue)");
    (waCard.querySelector('button[data-action="edit-wa-channel"]') as HTMLButtonElement).click();
    const waForm = waCard.querySelector('form[data-form="admin-whatsapp"]') as HTMLFormElement;
    (waForm.querySelector('input[name="ceo_target"]') as HTMLInputElement).value = "+919811110002";
    waForm.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    expect(savedWaChannels[0]).toMatchObject({ channel_key: "ceo_west", ceo_target: "+919811110002", allowed_sites: ["Site Alpha"] });
    (waCard.querySelector('input[name="gm_all_target"]') as HTMLInputElement).value = "+919811110088";
    (waCard.querySelector('button[data-action="gm-add-all"]') as HTMLButtonElement).click();
    await settle();
    expect(savedWaChannels[1]).toMatchObject({
      channel_key: "ceo_west",
      cc_targets: expect.arrayContaining([{ name: "Mr. Rakesh More", target: "+919811110088" }]),
    });
    (root.querySelector('button[data-action="test-wa-channel"]') as HTMLButtonElement).click();
    await settle();
    expect(sentWaTests).toEqual(["ceo_west"]);
    const auditCard = root.querySelector('[data-card="admin-audit"]');
    expect(auditCard).not.toBeNull();
    expect(auditCard?.textContent).toContain("akash.verma@variqo.in");
    expect(auditCard?.textContent).toContain("Updated issue");
    expect(root.querySelector('input[name="site_name"]')).not.toBeNull(); // admin gets free text site input

    // Assigned site editor gets auto-selected site in input[name="site_name"] and can change it if desired
    signedInRole = "editor";
    await mountSiteIssuesApp(root, api);
    const editorSiteInput = root.querySelector('input[name="site_name"]') as HTMLInputElement;
    expect(editorSiteInput).not.toBeNull();
    expect(editorSiteInput.value).toBe("Jaipur Corridor");
    expect(root.querySelector('button[data-site-chip="Jaipur Corridor"]')).not.toBeNull();

    // Microsoft SSO mode hides passcode form and shows Sign in with Microsoft button
    const msApi = createSiteIssuesApi(async (url) => {
      if (url === "/api/v2/auth/config") {
        return new Response(JSON.stringify({ microsoft_enabled: true, passcode_enabled: false, access_enabled: false }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "content-type": "application/json" } });
    });
    await mountSiteIssuesApp(root, msApi);
    expect(root.querySelector('a[data-action="ms-login"]')?.getAttribute("href")).toBe("/api/v2/auth/microsoft/start");
    expect(root.querySelector('form[data-form="login"]')).toBeNull();

    let accessLogoutCalled = 0;
    const accessApi = createSiteIssuesApi(async (url) => {
      if (url === "/api/v2/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            auth_mode: "access",
            member: { email: "v@variqo.in", name: "Viewer", role: "viewer", allowed_sites: ["Site Alpha"] },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(LIST), { status: 200, headers: { "content-type": "application/json" } });
    });
    await mountSiteIssuesApp(root, accessApi, () => {
      accessLogoutCalled += 1;
    });
    expect(root.querySelector('[data-form="site-issues"]')).toBeNull();
    expect(root.querySelector('[data-card="admin-members"]')).toBeNull();
    (root.querySelector('button[data-action="logout"]') as HTMLButtonElement).click();
    expect(accessLogoutCalled).toBe(1);
  });

  it("renders site attachment badge, compliance strip, Hold/Show Resolved, automation console, and queues offline saves", async () => {
    const rowWithPhoto = { ...ROW_1, photo_key: "PH_20261205_abc123", attachment_name: "pier_drawing.pdf", client_hold: 0 };
    const heldCalls: Array<{ id: string; hold: number }> = [];
    const resolvedToggles: boolean[] = [];
    const card = siteIssuesCard(
      { ...LIST, rows: [rowWithPhoto] },
      true,
      {
        save: async () => rowWithPhoto,
        reload: () => {},
        toggleHold: async (id, hold) => {
          heldCalls.push({ id, hold });
          return { ...rowWithPhoto, client_hold: hold };
        },
        includeResolved: false,
        onToggleResolved: (inc) => resolvedToggles.push(inc),
      },
      null,
      ["LBG", "SLB"],
    );
    const photoLink = card.querySelector("a.photo-link-badge") as HTMLAnchorElement;
    expect(photoLink).not.toBeNull();
    expect(photoLink.getAttribute("href")).toContain("/attachments/PH_20261205_abc123");
    expect(photoLink.textContent).toContain("pier_drawing.pdf");
    expect(card.querySelector('[data-card="ceo-queue-preview"]')).not.toBeNull();
    (card.querySelector('button[data-action="toggle-hold"]') as HTMLButtonElement).click();
    await settle();
    expect(heldCalls).toEqual([{ id: rowWithPhoto.entry_id, hold: 1 }]);
    (card.querySelector('button[data-action="toggle-resolved"]') as HTMLButtonElement).click();
    expect(resolvedToggles).toEqual([true]);

    const ranJobs: string[] = [];
    const compStrip = siteComplianceStrip(
      {
        as_on: "2026-12-04",
        total_sites: 2,
        updated_today_count: 1,
        pending_today_count: 1,
        total_open: 2,
        total_high: 1,
        total_aged_14: 1,
        total_stale: 1,
        sites: [
          {
            site_name: "SLB",
            open_count: 1,
            high_count: 1,
            aged_14_count: 1,
            stale_count: 0,
            updated_today: true,
            last_updated_utc: "2026-12-04T04:00:00Z",
            site_team_emails: ["akash.verma@variqo.in"],
          },
          {
            site_name: "DBK",
            open_count: 1,
            high_count: 0,
            aged_14_count: 0,
            stale_count: 1,
            updated_today: false,
            last_updated_utc: "2026-11-30T04:00:00Z",
            site_team_emails: ["amit.anand@variqo.in"],
          },
        ],
      },
      () => {},
    );
    expect(compStrip.querySelector('[data-compliance-site="SLB"]')?.className).toContain("is-green");
    expect(compStrip.querySelector('[data-compliance-site="DBK"]')?.className).toContain("is-red");

    const autoCard = automationAdminCard(
      {
        schedule: {
          site_nudge_ist: "09:00 IST",
          leadership_digest_ist: "09:45 IST",
          daily_client_brief_ist: "10:30 IST",
        },
        whatsapp_transport: "queue",
        email_transport: "queue",
        gm_planning_name: "Mr. Rakesh More",
        gm_planning_configured: false,
        compliance: {
          as_on: "2026-12-04",
          total_sites: 1,
          updated_today_count: 1,
          pending_today_count: 0,
          total_open: 1,
          total_high: 1,
          total_aged_14: 1,
          total_stale: 0,
          sites: [],
        },
        recent_runs: [],
        recent_dispatches: [],
      },
      {
        runJob: async (job) => {
          ranJobs.push(job);
        },
        reload: async () => {},
      },
    );
    (autoCard.querySelector('button[data-run-job="daily_client_brief"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect(ranJobs).toEqual(["daily_client_brief"]);

    // Offline draft queue & flush
    clearOfflineQueue();
    expect(enqueueOfflineIssue({ site_name: "SLB", issue: "Offline saved test blocker" })).toBe(1);
    expect(loadOfflineQueue().length).toBe(1);
    const flushed = await flushOfflineQueue(async () => rowWithPhoto);
    expect(flushed).toEqual({ flushed: 1, remaining: 0 });
    expect(loadOfflineQueue().length).toBe(0);
  });

  it("supports collapsible mobile sheet composer, admin site chips, interactive KPI filters, and mobile bottom nav", async () => {
    const adminCard = siteIssuesCard(LIST, true, { save: async () => ROW_1, reload: () => {} }, null, []);
    const shell = adminCard.querySelector('[data-composer-shell="true"]') as HTMLElement;
    expect(shell).not.toBeNull();
    expect(shell.classList.contains("is-open")).toBe(false);

    // Admin gets 1-tap site chips even when defaultSites is empty
    const adminSiteChip = adminCard.querySelector('button[data-site-chip="SLB"]') as HTMLButtonElement;
    expect(adminSiteChip).not.toBeNull();
    adminSiteChip.click();
    expect((adminCard.querySelector('input[name="site_name"]') as HTMLInputElement).value).toBe("SLB");

    // Open and close sheet via launcher, close button, update, cancel, and new-issue
    (adminCard.querySelector('button[data-action="open-composer"]') as HTMLButtonElement).click();
    expect(shell.classList.contains("is-open")).toBe(true);
    (adminCard.querySelector('button[data-action="close-composer"]') as HTMLButtonElement).click();
    expect(shell.classList.contains("is-open")).toBe(false);

    (adminCard.querySelector('[data-entry="SI20261204060000aa11bb"] button[data-action="update-issue"]') as HTMLButtonElement).click();
    expect(shell.classList.contains("is-open")).toBe(true);
    (adminCard.querySelector('button[data-action="cancel-issue"]') as HTMLButtonElement).click();
    expect(shell.classList.contains("is-open")).toBe(false);

    // Rows expose data-criticality for mobile left priority border
    expect(adminCard.querySelector('[data-entry="SI20261204060000aa11bb"]')?.getAttribute("data-criticality")).toBe("High");
    expect(adminCard.querySelector('[data-entry="SI20261204060000cc22dd"]')?.getAttribute("data-criticality")).toBe("Medium");

    // Interactive KPI filter toggles High Priority and resets on Open Issues
    expect(adminCard.querySelectorAll("[data-entry]").length).toBe(2);
    (adminCard.querySelector('button[data-kpi="high"]') as HTMLButtonElement).click();
    expect(adminCard.querySelectorAll("[data-entry]").length).toBe(1);
    (adminCard.querySelector('button[data-kpi="open"]') as HTMLButtonElement).click();
    expect(adminCard.querySelectorAll("[data-entry]").length).toBe(2);

    // mountSiteIssuesApp renders sticky mobile bottom nav wired to open composer sheet
    const navApi = createSiteIssuesApi(async (url) => {
      if (url.endsWith("/auth/me")) {
        return new Response(
          JSON.stringify({ authenticated: true, auth_mode: "access", member: { email: "ed@variqo.in", name: "ED", role: "admin", allowed_sites: null } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/admin/members")) return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { "content-type": "application/json" } });
      if (url.endsWith("/admin/audit")) return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { "content-type": "application/json" } });
      if (url.endsWith("/admin/whatsapp/routes")) {
        return new Response(JSON.stringify({ transport: "meta", channels: [], recent_events: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify(LIST), { status: 200, headers: { "content-type": "application/json" } });
    });
    await mountSiteIssuesApp(root, navApi);
    const mobileNav = root.querySelector('[data-mobile-nav="true"]') as HTMLElement;
    expect(mobileNav).not.toBeNull();
    const mountedShell = root.querySelector('[data-composer-shell="true"]') as HTMLElement;
    expect(mountedShell.classList.contains("is-open")).toBe(false);
    (mobileNav.querySelector('button[data-mnav="log"]') as HTMLButtonElement).click();
    expect(mountedShell.classList.contains("is-open")).toBe(true);
  });

  it("supports optional blank priority, live site_exec_map auto-fill, client role chips, 5s Quick-Update & 1-tap No Change", async () => {
    const saved: SiteIssueInput[] = [];
    const api = createSiteIssuesApi(async (url, init) => {
      if (url.endsWith("/auth/me")) {
        return new Response(
          JSON.stringify({
            authenticated: true,
            auth_mode: "access",
            default_gm_planning: "Mr. Rakesh More",
            site_exec_map: { slb: { site: "SLB", ceo: "Mr. Live CEO", gm: "Mr. Rakesh More" } },
            member: { email: "slb.eng@variqo.in", name: "SLB Eng", role: "editor", allowed_sites: ["SLB"] },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (init?.method === "POST") {
        saved.push(JSON.parse(String(init.body)) as SiteIssueInput);
        return new Response(JSON.stringify({ status: "saved", entry: ROW_1 }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ as_on: "2026-12-07", site_filter: null, rows: [{ ...ROW_1, site_name: "SLB" }] }), { status: 200, headers: { "content-type": "application/json" } });
    });

    await mountSiteIssuesApp(root, api);
    const form = root.querySelector('form[data-form="site-issues"]') as HTMLFormElement;
    expect((form.querySelector('select[name="criticality"]') as HTMLSelectElement).value).toBe("");
    expect(root.querySelector('[data-autofill="summary"]')?.textContent).toContain("Mr. Live CEO");
    expect(form.querySelector("button[data-resp-chip]")).toBeNull();
    const respInput = form.querySelector('input[name="responsibility"]') as HTMLInputElement;
    respInput.value = "Mr. R. K. Verma";
    expect(respInput.value).toBe("Mr. R. K. Verma");
    expect(form.querySelector("#variqo-resp-options option")?.getAttribute("value")).toBe("Lead Alpha");

    // 1-tap No Change directly from open row
    (root.querySelector('button[data-action="confirm-no-change"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect(saved[0]).toMatchObject({ site_name: "SLB", supersedes: ROW_1.entry_id, resolved: 0 });

    // Clicking Update enters 5s Quick-Update mode on the live form
    (root.querySelector('button[data-action="update-issue"]') as HTMLButtonElement).click();
    const liveForm = root.querySelector('form[data-form="site-issues"]') as HTMLFormElement;
    expect(liveForm.classList.contains("is-quick-update")).toBe(true);
    expect((liveForm.querySelector("details.edit-all-details") as HTMLDetailsElement).open).toBe(false);
    expect((liveForm.querySelector('button[data-action="quick-no-change"]') as HTMLButtonElement).hidden).toBe(false);
  });

  it("renders Delete button with confirmation and IST actor timestamp on issue cards", async () => {
    const deleted: string[] = [];
    const card = siteIssuesCard(LIST, true, {
      save: async (entry) => ({ ...ROW_1, ...entry, entry_id: "SI_NEW" } as SiteIssueRow),
      deleteIssue: async (entryId) => {
        deleted.push(entryId);
        return { status: "deleted", entry_id: entryId };
      },
      reload: () => {},
    });
    root.replaceChildren(card);

    expect(root.textContent).toContain("Last saved by");
    const delBtn = root.querySelector('button[data-action="delete-issue"]') as HTMLButtonElement;
    expect(delBtn).not.toBeNull();
    const prevConfirm = window.confirm;
    window.confirm = () => true;
    try {
      delBtn.click();
      await settle();
    } finally {
      window.confirm = prevConfirm;
    }
    expect(deleted).toEqual([ROW_1.entry_id]);
  });

  it("supports full-field Edit, attachment removal, Low priority edits, and audit diff rendering", async () => {
    const saved: SiteIssueInput[] = [];
    const lowWithPhoto: SiteIssueRow = {
      ...ROW_1,
      criticality: "Low",
      photo_key: "PK_EXISTING_1",
      attachment_name: "photo.jpg",
      attachment_mime: "image/jpeg",
    };
    const card = siteIssuesCard(
      { as_on: "2026-12-07", site_filter: null, rows: [lowWithPhoto] },
      true,
      {
        save: async (entry) => {
          saved.push(entry);
          return { ...lowWithPhoto, ...entry, entry_id: "SI_EDITED" } as SiteIssueRow;
        },
        reload: () => {},
      },
    );
    root.replaceChildren(card);

    // Clicking Edit opens all issue fields immediately
    (root.querySelector('button[data-action="edit-issue"]') as HTMLButtonElement).click();
    const form = root.querySelector('form[data-form="site-issues"]') as HTMLFormElement;
    expect((form.querySelector("details.edit-all-details") as HTMLDetailsElement).open).toBe(true);
    expect((form.querySelector('select[name="criticality"]') as HTMLSelectElement).value).toBe("Low");

    // Fix typo, clear attachment via Remove button, and save
    (form.querySelector('textarea[name="issue"]') as HTMLTextAreaElement).value = "Corrected issue text";
    (form.querySelector('input[name="responsibility"]') as HTMLInputElement).value = "R. Sharma";
    (form.querySelector("button.btn-clear-photo") as HTMLButtonElement).click();
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();

    expect(saved[0]).toMatchObject({
      issue: "Corrected issue text",
      criticality: "Low",
      responsibility: "R. Sharma",
      photo_key: "",
      supersedes: lowWithPhoto.entry_id,
    });

    // Quick-update mode still offers prominent "Edit issue text & details" toggle
    (root.querySelector('button[data-action="update-issue"]') as HTMLButtonElement).click();
    expect((form.querySelector("details.edit-all-details") as HTMLDetailsElement).open).toBe(false);
    (form.querySelector('button[data-action="expand-edit-details"]') as HTMLButtonElement).click();
    expect((form.querySelector("details.edit-all-details") as HTMLDetailsElement).open).toBe(true);

    // Audit log card renders field diffs, reopen labels, and deletion reasons clearly
    const logEl = auditLogCard([
      {
        audit_id: 1,
        occurred_at: "2026-12-09T04:30:00Z",
        actor: "amit@variqo.in",
        action: "issue_updated",
        entry_id: "SLB/SI2",
        detail: JSON.stringify({ issue: "Fixed", changes: { issue: { from: "Old typo", to: "Fixed" }, criticality: { from: "Medium", to: "High" } } }),
      },
      {
        audit_id: 2,
        occurred_at: "2026-12-09T04:35:00Z",
        actor: "vinay@variqo.in",
        action: "issue_reopened",
        entry_id: "SLB/SI3",
        detail: JSON.stringify({ issue: "Fixed", changes: { resolved: { from: 1, to: 0 } } }),
      },
      {
        audit_id: 3,
        occurred_at: "2026-12-09T04:40:00Z",
        actor: "vinay@variqo.in",
        action: "issue_deleted",
        entry_id: "SLB/SD4",
        detail: JSON.stringify({ issue: "Duplicate", reason: "Entered twice" }),
      },
    ]);
    expect(logEl.textContent).toContain('Issue: "Old typo" → "Fixed"');
    expect(logEl.textContent).toContain("Reopened issue");
    expect(logEl.textContent).toContain("Deleted issue");
    expect(logEl.textContent).toContain("Reason: Entered twice");
  });

  it("gates Site Issue PDF Approve button to Prasoon/Vinay and enables Send PDF to CEO only after approval", async () => {
    const approvedCalls: Array<{ site: string; decision: string; feedback?: string }> = [];
    const sentCalls: Array<{ site: string; audience: string }> = [];

    // Non-approver admin sees awaiting badge, no Approve/Feedback buttons, and disabled Send-to-CEO button
    const nonApprover = siteIssuesCard(
      LIST,
      true,
      {
        save: async () => ROW_1,
        reload: () => {},
        isFinalApprover: false,
        issueApprovals: [],
        onApprovePdf: async (site, decision, feedback, audience) => {
          approvedCalls.push({
            site,
            decision,
            ...(feedback === undefined ? {} : { feedback }),
            ...(audience === undefined ? {} : { audience }),
          });
          return { site_name: site, approval_date: "2026-12-04", status: decision === "approved" ? "approved" : "revoked", approved_by: "partner@variqo.in", approved_by_name: "Vinay Sir", approved_utc: "2026-12-04T09:00:00Z", last_sent_utc: "", last_sent_by: "" };
        },
        onSendIssuePdf: async (site, audience) => {
          sentCalls.push({ site, audience });
          return { status: "dispatched", site_name: site, audience, transport: "meta", results: [] };
        },
      },
      null,
      [],
    );
    expect(nonApprover.querySelector('[data-issue-approval-badge]')?.textContent).toContain("Awaiting Vinay Sir, Prasoon Sir & Prince Sir approval");
    expect((nonApprover.querySelector('button[data-action="approve-issue-pdf"]') as HTMLButtonElement).hidden).toBe(true);
    expect((nonApprover.querySelector('button[data-action="feedback-issue-pdf"]') as HTMLButtonElement).hidden).toBe(true);
    expect((nonApprover.querySelector('button[data-action="send-issue-ceo"]') as HTMLButtonElement).disabled).toBe(true);

    // Vinay Sir / Prasoon Sir / Prince Sir sees Approve + audience selector + Hold / Feedback buttons while pending
    const approverPending = siteIssuesCard(
      LIST,
      true,
      {
        save: async () => ROW_1,
        reload: () => {},
        isFinalApprover: true,
        issueApprovals: [],
        onApprovePdf: async (site, decision, feedback, audience) => {
          approvedCalls.push({
            site,
            decision,
            ...(feedback === undefined ? {} : { feedback }),
            ...(audience === undefined ? {} : { audience }),
          });
          return { site_name: site, approval_date: "2026-12-04", status: decision === "approved" ? "approved" : "revoked", approved_by: "ed@variqo.in", approved_by_name: "Prasoon Sir", approved_utc: "2026-12-04T09:00:00Z", last_sent_utc: "", last_sent_by: "" };
        },
        onSendIssuePdf: async (site, audience) => {
          sentCalls.push({ site, audience });
          return { status: "dispatched", site_name: site, audience, transport: "meta", results: [] };
        },
      },
      null,
      [],
    );
    expect(approverPending.querySelector('details.list-tools [data-card="issue-pdf-dispatch"]')).toBeNull();
    expect(approverPending.querySelector('.issues-section-head > [data-card="issue-pdf-dispatch"]')).not.toBeNull();

    const appBtn = approverPending.querySelector('button[data-action="approve-issue-pdf"]') as HTMLButtonElement;
    const fbBtn = approverPending.querySelector('button[data-action="feedback-issue-pdf"]') as HTMLButtonElement;
    const pendingAudSel = approverPending.querySelector('select[name="issue_send_audience"]') as HTMLSelectElement;
    expect(appBtn.hidden).toBe(false);
    expect(fbBtn.hidden).toBe(false);
    expect(pendingAudSel.hidden).toBe(false);
    const prevPromptFb = window.prompt;
    window.prompt = () => "Update pier cap ETA";
    try {
      fbBtn.click();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      window.prompt = prevPromptFb;
    }
    const prevConfirmApp = window.confirm;
    window.confirm = () => true;
    try {
      pendingAudSel.value = "ceo_only";
      appBtn.click();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      window.confirm = prevConfirmApp;
    }
    expect(approvedCalls).toEqual([
      { site: "Jaipur Corridor", decision: "feedback", feedback: "Update pier cap ETA" },
      { site: "Jaipur Corridor", decision: "approved", audience: "ceo_only" },
    ]);

    // Once approved, any admin can send/resend to Both (CEO + GM), CEO only, or GM only
    const approvedCard = siteIssuesCard(
      LIST,
      true,
      {
        save: async () => ROW_1,
        reload: () => {},
        isFinalApprover: false,
        issueApprovals: [
          { site_name: "Jaipur Corridor", approval_date: "2026-12-04", status: "approved", approved_by: "ed@variqo.in", approved_by_name: "Prasoon Sir", approved_utc: "2026-12-04T09:10:00Z", last_sent_utc: "", last_sent_by: "" },
        ],
        onSendIssuePdf: async (site, audience) => {
          sentCalls.push({ site, audience });
          return { status: "dispatched", site_name: site, audience, transport: "meta", results: [{ recipient_name: "CEO", target: "+919800001234", status: "sent", error_detail: "" }] };
        },
      },
      null,
      [],
    );
    const sendCeoBtn = approvedCard.querySelector('button[data-action="send-issue-ceo"]') as HTMLButtonElement;
    const audSel = approvedCard.querySelector('select[name="issue_send_audience"]') as HTMLSelectElement;
    expect(sendCeoBtn.disabled).toBe(false);
    expect(sendCeoBtn.textContent).toBe("Send PDF");
    const prevConfirm = window.confirm;
    window.confirm = () => true;
    try {
      sendCeoBtn.click();
      await new Promise((r) => setTimeout(r, 0));
      audSel.value = "ceo_only";
      sendCeoBtn.click();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      window.confirm = prevConfirm;
    }
    expect(sentCalls).toEqual([
      { site: "Jaipur Corridor", audience: "ceo" },
      { site: "Jaipur Corridor", audience: "ceo_only" },
    ]);
  });

  it("allows saving with only site + issue (all optional fields blank) and renders clean blank PDF rows", async () => {
    const savedPayloads: Array<Record<string, unknown>> = [];
    const card = siteIssuesCard(
      LIST,
      true,
      {
        save: async (entry) => {
          savedPayloads.push(entry as unknown as Record<string, unknown>);
          return {
            ...ROW_1,
            site_name: entry.site_name,
            issue: entry.issue,
            timeline: entry.timeline ?? null,
            opened_on: entry.opened_on ?? "",
            criticality: entry.criticality ?? "",
            responsibility: entry.responsibility ?? "",
            impact: entry.impact ?? "",
            current_status: entry.current_status ?? "",
            action_required: entry.action_required ?? "",
            aging_days: 0,
          };
        },
        reload: () => {},
      },
      null,
      ["Site Alpha"],
    );
    root.replaceChildren(card);
    const form = root.querySelector('form[data-form="site-issues"]') as HTMLFormElement;
    (root.querySelector('button[data-action="new-issue"]') as HTMLButtonElement).click();

    // Tapping High twice toggles priority back to blank; Clear date chip clears timeline to blank
    const highBtn = form.querySelector('button[data-crit-pill="High"]') as HTMLButtonElement;
    highBtn.click();
    expect((form.querySelector('select[name="criticality"]') as HTMLSelectElement).value).toBe("High");
    highBtn.click();
    expect((form.querySelector('select[name="criticality"]') as HTMLSelectElement).value).toBe("");

    (form.querySelector('button[data-date-offset="-7"]') as HTMLButtonElement).click();
    expect((form.querySelector('input[name="timeline"]') as HTMLInputElement).value).toBe("2026-11-27");
    (form.querySelector('button[data-date-clear="true"]') as HTMLButtonElement).click();
    expect((form.querySelector('input[name="timeline"]') as HTMLInputElement).value).toBe("");

    (form.querySelector('textarea[name="issue"]') as HTMLTextAreaElement).value = "Minimal blank-optional issue";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));

    expect(savedPayloads.length).toBe(1);
    expect(savedPayloads[0]).toMatchObject({
      site_name: "Site Alpha",
      issue: "Minimal blank-optional issue",
      criticality: "",
      timeline: null,
      opened_on: "",
      responsibility: "",
      impact: "",
      current_status: "",
      action_required: "",
    });

    const blankRow: SiteIssueRow = {
      ...ROW_1,
      entry_id: "SI_BLANK",
      criticality: "",
      timeline: null,
      opened_on: "",
      responsibility: "",
      impact: "",
      current_status: "",
      action_required: "",
      aging_days: 0,
    };
    const pdfBytes = buildVariqoIssuesPdfBytes({
      title: "VARIQO - SITE ISSUE SHEET",
      scopeLabel: "Site Alpha",
      asOn: "2026-12-04",
      rows: [blankRow],
      showCeoCol: false,
    });
    const pdfRaw = new TextDecoder("latin1").decode(pdfBytes);
    expect(pdfRaw.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfRaw).toContain("(Current status)");
    expect(pdfRaw).not.toContain("(Action required)");
    expect(pdfRaw).toContain("(Responsibility)");
    expect(pdfRaw).toContain("(Start date)");
    expect(pdfRaw).not.toContain("PRIORITY NOT SET");
    expect(pdfRaw).not.toContain("Waiting for an update from site");
    expect(pdfRaw).not.toContain("Not assigned yet");
    expect(pdfRaw).not.toContain("Opened today");
  });

  it("shows Send for Approval button for site-team editor and submits the selected site", async () => {
    const submittedSites: string[] = [];
    const notices: Array<string | undefined> = [];
    const editorCard = siteIssuesCard(
      LIST,
      true,
      {
        save: async (entry) => ({ ...ROW_1, ...entry, entry_id: "SI_ED" }) as SiteIssueRow,
        reload: (notice) => notices.push(notice),
        onSubmitApproval: async (siteName) => {
          submittedSites.push(siteName);
          return {
            status: "submitted",
            site_name: siteName,
            audience: "approvers",
            transport: "meta",
            results: [{ recipient_name: "Vinay Sir", target: "+919800007701", status: "sent", error_detail: "" }],
          };
        },
      },
      ["Site Alpha"],
      ["Site Alpha"],
    );
    const submitBtn = editorCard.querySelector('button[data-action="submit-issue-approval"]') as HTMLButtonElement;
    expect(submitBtn).not.toBeNull();
    expect(submitBtn.textContent).toBe("Send for Approval");
    const prevConfirm = window.confirm;
    window.confirm = () => true;
    try {
      submitBtn.click();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      window.confirm = prevConfirm;
    }
    expect(submittedSites).toEqual(["Site Alpha"]);
    expect(notices[0]).toContain("admin team");
  });
});
