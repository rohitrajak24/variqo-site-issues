// @vitest-environment happy-dom
// Standalone Mobile Daily Site Escalation Issues web UI tests.
import { beforeEach, describe, expect, it } from "vitest";
import { createSiteIssuesApi } from "../src/client";
import { buildSiteIssuesExportSheet, siteIssuesCard } from "../src/forms-site-issues";
import { mountSiteIssuesApp } from "../src/main";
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
  it("renders open issues, filters by site, supports 1-tap update & resolve, and exports 11-column xlsx", async () => {
    const savedPayloads: SiteIssueInput[] = [];
    const exports: string[] = [];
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
    });
    root.replaceChildren(card);

    expect(root.querySelectorAll("tbody tr").length).toBe(2);
    expect(root.textContent).toContain("10 days");

    const filter = root.querySelector('select[name="site_filter"]') as HTMLSelectElement;
    filter.value = "Jaipur Corridor";
    filter.dispatchEvent(new Event("change"));
    expect(root.querySelectorAll("tbody tr").length).toBe(1);
    expect(root.textContent).toContain("Jaipur Corridor");

    filter.value = "";
    filter.dispatchEvent(new Event("change"));

    const updateBtn = root.querySelector('tr[data-entry="SI20261204060000aa11bb"] button[data-action="update-issue"]') as HTMLButtonElement;
    updateBtn.click();
    const form = root.querySelector('form[data-form="site-issues"]') as HTMLFormElement;
    const statusInput = form.querySelector('input[name="current_status"]') as HTMLInputElement;
    statusInput.value = "18 piles/day after rig 2";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();

    expect(savedPayloads[0]).toMatchObject({
      site_name: "Site Alpha",
      current_status: "18 piles/day after rig 2",
      supersedes: "SI20261204060000aa11bb",
      resolved: 0,
    });
    expect(reloaded).toBe(1);

    const resolveBtn = root.querySelector('tr[data-entry="SI20261204060000cc22dd"] button[data-action="resolve-issue"]') as HTMLButtonElement;
    resolveBtn.click();
    await settle();
    expect(savedPayloads[1]).toMatchObject({
      site_name: "Jaipur Corridor",
      resolved: 1,
      supersedes: "SI20261204060000cc22dd",
    });

    const exportBtn = Array.from(root.querySelectorAll("button")).find((b) => b.textContent === "Export Excel (.xlsx)") as HTMLButtonElement;
    exportBtn.click();
    expect(exports).toEqual(["Site_Escalation_Tracker_2026-12-04.xlsx"]);
    const sheet = buildSiteIssuesExportSheet(LIST);
    expect(sheet.styledRows?.[3]).toContainEqual({ v: "CEOs", s: "vHdr" });
  });

  it("renders Sign-In when unauthenticated, signs in as admin with Team Access panel, and enforces viewer read-only", async () => {
    let signedInRole: "admin" | "viewer" | null = null;
    const api = createSiteIssuesApi(async (url, init) => {
      if (url === "/api/v2/auth/login" && init?.method === "POST") {
        const parsed = JSON.parse(String(init.body)) as { email: string };
        signedInRole = parsed.email.startsWith("viewer") ? "viewer" : "admin";
        return new Response(
          JSON.stringify({ authenticated: true, member: { email: parsed.email, name: "User One", role: signedInRole } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "/api/v2/auth/me") {
        if (signedInRole === null) {
          return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "content-type": "application/json" } });
        }
        return new Response(
          JSON.stringify({ authenticated: true, member: { email: "admin@variqo.in", name: "User One", role: signedInRole } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "/api/v2/admin/members") {
        return new Response(JSON.stringify({ rows: [{ email: "admin@variqo.in", name: "User One", role: "admin" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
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

    expect(root.querySelector("h1")?.textContent).toBe("Variqo Site Escalation Tracker");
    expect(root.querySelectorAll("tbody tr").length).toBe(3); // 2 issues + 1 admin member
    expect(root.querySelector('[data-card="admin-members"]')).not.toBeNull();

    signedInRole = "viewer";
    let accessLogoutCalled = 0;
    const accessApi = createSiteIssuesApi(async (url) => {
      if (url === "/api/v2/auth/me") {
        return new Response(
          JSON.stringify({ authenticated: true, auth_mode: "access", member: { email: "v@variqo.in", name: "Viewer", role: "viewer" } }),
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
});
